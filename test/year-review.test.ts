import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import groupChatMessage from "./fixtures/group-chat-message.json";
import groupScore from "./fixtures/group-score-message.json";
import { get, logged, runScheduled, send, signInitData, telegramCalls } from "./helpers";
import { parsePreviewIds, timeComparison } from "../src/year-review";

const OUR_GROUP = groupScore.message.chat.id;
const AINO = groupScore.message.from;
const MIKKO = groupChatMessage.message.from;
const LIISA = { id: 1234567893, is_bot: false, first_name: "Liisa" };
const PEKKA = { id: 1234567894, is_bot: false, first_name: "Pekka" };

const at = (iso: string) => Date.parse(iso) / 1000;

// The year in review opens with the crowning on Fri 18.12. at 16:00 Finnish time.
const OPENS = "2026-12-18T14:00:00Z";
const BEFORE = "2026-12-16T12:00:00Z";
const AFTER = "2026-12-18T15:00:00Z";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(AFTER);
});

afterEach(() => {
  vi.useRealTimers();
});

interface Card {
  emoji: string;
  title: string;
  headline: string;
  lines: string[];
  rows?: { label: string; value: string; note?: string }[];
}

interface Review {
  locked: boolean;
  cards: Card[];
  turtleOfTheYear?: boolean;
}

/** GET /api/year as `user`, launched a minute ago. */
async function yearAs(user: { id: number; first_name: string }, envOverrides: Partial<Env> = {}): Promise<Response> {
  const now = Date.now() / 1000;
  const initData = await signInitData({
    auth_date: String(Math.floor(now) - 60),
    chat_instance: "-4818412012345678901",
    chat_type: "group",
    user: JSON.stringify(user),
  });
  return get("/api/year", { Authorization: `tma ${initData}` }, envOverrides);
}

const reviewAs = async (user: { id: number; first_name: string }, envOverrides: Partial<Env> = {}) =>
  (await yearAs(user, envOverrides)).json<Review>();

const card = (review: Review, title: string) => review.cards.find((c) => c.title === title);

let nextMessageId = 0;

type ScoreArgs = [user: { id: number; first_name: string }, game: string, puzzle: number, seconds: number, iso: string];

/** The statements that store a score as if `user` had posted it at `iso`, in its own message. */
function scoreStatements(...[user, game, puzzle, seconds, iso]: ScoreArgs): D1PreparedStatement[] {
  nextMessageId++;
  return [
    env.DB.prepare(
      `INSERT INTO players (telegram_user_id, first_name, first_seen_at, updated_at) VALUES (?1, ?2, ?3, ?3)
       ON CONFLICT DO NOTHING`,
    ).bind(user.id, user.first_name, at(iso)),
    env.DB.prepare(
      `INSERT INTO scores (telegram_user_id, game, puzzle_number, time_seconds, no_hints, no_redraws, posted_at, chat_id, message_id, message_text)
       VALUES (?, ?, ?, ?, 1, 1, ?, ?, ?, '')`,
    ).bind(user.id, game, puzzle, seconds, at(iso), OUR_GROUP, nextMessageId),
  ];
}

/** Stores a score as if `user` had posted it at `iso`. Returns the message ID. */
async function insertScore(...score: ScoreArgs) {
  await env.DB.batch(scoreStatements(...score));
  return nextMessageId;
}

/** Day 0 is Sat 10.10., the first full week. Puzzles come out at Pacific midnight. */
function minutesAfterRelease(day: number, minutes: number): string {
  const date = new Date(Date.UTC(2026, 9, 10 + day));
  // Pacific midnight is 07:00 UTC until US daylight saving time ends on Sun 1.11., then 08:00.
  const releaseHour = date < new Date(Date.UTC(2026, 10, 2)) ? 7 : 8;
  return new Date(date.getTime() + releaseHour * 3_600_000 + minutes * 60_000).toISOString();
}

const ZIP = (day: number) => 565 + day;
const QUEENS = (day: number) => 887 + day;
const DAYS = 70; // Sat 10.10. to Fri 18.12.

