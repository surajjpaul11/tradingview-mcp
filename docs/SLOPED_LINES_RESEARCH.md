# Sloped Lines research backlog

Scope: historical research only, no broker actions. Start with AAPL, GOOGL (Alphabet Class A), SNDK and AMZN on daily regular-session candles.

Append every run, including exploratory runs and blockers, to [`strategy_statistics.md`](../strategy_statistics.md). Use that log to pick up the next experiment.

- [ ] Freeze a reproducible candle snapshot per symbol, with timezone, adjusted price basis, date range and costs recorded. For SNDK use only the current listing's verified history; if the holdout is too short, report insufficient history instead of promoting a preset.
- [ ] Rerun the saved AAPL preset on its original window (2025-09-26 through 2026-09-25). Its recorded 49.01% versus 34.01% buy-and-hold is historical, not a verified current benchmark. Check next-open fills and benchmark entry/exit conventions.
- [ ] Build the four-symbol baseline: buy-and-hold and current Sloped Lines preset (or documented defaults if absent). Freeze chronological development and holdout windows before testing; use walk-forward folds for repeated research and don't reuse a viewed holdout for selection.
- [ ] Test ATR-normalized breakout clearance and one-bar confirmation versus immediate signals. Check whether fewer false breakouts compensate for later entries.
- [ ] Test entry conviction using prior-bar relative volume and a broad-market trend filter, one at a time before combining.
- [ ] Test tighter and looser ATR support buffers, plus price-only vs. EMA-confirmed recovery. Review whipsaws and time spent out of rising markets.
- [ ] Test trendline selection using minimum anchor spacing and line age. Prefer stable parameter ranges over isolated grid-search peaks.
- [ ] Stress finalists with higher costs and neighboring parameter values. Report net return, buy-and-hold, next-open fill assumptions, max drawdown, and trade count by symbol.

## Promotion rule

Update only the qualifying ticker's `strategies/best_parameters.json` entry. A candidate must strictly beat **both** buy-and-hold and the incumbent rerun on identical candles, costs, accounting, and window; for new symbols use the documented default as the incumbent. Require the same two comparisons on predeclared out-of-sample data. If the existing record has a different window, preserve it unless the challenger also clears its reproducible historical comparison. Save the full parameters, performance and exact date window in the existing schema, and document snapshot, costs and holdout evidence separately. No ties, unverifiable comparisons, or failed candidates go into saved best parameters. Keep experiment notes separate so failed ideas aren't repeated.

For each qualifying promotion, record the old and new returns, buy-and-hold, and validation evidence in `strategy_statistics.md`. Commit the validated preset and its statistics entry together, without staging unrelated changes. Push the commit to `origin/research/sloped-lines-optimization` without force and report the commit and push outcome. If the destination or write access is unconfirmed, report the blocker rather than guessing or claiming a push succeeded.
