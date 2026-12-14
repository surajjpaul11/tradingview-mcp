# Persistent candle history

Yahoo Finance supplies stock/ETF history and most backtest data. Hyperliquid
supplies crypto history; its browser WebSocket continues providing live updates.
TradingView Screener remains a separate source for screening and indicators.

Historical requests from both chart pages and shared MCP backtest/scanner code
are automatically stored in SQLite. No ticker registration is required. A new
resolution creates a separate series; wider ranges download missing coverage.
Adjusted Yahoo chart data and raw research prices are deliberately isolated.
Standalone strategy scripts with their own download functions are unchanged.

## Location and schema

The default is `~/.tradingview-mcp/market_data.sqlite3`: one database shared by
every checkout and worktree, outside the repository and git. Set
`MARKET_DATA_DB_PATH` to an absolute path to use another file. Keep SQLite on a
local filesystem: WAL is not intended for network filesystems. Docker Compose
mounts a named volume at `/app/market-data`, which also holds `trades.db`.

Trades use the same approach: `~/.tradingview-mcp/trades.db` is shared by every
checkout and worktree, and `TRADES_DB_PATH` overrides it. It holds backtest-seeded
trades plus paper and live trades, and the daily Alpaca sync reconciles it.
Both databases get a daily SQLite-backup copy in `~/.tradingview-mcp/backups/`
(newest 7 kept), taken by the 16:00 Alpaca sync job and when a dashboard starts.

Several UI/MCP processes may use the file at once (WAL, 30 second busy timeout,
cross-process refresh leases). A process refuses to open a database written by a
newer schema version (`PRAGMA user_version`) instead of modifying it; update that
checkout. Older checkouts that predate the shared default still use their own
`data/market_data.sqlite3` unless `MARKET_DATA_DB_PATH` is set.

Backups: when the application opens the database and the newest backup is more
than a day old, it writes a copy with SQLite's online backup API to
`<database folder>/backups/` and keeps the newest seven. To back up by hand use
the SQLite CLI `.backup`; copying only the main file while WAL is active is unsafe.

| Table | Identity / purpose |
|---|---|
| `candle_series` | Provider, symbol, interval, session and price basis; active generation and provider timezone |
| `candles` | `(series_id, generation, time)`; OHLCV, finality, fetch time and original normalized payload |
| `fetch_coverage` | Successful query intervals, check times and provider limitations |
| `fetch_state` | Durable refresh leases, error/cooldown state and last attempts/successes |
| `candle_snapshots` | Content-addressed immutable datasets with source/window/origin provenance |
| `snapshot_candles` | Independent copies of the snapshot's candles |
| `saved_best_runs` | Preset fingerprint, snapshot, engine revision, costs and expected/observed results |

A period such as `1y` is a request window, not a series key. Times are true UTC
Unix seconds; exchange-local `date` labels remain compatible with the existing
strategy engines. Prices use SQLite REAL, retaining existing adapter rounding.

## Refresh and failure behavior

Current history becomes stale after 60 seconds; closed windows after one day.
Covered reads return immediately while background workers refresh overlapping
recent bars. Wider chart requests can return explicitly incomplete history while
fetching the missing range. Strategy calculations reject incomplete coverage.
Identical cold requests share a cross-process lease. Yahoo downloads are serialized
across processes using the same database. Crashed leases expire after 180 seconds.

Failures preserve previously published data and create a provider cooldown,
starting at 60 seconds and increasing to 15 minutes; numeric Retry-After values
are honored. Cold failures return HTTP 503 with Retry-After instead of empty
successful charts. Explicitly closed US sessions can have successful empty
coverage; an entirely empty backtest window is rejected. Hyperliquid's retention
limits are reported and incomplete backtests are refused.

Every publication creates an immutable generation. A completed adjusted overlap
that changes triggers a full covered-range rebuild before publication. Accessed
series receive a full audit at least weekly. Refreshes are demand driven while
the application is running, not a separate scheduled process. After each
publication, superseded generations are deleted once they are not among the three
newest and were replaced more than an hour ago, so pinned revisions keep working
for follow-up requests without the file growing with every refresh.

Existing candle response shapes and query parameters remain available. Responses
add `data_status` with source, last refresh, data-through time, completeness,
staleness, refresh state, errors and a `data_revision`. Pass that revision to
statistics/trades/overlay endpoints to use the same immutable dataset. Revision
and snapshot IDs must match the requested source, symbol, interval and session.

## Saved Best

Explicit Saved Best loading requests `capture_snapshot=true` on the existing
best-parameters endpoint. Legacy presets receive a **reconstructed** snapshot on
first explicit load, using available candles and their recorded window (or the
current requested period when no original window exists). The original recorded
performance is preserved alongside the new observed result. A reconstruction
cannot recover missing original provider data.

New `set_best_parameters` calls with performance require the original `candles`
and `backtest_window` and capture an **original** snapshot before publishing the
preset. Supply `observed` metrics and `costs` from the run as well. Parameter-only
records without supplied candles fetch current history and are marked reconstructed. Loading passes `snapshot_id` and captured dates
through candles and strategy requests; background refreshes cannot change it.
A strategy-source hash identifies the engine; the UI flags later engine changes.
Snapshots freeze inputs, not strategy code or its outputs.