/**
 * Ten full weeks of Zip and Queens:
 * - Aino: Zip 0:20 every day, the group record. Queens 1:00, except 2:30 on day 50.
 * - Mikko: Zip 0:25. Queens 1:10 for six weeks, then 0:50. His Friday 18.12.
 *   comes in after the crowning, so it doesn't count.
 * - Liisa: Zip 0:40 (3:20 on day 30), Queens 1:30. She also posted on Friday 9.10.,
 *   before the first full week, and posts day 9's Zip late, after day 10's is out.
 *
 * So Aino is crowned in weeks 1–6 and 10, Mikko in weeks 7–9. Liisa is the
 * turtle every week except week 8, when Aino's 2:30 Queens is 3.0× Mikko's.
 */
async function seedSeason() {
  // All in one batch: one round trip per score is slow enough to time out on CI.
  const statements: D1PreparedStatement[] = [];
  const add = (...score: ScoreArgs) => statements.push(...scoreStatements(...score));
  add(LIISA, "zip", ZIP(-1), 40, "2026-10-09T12:00:00Z");
  for (let day = 0; day < DAYS; day++) {
    const week = Math.floor(day / 7);
    add(AINO, "zip", ZIP(day), 20, minutesAfterRelease(day, 5));
    add(AINO, "queens", QUEENS(day), day === 50 ? 150 : 60, minutesAfterRelease(day, 5));
    const mikkoPosts = day === DAYS - 1 ? "2026-12-18T14:30:00Z" : minutesAfterRelease(day, 90);
    add(MIKKO, "zip", ZIP(day), 25, mikkoPosts);
    add(MIKKO, "queens", QUEENS(day), week < 6 ? 70 : 50, mikkoPosts);
    if (day !== 9) {
      add(LIISA, "zip", ZIP(day), day === 30 ? 200 : 40, minutesAfterRelease(day, 300));
    }
    add(LIISA, "queens", QUEENS(day), 90, minutesAfterRelease(day, 300));
  }
  // Day 9's Zip, posted after day 10's came out: too late to count.
  add(LIISA, "zip", ZIP(9), 45, minutesAfterRelease(10, 700));
  await env.DB.batch(statements);
}

describe("year review page", () => {
  it("serves the page without any data in it", async () => {
    const response = await get("/app/vuosi");

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    const html = await response.text();
    expect(html).toContain("telegram-web-app.js");
    expect(html).toContain("/api/year");
  });

  it.each(["/app/vuosi", "/api/year"])("returns 405 for POST to %s", async (path) => {
    const response = await send({}, { path });
    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("GET");
  });
});

