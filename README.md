# Tangokuningatar

Telegram bot ([@tangokuningatar_bot](https://t.me/tangokuningatar_bot)) for our group's daily LinkedIn puzzle scores: Queens, Tango, Zip, Mini Sudoku, Patches, Wend and Sumbreak. Pinpoint and Crossclimb are not supported. Posting one earns a 👎 and some shaming.

It's a Cloudflare Worker that receives Telegram updates via webhook. Scores posted in our group are parsed ([src/parser.ts](src/parser.ts)), saved to D1 ([migrations/](migrations)), and get a 👍, or a 🔥 for beating your own best on that game. Beating the group's all-time record for a game also gets a reply ([src/records.ts](src/records.ts)). Your first result on a game is never a personal best, and ties don't count. Only the first result per person per puzzle counts; a repost gets a 🤨. Editing a message with a score doesn't change the score, but it gets a 🤡 and a "We saw that." Messages from every other chat are ignored.

The Worker also serves a Telegram Mini App at `/app` with this week's standings, all games together and each game alone, the same as `/week` ([src/mini-app.ts](src/mini-app.ts), [src/mini-app.html](src/mini-app.html)). The page itself is public. Its data comes from `/api/week`, which only answers when the request carries initData signed by Telegram, and only for people who have posted a score in our group.

## Commands

- `/today`: today's leaderboard. Each player's times on today's puzzles are added up. More games played ranks higher, then the lower total time.
- `/week`: the same for the whole week, all games together. A week runs Saturday to Friday.
- `/week_queens`, `/week_tango`, `/week_zip`, `/week_mini_sudoku`, `/week_patches`, `/week_wend`, `/week_sumbreak`: the week for one game. Typing `/week-zip` works too, but Telegram doesn't allow hyphens in the command menu.
- `/kuningatar`: who leads `/week` so far, the Tangokuningatar in waiting.
- `/turtle`: the turtle so far: the slowest result of the week compared with the fastest time on the same puzzle, like "Tango #600 in 1:30, 3.0× the fastest 0:30". Only puzzles that more than one person played count.
- `/missing`: who would be shamed if the puzzles changed now: everyone still missing some of today's results, without pinging anyone. See [Daily shame](#daily-shame).
- `/mood`: the bot's mood about today. Each of today's results is compared with that player's own average on the same game over the last 4 weeks, once they have at least 3 results there. The average of those decides the mood, from 🤩 to 😭, and the best and worst results are named ([src/mood.ts](src/mood.ts)).
- `/ennustus`: your puzzle horoscope for today: a lucky game, one to beware of, a lucky time, a rival from the group (someone who posted in the last 4 weeks) and some advice. We play side by side, so the advice is about the race, not the time of day. It's the same all puzzle day, so asking again doesn't reroll it ([src/ennustus.ts](src/ennustus.ts)).
- `/vuosi`: a link to your year in review, or when it opens. See [Year in review](#year-in-review).

The top three get medals, everyone else a 🐢. Days start when LinkedIn releases new puzzles, at midnight Pacific time (10:00 in Finland), so a week runs from Saturday's puzzles to Friday's. Older puzzles posted late don't count.

Commands live in [src/commands.ts](src/commands.ts). The menu Telegram shows when typing `/` is set on deploy from the list in [scripts/telegram.ts](scripts/telegram.ts).

## Weekly crowning

Every Friday at 16:00 Finnish time, the bot posts the Tangokuningatar of the week (whoever leads `/week`) and the turtle of the week, in one message ([src/crowning.ts](src/crowning.ts)). Friday's puzzles posted after 16:00 don't count towards it, though they still show up in `/week` until Saturday's puzzles come out. Weeks without scores get no post.

Cloudflare cron triggers run on UTC, so [wrangler.jsonc](wrangler.jsonc) schedules both 13:00 and 14:00 UTC on Fridays, and only the run that's 16:00 in Finland posts. To try it locally, run `npx wrangler dev --test-scheduled` and open `http://localhost:8787/__scheduled?cron=0+13+*+*+fri`. It only posts when it's actually Friday 16:00 in Finland, and even then only logs the message, since there's no bot token locally.

## Year in review

Each player's own 2026, as swipeable cards in the Mini App at `/app/vuosi` ([src/year-review.ts](src/year-review.ts), [src/year-review.html](src/year-review.html)): time spent, personal bests, their best and worst game, crowns and turtles, their darkest hour, their nemesis, when they post, their rap sheet, their type and an ennustus for 2027. Nobody sees anyone else's. Its data comes from `/api/year`, with the same checks as `/api/week`.

It opens with the weekly crowning on Friday 18.12. at 16:00 Finnish time, and only counts what was posted before then, so it never changes after it opens. That crowning post ends with a link to it, `https://t.me/tangokuningatar_bot?startapp=vuosi`, and the standings page shows a button for it. Before then, `/api/year` only shows a locked card, except to the Telegram user IDs listed in `YEAR_REVIEW_PREVIEW_IDS` in [wrangler.jsonc](wrangler.jsonc).

Crowns and turtles are counted again from the scores, week by week, as they were on each Friday at 16:00. Only full weeks count, from Saturday 10.10.

## Daily shame

Every day at 10:00 Finnish time, when the puzzles have reset (midnight Pacific time), the bot shames everyone who has posted a score at some point, is still in the group, and didn't post every game for the day that just ended. Each of them gets their own message: a GIF with a caption that mentions them ([src/daily-shame.ts](src/daily-shame.ts)). A streak of missed days gets shamed only once, on its first day: someone who also missed the day before stays unshamed until they've posted every game for a day, and the next miss after that gets shamed again. Set the GIF in `SHAME_GIF` in [wrangler.jsonc](wrangler.jsonc), as a Telegram `file_id` or an https URL. `/missing` shows who would be shamed if the puzzles changed now.

Like the crowning, the cron runs on UTC: [wrangler.jsonc](wrangler.jsonc) schedules 07:00 and 08:00 UTC every day, and only the run that's 10:00 in Finland shames.

## Development

Requires Node 24.

```bash
npm install
```

```bash
cp .dev.vars.example .dev.vars
```

Then run `npm test`, `npm run typecheck` and `npm run smoke`. The smoke test starts `wrangler dev` and sends it real requests.

To trigger the daily shame locally, start the Worker with `npm run dev -- --test-scheduled` and open `http://localhost:8787/__scheduled?cron=0+7,8+*+*+*`. Without the `cron`, the weekly crowning runs instead. It always runs with the current time, so it only shames between 10:00 and 11:00 Finnish time. At any other time it logs `daily_shame_skipped`. The tests cover the timing.

To try a fixture by hand, start the Worker with `npm run dev`, then:

```bash
curl -i -X POST http://localhost:8787/telegram/webhook -H "X-Telegram-Bot-Api-Secret-Token: local-dev-secret" --data @test/fixtures/group-score-message.json
```

Locally the Worker runs without a bot token, so it only logs the reactions and replies it would send (`telegram_dry_run`). Nothing gets posted to the real group.

## Deployment

Merging to `main` deploys. CI runs the checks, applies D1 migrations, uploads the Worker with its secrets via `wrangler deploy`, then registers the webhook with `setWebhook` and the command menu with `setMyCommands`. Pending updates are never dropped.

Secrets live in GitHub's `production` environment, limited to `main`:
- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`
- `TELEGRAM_BOT_TOKEN`
- `WEBHOOK_SECRET`

To redeploy without a code change, for example after rotating a secret, use **Actions → CI → Run workflow**. To check or delete the webhook, use **Actions → Telegram webhook**.

Logs are in the Cloudflare dashboard (Workers & Pages → tangokuningatar → Logs). For a live stream, run `npm run tail` after a one-time `npx wrangler login`.

## Mini App setup

One-time, in [@BotFather](https://t.me/BotFather): open the bot's **Bot Settings → Configure Mini App**, enable it and set the URL to the Worker's `workers.dev` URL plus `/app`. That adds **Open App** to the bot's profile, and `https://t.me/tangokuningatar_bot?startapp` opens it from any chat. Pin that link in the group. `?startapp=zip` (or `mini_sudoku`, …) opens one game's standings, and `?startapp=vuosi` the year in review.

The page only works inside Telegram, so try changes by deploying. Opened in a normal browser, it just says so.

## If the group becomes a supergroup

Some group settings make Telegram upgrade a group to a supergroup, which changes its chat ID. Until the ID is updated, the bot ignores the group. The logs will show a `chat_migrated` warning with the new ID. Put it in `ALLOWED_CHAT_ID` in [wrangler.jsonc](wrangler.jsonc) and merge.
