import { describe, expect, it } from "vitest";
import type { MoodResult } from "../src/db";
import { formatMood, MOODS } from "../src/mood";
import groupChatMessage from "./fixtures/group-chat-message.json";
import groupScore from "./fixtures/group-score-message.json";
import { send, telegramCalls } from "./helpers";

const AINO = groupScore.message.from;
const MIKKO = groupChatMessage.message.from;
const LIISA = { id: 1234567893, is_bot: false, first_name: "Liisa" };
const PEKKA = { id: 1234567894, is_bot: false, first_name: "Pekka" };

let nextId = 0;

function message(from: object, iso: string, text: string) {
  nextId++;
  return {
    update_id: 705000000 + nextId,
    message: { message_id: 905000 + nextId, from, chat: groupScore.message.chat, date: Date.parse(iso) / 1000, text },
  };
}

const zip = (number: number, time: string) => `Zip #${number} | ${time} 🏁\nlnkd.in/zip.`;
const tango = (number: number, time: string) => `Tango #${number} | ${time}\nlnkd.in/tango.`;

const moodLines = (name: string) => MOODS.find((mood) => mood.name === name)!.lines;

const lastReply = () =>
  (telegramCalls()
    .filter(({ method }) => method === "sendMessage")
    .at(-1)?.params as { text: string } | undefined)?.text;

/** Three days of history before Monday 2026-10-19, whose puzzles came out at 07:00 UTC. */
async function postHistory() {
  for (const [i, day] of ["2026-10-15", "2026-10-16", "2026-10-17"].entries()) {
    await send(message(AINO, `${day}T09:00:00Z`, zip(568 + i, "0:30")));
    await send(message(LIISA, `${day}T09:00:00Z`, zip(568 + i, "0:20")));
    await send(message(MIKKO, `${day}T09:00:00Z`, tango(596 + i, "1:00")));
  }
}

describe("/mood", () => {
  it("compares today's results with each player's own average", async () => {
    await postHistory();
    // Today: Aino 0.8×, Liisa 1.1×, Mikko 1.5× their usual. Pekka has no history.
    await send(message(AINO, "2026-10-19T08:00:00Z", zip(572, "0:24")));
    await send(message(LIISA, "2026-10-19T08:00:00Z", zip(572, "0:22")));
    await send(message(MIKKO, "2026-10-19T08:00:00Z", tango(600, "1:30")));
    await send(message(PEKKA, "2026-10-19T08:00:00Z", zip(572, "0:05")));

    await send(message(AINO, "2026-10-19T12:00:00Z", "/mood"));

    const [title, summary, line, ...rest] = lastReply()!.split("\n");
    expect([title, summary]).toEqual([
      "😒 Today's mood: disappointed",
      "The group is 13% slower than usual today (3 results, compared with each player's own average from the last 4 weeks).",
    ]);
    expect(moodLines("disappointed")).toContain(line);
    expect(rest).toEqual(["", "Best: Aino on Zip, 20% faster than usual.", "Worst: Mikko on Tango, 50% slower than usual."]);
  });

  it("leaves out players with too little history, and history older than 4 weeks", async () => {
    // Two results last week, and plenty from two months ago.
    for (const day of ["2026-08-10", "2026-08-11", "2026-08-12", "2026-10-15", "2026-10-16"]) {
      // Zip #572 is Monday 2026-10-19's puzzle, and the numbers go up by one a day.
      const number = 572 + (Date.parse(day) - Date.parse("2026-10-19")) / 86_400_000;
      await send(message(AINO, `${day}T09:00:00Z`, zip(number, "0:30")));
    }
    await send(message(AINO, "2026-10-19T08:00:00Z", zip(572, "0:15")));

    await send(message(AINO, "2026-10-19T12:00:00Z", "/mood"));

    expect(lastReply()).toMatch(/^😶 No mood yet\./);
  });

  it("doesn't count yesterday's puzzle posted late", async () => {
    await postHistory();
    // Sunday's puzzle, posted on time by Liisa and late by Aino.
    await send(message(LIISA, "2026-10-18T09:00:00Z", zip(571, "0:20")));
    await send(message(AINO, "2026-10-19T08:00:00Z", zip(571, "0:15")));
    await send(message(AINO, "2026-10-19T08:05:00Z", zip(572, "0:30")));

    await send(message(AINO, "2026-10-19T12:00:00Z", "/mood"));

    expect(lastReply()).toMatch(/^😐 Today's mood: meh\nThe group is right on the usual pace today \(1 result,/);
  });
});

describe("formatMood", () => {
  const result = (name: string, timeSeconds: number, usualSeconds: number, game: MoodResult["game"] = "zip"): MoodResult => ({
    telegramUserId: name.length,
    firstName: name,
    lastName: null,
    game,
    timeSeconds,
    usualSeconds,
  });

  const DAY = "2026-10-19";

  it.each([
    [80, "🤩", "ecstatic", "20% faster"],
    [90, "😊", "happy", "10% faster"],
    [104, "😐", "meh", "4% slower"],
    [119, "😒", "disappointed", "19% slower"],
    [150, "😭", "devastated", "50% slower"],
  ])("at %i% of usual is %s %s", (percent, emoji, name, pace) => {
    const [title, summary, line, ...rest] = formatMood([result("Aino", percent, 100)], DAY).split("\n");
    expect(title).toBe(`${emoji} Today's mood: ${name}`);
    expect(summary).toBe(`The group is ${pace} than usual today (1 result, compared with each player's own average from the last 4 weeks).`);
    expect(moodLines(name)).toContain(line);
    expect(rest).toEqual([]);
  });

  it("says the same line all day, and different lines on different days", () => {
    const line = (day: string) => formatMood([result("Aino", 150, 100)], day).split("\n")[2];
    expect(line(DAY)).toBe(line(DAY));
    const days = Array.from({ length: 14 }, (_, i) => `2026-10-${String(i + 1).padStart(2, "0")}`);
    expect(new Set(days.map(line)).size).toBeGreaterThan(5);
  });

  it("has plenty to say in every mood, and never repeats itself", () => {
    for (const { lines } of MOODS) {
      expect(lines.length).toBeGreaterThanOrEqual(10);
    }
    const all = MOODS.flatMap(({ lines }) => lines);
    expect(new Set(all).size).toBe(all.length);
  });

  it("names the best and the worst once there are several results", () => {
    expect(formatMood([result("Aino", 50, 100), result("Liisa", 100, 100, "tango"), result("Mikko", 300, 100, "queens")], DAY)).toContain(
      "\n\nBest: Aino on Zip, 50% faster than usual.\nWorst: Mikko on Queens, 200% slower than usual.",
    );
  });

  it("explains itself when there's nothing to compare", () => {
    expect(formatMood([], DAY)).toBe(
      "😶 No mood yet. I compare today's results with each player's own average, so I need someone who has played the same game at least 3 times in the last 4 weeks.",
    );
  });
});