describe("year review API", () => {
  it("rejects requests Telegram didn't sign", async () => {
    const response = await get("/api/year");
    expect(response.status).toBe(401);
  });

  it("is only for people who have posted a score", async () => {
    await insertScore(AINO, "zip", ZIP(0), 20, minutesAfterRelease(0, 5));

    const response = await yearAs(PEKKA);

    expect(response.status).toBe(403);
    expect(logged("log")).toContainEqual({ event: "mini_app_year", from_id: PEKKA.id, player: false });
  });

  it("is locked until the crowning on Friday 18.12. at 16:00", async () => {
    await seedSeason();
    vi.setSystemTime(at(OPENS) * 1000 - 1000);

    const review = await reviewAs(AINO);

    expect(review).toEqual({
      locked: true,
      cards: [
        {
          emoji: "🔒",
          title: "Your 2026",
          headline: "Not yet.",
          lines: ["The year isn't over. Neither are your chances.", "Back on Friday 18.12. at 16:00."],
        },
      ],
    });
  });

  it("opens for everyone at 16:00", async () => {
    await seedSeason();
    vi.setSystemTime(OPENS);

    const response = await yearAs(AINO);

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect((await response.json<Review>()).locked).toBe(false);
  });

  it("opens early for the preview list, with what was posted so far", async () => {
    await seedSeason();
    vi.setSystemTime(BEFORE);

    const preview = await reviewAs(AINO, { YEAR_REVIEW_PREVIEW_IDS: ` 42, ${AINO.id} ` });
    const others = await reviewAs(MIKKO, { YEAR_REVIEW_PREVIEW_IDS: ` 42, ${AINO.id} ` });

    expect(preview.locked).toBe(false);
    expect(others.locked).toBe(true);
  });

  it("tells Aino about her year", async () => {
    await seedSeason();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO shames (telegram_user_id, puzzle_day, missed_games, shamed_at) VALUES (?, ?, 'zip', ?)").bind(
        AINO.id,
        "2026-11-03",
        at("2026-11-04T08:00:00Z"),
      ),
      env.DB.prepare("INSERT INTO shames (telegram_user_id, puzzle_day, missed_games, shamed_at) VALUES (?, ?, 'zip', ?)").bind(
        AINO.id,
        "2026-11-10",
        at("2026-11-11T08:00:00Z"),
      ),
      // After the cutoff: doesn't count.
      env.DB.prepare("INSERT INTO shames (telegram_user_id, puzzle_day, missed_games, shamed_at) VALUES (?, ?, 'zip', ?)").bind(
        AINO.id,
        "2026-12-18",
        at("2026-12-19T08:00:00Z"),
      ),
    ]);
    const edited = await insertScore(AINO, "wend", 100, 30, "2026-11-20T09:00:00Z");
    await env.DB.prepare("INSERT INTO snitched_edits (chat_id, message_id, snitched_at) VALUES (?, ?, ?)")
      .bind(OUR_GROUP, edited, at("2026-11-20T09:01:00Z"))
      .run();

    const review = await reviewAs(AINO);

    expect(review.locked).toBe(false);
    expect(review.turtleOfTheYear).toBeUndefined();
    expect(review.cards.map(({ title }) => title)).toEqual([
      "Your 2026 in Tangokuningatar",
      "Time spent",
      "Personal bests",
      "Your game",
      "Crowns and turtles",
      "Darkest hour",
      "Nemesis",
      "When you post",
      "Your record",
      "Your type",
      "Ennustus 2027",
    ]);
    expect(card(review, "Your 2026 in Tangokuningatar")).toEqual({
      emoji: "🎬",
      title: "Your 2026 in Tangokuningatar",
      headline: "141 results",
      lines: ["Season 1: 9.10.–18.12. Anything after this is off the record.", "We counted every one. Even the ones you edited."],
    });
    // Aino 1:35:20, Mikko 1:40:15, Liisa 2:34:20: the median is Mikko's.
    expect(card(review, "Time spent")).toMatchObject({
      headline: "1 h 35 min",
      lines: [timeComparison(AINO.id, 5720), "4 min less than the group's median. Use the spare time wisely."],
    });
    expect(card(review, "Personal bests")).toMatchObject({
      rows: [
        { label: "Zip", value: "🏆 0:20", note: "#565 · 10.10." },
        { label: "Queens", value: "1:00", note: "#887 · 10.10." },
        { label: "Wend", value: "🏆 0:30", note: "#100 · 20.11." },
      ],
      lines: ["🏆 2 of them are still group records. Everyone has tried. Nobody has managed."],
    });
    expect(card(review, "Your game")).toMatchObject({
      headline: "Zip",
      lines: [
        "On Zip you beat 100% of the group, on average.",
        "Fastest of the day on 70 of 70 Zip puzzles.",
        "Not your game: Queens. Last on 1 of them. Queens knows.",
      ],
    });
    expect(card(review, "Crowns and turtles")).toMatchObject({
      headline: "7 crowns, 1 turtle",
      lines: [
        "👑 Tangokuningatar 7 weeks out of 10. Heavy is the head. Nobody wore it more.",
        "🐢 Turtle once. Slow and steady. Mostly slow.",
      ],
    });
    expect(card(review, "Darkest hour")).toMatchObject({
      headline: "Queens #937 in 2:30",
      lines: ["3.0× the fastest 0:50 (Mikko), on 29.11.", "We don't talk about it."],
    });
    expect(card(review, "Nemesis")).toMatchObject({
      headline: "Mikko",
      lines: [
        "111–27 to you, over 138 puzzles you both played.",
        "Queens is where it's closest. Watch your back.",
        "Favourite victim: Liisa, beaten on 138 of 139.",
      ],
    });
    expect(card(review, "When you post")).toMatchObject({
      headline: "10:05",
      lines: ["Your results usually arrive 5 min after the puzzles come out.", 'Your calendar says "meeting". We know better.'],
    });
    expect(card(review, "Your record")).toMatchObject({
      headline: "2 shames, 1 edit",
      lines: [
        "🔔 Shamed 2 times for missing games. Think about what you've done.",
        "🤡 Edited 1 score message. We saw that. We still see it.",
      ],
    });
    expect(card(review, "Your type")).toMatchObject({
      headline: "The Speedrunner",
      lines: ["Fastest in the group more often than is polite."],
    });
    const ennustus = card(review, "Ennustus 2027")!;
    expect(ennustus.rows!.map(({ label }) => label)).toEqual(["Lucky game", "Beware of", "Rival of the year"]);
    expect(["Mikko", "Liisa"]).toContain(ennustus.rows![2]!.value);
    expect(ennustus.lines).toHaveLength(1);
    expect(logged("log")).toContainEqual({ event: "mini_app_year", from_id: AINO.id, player: true });
  });

  it("gives the same ennustus every time", async () => {
    await seedSeason();

    const first = card(await reviewAs(AINO), "Ennustus 2027");
    const second = card(await reviewAs(AINO), "Ennustus 2027");

    expect(second).toEqual(first);
  });

  it("knows who the turtle of the year is, and doesn't say", async () => {
    await seedSeason();

    const review = await reviewAs(LIISA);

    expect(review.turtleOfTheYear).toBe(true);
    expect(card(review, "Crowns and turtles")).toMatchObject({
      headline: "0 crowns, 9 turtles",
      lines: ["👑 The crown has heard of you.", "🐢 Turtle 9 weeks. At this point it's a lifestyle. Nobody did it more."],
    });
    expect(card(review, "Darkest hour")).toMatchObject({ headline: "Zip #595 in 3:20" });
    expect(card(review, "Your type")).toMatchObject({ headline: "The Turtle Whisperer" });
    expect(card(review, "Personal bests")!.lines).toEqual(["None of them are group records. Yet."]);
    expect(card(review, "Nemesis")).toMatchObject({
      headline: "Aino",
      lines: ["138–1 to them, over 139 puzzles you both played.", "Zip is where they get you."],
    });
  });

  it("keeps it short for people who barely played", async () => {
    await seedSeason();
    for (let day = 0; day < 3; day++) {
      await insertScore(PEKKA, "zip", ZIP(day), 30, minutesAfterRelease(day, 30));
    }

    const review = await reviewAs(PEKKA);

    expect(review.cards.map(({ title }) => title)).toEqual(["Your 2026 in Tangokuningatar", "That's it", "Ennustus 2027"]);
    expect(card(review, "That's it")!.lines).toEqual(["You played 3 times. This recap is short. Like your commitment."]);
  });
});

