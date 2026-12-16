// All-time records in the Mini App: the group's fastest on each game, and the
// viewer's own best next to it.
import { type PersonalBest, personalBests } from "./db";
import { displayNames, formatDuration } from "./format";
import { GAME_ORDER, GAMES, type GameId } from "./parser";
import { puzzleDate } from "./puzzle-day";

// How many of the group's bests each game shows.
const TOP = 3;

export interface RecordEntry {
  /** Shared by players with the same time. */
  rank: number;
  name: string;
  time: string;
  puzzle: number;
  /** The puzzle day it was posted on, like 14.11.2026. */
  date: string;
  you: boolean;
}

export interface GameRecords {
  id: GameId;
  name: string;
  /** How many people have a result on this game. */
  players: number;
  top: RecordEntry[];
  /** The viewer's own best, or null if they've never played it. `behind` is how far off the record, null when it's theirs. */
  you: (RecordEntry & { behind: string | null }) | null;
}

export async function allTimeRecords(db: D1Database, viewerId: number): Promise<GameRecords[]> {
  return buildAllTimeRecords(await personalBests(db), viewerId);
}

/** `bests` fastest first, a tie going to whoever posted it first. */
export function buildAllTimeRecords(bests: PersonalBest[], viewerId: number): GameRecords[] {
  const names = displayNames([...new Map(bests.map((best) => [best.telegramUserId, best])).values()]);
  return GAME_ORDER.map((id) => {
    const ranked = bests.filter((best) => best.game === id);
    const entries = ranked.map((best) => ({
      rank: ranked.findIndex((other) => other.timeSeconds === best.timeSeconds) + 1,
      name: names.get(best.telegramUserId)!,
      time: formatDuration(best.timeSeconds),
      puzzle: best.puzzleNumber,
      date: formatFullDate(puzzleDate(best.postedAt)),
      you: best.telegramUserId === viewerId,
    }));
    const yours = entries.findIndex((entry) => entry.you);
    const behind = yours === -1 ? 0 : ranked[yours]!.timeSeconds - ranked[0]!.timeSeconds;
    return {
      id,
      name: GAMES[id],
      players: entries.length,
      top: entries.slice(0, TOP),
      you: yours === -1 ? null : { ...entries[yours]!, behind: behind > 0 ? formatDuration(behind) : null },
    };
  });
}

/** 14.11.2026 */
function formatFullDate(date: Date): string {
  return `${date.getUTCDate()}.${date.getUTCMonth() + 1}.${date.getUTCFullYear()}`;
}
