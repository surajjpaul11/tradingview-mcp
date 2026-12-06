# TradingView MCP — Project Context

This checkout combines a Python FastMCP server for market analysis and strategy research, a separate web dashboard and chart workspace, and an execution layer with broker adapters. It is not just a TradingView connector: the typical workflow is to screen symbols, load candles, backtest or compare strategies, and inspect trades and charts before considering execution.

## Where to start

| Area | Source of truth |
| --- | --- |
| MCP tools and transports | [`src/tradingview_mcp/server.py`](../src/tradingview_mcp/server.py); `pyproject.toml` defines the `tradingview-mcp` CLI. The server supports stdio and streamable HTTP. |
| Dashboard and chart workspace | [`ui/server.py`](../src/tradingview_mcp/ui/server.py) is the FastAPI backend; [`ui/static/`](../src/tradingview_mcp/ui/static/) contains the main dashboard; [`ui/charts_src/`](../src/tradingview_mcp/ui/charts_src/) contains the separate React/Vite chart workspace using Lightweight Charts. |
| Backtesting and indicators | [`backtest_service.py`](../src/tradingview_mcp/core/services/backtest_service.py) implements single-run, comparison, and walk-forward backtests. `_STRATEGY_MAP` is the source of truth for that engine's supported strategy IDs; [`indicators_calc.py`](../src/tradingview_mcp/core/services/indicators_calc.py) contains shared indicator calculations. |
| Strategy research | [`strategies/`](../strategies/) contains per-strategy folders, standalone runners, Pine v6 ports where available, and comparison scripts. Some research strategies are not registered with the MCP backtest engine. When changing logic, check the shared engine, standalone runner, and Pine port separately rather than assuming parity. |
| Strategy presets and saved runs | [`strategy_config.py`](../src/tradingview_mcp/core/services/strategy_config.py), [`seed_backtests.py`](../src/tradingview_mcp/core/services/seed_backtests.py), and [`strategies/best_parameters.json`](../strategies/best_parameters.json). Compare results using the same candle window, adjustment basis, costs, and preset; historical results are not current performance claims. |
| Market data and opportunity scanning | TradingView Screener supplies screening data; Yahoo Finance supplies stock/ETF history and most shared backtest data; Hyperliquid supplies crypto chart history and live chart updates. See [`market-data-storage.md`](market-data-storage.md) and [`OPPORTUNITY_SCANNER.md`](OPPORTUNITY_SCANNER.md). |
| Signals and execution | [`signal_service.py`](../src/tradingview_mcp/core/services/signal_service.py) detects signals, [`execution_service.py`](../src/tradingview_mcp/core/services/execution_service.py) contains Alpaca and Bitget adapters, and [`trade_db.py`](../src/tradingview_mcp/core/services/trade_db.py) owns the SQLite trade journal. Code existing here does not imply connected accounts or active trading. |

## Development notes

- `uv sync` sets up the Python environment. `uv run tradingview-mcp stdio` starts the MCP transport; `./start.command` is the dashboard launcher. They are separate entry points.
- Start with `uv run python -m unittest discover tests` for Python validation. For JavaScript, install with `npm ci`; `npm run test:charts:unit` covers chart logic and its Python backend tests. `npm run test:ui` and `npm run test:charts:main` include browser smoke checks; see `package.json` and the scripts under `tests/` for their environment requirements. Some smoke checks use live data.
- In the project's Docker setup, follow [`mandatory_instructions.md`](../mandatory_instructions.md): bind HTTP services to `0.0.0.0` and stay within ports `8000–8004`, including any automatic port scan. This does not apply to stdio.
- Candle history and saved-run snapshots use `data/market_data.sqlite3` by default; the trade journal is separate (`data/trades.db`). Yahoo adjusted chart prices and raw research prices are kept separate. Standalone strategies may fetch their own candles and bypass the shared store.
- Use offline fixtures, mocks, or isolated test databases for ordinary development. Do not run live broker actions, start trading automations, or reconcile a real journal merely to validate a change.
- [`AGENTS.md`](../AGENTS.md) holds shared conventions and the bug-log workflow. Its early phase notes and the public README contain historical material; use the current source, manifests, and tests when they disagree about what exists.

For the last checkout reviewed and where to resume, see [`memory.md`](../memory.md).