describe("week API", () => {
  it("says whether the year in review is open for the viewer, and when it opens", async () => {
    await insertScore(AINO, "zip", ZIP(0), 20, minutesAfterRelease(0, 5));
    const open = async (envOverrides: Partial<Env> = {}) => {
      const now = Math.floor(Date.now() / 1000);
      const initData = await signInitData({ auth_date: String(now - 60), user: JSON.stringify(AINO) });
      return (await get("/api/week", { Authorization: `tma ${initData}` }, envOverrides).then((r) => r.json<{ yearReview: object }>()))
        .yearReview;
    };

    vi.setSystemTime(BEFORE);
    expect(await open()).toEqual({ open: false, opens: "Friday 18.12. at 16:00" });
    expect(await open({ YEAR_REVIEW_PREVIEW_IDS: String(AINO.id) })).toEqual({ open: true, opens: "Friday 18.12. at 16:00" });
    vi.setSystemTime(OPENS);
    expect(await open()).toEqual({ open: true, opens: "Friday 18.12. at 16:00" });
  });
});

describe("/vuosi", () => {
  const reply = () => (telegramCalls().find(({ method }) => method === "sendMessage")!.params as { text: string }).text;
  let updateId = 0;
  const command = (iso: string) => ({
    update_id: 705000000 + ++updateId,
    message: { message_id: 905000 + updateId, from: AINO, chat: groupScore.message.chat, date: at(iso), text: "/vuosi" },
  });

  it("says when it opens", async () => {
    await send(command(BEFORE));
    expect(reply()).toBe(
      "🔒 Your 2026 in Tangokuningatar opens on Friday 18.12. at 16:00, right after the crowning.\nThe year isn't over. Neither are your chances.",
    );
  });

  it("links to it once it's open", async () => {
    await send(command(AFTER));
    expect(reply()).toBe("🎬 Your 2026 in Tangokuningatar is ready. Only you can see yours:\nhttps://t.me/tangokuningatar_bot?startapp=vuosi");
  });
});

