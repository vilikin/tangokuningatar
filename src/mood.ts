// /mood: how the group is doing today compared with each player's own usual.
import { type MoodResult, moodResults } from "./db";
import { displayNames } from "./format";
import { GAMES } from "./parser";
import { hash } from "./ennustus";
import { puzzleDate, puzzleDayStart } from "./puzzle-day";

// "Usual" is a player's average on that game over the four weeks before today,
// and only counts once they have a few results there.
const HISTORY_SECONDS = 28 * 86_400;
const MIN_HISTORY = 3;

// Each mood has many lines. The line is picked from the puzzle day, so asking
// again gives the same one until the mood itself changes.
export const MOODS: { below: number; emoji: string; name: string; lines: string[] }[] = [
  {
    below: 0.85,
    emoji: "🤩",
    name: "ecstatic",
    lines: [
      "I'm so proud I could cry.",
      "I've never seen anything like it. I'm taking a screenshot.",
      "Is this what parenting feels like?",
      "Someone call LinkedIn. They should know about this.",
      "I'd give you all a medal, but there are only three.",
      "This is the group I always knew you could be.",
      "I'm framing today.",
      "Nobody touch anything. Keep doing whatever you're doing.",
      "Was the coffee different today? Order more of it.",
      "The turtle has left the building.",
      "I had to check twice. It's real.",
      "If every day were like this, I'd have nothing to say. Please don't let that happen.",
      "Today, the puzzles were afraid of you.",
      "This is going in the year in review.",
    ],
  },
  {
    below: 0.95,
    emoji: "😊",
    name: "happy",
    lines: [
      "Look at you all go.",
      "A good day. Don't get used to it.",
      "Solid. I'm allowing myself a small smile.",
      "Faster than usual. I noticed. I always notice.",
      "Keep this up and I'll have to find something else to complain about.",
      "Not bad. Not bad at all.",
      "I'm pleased. Don't make it weird.",
      "Someone clearly slept well.",
      "This is what happens when nobody plays Pinpoint.",
      "A quiet, respectable improvement. My favourite kind.",
      "Today I'll only shame the people who deserve it.",
      "The stars were kind. You were kinder.",
      "Above average. Your own average, but still.",
    ],
  },
  {
    below: 1.05,
    emoji: "😐",
    name: "meh",
    lines: [
      "Business as usual.",
      "Exactly as expected. Which is the problem.",
      "Nothing to report. I checked twice.",
      "You did the puzzles. Congratulations, I suppose.",
      "Neither good nor bad. Just there.",
      "Another day, another set of perfectly average times.",
      "I've seen it all before. Literally. Yesterday.",
      "The most normal day in recorded history.",
      "If today were a colour, it would be beige.",
      "Same as always. Comforting, in a way. Mostly not.",
      "I had a speech ready either way. I'll save it.",
      "Thrilling. No, wait. The other one.",
      "You're all very consistent. That's not a compliment.",
    ],
  },
  {
    below: 1.2,
    emoji: "😒",
    name: "disappointed",
    lines: [
      "I'm not angry, just disappointed.",
      "I expected more. I always expect more.",
      "Was there a meeting I don't know about?",
      "Slower than usual. Everyone saw that.",
      "I'll pretend I didn't see this. I saw it.",
      "Some of you were clearly reading the hints.",
      "The turtle is getting comfortable.",
      "This is the kind of day the turtle dreams about.",
      "Not your finest work. Not anyone's finest work.",
      "I'm writing this down.",
      "Maybe tomorrow. Maybe.",
      "Did the puzzles get harder, or did you get worse? Don't answer that.",
      "I believed in you this morning.",
    ],
  },
  {
    below: Infinity,
    emoji: "😭",
    name: "devastated",
    lines: [
      "Was everyone playing with their eyes closed?",
      "I need a moment.",
      "I've seen faster turtles. Actual turtles.",
      "Did everyone play on the bus? On a bumpy road? Upside down?",
      "This will be remembered. Not fondly.",
      "I'm not even going to say it. You know what you did.",
      "I've started drafting the turtle speech.",
      "Who taught you to play these? I'd like a word with them.",
      "Today's results have been sent to your managers.",
      "Please tell me someone's cat walked across the keyboard.",
      "I'm going to lie down. Wake me up when tomorrow's puzzles are out.",
      "Somewhere, a LinkedIn engineer is looking at today's numbers and crying.",
      "I'd blame Mercury, but even Mercury is embarrassed.",
      "This isn't a bad day. This is a lifestyle choice.",
    ],
  },
];

export async function mood(db: D1Database, nowSeconds: number): Promise<string> {
  const results = await moodResults(db, puzzleDayStart(nowSeconds), HISTORY_SECONDS, MIN_HISTORY);
  return formatMood(results, puzzleDate(nowSeconds).toISOString().slice(0, 10));
}

/** `day` is the puzzle day, like "2026-10-19", and picks the mood's line. */
export function formatMood(results: MoodResult[], day: string): string {
  if (results.length === 0) {
    return (
      "😶 No mood yet. I compare today's results with each player's own average, " +
      `so I need someone who has played the same game at least ${MIN_HISTORY} times in the last 4 weeks.`
    );
  }
  const ratios = results.map((result) => ({ result, ratio: result.timeSeconds / Math.max(result.usualSeconds, 1) }));
  const average = ratios.reduce((sum, { ratio }) => sum + ratio, 0) / ratios.length;
  const { emoji, name, lines: moodLines } = MOODS.find(({ below }) => average < below)!;

  const count = results.length === 1 ? "1 result" : `${results.length} results`;
  const lines = [
    `${emoji} Today's mood: ${name}`,
    `The group is ${pace(average)} today (${count}, compared with each player's own average from the last 4 weeks).`,
    moodLines[hash(`${day}:${name}`) % moodLines.length]!,
  ];
  if (ratios.length > 1) {
    const sorted = [...ratios].sort((a, b) => a.ratio - b.ratio);
    const names = displayNames(results);
    const describe = ({ result, ratio }: (typeof ratios)[number]) =>
      `${names.get(result.telegramUserId)} on ${GAMES[result.game]}, ${pace(ratio)}`;
    lines.push("", `Best: ${describe(sorted[0]!)}.`, `Worst: ${describe(sorted.at(-1)!)}.`);
  }
  return lines.join("\n");
}

/** "12% faster than usual", "30% slower than usual", "right on their usual pace". */
function pace(ratio: number): string {
  const percent = Math.round(Math.abs(ratio - 1) * 100);
  if (percent === 0) {
    return "right on the usual pace";
  }
  return `${percent}% ${ratio < 1 ? "faster" : "slower"} than usual`;
}
