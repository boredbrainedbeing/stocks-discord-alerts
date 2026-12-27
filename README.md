# Stocks Discord Alerts 

I wanted to know when my shares moved enough to matter, without checking each one by hand. This Cloudflare Worker tracks NSE and BSE holdings and messages me on Discord.

## Features
- `/buy` and `/sell` with company search, weighted average price
- `/holdings` (current profit/loss) and `/pnl` (from recorded sales)
- `/watch`, `/unwatch` and `/watchlist`, with the same alerts measured from the price when added
- Alert when a share moves 5% from the previous close (once a day)
- Alert when it is 10% above or below my average price (once per direction, per average price)
- Colour-coded messages

## Stack
Cloudflare Workers, D1 (SQLite), Cron Triggers, Discord slash commands and webhooks, Yahoo Finance.

## Setup
1. Create a D1 database and run `schema.sql`.
2. Create a Worker with `src/index.js` and bind the database as `DB`.
3. Create a Discord application and a channel webhook.
4. Add these secrets: `DISCORD_WEBHOOK_URL`, `APP_ID`, `DISCORD_PUBLIC_KEY`, `BOT_TOKEN`, `MY_USER_ID`, `TEST_KEY`.
5. Set the Interactions Endpoint URL to `https://<worker-address>/interactions`.
6. Install the app: `https://discord.com/oauth2/authorize?client_id=<APP_ID>&scope=applications.commands`
7. Open `https://<worker-address>/register?key=<TEST_KEY>` once.
8. Add the Cron Trigger `* 3-10 * * MON-FRI`.

## Limitations
- Yahoo Finance's feed is unofficial and can lag or fail.
- Built for one user and a small list.
- Profit/loss ignores charges and taxes and uses average cost, not FIFO.
- Bonus shares and stock splits are not handled.

**Not financial advice.**

## License
MIT

![](https://profile-view-ping.anu723jain.workers.dev/pixel.svg?label=REPO_stocks-discord-alert&tz=Asia/Kolkata)
