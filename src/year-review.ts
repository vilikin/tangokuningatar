// The year in review: each player's own 2026, as cards in the Mini App. It opens
// right after the weekly crowning on Friday 18.12. at 16:00 Finnish time, and
// only counts what was posted before then, so it never changes after it opens.
// Everything the cards say is written here; the page only shows it.
import { crowned } from "./april-fools";
import { listPlayers, playerTotals, rapSheet, type SeasonScore, seasonScores, slowestRelativeScore } from "./db";
import { hash } from "./ennustus";
import { displayNames, formatDuration } from "./format";
import { GAME_ORDER, GAMES, type GameId } from "./parser";
import { puzzleDate, puzzleDayStart, puzzleWeek } from "./puzzle-day";

export const SEASON = {
  year: 2026,
  /** Fri 18.12. at 16:00 Finnish time: the weekly crowning, when the review opens. */
  closesAt: Date.UTC(2026, 11, 18, 14) / 1000,
  /** Sat 10.10.: the first full puzzle week. The bot started on Friday 9.10. */
  firstWeekStart: puzzleWeek(Date.UTC(2026, 9, 10, 12) / 1000).start,
};

export const YEAR_REVIEW_LINK = "https://t.me/tangokuningatar_bot?startapp=vuosi";
/** When SEASON.closesAt is, in words. */
export const YEAR_REVIEW_OPENS = "Friday 18.12. at 16:00";

// Fewer results than this get the short version.
const MIN_RESULTS = 15;
// A game needs this many puzzles played against someone else to be "your game".
const MIN_GAME_PUZZLES = 5;
// A nemesis needs this many puzzles in common.
const MIN_SHARED_PUZZLES = 10;
// Players with at least this share of the most results anyone has are compared for time spent.
const REGULAR_SHARE = 0.5;

// Time spent, put in terms of something familiar, with its length spelled out.
// Each player gets one that fits their total, picked by their ID, so people get different ones.
const TIME_UNITS: { seconds: number; text: (count: number) => string; quip: string }[] = [
  { seconds: 15 * 60, text: (n) => `${n} coffee breaks`, quip: "Taken at your desk, presumably." },
  { seconds: 30 * 60, text: (n) => `${n} lunch breaks`, quip: "Nobody noticed. Probably." },
  { seconds: 2 * 3600, text: (n) => `${n} ferry trips from Helsinki to Tallinn`, quip: "Minus the duty-free." },
  { seconds: 2.5 * 3600, text: (n) => `${n} hockey games, breaks included`, quip: "Leijonat would be proud." },
  { seconds: 3 * 3600 + 14 * 60, text: (n) => `Titanic ${n} times over`, quip: "The ship took less time to sink." },
  { seconds: 4 * 3600, text: (n) => `${n} Eurovision finals`, quip: "Douze points." },
  { seconds: 7.5 * 3600, text: (n) => `${n} workdays`, quip: "Your manager doesn't need to know." },
  { seconds: 9 * 3600, text: (n) => `${n} flights from Helsinki to New York`, quip: "In economy." },
  { seconds: 11.5 * 3600, text: (n) => `the extended Lord of the Rings trilogy ${n} times`, quip: "One does not simply stop puzzling." },
  { seconds: 12 * 3600, text: (n) => `${n} night trains from Helsinki to Rovaniemi`, quip: "Santa says hi." },
];
// A unit fits when it makes 2–12 of them.
const MIN_UNITS = 1.5;
const MAX_UNITS = 12.5;

const crowningHour = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Helsinki", hourCycle: "h23", hour: "numeric" });

export interface Card {
  emoji: string;
  title: string;
  headline: string;
  lines: string[];
  rows?: { label: string; value: string; note?: string }[];
}

export interface YearReview {
  locked: boolean;
  cards: Card[];
  /** Whoever was the turtle the most weeks. The page knows what to do. */
  turtleOfTheYear?: boolean;
}

