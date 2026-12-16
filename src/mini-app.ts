// The Mini App: a page Telegram opens in its in-app browser, and the API it calls.
// Reference: https://core.telegram.org/bots/webapps
//
// The page itself is public and holds no data. It sends the initData Telegram gives
// it to the API, which only answers once the signature checks out.

import { allTimeRecords } from "./all-time";
import { shownOrder } from "./april-fools";
import { type MiniAppUser, verifyInitData } from "./auth";
import { rankTotals } from "./commands";
import { isPlayer, playerTotals } from "./db";
import { formatDuration } from "./format";
import PAGE_HTML from "./mini-app.html";
import { GAME_ORDER, GAMES, type GameId } from "./parser";
import { puzzleDayStart, puzzleWeek } from "./puzzle-day";
import RECORDS_PAGE_HTML from "./records.html";
import YEAR_PAGE_HTML from "./year-review.html";
import { isYearReviewOpen, parsePreviewIds, YEAR_REVIEW_OPENS, yearReview } from "./year-review";

export const PAGE_PATH = "/app";
export const WEEK_PATH = "/api/week";
export const YEAR_PAGE_PATH = "/app/vuosi";
export const YEAR_PATH = "/api/year";
export const RECORDS_PAGE_PATH = "/app/records";
export const RECORDS_PATH = "/api/records";

const DAY_SECONDS = 86_400;

// Keeps the page out of search engines, and its URL out of other sites' logs.
const PAGE_HEADERS = {
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
};

export function servePage(): Response {
  return page(PAGE_HTML);
}

export function serveYearPage(): Response {
  return page(YEAR_PAGE_HTML);
}

export function serveRecordsPage(): Response {
  return page(RECORDS_PAGE_HTML);
}

function page(html: string): Response {
  return new Response(html, {
    headers: { ...PAGE_HEADERS, "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" },
  });
}

/**
 * This week's standings, all games together and each game alone: the same as
 * /week and /week_<game>. Expects `Authorization: tma <initData>`. 401 when
 * Telegram didn't vouch for the request, 403 for people who've never posted a
 * score in our group.
 */
export async function serveWeek(request: Request, env: Env): Promise<Response> {
  const user = await authorize(request, env, "mini_app_week");
  if (user instanceof Response) {
    return user;
  }

  const now = Math.floor(Date.now() / 1000);
  const week = puzzleWeek(now);
  const boards: { id: GameId | "all"; name: string }[] = [
    { id: "all", name: "All games" },
    ...GAME_ORDER.map((id) => ({ id, name: GAMES[id] })),
  ];
  const totals = await Promise.all(boards.map(({ id }) => playerTotals(env.DB, week.start, id === "all" ? null : id)));

  return json({
    yearReview: { open: isYearReviewOpen(now, user.id, parsePreviewIds(env.YEAR_REVIEW_PREVIEW_IDS)), opens: YEAR_REVIEW_OPENS },
    week: {
      saturday: formatDate(week.saturday),
      friday: formatDate(week.friday),
      // 1 on Saturday, 7 on Friday. Rounded: a day is 23 or 25 hours when DST changes.
      day: Math.round((puzzleDayStart(now) - week.start) / DAY_SECONDS) + 1,
    },
    boards: boards.map((board, i) => ({
      ...board,
      standings: rankTotals(shownOrder(totals[i]!, now)).map(({ rank, name, total }) => ({
        rank,
        name,
        games: total.games,
        time: formatDuration(total.totalSeconds),
        you: total.telegramUserId === user.id,
      })),
    })),
  });
}

/**
 * The viewer's own year in review (see year-review.ts). Same checks as /api/week.
 * Before it opens, everyone not on the preview list gets a locked card.
 */
export async function serveYear(request: Request, env: Env): Promise<Response> {
  const user = await authorize(request, env, "mini_app_year");
  if (user instanceof Response) {
    return user;
  }
  const now = Math.floor(Date.now() / 1000);
  return json(await yearReview(env.DB, user.id, now, parsePreviewIds(env.YEAR_REVIEW_PREVIEW_IDS)));
}

/** All-time records for each game, the group's and the viewer's own (see all-time.ts). Same checks as /api/week. */
export async function serveRecords(request: Request, env: Env): Promise<Response> {
  const user = await authorize(request, env, "mini_app_records");
  if (user instanceof Response) {
    return user;
  }
  return json({ games: await allTimeRecords(env.DB, user.id) });
}

/**
 * The viewer, from `Authorization: tma <initData>`. A 401 response when Telegram
 * didn't vouch for the request, 403 for people who've never posted a score in our group.
 */
async function authorize(request: Request, env: Env, event: string): Promise<MiniAppUser | Response> {
  if (!env.TELEGRAM_BOT_TOKEN) {
    console.error({ event: "config_error", message: "TELEGRAM_BOT_TOKEN is not set; rejecting all Mini App requests" });
  }
  const initData = request.headers.get("Authorization")?.match(/^tma (.+)$/)?.[1] ?? "";
  const user = await verifyInitData(initData, env.TELEGRAM_BOT_TOKEN);
  if (!user) {
    return json({ error: "Open this page from Telegram." }, 401);
  }
  const player = await isPlayer(env.DB, user.id);
  console.log({ event, from_id: user.id, player });
  if (!player) {
    return json({ error: "Only for people who have posted a score in our group." }, 403);
  }
  return user;
}

/** 17.10. */
function formatDate(date: Date): string {
  return `${date.getUTCDate()}.${date.getUTCMonth() + 1}.`;
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { ...PAGE_HEADERS, "Cache-Control": "no-store" } });
}
