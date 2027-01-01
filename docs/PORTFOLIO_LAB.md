# Portfolio lab

Open **Portfolio lab** from the Trade Visualizer or visit `/static/lab.html` on the local dashboard. The original Strategy research page evaluates individual positions. The portfolio lab separately simulates concurrent positions. Both log studies locally. No orders are sent.

## Run and review

1. Supply 2–10 US symbols and two, five or ten years. Start with the default linear model. LightGBM is optional. Provide a research question before changing settings.
2. Optionally supply sector labels and point-in-time filings. Use uppercase symbols, decimal ratios and the public release date. The following is illustrative input only.

```json
{"AAPL":"Technology","NVDA":"Technology"}
```

```json
{"AAPL":[{"available":"2024-02-02","margin":0.2,"debt_equity":1.1}]}
```

3. Run the study. Compare the test equity curves, costs, exposure, final validation gap, missing data and observation counts. Choose **View saved** for the original results. **Repeat saved run** uses original prices and inputs with current code. Each attempt gets a new identifier. The signed-off feature list lives exclusively in IMPLEMENTATION_CHECKLIST.md.
4. The copilot prompt can be pasted into a connected MCP client. Use `research_history` and then `research_report(run_id, section)` to read saved reports. The connected model can read user-supplied metadata. Avoid putting secrets in it.

## Data and methodology

- The scanner and legacy engines keep their existing fill rules. The lab uses Yahoo quote OHLCV on the provider's split basis, excluding dividends. SPY supplies the calendar and benchmark. The start moves forward to the newest listing. Unordered, invalid or missing bars within the common calendar fail the study. Missing SPY sessions across every series cannot be detected from SPY alone.
- Users supply the watchlist. There is no historical universe reconstruction, delisting feed or automatic filing retrieval. Results may suffer from survivorship and selection bias. Rankings use completed dates only. Reported figures apply from the first session strictly after publication and carry forward until replaced. No values are inferred from current statements. A presence indicator separates missing ratios from real zeros. Sector mapping is static and used for diagnostics only.
- Each strategy starts with one dollar and fractional shares, selling first and scaling purchases to available cash. Costs are 0.15% per side. A signal after the close trades at the following open. Positions are marked at each close. No tax, interest, volume cap or partial fills. SPY is a frictionless price benchmark. Equal hold and equal rebalance pay the same costs as models. Costs, cash and traded notional are expressed per initial dollar.
- Technical portfolios rebalance when their active set changes. When all are flat the portfolio holds cash. Model portfolios select the top half of the watchlist rounded down, capped at three names. Targets are equally weighted with a 50% cap per name at rebalance. A single pick leaves half in cash. Weights may drift after a rebalance. Regime selection uses the highest historical arithmetic mean of six strategies over matching SPY 20-session trend signs within 120 preceding sessions, requiring 20 matches. All choices use historical information only. No tuned model is promoted automatically.
- Features include 5/20-day momentum, relative momentum, price versus trailing average, return volatility, relative volume, upper wick, SPY trend and filing data. Targets are five-session excess price returns from the following open through the sixth open. Sample every fifth bar. Train on expanding history ending before the validation slice (12% of the full window). Evaluate blocks covering 50–65%, 65–80% and the last 20%. Drop labels crossing split boundaries. Report scores for the train-only fit. No model tuning uses the last block. Repeated inspection or changes to the watchlist can compromise its independence.
- The last model supplies the latest forecasts. Linear importance means absolute standardized coefficient, tree importance means gain. Rank correlation omits periods with ties. Drift compares test and training means in training standard deviations. A mean shift above one standard deviation or rank correlation drop of 0.15 triggers a review warning. These heuristics do not establish degradation.
- Shadow results are historical simulations regenerated on demand. No background scheduler, forward order ledger or broker synchronization. Repeat runs on new histories may have different fold dates. The lab exposes decimal returns, annualized over 252 sessions with zero risk-free rate. Alpha is annualized arithmetic intercept. Tail estimates use the empirical lower fifth percentile and mean of returns at or below that value, expressed as losses. Underwater duration counts sessions below a previous peak, including ongoing declines.
- Correlations use adjacent 60-session windows with additional 20-session rolling steps in stored reports. Insufficient variance produces an unavailable result. Sector returns average available labeled constituents. High correlation (at least 0.8) and over 50% final ridge exposure to a sector generate warnings.
- Historical stress replays report calendar-year returns on continuous fixed strategies only when the year is covered. Monte Carlo uses 1,000 draws of 12 five-session blocks with a shared index sequence across portfolio daily returns and seed 42. The largest-position gap is an isolated 15% shock to the final largest ridge weight. Execution scenarios separately triple costs and skip every fifth rebalance. These are sensitivity tests, not forecasts.

## Interfaces and reproducibility

`POST /api/lab/run` accepts symbols, period, optional sectors, filings, trees, hypothesis and a saved snapshot hash. On replay, the snapshot determines the market and filing inputs. `GET /api/lab/runs` lists 50 recent runs. `GET /api/lab/runs/{id}` returns one report. Store local data in `data/research.sqlite` separately from trades. Treat the database as private and keep the dashboard on a trusted network. Snapshots are compressed and content-addressed. The code marker includes Git HEAD and a hash of service sources. Back up the database before removing a worktree.

The default model uses NumPy supplied by the project's locked data stack. For optional comparisons use an isolated project environment with `uv run --with-requirements requirements-ml.txt python -m tradingview_mcp.ui.launcher`. macOS LightGBM requires an OpenMP runtime. For GS Quant verification add `--with-requirements requirements-analytics.txt` and set LAB_OPTIONAL=1. Neither external service credentials nor a Qlib dataset are required.

Run `python -m unittest discover tests` in the project environment. Run `node tests/lab_ui.mjs` after installing npm dependencies and Chrome. The browser test uses frozen market data.

Export a saved study with `python scripts/export_lab_report.py 3 my-report.html`, replacing 3 with a completed portfolio run ID. The standalone file includes the experiment metadata and hypothesis. Review before sharing. It refuses to overwrite an existing file.