/** Open for everyone once the crowning is over, and before that for the preview list. */
export function isYearReviewOpen(nowSeconds: number, viewerId: number, previewIds: Set<number>): boolean {
  return nowSeconds >= SEASON.closesAt || previewIds.has(viewerId);
}

/** YEAR_REVIEW_PREVIEW_IDS: comma-separated Telegram user IDs. */
export function parsePreviewIds(value: string | undefined): Set<number> {
  return new Set(
    (value ?? "")
      .split(",")
      .map((id) => Number(id.trim()))
      .filter((id) => Number.isInteger(id) && id !== 0),
  );
}

export async function yearReview(db: D1Database, viewerId: number, nowSeconds: number, previewIds: Set<number>): Promise<YearReview> {
  if (!isYearReviewOpen(nowSeconds, viewerId, previewIds)) {
    return { locked: true, cards: [LOCKED] };
  }
  const [scores, weeks, rap, players] = await Promise.all([
    seasonScores(db, SEASON.closesAt),
    seasonWeeks(db),
    rapSheet(db, viewerId, SEASON.closesAt),
    listPlayers(db),
  ]);
  const names = displayNames(
    players.map((player) => ({ telegramUserId: player.telegram_user_id, firstName: player.first_name, lastName: player.last_name })),
  );
  return buildYearReview({ viewerId, scores, weeks, rap, names });
}

/** The reply to /vuosi. Nobody's year is shown in the group: the link opens each person's own. */
export function formatYearReviewLink(nowSeconds: number): string {
  return nowSeconds >= SEASON.closesAt
    ? `🎬 Your ${SEASON.year} in Tangokuningatar is ready. Only you can see yours:\n${YEAR_REVIEW_LINK}`
    : `🔒 Your ${SEASON.year} in Tangokuningatar opens on ${YEAR_REVIEW_OPENS}, right after the crowning.\nThe year isn't over. Neither are your chances.`;
}

/** Added to the crowning post the week the year in review opens. */
export function yearReviewAnnouncement(nowSeconds: number): string | null {
  return puzzleWeek(nowSeconds).start === puzzleWeek(SEASON.closesAt - 1).start && nowSeconds >= SEASON.closesAt
    ? `🎬 And that's a wrap. Your ${SEASON.year} in Tangokuningatar is ready, and only you can see yours:\n${YEAR_REVIEW_LINK}`
    : null;
}

const LOCKED: Card = {
  emoji: "🔒",
  title: `Your ${SEASON.year}`,
  headline: "Not yet.",
  lines: ["The year isn't over. Neither are your chances.", `Back on ${YEAR_REVIEW_OPENS}.`],
};

export interface WeekResult {
  /** Who was crowned that Friday: more than one on an exact tie. */
  queens: number[];
  turtle: number | null;
}

/** Every full week of the season, crowned as it was on its Friday at 16:00. */
async function seasonWeeks(db: D1Database): Promise<WeekResult[]> {
  const weeks = [];
  // A second before a week's Saturday puzzles came out, the week before was still on.
  for (let week = puzzleWeek(SEASON.closesAt - 1); week.start >= SEASON.firstWeekStart; week = puzzleWeek(week.start - 1)) {
    weeks.push(week);
  }
  return Promise.all(
    weeks.map(async (week) => {
      const until = crowningTime(week.friday);
      const [totals, turtle] = await Promise.all([
        playerTotals(db, week.start, null, until),
        slowestRelativeScore(db, week.start, until),
      ]);
      return {
        queens: crowned(totals, turtle, until).map((queen) => queen.telegramUserId),
        turtle: turtle?.telegramUserId ?? null,
      };
    }),
  );
}

/** That Friday at 16:00 Finnish time, which is 13:00 or 14:00 UTC (see crowning.ts). */
function crowningTime(friday: Date): number {
  const at = (hour: number) => Date.UTC(friday.getUTCFullYear(), friday.getUTCMonth(), friday.getUTCDate(), hour) / 1000;
  return Number(crowningHour.format(new Date(at(13) * 1000))) === 16 ? at(13) : at(14);
}

