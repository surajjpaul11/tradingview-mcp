# UI Enhancements Plan — Strategy Backtest Workbench

**Branch:** `gemini-updates-reivew-and-enhacements`  
**Target Areas:** `src/tradingview_mcp/ui/server.py`, `src/tradingview_mcp/ui/static/{index.html,style.css,app.js}`, `src/tradingview_mcp/ui/charts_src/`

---

## Executive Summary

The Trade Visualizer currently combines a strong data/charting core (SQLite candle & snapshot store, market-session filtering, Lightweight Charts overlays) with an overloaded header layout and an incomplete backtest evaluation surface. Users can see candlestick overlays and 5 top-level KPIs, but cannot inspect an equity curve, drawdown profile, or trade-by-trade ledger without reading raw JSON.

This plan outlines a 4-phase upgrade to bring the UI up to professional trading platform standards (TradingView Strategy Tester / QuantConnect).

---

## Phase 1: Data Integrity, Cost Controls & Dead-Code Cleanup

### 1.1 Fix `BUG-009` in `/api/stats` (`src/tradingview_mcp/ui/server.py`)
- **Problem:** `api_stats()` currently reconstructs `winning_trades` as `int(tot_trades * (wr / 100.0))` from an already rounded `win_rate_pct`, causing off-by-one counts (e.g., 15 instead of 16 on AAPL).
- **Fix:** Return exact `winning_trades`, `losing_trades`, `profit_factor`, `max_drawdown_pct`, `expectancy_pct`, `avg_gain_pct`, `avg_loss_pct`, and `sharpe_ratio` directly from the strategy engine result.
- **Add Equity Series Endpoint / Payload:** Include a bar-level (or daily) `equity_curve` (`[{time, strategy_equity, bnh_equity, drawdown_pct}]`) in `/api/stats` (or a dedicated `/api/backtest-report` endpoint) so the frontend can plot performance over time.

### 1.2 Expose Commission & Slippage Controls
- **Problem:** `activeSlopedCosts` in `app.js` is hardcoded to `{ commission_pct: 0.1, slippage_pct: 0.05 }`.
- **Fix:** Add editable **Commission (%)** and **Slippage (%)** inputs in the Strategy Sizing & Costs section and pass them on all `/api/trades`, `/api/stats`, and `/api/trendlines` calls.

### 1.3 Debounce & Request Batching
- **Problem:** Every checkbox/dropdown change immediately fires 3–4 parallel API requests (`/api/candles`, `/api/trades`, `/api/stats`, `/api/trendlines`).
- **Fix:** Add a `250ms` debounce on parameter changes plus an **Auto-Apply / Run Backtest** toggle so users can adjust multiple parameters before triggering a server run.

### 1.4 Remove Dead `advChart` Code (`src/tradingview_mcp/ui/static/app.js`)
- **Problem:** `app.js` still maintains `initAdvChart()`, `updateAdvDashboard()`, and `#adv-chart` / `#adv-loading` references even though `index.html` now renders Volume/RSI/VIX on `#tv-chart`.
- **Fix:** Remove unused `advChart` functions and globals to eliminate confusion and reduce bundle size.

---

## Phase 2: Layout & Information Architecture Overhaul

### 2.1 Slim Down `.topbar` (`static/index.html`, `static/style.css`)
- **Problem:** `.topbar` currently holds 20+ strategy-specific checkboxes/dropdowns and the `sloped-reentry-row`, pushing the stats row and chart below the fold on laptop screens.
- **Fix:** Restrict `.topbar` to global workspace context only:
  1. Brand & Navigation (`/`, `/opportunities`, `/charts`)
  2. **Searchable Ticker Combobox** (replace native `<select id="ticker-select">` with type-to-filter input grouped by Equities / ETFs / Crypto)
  3. **Strategy Selector** (including `straight_line` or clearly labeling it alongside `sloped_lines`)
  4. **Trading Window** selector + **Market Refresh Status** pill
  5. **Saved Best** preset button & status badge

