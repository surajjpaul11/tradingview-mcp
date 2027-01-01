# Strategy research sign-off

Check an item only after implementation, verification and explicit user approval. Record the approved scope and date here. Approval of research features never authorizes orders.

- [ ] Expand historical data and improve backtest accounting.
- [ ] Build the strategy compatibility heatmap.
- [ ] Implement automated losing-trade investigation.
- [ ] Add Monte Carlo risk simulations.
- [ ] Build the multi-objective strategy optimizer.
- [ ] Integrate the AI trading copilot.

- [ ] 7. Version and validate historical market data.
- [ ] 8. Track experiments, failures, inputs and results.
- [ ] 9. Calculate risk and benchmark statistics.
- [ ] 10. Run rolling validation with a final evaluation block.
- [ ] 11. Simulate shared-capital portfolios.
- [ ] 12. Analyze stock, sector and strategy correlations.
- [ ] 13. Stress-test portfolios and execution assumptions.
- [ ] 14. Incorporate point-in-time fundamentals.
- [ ] 15. Generate time-safe research features.
- [ ] 16. Compare linear and LightGBM stock rankings.
- [ ] 17. Monitor model performance and drift.
- [ ] 18. Compare conditional strategy selection with fixed rules.
- [ ] 19. Expose saved research to the AI copilot.
- [ ] 20. Track shadow portfolios without orders.

## Strategy Health 2 review · January 1, 2027

All 20 features have initial implementations. Individual approvals remain pending. The review covered scanner health comparisons and next-open fills (`f84c79e`), then research, portfolio simulation, experiment tracking and MCP reports (`f44edb1`).

Created a separate worktree for `feature/strategy-health-2` at `f44edb1`. Installed dependencies from the lockfiles with fresh downloads. The Python 3.12.13 environment (`.venv`) passed `uv pip check` for 78 packages. npm installed 25 packages and `npm ls --depth=0` passed.

### Tests run today

| Command | Result |
| --- | --- |
| `.venv/bin/python -m unittest tests.test_opportunity_service tests.test_research tests.test_portfolio_lab -q` | 16 passed. The optional LightGBM and GS Quant comparison was skipped. |
| `npm run test:charts:unit` | 4 JavaScript and 3 Python tests passed. |
| `node tests/opportunity_health_ui.mjs` | Passed |
| `node tests/research_ui.mjs` | Passed |
| `node tests/lab_ui.mjs` | Passed |

The full Python suite was not run today. See [Portfolio lab](PORTFOLIO_LAB.md) for the optional validation setup.

### Proposed next steps

1. Sync with `origin/develop`. At review time this branch was 2 commits ahead and 79 behind. A merge preview found conflicts in `.gitignore` and `src/tradingview_mcp/ui/static/index.html`. No merge was performed.
2. After integration, run the full suite and optional model comparison. Check next-open fills, fees, shared cash and whether later prices can affect earlier decisions.
3. Add continuous monitoring for deteriorating strategy performance, regime changes and model drift.
4. Record new signals and simulated fills in a persistent shadow portfolio. Compare forward results with historical expectations without placing orders.
5. Connect the strategy improvement loop from develop and evaluate candidate changes on data held out from optimization.

## Portfolio lab · December 29, 2026

Items 7–20 have first implementations and await user review. See [Portfolio lab](PORTFOLIO_LAB.md) for repro steps, assumptions and boundaries. All approvals remain pending. Research review is separate from broker authorization.

| Items | Implementation and verification | Approval |
| --- | --- | --- |
| 7–8 | SHA-256 snapshots in local SQLite. Replayed a stored study without fetching, recorded failed input and recovered a failed optional-model run. | Pending |
| 9–10 | Benchmark risk and chronological folds. Checked beta against GS Quant, tail loss and drawdowns against fixtures, then changed later prices to check preceding results. | Pending |
| 11–13 | Daily shared-cash simulator, paired correlations and synchronized stress paths. Tested fees, delayed fills, exposure, 2020/2022 historical coverage and missing periods. | Pending |
| 14–15 | User-supplied dated fundamentals, sector map and features. Tested disclosure-date boundary and missing-session rejection. | Pending |
| 16–18 | Ridge and optional LightGBM, rolling diagnostics and a regime selector. Replayed both models with a saved snapshot and compared technical and passive baselines. | Pending |
| 19–20 | Read-only MCP history and reports. API, MCP and Chrome tests exercised saved studies, portfolio curves and replay. No external AI session or live broker test. | Pending |

## Original six features · December 24, 2026

Items 1–6 have a first implementation in the Strategy research page and are awaiting individual sign-off. The existing scanner and trading routes keep their previous behavior. Open Strategy research from the dashboard and run a scan, then select a heatmap cell.

| Item | Implemented scope | Verification | Approval |
| --- | --- | --- | --- |
| 1 | Daily 1/2/5/10 years, hourly 1/2 years. Next-open execution, 0.15% per side, fractional units, all available capital, close marks including open positions. | Live AAPL 10y daily (2,512 bars) and 1y hourly (1,743 bars). Offline gap, fee, drawdown, invalid order of dates and cutoff tests. | Pending |
| 2 | Up to ten symbols per scan, six strategies, one interval at a time. Color represents full-period price return with sparse samples muted. | Chrome tested six MELI cells, detail changes, partial data failure and hourly range guard. Five-stock snapshot exercised 30 pairs. | Pending |
| 3 | Loss counts and mean net returns by price relative to the trailing 20-bar mean, five largest losses and opening gaps. | Fixture with two losses and one gain, ordering and group totals. Chrome checked MELI detail. | Pending |
| 4 | 1,000 reproducible 30-trade paths, circular blocks of three, minimum 20 closes. | Constant-loss analytical drawdown, repeatability, sparse-history guard and Chrome display. | Pending |
| 5 | Three settings for one parameter per strategy. Maximize return and minimize drawdown on first 70% with 10+ closes. Compare against default in final 30%. | Changing later prices preserved training scores and frontier membership. Sparse samples excluded. | Pending |
| 6 | Read-only research_copilot MCP tool and dashboard-generated prompt for a connected assistant. | FastMCP tool call with saved MELI candles and browser prompt selection passed. External AI conversation untested. | Pending |

## Boundaries

The research engine handles RSI, Bollinger, MACD, EMA cross, Donchian and Supertrend. Each cell is an independent long-only backtest. It does not pool portfolio capital, include dividends, reconcile broker fills or change the legacy backtester. The hourly timestamps are UTC. Requested history may exceed available provider history. Check actual dates in the detail view.

The test starts flat with prior indicator history. A position signaled before the test is excluded. Full-period results, loss groups and simulations include training trades. Trade-close simulation drawdowns exclude intratrade moves. A frontier label measures a sample trade-off and cannot establish future profitability. Loss groups are descriptive.

The AI client must use the MCP server from this checkout. Paste the generated prompt into that client to run the analysis again. A new fetch may produce different results. The page does not provide embedded chat or voice control.

## Repeat verification

From this checkout with Python and npm dependencies installed and Chrome available, run these commands.

```sh
uv run python -m unittest discover tests
node tests/research_ui.mjs
node tests/opportunity_health_ui.mjs
node tests/lab_ui.mjs
npm run test:charts:unit
```