export interface YearReviewInput {
  viewerId: number;
  /** The whole group's season (see seasonScores). */
  scores: SeasonScore[];
  weeks: WeekResult[];
  rap: { shames: number; edits: number };
  names: Map<number, string>;
}

export function buildYearReview({ viewerId, scores, weeks, rap, names }: YearReviewInput): YearReview {
  const mine = scores.filter((score) => score.telegramUserId === viewerId);
  const name = (id: number) => names.get(id) ?? "Someone";
  const rivals = [...new Set(scores.map((score) => score.telegramUserId))].filter((id) => id !== viewerId);
  const ennustus = ennustusCard(viewerId, rivals.map(name));
  const opener = openerCard(mine, scores, rap.edits);

  if (mine.length < MIN_RESULTS) {
    return { locked: false, cards: [opener, shortCard(mine.length), ennustus] };
  }

  const puzzles = comparePuzzles(mine, scores);
  const crowns = weeks.filter((week) => week.queens.includes(viewerId)).length;
  const turtles = weeks.filter((week) => week.turtle === viewerId).length;
  const mostCrowns = Math.max(...countBy(weeks.flatMap((week) => week.queens)).values());
  const mostTurtles = Math.max(0, ...countBy(weeks.flatMap((week) => (week.turtle === null ? [] : [week.turtle]))).values());
  const turtleOfTheYear = turtles > 0 && turtles === mostTurtles;
  const delay = median(unique(mine.map((score) => score.postedAt)).map((postedAt) => postedAt - puzzleDayStart(postedAt)));

  const cards = [
    opener,
    timeCard(viewerId, mine, scores),
    bestsCard(mine, scores),
    gameCard(puzzles),
    crownsCard(crowns, turtles, weeks.length, crowns > 0 && crowns === mostCrowns, turtleOfTheYear),
    darkestHourCard(puzzles, name),
    nemesisCard(puzzles, name),
    postingCard(delay),
    rapSheetCard(rap),
    typeCard(puzzles, delay, rap.shames, turtles >= 2 && turtleOfTheYear),
    ennustus,
  ].filter((card): card is Card => card !== null);
  return { locked: false, cards, ...(turtleOfTheYear ? { turtleOfTheYear } : {}) };
}

function openerCard(mine: SeasonScore[], scores: SeasonScore[], edits: number): Card {
  const first = scores[0] ? formatDate(puzzleDate(scores[0].postedAt)) : "";
  const last = formatDate(puzzleDate(SEASON.closesAt));
  return {
    emoji: "🎬",
    title: `Your ${SEASON.year} in Tangokuningatar`,
    headline: plural(mine.length, "result"),
    lines: [
      // The date's own dot ends the sentence.
      `Season 1: ${first}–${last} Anything after this is off the record.`,
      mine.length === 0 ? "We looked everywhere." : `We counted every one.${edits > 0 ? " Even the ones you edited." : ""}`,
    ],
  };
}

function shortCard(results: number): Card {
  return {
    emoji: "🤏",
    title: "That's it",
    headline: "That's it.",
    lines:
      results === 0
        ? ["Not a single result before the cutoff. There's nothing to review. Suspicious."]
        : [`You played ${plural(results, "time")}. This recap is short. Like your commitment.`],
  };
}

function timeCard(viewerId: number, mine: SeasonScore[], scores: SeasonScore[]): Card {
  const total = sum(mine.map((score) => score.timeSeconds));
  const counts = countBy(scores.map((score) => score.telegramUserId));
  const most = Math.max(...counts.values());
  const regulars = [...counts].filter(([, count]) => count >= most * REGULAR_SHARE).map(([id]) => id);
  const groupMedian = median(
    regulars.map((id) => sum(scores.filter((score) => score.telegramUserId === id).map((score) => score.timeSeconds))),
  );
  const difference = total - groupMedian;
  return {
    emoji: "⏱️",
    title: "Time spent",
    headline: formatLong(total),
    lines: [
      timeComparison(viewerId, total),
      Math.abs(difference) < 60
        ? "Right on the group's median. Perfectly average. Congratulations?"
        : difference < 0
          ? `${formatLong(-difference)} less than the group's median. Use the spare time wisely.`
          : `${formatLong(difference)} more than the group's median. Worth it? Don't answer that.`,
    ],
  };
}

