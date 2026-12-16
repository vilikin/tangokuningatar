// /ennustus: a daily puzzle horoscope. The same person gets the same one all
// puzzle day, so asking again doesn't reroll it. We play at the same time, side
// by side, so the advice is about the race and each other, not the time of day.
import { activePlayers, type Player } from "./db";
import { displayNames, formatDuration } from "./format";
import { GAMES, type GameId } from "./parser";
import { puzzleDate, puzzleDayStart } from "./puzzle-day";

// Rivals are picked from whoever posted in the four weeks before today's puzzles
// came out, so the pick can't change during the day.
const RIVAL_LOOKBACK_SECONDS = 28 * 86_400;

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const ADVICE = [
  "Trust your first instinct. Then double-check it.",
  "A queen in the corner is worth two in the middle.",
  "Someone in this group is about to have a very bad Tango. It might be you.",
  "Groan loudly at Zip. It throws everyone else off.",
  "Silence is your weapon today. Don't say your time until everyone's done.",
  "The turtle is watching. Move fast.",
  "Do not play Pinpoint. You know why.",
  "Your rival is closer than you think.",
  "Avoid redraws. The stars are counting.",
  "If someone sighs, they're stuck. Smile.",
  "A personal best is in the air. Breathe it in.",
  "Mercury is in retrograde. Blame it for anything over a minute.",
  "Today's Patches will test your patience. Be the patience.",
  "The Tangokuningatar crown sits heavy. Try it on anyway.",
  "Whoever finishes first will act like it was nothing. It was not nothing.",
  "Post your time quickly. Let them chase it.",
  "If you hear a sigh of relief, you're already behind.",
  "Today you are the hare. Try not to nap.",
  "Your rival had coffee. Have two.",
  "The stars say finish first, gloat second. In that order.",
  "Fast is good. First is better.",
  "Say nothing. Post everything.",
  'Say "easy one today" out loud. Watch the panic spread.',
  "Someone will say they weren't even trying. They were trying.",
  "Keep a straight face. Your rival reads you like a Tango.",
  'Someone is about to say "oh come on". Let it be them.',
  "Don't look at your neighbour's screen. Unless they're winning.",
  "Everyone else is stuck too. Probably.",
  'When a rival says "nice", they mean "how".',
  "Never make eye contact during Patches.",
  "Your Queens is safe. Your Tango is not.",
  "A calm mind solves Zip. No calm mind has ever played Zip.",
  "Mini Sudoku has a trap today. You'll see it right after you fall in.",
  "Wend will make sense eventually. Not today, but eventually.",
  "Sumbreak is just maths. Maths is not on your side today.",
  "Patches rewards patience. The leaderboard doesn't.",
  "Breathe in through Queens, out through Zip.",
  "Stretch your fingers. Zip waits for no one.",
  "Trust the process. The process is guessing.",
  "Today's 🔥 is closer than it looks.",
  "Today the group record trembles. A little.",
  "The crown is closer than it looks. So is the turtle.",
  "Someone's streak ends today. Make sure it's theirs.",
  "Edit nothing. The 🤡 is watching.",
  "Crossclimb is calling. Let it ring.",
  "Hints are for people who enjoy being judged.",
  "Fortune favours the fast. Fortune also checks for hints.",
  "The stars favour whoever stops reading this and starts playing.",
  "Read the board twice. Your rival only reads it once.",
  "Someone is about to post a time that ruins your day.",
  "Your rival is overthinking it. Don't join them.",
  "Celebrate quietly. Someone is still solving.",
  "The puzzle isn't rigged. Your rival might be.",
  'Be the reason someone types "how???".',
  "The chat goes quiet when someone posts a great time. Make it go quiet.",
  "Pretend you're not racing. Nobody will believe you.",
  "Never post a slow time first. Let someone else go first.",
  "Bragging is allowed. Bragging first is mandatory.",
  "Your rival just stretched. This is war.",
  "The chat never forgets a slow time.",
  "Your Tango is a love story today. Your Zip is a thriller.",
  "Queens will feel easy. That's how it gets you.",
  "Don't trust your first Zip path. Or your second.",
  "Patches is just shapes. Shapes can hurt.",
  "Mini Sudoku: think in threes, panic in sixes.",
  "Sumbreak is just adding. You'll still get it wrong once.",
  "Wend has a path. You'll find it last.",
  "If it felt too fast, check you actually finished.",
  "Today's lucky move is the one you were about to undo.",
  "Your future self is begging you: no hints.",
  "The turtle sends its regards.",
  "Somewhere a Pinpoint player is lost. Stay strong.",
];

export async function ennustusFor(db: D1Database, nowSeconds: number, sender: { id: number; first_name: string } | undefined) {
  const dayStart = puzzleDayStart(nowSeconds);
  const players = await activePlayers(db, dayStart - RIVAL_LOOKBACK_SECONDS, dayStart);
  return ennustus(nowSeconds, sender?.id, sender?.first_name, players);
}

/** `players` are the candidates for a rival; the sender is never their own. */
export function ennustus(
  nowSeconds: number,
  senderId: number | undefined,
  senderName: string | undefined,
  players: Player[],
): string {
  const date = puzzleDate(nowSeconds);
  const seed = `${senderId ?? 0}:${date.toISOString().slice(0, 10)}`;
  const pick = (salt: string, count: number) => hash(`${seed}:${salt}`) % count;

  const games = Object.keys(GAMES) as GameId[];
  const lucky = games[pick("lucky", games.length)]!;
  const others = games.filter((game) => game !== lucky);
  const beware = others[pick("beware", others.length)]!;
  const stars = 2 + pick("stars", 4); // 2–5: the stars are kind
  const luckyTime = 15 + pick("time", 76); // 0:15–1:30
  const rivals = players.filter((player) => player.telegram_user_id !== senderId);
  const rival = rivals.length > 0 ? rivals[pick("rival", rivals.length)]! : null;
  const names = displayNames(
    players.map((player) => ({ telegramUserId: player.telegram_user_id, firstName: player.first_name, lastName: player.last_name })),
  );

  const day = `${WEEKDAYS[date.getUTCDay()]} ${date.getUTCDate()}.${date.getUTCMonth() + 1}.`;
  return [
    `🔮 ${senderName ? `${senderName}'s ennustus` : "Ennustus"} for ${day}`,
    "",
    `Lucky game: ${GAMES[lucky]} ${"★".repeat(stars)}${"☆".repeat(5 - stars)}`,
    `Beware of: ${GAMES[beware]}`,
    `Lucky time: ${formatDuration(luckyTime)}`,
    ...(rival ? [`Rival today: ${names.get(rival.telegram_user_id)}`] : []),
    "",
    ADVICE[pick("advice", ADVICE.length)]!,
  ].join("\n");
}

/** FNV-1a: small, fast and the same everywhere. Not for anything secret. */
export function hash(text: string): number {
  let h = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) {
    h = Math.imul(h ^ byte, 0x01000193) >>> 0;
  }
  return h;
}
