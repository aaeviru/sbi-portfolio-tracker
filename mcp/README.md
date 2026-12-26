# Ask about your SBI portfolio

Start with “Which fund is the largest part of my portfolio?” Follow up with “When did I add to it last year?” or “What did prices do before each purchase?” The local MCP process reads the existing Tracker app over the LAN. It needs no database copy, background import or new listening port.

## Connect from WSL

1. Run a Tracker build that includes **Settings → Portfolio queries**. Choose **Create token**. Copy the token before leaving the page. Replace or revoke it from the same setting.
2. Install Node.js 22.12+ and run `npm ci --prefix mcp` from the sbi-portfolio-tracker directory. Only the local client needs these packages.
3. Keep the address and token in a private file outside the checkout, for example `~/.config/sbi-tracker.env`, readable only by your user. Replace both sample values. Use the NAS address and its mapped Tracker port.

```dotenv
SBI_TRACKER_URL=http://nas.local:8100
SBI_READ_TOKEN=replace-with-the-token-from-settings
```

4. In [Codex MCP settings](https://developers.openai.com/codex/mcp/), add a local stdio server. In `~/.codex/config.toml` the entry looks like this. Substitute absolute paths in your WSL environment.

```toml
[mcp_servers.sbi_tracker]
command = "node"
args = ["--env-file=/home/USER/.config/sbi-tracker.env", "/home/USER/sbi-portfolio-tracker/mcp/server.mjs"]
```

5. Restart the client and ask for current holdings. After replacing a token, update the private file and restart the client. A 401 response means the configured token was not accepted.

The adapter contacts only the configured origin and refuses redirects. Plain HTTP carries the token and responses in clear text on the LAN. Keep that traffic on a trusted network. Existing public routes to Tracker may also reach the API behind their current access policies. The app requires the token on every API request. No changes to Cloudflare or browser login are needed.

## Queries

The same queries are available over HTTP as GET requests with the header `Authorization: Bearer <token>`. There is one active token per Tracker installation. Queries use stored records and never refresh prices.

| Tool | Path | Filters |
| --- | --- | --- |
| `sbi_holdings` | `/api/v1/holdings` | Optional `instrumentId`, `groupBy=account` or `accountCategory`. Default grouping is by instrument. |
| `sbi_transactions` | `/api/v1/transactions` | Optional `instrumentId`, `from`, `to` and `accountCategory`. Includes closed positions, income and FX trades. |
| `sbi_price_history` | `/api/v1/price-history` | Required `instrumentId`, `from` and `to`. Omit `indicators` for daily quotes alone, use `macd` for MACD or `all` for all chart series. |

Use the exact identifier returned by Tracker, such as `7974.T` or a fund name prefixed by `FUND:`. Dates are inclusive in `YYYY-MM-DD`. For transactions and prices, the response has `rows`, `total` and `nextOffset`. Repeat the same query with `offset=nextOffset` until it is null. The default page size is 100, configurable with `limit` up to 500.

- Holdings use the same portfolio calculations as Summary. The JPY subtotal covers priced positions in the selection. Check `unpricedCount` and warnings before computing weights. Cash balances and FX trading profits are outside this subtotal.
- Transactions preserve original quantities and SBI dates. US stocks use the domestic trade date, which can differ from the US session. Do not treat the SBI date as the exact execution time.
- Historical quotes use local market dates, completed daily data and confirmed split adjustments to prices. Volume stays as recorded. For a pre-trade question stop before the relevant market session. MACD uses periods 12, 26 and 9 with the stored history up to the end date. Short histories may yield null indicators. Check `calculationStart`. Stock queries up to 366 days list missing expected sessions in `missingDates`. A null list means coverage was not checked.
- This interface reads the same Tracker data you already maintain. Recent trades may be missing until you import them.

## Local verification

From sbi-portfolio-tracker, run `npm ci` and `npm ci --prefix mcp`. Run `npm test` for the application and `npm --prefix mcp test` for an end-to-end SDK client test. The latter uses a temporary database and a loopback HTTP server.