/** "That's 4 ferry trips from Helsinki to Tallinn (2 h each). Minus the duty-free." */
export function timeComparison(viewerId: number, totalSeconds: number): string {
  const [shortest] = TIME_UNITS;
  if (totalSeconds < shortest!.seconds * MIN_UNITS) {
    return `Not even two coffee breaks (${formatLong(shortest!.seconds)} each). Impressive, or suspicious.`;
  }
  const fitting = TIME_UNITS.filter(({ seconds }) => totalSeconds / seconds >= MIN_UNITS && totalSeconds / seconds < MAX_UNITS);
  // More than a dozen of even the longest: so be it.
  const unit = fitting.length > 0 ? fitting[hash(`${viewerId}:time`) % fitting.length]! : TIME_UNITS.at(-1)!;
  return `That's ${unit.text(Math.round(totalSeconds / unit.seconds))} (${formatLong(unit.seconds)} each). ${unit.quip}`;
}

function bestsCard(mine: SeasonScore[], scores: SeasonScore[]): Card {
  const bests = GAME_ORDER.flatMap((game) => {
    const best = fastest(mine.filter((score) => score.game === game));
    return best ? [best] : [];
  });
  const records = bests.filter((best) => scores.every((score) => score.game !== best.game || score.timeSeconds >= best.timeSeconds));
  return {
    emoji: "🏅",
    title: "Personal bests",
    headline: "Frame these.",
    rows: bests.map((best) => ({
      label: GAMES[best.game],
      value: `${records.includes(best) ? "🏆 " : ""}${formatDuration(best.timeSeconds)}`,
      note: `#${best.puzzleNumber} · ${formatDate(puzzleDate(best.postedAt))}`,
    })),
    lines: [
      records.length === 0
        ? "None of them are group records. Yet."
        : records.length === 1
          ? `🏆 Still the group record on ${GAMES[records[0]!.game]}. Everyone has tried. Nobody has managed.`
          : `🏆 ${records.length} of them are still group records. Everyone has tried. Nobody has managed.`,
    ],
  };
}

interface Puzzle {
  game: GameId;
  puzzleNumber: number;
  postedAt: number;
  timeSeconds: number;
  /** Everyone else who played it. */
  others: SeasonScore[];
  fastest: SeasonScore;
}

/** The viewer's puzzles that someone else played too, oldest first. */
function comparePuzzles(mine: SeasonScore[], scores: SeasonScore[]): Puzzle[] {
  const byPuzzle = new Map<string, SeasonScore[]>();
  for (const score of scores) {
    const key = `${score.game}#${score.puzzleNumber}`;
    byPuzzle.set(key, [...(byPuzzle.get(key) ?? []), score]);
  }
  return mine.flatMap((score) => {
    const all = byPuzzle.get(`${score.game}#${score.puzzleNumber}`)!;
    const others = all.filter((other) => other !== score);
    return others.length > 0 ? [{ ...score, others, fastest: fastest(all)! }] : [];
  });
}

/** Share of the others on that puzzle who were slower: 1 for fastest, 0 for slowest. */
function beatenShare(puzzle: Puzzle): number {
  return puzzle.others.filter((other) => other.timeSeconds > puzzle.timeSeconds).length / puzzle.others.length;
}

