# CSV Import and SQLite Storage

The portfolio app stores imported SBI data in a local SQLite database:

```text
data/sbi-portfolio-tracker.sqlite
```

The SQLite file is local runtime data and should not be committed.

## Import Flow

1. User opens `/import`.
2. User uploads an SBI, FX, or gold CSV file.
3. The parser normalizes rows into JavaScript objects.
4. The storage layer saves those objects into SQLite.
5. Duplicate transaction imports are prevented by `source + sourceHash`.
6. The user can inspect transactions at `/transactions` and portfolio totals at `/summary`.

## Tables

The app uses these tables:

```text
transactions
fx_trades
gold_holdings
assets
fx_rates
price_history
daily_reports
```

Each table stores the normalized object as JSON for compatibility with the existing calculator code. The transaction and FX tables also keep sort/key columns for upsert and pagination.

`fx_rates` stores one row per pair per date. During price refresh, if US stocks are present, the app fetches the last 7 days of daily `USDJPY` candles from Yahoo symbol `JPY=X` and stores the `DAILY_CLOSE` rows. Summary calculations use the latest stored USD/JPY daily close for US stock JPY market value, falling back to the imported trade FX estimate only when no FX rate is available.

`price_history` stores one row per symbol/date/source for saved stock, fund, and gold prices.

`daily_reports` stores one row per report date. Each row keeps the local portfolio snapshot, generated Markdown, source links, model metadata, and the personal-analysis disclaimer.

## Same-Day Buy/Sell Rule

SBI CSV may not include execution time. The app assigns synthetic times:

- `BUY`: `09:00:00`
- `SELL`: `15:00:00`
- `OTHER`: `12:00:00`

This makes same-day buy/sell rows sort in calculation-friendly order.

## Current Routes

- `GET /import`: upload form
- `POST /import/sbi`: parse and save SBI stock/fund/US stock rows
- `POST /import/fx`: parse and save SBI FX rows
- `POST /import/gold`: parse and save SBI gold rows
- `GET /transactions`: show imported transactions
- `GET /summary`: show portfolio, FX, gold, and price summary
- `GET /daily-report`: show the current daily report snapshot, saved report, and ChatGPT prompt variants
- `POST /daily-report/generate`: generate and save a report with the OpenAI API

## Fresh Start

There is no MongoDB migration. CSV files are the source of truth, so a user can delete the SQLite file and re-import original CSV files.

## Tracker settings

A single Tracker process loads the `app_settings` table on the first request. Each authenticated form submission replaces a single row. The running process updates its cache after the write succeeds. Do not share one database between multiple running Tracker instances.

Each setting uses the saved value first, then the environment, then the default. A reset stores a null value. The password row retains a session revision even after a reset to prevent old cookies from becoming valid again. Password overrides store a salted scrypt verifier. API key overrides use AES-256-GCM with a key derived from `SBI_JWT_SECRET` using HKDF. Back up the secret separately. If it changes, a saved API key becomes unavailable until you replace it or reset the override.

Use **Settings → Reset** while signed in to restore a setting from the environment. If you lose access to the web password, the server administrator can stop Tracker, back up the SQLite database and use a local SQLite client to run the following on that database. This resets only the web password and invalidates previous login sessions.

```sql
UPDATE app_settings SET value = NULL, revision = lower(hex(randomblob(16)))
WHERE name = 'SBI_AUTH_PASSWORD';
```

Restart with a valid `SBI_AUTH_PASSWORD` and sign in using that password. Keep the backup private.

## CSV import receipts

`import_receipts` keeps one row per source (domestic, us, fx, dividends). The summary and compact details of added records are replaced in the same transaction as the trade upserts. A new receipt ID prevents old links from opening a different import. Treat these details as private portfolio data. Reimporting original CSVs can rebuild positions but cannot reconstruct which records were new in a previous batch.

## Market calendars

The single row in `calendar_cache` stores one JSON snapshot with validated year coverage, exceptional dates, attempts, success timestamps and consecutive success/failure counts for JPX, NYSE and Nasdaq. Refreshes replace the row only after parsing each source independently. Failures keep the prior good schedule. The cache contains no holdings or raw HTML. It can be rebuilt by refreshing calendars, which starts new streaks.

Legacy equity price-history intervals describe local sessions. When a range includes a change to those sessions, its `sessionDates` field records the exact dates covered. This prevents a calendar switch from treating a previously skipped session as downloaded.