### 2.2 Grouped Collapsible Strategy Parameters Drawer
- Move all strategy-specific parameters out of `.topbar` into a collapsible right-hand (or left-hand) **Strategy Inspector Drawer** (matching the pattern started in `charts_src/components/StrategyDrawer.jsx`), organized into 4 collapsible accordion groups:
  1. **Trendline Geometry:** `pivot_lookback`, `anchor_source`, `validation_boundary`, `trendline_tolerance`, `min_anchor_bars`, `line_angle` (Minimum anchor move %), `use_wick`, `staggered_lines`, `adaptive_tightening` (+ confirmation/ATR margin)
  2. **Entry & Breakout Triggers:** `confirm_candles`, `full_candle`, `line_breakout_buy`, `gap_up`, `inverse_color_trigger`, `reentry_mode` + 4 recovery checkboxes
  3. **Stops & Exit Protection:** `stop_loss_mode`, `entry_barrier_sell`, `peak_reclaim_full_candle`, `gap_down`
  4. **Position Sizing & Costs:** `initial_capital`, `compounding`, `commission_pct`, `slippage_pct`, `trendline_labels`

---

## Phase 3: TradingView-Style Backtest Workbench (Bottom Panel)

Add a resizable, collapsible bottom panel beneath `#chart-workspace` with three tabs:

### 3.1 `Overview` Tab
- **Synchronized Equity & Drawdown Chart:** Two stacked Lightweight Charts (or synchronized panes) plotting:
  - Strategy Equity ($) vs. Buy & Hold Equity ($)
  - Underwater Drawdown (%) shaded area below `0%`
- **Expanded KPI Grid (2 rows):**
  - Row 1 (Returns): Net P&L ($), Net P&L (%), Buy & Hold (%), Alpha vs. B&H (%), Final Capital
  - Row 2 (Risk & Quality): Max Drawdown (%), Profit Factor, Sharpe Ratio (bar-level), Win Rate (%), Expectancy (%), Total Trades (Long / Short)

### 3.2 `List of Trades` Tab
- **Sortable Execution Table:** Columns for `#`, `Side`, `Entry Date`, `Entry Price`, `Exit Date`, `Exit Price`, `Exit Reason`, `Shares`, `Costs ($)`, `Net P&L ($)`, `Net P&L (%)`, `Cumulative Balance ($)`, `Hold Duration`.
- **Chart Sync:** Clicking any row pans/zooms `#tv-chart` to center on `[entry_time, exit_time]` and highlights the entry/exit candles and active trendline.
- **CSV Export:** One-click export of the filtered trade ledger.

### 3.3 `Performance Breakdown` Tab
- **Exit Reason Attribution:** Horizontal bar/summary showing count and net P&L contribution by exit reason (`support_break`, `atr_stop_buffer`, `entry_barrier_break`, `gap_down`, `end_of_data`).
- **Monthly / Yearly Return Heatmap:** Compact grid of monthly returns vs. Buy & Hold to expose regime dependence.

---

## Phase 4: Chart Readability & Workspace Consolidation

### 4.1 Compact Markers + Floating Crosshair Inspection HUD
- **Problem:** Stacked multi-line marker text covers candles on dense 30m/1h charts.
- **Fix:**
  - Default markers to compact symbols (`▲`, `▼`, or `2x ▲` when consolidated) with an optional **"Verbose Marker Labels"** toggle.
  - Render a compact **Floating Inspection HUD** in the top-left of `#tv-chart` that updates on crosshair hover, showing: OHLCV, active trendline price/slope, and full trade details (entry/exit reason, shares, net P&L, balance after) when hovering a trade bar.

### 4.2 Consolidate `/` and `/charts`
- Long-term, migrate the remaining `/` dashboard features (Market Refresh Status, Opportunity link, Backtest Bottom Panel, and Volume/RSI/VIX panes) into `src/tradingview_mcp/ui/charts_src/` so there is a single React + Vite frontend instead of two diverging UIs (`static/app.js` vs `charts_src/`).

---

## Verification & Acceptance Criteria
- `npm run test:ui` (Playwright smoke suite) passes with zero browser console errors across Regular/Advanced modes, fullscreen/minimize, and Saved Best preset loading.
- `npm run charts:build` and `npm run lint` pass cleanly.
- Python API tests verify exact `winning_trades` / `losing_trades` counts (`BUG-009`), custom `commission_pct` / `slippage_pct` propagation, and non-blocking loading states.