function gameCard(puzzles: Puzzle[]): Card | null {
  const games = GAME_ORDER.flatMap((game) => {
    const played = puzzles.filter((puzzle) => puzzle.game === game);
    if (played.length < MIN_GAME_PUZZLES) {
      return [];
    }
    return [
      {
        game,
        played: played.length,
        beaten: average(played.map(beatenShare)),
        wins: played.filter((puzzle) => puzzle.others.every((other) => other.timeSeconds >= puzzle.timeSeconds)).length,
        lasts: played.filter((puzzle) => puzzle.others.every((other) => other.timeSeconds < puzzle.timeSeconds)).length,
      },
    ];
  });
  if (games.length < 2) {
    return null;
  }
  const sorted = [...games].sort((a, b) => b.beaten - a.beaten);
  const best = sorted[0]!;
  const worst = sorted.at(-1)!;
  return {
    emoji: "🎯",
    title: "Your game",
    headline: GAMES[best.game],
    lines: [
      `On ${GAMES[best.game]} you beat ${Math.round(best.beaten * 100)}% of the group, on average.`,
      best.wins > 0
        ? `Fastest of the day on ${best.wins} of ${plural(best.played, `${GAMES[best.game]} puzzle`)}.`
        : "Never the fastest of the day, though. So close, so often.",
      worst.lasts > 0
        ? `Not your game: ${GAMES[worst.game]}. Last on ${worst.lasts} of them. ${GAMES[worst.game]} knows.`
        : `Not your game: ${GAMES[worst.game]}. Never last, but never comfortable either.`,
    ],
  };
}

function crownsCard(crowns: number, turtles: number, weeks: number, mostCrowns: boolean, mostTurtles: boolean): Card {
  return {
    emoji: "👑",
    title: "Crowns and turtles",
    headline: `${plural(crowns, "crown")}, ${plural(turtles, "turtle")}`,
    lines: [
      crowns === 0
        ? "👑 The crown has heard of you."
        : crowns === 1
          ? "👑 Tangokuningatar once. They still talk about it."
          : `👑 Tangokuningatar ${crowns} weeks out of ${weeks}. Heavy is the head.${mostCrowns ? " Nobody wore it more." : ""}`,
      turtles === 0
        ? "🐢 Never the turtle. Not once. Suspiciously fast."
        : turtles === 1
          ? "🐢 Turtle once. Slow and steady. Mostly slow."
          : `🐢 Turtle ${turtles} weeks. At this point it's a lifestyle.${mostTurtles ? " Nobody did it more." : ""}`,
    ],
  };
}

function darkestHourCard(puzzles: Puzzle[], name: (id: number) => string): Card | null {
  const ratio = (puzzle: Puzzle) => puzzle.timeSeconds / Math.max(puzzle.fastest.timeSeconds, 1);
  const worst = puzzles
    .filter((puzzle) => puzzle.timeSeconds > puzzle.fastest.timeSeconds)
    .sort((a, b) => ratio(b) - ratio(a) || b.timeSeconds - a.timeSeconds || a.postedAt - b.postedAt)[0];
  if (!worst) {
    return null;
  }
  return {
    emoji: "🕳️",
    title: "Darkest hour",
    headline: `${GAMES[worst.game]} #${worst.puzzleNumber} in ${formatDuration(worst.timeSeconds)}`,
    lines: [
      `${ratio(worst).toFixed(1)}× the fastest ${formatDuration(worst.fastest.timeSeconds)} (${name(worst.fastest.telegramUserId)}), on ${formatDate(puzzleDate(worst.postedAt))}`,
      "We don't talk about it.",
    ],
  };
}