describe("crowning", () => {
  const posted = () =>
    telegramCalls()
      .filter(({ method }) => method === "sendMessage")
      .map(({ params }) => (params as { text: string }).text);

  it("announces the year in review after crowning the week on 18.12.", async () => {
    await insertScore(AINO, "zip", ZIP(69), 20, minutesAfterRelease(69, 5));

    await runScheduled(OPENS, "0 14 * * fri");

    const [text] = posted();
    expect(text).toMatch(/^👑 Tangokuningatar of the week: Aino!/);
    expect(text).toMatch(
      /\n\n🎬 And that's a wrap\. Your 2026 in Tangokuningatar is ready, and only you can see yours:\nhttps:\/\/t\.me\/tangokuningatar_bot\?startapp=vuosi$/,
    );
  });

  it("doesn't mention it on other Fridays", async () => {
    await insertScore(AINO, "zip", ZIP(62), 20, minutesAfterRelease(62, 5));

    await runScheduled("2026-12-11T14:00:00Z", "0 14 * * fri");

    expect(posted()).toHaveLength(1);
    expect(posted()[0]).not.toContain("🎬");
  });
});

describe("timeComparison", () => {
  const units = (seconds: number) =>
    new Set(Array.from({ length: 50 }, (_, i) => timeComparison(1234567000 + i, seconds).replace(/^That's \S+ /, "")));

  it("says how long each one is", () => {
    expect(timeComparison(AINO.id, 5720)).toMatch(
      /^That's (6 coffee breaks \(15 min each\)\. Taken at your desk, presumably|3 lunch breaks \(30 min each\)\. Nobody noticed\. Probably)\.$/,
    );
  });

  it("gives different people different ones", () => {
    expect(units(10 * 3600).size).toBeGreaterThan(3);
  });

  it("only picks ones that make 2–12", () => {
    for (let i = 0; i < 50; i++) {
      const count = Number(/^That's (?:Titanic |the extended Lord of the Rings trilogy )?(\d+)/.exec(timeComparison(1234567000 + i, 10 * 3600))![1]);
      expect(count).toBeGreaterThanOrEqual(2);
      expect(count).toBeLessThanOrEqual(12);
    }
  });

  it("has something for almost no time at all", () => {
    expect(timeComparison(AINO.id, 20 * 60)).toBe("Not even two coffee breaks (15 min each). Impressive, or suspicious.");
  });

  it("uses the longest one when even that makes more than 12", () => {
    expect(timeComparison(AINO.id, 200 * 3600)).toBe(
      "That's 17 night trains from Helsinki to Rovaniemi (12 h each). Santa says hi.",
    );
  });
});

describe("parsePreviewIds", () => {
  it.each([
    [undefined, []],
    ["", []],
    ["123", [123]],
    [" 123 , 456,,abc, 0 ", [123, 456]],
  ])("reads %j", (value, ids) => {
    expect([...parsePreviewIds(value)]).toEqual(ids);
  });
});
