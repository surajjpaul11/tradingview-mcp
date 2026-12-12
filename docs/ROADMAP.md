# Roadmap: future enhancements

Ideas that have been agreed on but deliberately put off. One line per item, with a short reason.
Tick an item when it ships, and link the commit or PR. Strategy and UI ideas stay in
`line-strategy-enhancements.md` and `ui-enhancements.md`. This file covers infrastructure and tooling.

## Data and backups

- [ ] **Off-site backup of the shared market database** (`~/.tradingview-mcp/market_data.sqlite3`).
  Why: the live file and its daily backups sit in the same folder on one Mac. A disk failure or a wrong delete would lose
  the candle snapshots and Saved Best runs. Options: a nightly copy to Dropbox or iCloud Drive, or Time Machine.

## Tests

- [ ] **Dashboard main UI smoke test on fixed data.** Why: `tests/dashboard_ui_smoke.mjs` still reads live candles and
  expects exact Saved Best values (SPY +17.07%), so it fails whenever the data changes. Fix it by mocking its API calls the
  way the chart smoke tests do, or by checking in a small fixture database.
- [ ] **Fix BUG-013 (Saved Best badge stays on the previous ticker after a data-revision error).** Why: seen while debugging the
  test above. After switching AAPL to SPY, a request failed with "Requested data revision does not cover this window"
  and the badge kept showing AAPL. It may be a real app bug.
- [ ] **Chart smoke tests: stop using fixed ports 8001–8004.** Why: running dashboards use 8000–8003, which leaves one
  free port. Ask the OS for a free port instead, as `dashboard_ui_smoke.mjs` does.