function nemesisCard(puzzles: Puzzle[], name: (id: number) => string): Card | null {
  const records = new Map<number, { shared: number; wins: number; losses: number; byGame: Map<GameId, number> }>();
  for (const puzzle of puzzles) {
    for (const other of puzzle.others) {
      const record = records.get(other.telegramUserId) ?? { shared: 0, wins: 0, losses: 0, byGame: new Map() };
      record.shared++;
      // byGame: their wins minus yours, per game.
      if (puzzle.timeSeconds < other.timeSeconds) {
        record.wins++;
        record.byGame.set(puzzle.game, (record.byGame.get(puzzle.game) ?? 0) - 1);
      } else if (puzzle.timeSeconds > other.timeSeconds) {
        record.losses++;
        record.byGame.set(puzzle.game, (record.byGame.get(puzzle.game) ?? 0) + 1);
      }
      records.set(other.telegramUserId, record);
    }
  }
  const eligible = [...records].filter(([, record]) => record.shared >= MIN_SHARED_PUZZLES);
  const closeness = ([, record]: (typeof eligible)[number]) => Math.abs(record.wins - record.losses) / record.shared;
  const [nemesis] = [...eligible].sort((a, b) => closeness(a) - closeness(b) || b[1].shared - a[1].shared);
  if (!nemesis) {
    return null;
  }
  const [nemesisId, { shared, wins, losses, byGame }] = nemesis;
  // The game where they lead you the most, or trail you the least.
  const [theirGame] = [...byGame].sort((a, b) => b[1] - a[1]);
  const winShare = ([, record]: (typeof eligible)[number]) => record.wins / record.shared;
  const [victim] = eligible.filter(([id]) => id !== nemesisId).sort((a, b) => winShare(b) - winShare(a));

  return {
    emoji: "⚔️",
    title: "Nemesis",
    headline: name(nemesisId),
    lines: [
      wins > losses
        ? `${wins}–${losses} to you, over ${plural(shared, "puzzle")} you both played.`
        : wins < losses
          ? `${losses}–${wins} to them, over ${plural(shared, "puzzle")} you both played.`
          : `${wins}–${losses}. Dead even, over ${plural(shared, "puzzle")} you both played. Unbearable.`,
      losses === 0 || !theirGame
        ? "They haven't got the better of you at any game. Yet."
        : theirGame[1] > 0
          ? `${GAMES[theirGame[0]]} is where they get you.`
          : `${GAMES[theirGame[0]]} is where it's closest. Watch your back.`,
      ...(victim && winShare(victim) > 0.6
        ? [`Favourite victim: ${name(victim[0])}, beaten on ${victim[1].wins} of ${victim[1].shared}.`]
        : []),
    ],
  };
}

function postingCard(delay: number): Card {
  const minutes = Math.round(delay / 60);
  // The puzzles come out at 10:00 Finnish time.
  const clock = `${Math.floor((10 * 60 + minutes) / 60) % 24}:${String((10 * 60 + minutes) % 60).padStart(2, "0")}`;
  const verdict =
    minutes < 15
      ? 'Your calendar says "meeting". We know better.'
      : minutes < 2 * 60
        ? "Coffee first, then Queens. Respectable."
        : minutes < 7 * 60
          ? "After lunch. Fashionably late."
          : minutes < 12 * 60
            ? "Evenings. The puzzles wait for you, apparently."
            : "After 22:00. Living dangerously.";
  return {
    emoji: "🕰️",
    title: "When you post",
    headline: clock,
    lines: [
      minutes === 0
        ? "Your results usually arrive within a minute of the puzzles coming out."
        : `Your results usually arrive ${formatLong(minutes * 60)} after the puzzles come out.`,
      verdict,
    ],
  };
}

function rapSheetCard({ shames, edits }: { shames: number; edits: number }): Card | null {
  if (shames === 0 && edits === 0) {
    return null;
  }
  return {
    emoji: "🚨",
    title: "Your record",
    headline: [shames > 0 ? plural(shames, "shame") : "", edits > 0 ? plural(edits, "edit") : ""].filter(Boolean).join(", "),
    lines: [
      ...(shames > 0 ? [`🔔 Shamed ${plural(shames, "time")} for missing games. Think about what you've done.`] : []),
      ...(edits > 0 ? [`🤡 Edited ${plural(edits, "score message")}. We saw that. We still see it.`] : []),
    ],
  };
}

const TYPES = {
  speedrunner: ["The Speedrunner", "Fastest in the group more often than is polite."],
  turtleWhisperer: ["The Turtle Whisperer", "The turtle chose you. Repeatedly."],
  comebackKid: ["The Comeback Kid", "You started slow and finished strong. Character development."],
  earlyBird: ["The Early Bird", "First in, every morning. The puzzles barely have time to load."],
  ghost: ["The Ghost", "Here one day, shamed the next."],
  participant: ["The Participant", "Every leaderboard needs a bottom. Thank you for your service."],
  backbone: ["The Backbone", "Solidly mid, every single day. The group would collapse without you."],
} as const;

