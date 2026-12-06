# Strategy statistics

Append one dated entry per Sloped Lines research run. Record the exact variant and baseline, ticker/window, candle provenance, net strategy return, buy-and-hold, drawdown/trades, validation status, and any preset change. A variant that improves on the incumbent but trails buy-and-hold is not a saved best.

## 2026-12-02 — Sloped Lines: one extra confirmation candle

**Decision: no presets changed.** Compared the saved AAPL preset (standalone defaults elsewhere) with the same settings plus `confirm_candles=1` instead of `0`. This was exploratory, not holdout validation.

| Ticker / window | Baseline net | Variant net | Buy-and-hold gross | Max drawdown, baseline → variant | Trades, baseline → variant |
| --- | ---: | ---: | ---: | ---: | ---: |
| AAPL, 2024-12-03–2026-11-30 (499 bars) | -17.52% | -3.10% | +47.06% | -26.55% → -23.44% | 75 → 59 |
| AAPL, saved window 2025-09-26–2026-09-25 (251 bars) | -4.82% | -2.44% | +34.01% | -19.24% → -18.35% | 40 → 30 |
| GOOGL, 2024-12-03–2026-11-30 (499 bars) | 0.00% | 0.00% | +73.48% | 0.00% → 0.00% | 0 → 0 |
| SNDK, 2025-02-24–2026-11-19 (439 bars) | 0.00% | 0.00% | +1453.83% | 0.00% → 0.00% | 0 → 0 |
| AMZN, 2024-12-03–2026-11-30 (499 bars) | 0.00% | 0.00% | +21.22% | 0.00% → 0.00% | 0 → 0 |

The AAPL saved-date replay matched the recorded benchmark (+34.01%) but **did not reproduce** the recorded strategy return (+49.01%). The original candle snapshot was not available in the local store. This run does not establish why the return differs. SNDK used the current Sandisk listing only; the provider returned six trailing sessions with no OHLC data, so the test ends at the last complete session. GOOGL, SNDK, and AMZN default runs produced no trades; treat those comparisons as baseline diagnostics, not validation of the confirmation rule.

**Independent archive check:** On the older AAPL chart export (2024-09-23–2026-09-22, 501 bars), the same comparison moved from +7.53% to +13.74% net (+6.21 percentage points), still below +50.24% gross buy-and-hold. Max drawdown went from -20.17% to -18.50%; trades fell from 70 to 58. This archive overlaps the other windows and is not a holdout.

**Method:** Engine revision `ce0baa9`, direct `strategies/sloped_lines/sloped_lines_strategy.py::run_backtest`, long-only, $10,000 starting capital, compounding, 0.10% commission plus 0.05% slippage per side. The engine reports close-to-close buy-and-hold before costs and trade-based (not daily marked-to-market) drawdown. No result is close enough to buy-and-hold for that cost distinction to change the decision. Yahoo daily candles used `America/New_York` sessions, OHLC adjusted by `Adj Close / Close` and rounded to four decimals. The chart check extracted OHLC and volume from the embedded `CANDLES` and `VOLUME` arrays in `strategies/sloped_lines/sloped_lines_chart_AAPL_2y.html`; adjustment basis was not independently verified. Sources are identified below; hashes identify inputs but are not a substitute for retaining snapshots.

| Input | SHA-256 of normalized candle JSON |
| --- | --- |
| AAPL exploratory | `914ca9b91eee02f13bd73894a85d80347eb1c68d9ba650852d277a4997fcd9a2` |
| AAPL saved-window replay | `05c514cf71e41d641f260858ea7248004d1d65c13a54c37dc28f46583a0d79bb` |
| GOOGL | `74eb02e7fdcabf1696094118a787330446ab4a255abb7a9cd30409321a3de6be` |
| SNDK | `350c168bdd530a04d66e0a2529b00f1b0b3dda024120631d244d94a341e4d06c` |
| AMZN | `33a020177e4d28f00027f0fc405b7cb2bab6e9e50375582c9a3a840c47b81959` |
| AAPL chart export | `f6456cb345448106a707f46e6cb30d91e27c1c85b0d457a5aae3ba54c3ceea2d` |

**Next:** Check the dashboard/default parameter path so the three non-AAPL symbols have a meaningful trading baseline. Freeze inputs and reserve an untouched test window before testing anchor spacing or ATR-normalized breakout clearance. Do not use the windows above as fresh holdouts.
