# TradingView MCP — Project Memory

## Start here

Read [Project Context](docs/PROJECT_CONTEXT.md) for the architecture, entry points, and test commands, and [AGENTS.md](AGENTS.md) for repo conventions.

## Last reviewed checkout

- Branch `merge-leftovers`, starting commit `ce0baa9`; the working tree was clean before this documentation update. Recheck branch and status when resuming.
- Recent history integrated Hyperliquid chart work, sector rotation research, and Sloped Lines review/testing. Liquidity & Capitulation Exhaustion was also registered in the shared backtest engine.
- This was an orientation pass, not a strategy or deployment audit. No implementation task was selected. For the next change, check the relevant registry, UI, and tests.

## Historical strategy highlights
1. **Smart Hold** — VIX-based smart buy & hold; exits on confirmed downturns, re-enters at peak fear. Adaptive volatility exit sensitivity (ATR-classified).
2. **Curved Channels** — Polynomial regression channel strategy with interactive visualizer.
3. **EMA 21** — EMA 21 crossover strategy with interactive UI dashboard.
4. **Enhanced Straight Lines** — Channel bounce strategy with volume-weighted sizing, trend hysteresis, and dynamic capital sizing.
5. **Straight Line** — Trendline break strategy.
6. **VWMA 17** — VWMA 17 strategy with ATR-based SL/TP and adaptive ER trend filter.
7. **Higher Highs MTF** — Multi-timeframe higher highs structure strategy with adaptive ER trend filter.
8. **Buy and Protect** — Protective strategy implementation.
9. **Volatility Harvester** — Multi-symbol volatility strategy with indicators, engine, metrics, and backtest pipeline.

## Infrastructure
- **Backtesting engine** with per-strategy JSON result output and interactive HTML chart generation
- **Live trade execution** via Bitget (crypto) and Alpaca (equities)
- **Signal detection** with SQLite trade journal for tracking
- **Shared visualizer** (`strategies/visualize.py`) using TradingView Lightweight Charts CDN

## Development
- Use the current branch and worktree as the starting point; do not infer branch ownership or merge status from older notes.
- User is actively iterating on and fine-tuning trading logic across strategies