function typeCard(puzzles: Puzzle[], delay: number, shames: number, turtleWhisperer: boolean): Card | null {
  if (puzzles.length === 0) {
    return null;
  }
  const overall = average(puzzles.map(beatenShare));
  const third = Math.floor(puzzles.length / 3);
  const improvement =
    third >= 10 ? average(puzzles.slice(-third).map(beatenShare)) - average(puzzles.slice(0, third).map(beatenShare)) : 0;
  const type =
    overall >= 0.75
      ? TYPES.speedrunner
      : turtleWhisperer
        ? TYPES.turtleWhisperer
        : improvement >= 0.15
          ? TYPES.comebackKid
          : delay < 15 * 60
            ? TYPES.earlyBird
            : shames >= 3
              ? TYPES.ghost
              : overall <= 0.3
                ? TYPES.participant
                : TYPES.backbone;
  return { emoji: "🎭", title: "Your type", headline: type[0], lines: [type[1]] };
}

const YEAR_ADVICE = [
  "Don't peak in January.",
  "Your rival has been practising. Have you?",
  "The turtle never forgets.",
  "A new personal best is coming. Statistically. Eventually.",
  "Post first, think later.",
  "Pinpoint is still not allowed. Not even in 2027.",
  "The crown fits. Go get it.",
  "Edit nothing. We're watching.",
  "Mercury goes retrograde three times this year. Plan your excuses.",
  "This is the year of the Tango. Unless it isn't.",
];

/** Like /ennustus, but for the whole of next year: the same every time you look. */
function ennustusCard(viewerId: number, rivals: string[]): Card {
  const next = SEASON.year + 1;
  const pick = (salt: string, count: number) => hash(`${viewerId}:${next}:${salt}`) % count;
  const lucky = GAME_ORDER[pick("lucky", GAME_ORDER.length)]!;
  const others = GAME_ORDER.filter((game) => game !== lucky);
  const beware = others[pick("beware", others.length)]!;
  const stars = 3 + pick("stars", 3); // 3–5: it's a new year
  const rival = rivals.length > 0 ? [...rivals].sort()[pick("rival", rivals.length)]! : null;
  return {
    emoji: "🔮",
    title: `Ennustus ${next}`,
    headline: "The stars have spoken.",
    rows: [
      { label: "Lucky game", value: `${GAMES[lucky]} ${"★".repeat(stars)}${"☆".repeat(5 - stars)}` },
      { label: "Beware of", value: GAMES[beware] },
      ...(rival ? [{ label: "Rival of the year", value: rival }] : []),
    ],
    lines: [YEAR_ADVICE[pick("advice", YEAR_ADVICE.length)]!],
  };
}

function fastest(scores: SeasonScore[]): SeasonScore | undefined {
  return [...scores].sort((a, b) => a.timeSeconds - b.timeSeconds || a.postedAt - b.postedAt)[0];
}

function countBy<T>(values: T[]): Map<T, number> {
  const counts = new Map<T, number>();
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function average(values: number[]): number {
  return values.length === 0 ? 0 : sum(values) / values.length;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length === 0 ? 0 : sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** "1 result", "2 results". */
function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** "4 h 37 min", "2 h", "12 min", "45 s". */
function formatLong(totalSeconds: number): string {
  const seconds = Math.round(totalSeconds);
  if (seconds < 60) {
    return `${seconds} s`;
  }
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours > 0 ? (minutes > 0 ? `${hours} h ${minutes} min` : `${hours} h`) : `${minutes} min`;
}

/** 18.12. */
function formatDate(date: Date): string {
  return `${date.getUTCDate()}.${date.getUTCMonth() + 1}.`;
}
