# Trading Strategies

Detailed documentation for all backtest strategies in this project.

Every custom strategy gets two files with the **same filename**, different extensions:
- `.py` — Standalone Python implementation (runs independently, includes own indicators + data fetching + CLI)
- `.pine` — TradingView Pine Script v6 equivalent (for use in TradingView's native platform)

---

## Built-in Strategies (6 total, MCP server)

These ship with the upstream project and live in `backtest_service.py`. All are **long-only**.

| Strategy | Type | Description |
|----------|------|-------------|
| `rsi` | Mean reversion | Buy RSI < 40, sell RSI > 60 |
| `bollinger` | Mean reversion | Buy at lower band, sell at middle band |
| `macd` | Momentum | Buy MACD golden cross, sell death cross |
| `ema_cross` | Trend following | EMA 20/50 crossover |
| `supertrend` | Trend following | ATR-based Supertrend trend flip |
| `donchian` | Breakout | Donchian channel breakout (Turtle Trader style) |

---

## VWMA 17 Strategy

**Files:** `strategies/vwma17_strategy.py` | `strategies/vwma17_strategy.pine`
**Type:** Trend following | **Sides:** Long + Short | **MCP key:** `vwma17`

### How It Works

Uses a 17-period Volume Weighted Moving Average with an adaptive trend filter based on the Kaufman Efficiency Ratio.

**Entry:**
- Long: close crosses above VWMA(17) AND close is above the active SMA
- Short: close crosses below VWMA(17) AND close is below the active SMA

**Exit:** ATR-based stop loss (1.5x ATR) and take profit (2.0x ATR)

**Adaptive Trend Filter (Efficiency Ratio):**
The Kaufman ER measures how "efficient" price movement is: `|net change| / sum(|bar-to-bar changes|)`. A value near 1.0 means strongly trending; near 0.0 means choppy/sideways.

- ER > 0.3 (trending) -> uses SMA(200) as trend filter (slower, avoids whipsaws)
- ER <= 0.3 (choppy) -> uses SMA(100) as trend filter (faster, catches shorter moves)

### Default Parameters

| Parameter | Value | Description |
|-----------|-------|-------------|
| `vwma_length` | 17 | VWMA period |
| `atr_length` | 14 | ATR period for SL/TP |
| `atr_multiplier` | 1.5 | Stop loss = entry +/- ATR * this |
| `tp_multiplier` | 2.0 | Take profit = entry +/- ATR * this |
| `er_period` | 50 | Efficiency Ratio lookback |
| `er_threshold` | 0.3 | Above = trending regime |
| `sma_trending` | 200 | SMA period in trending regime |
| `sma_choppy` | 100 | SMA period in choppy regime |

### Usage

```bash
# Via MCP
backtest_strategy(symbol="BTC-USD", strategy="vwma17", period="2y")

# Standalone
python strategies/vwma17_strategy.py --symbol BTC-USD --period 2y
python strategies/vwma17_strategy.py --symbol GDX --period 1y --er-period 50 --er-threshold 0.3
```

---

## Higher Highs Strategy

**Files:** `strategies/higher_highs_strategy.py` | `strategies/higher_highs_strategy.pine`
**Type:** Multi-timeframe structure | **Sides:** Long + Short (or long-only with `--long-only`) | **MCP key:** `higher_highs`

### How It Works

A multi-timeframe market structure strategy that detects trends via swing point analysis on a higher timeframe and times entries on lower timeframe pullbacks.

**Structure Detection (HTF):**
- Bullish = 3+ consecutive higher highs AND higher lows
- Bearish = 3+ consecutive lower highs AND lower lows
- A 3% tolerance is applied so minor noise dips don't break structure (e.g., a swing low that dips 2% below the prior still counts as a "higher low")

**Entry (LTF pullback confirmation):**
- Long: HTF is bullish + a new LTF higher low is confirmed
- Short: HTF is bearish + a new LTF lower high is confirmed

**Exit Mechanisms (3 layers, structure + exhaustion by default):**

1. **HTF Structure Flip** — Exit long when HTF flips to bearish (3+ LL/LH confirmed), exit short when bullish. This is a full structure flip, not a single break.

2. **Trend Exhaustion Detector** — A composite signal requiring 2 out of 3:
   - *RSI Divergence:* Price makes new high but RSI makes a lower high (bearish divergence for longs; inverted for shorts)
   - *Volume Dry-up:* Volume MA drops below 80% of the peak volume MA during the move
   - *ATR Spike:* Current ATR exceeds 2x the average ATR (blow-off top / capitulation)

3. **ATR Trailing Stop** (optional, disabled by default) — When enabled, an ATR-based trailing stop that only activates after a configurable profit threshold. Enable with `--trail-enabled`, optionally with `--min-profit-to-trail 5.0` to only trail after 5% profit.

**Re-entry:** After any exit, the strategy can re-enter if HTF structure re-establishes.

### Exit Variant Comparison (SPY/DIA/QQQ, 2y, long-only)

| Variant | SPY | DIA | QQQ | Avg |
|---------|-----|-----|-----|-----|
| 5x ATR trailing stop | -0.79% | +1.98% | +8.13% | +3.11% |
| Trail after 2% profit | +1.83% | +4.95% | +7.20% | +4.66% |
| **No trail (struct+exhaust) [DEFAULT]** | **+7.56%** | **+6.18%** | **+10.65%** | **+8.13%** |
| No trail, activate at 5% | +6.30% | +6.18% | +11.71% | +8.06% |

The no-trailing default lets winners ride and avoids death-by-a-thousand-cuts from premature stop-outs in grinding bull markets.

### Default Parameters

| Parameter | Value | Description |
|-----------|-------|-------------|
| `pivot_lookback` | 5 | Bars left/right for swing point detection |
| `min_swings` | 3 | Consecutive HH/HL or LL/LH to confirm trend |
| `htf_multiplier` | 4 | LTF bars per HTF bar (4 x 1h = 4h) |
| `interval` | 1h | Lower timeframe candle size |
| `struct_tolerance` | 0.03 | 3% tolerance for structure detection |
| `trail_enabled` | false | Trailing stop disabled by default |
| `trail_atr_period` | 14 | ATR period (when trailing enabled) |
| `trail_atr_mult` | 5.0 | Trailing stop distance in ATR multiples |
| `rsi_period` | 14 | RSI period for exhaustion detection |
| `vol_ma_period` | 20 | Volume MA period for exhaustion |
| `atr_spike_mult` | 2.0 | ATR spike threshold (current > 2x avg) |
| `exhaust_min` | 2 | Signals needed (out of 3) for exhaustion exit |

### Usage

```bash
# Standalone (defaults: struct+exhaust exits, no trailing stop)
python strategies/higher_highs_strategy.py --symbol BTC-USD --period 2y
python strategies/higher_highs_strategy.py --symbol SPY --period 2y --long-only

# With trailing stop enabled (activate after 5% profit)
python strategies/higher_highs_strategy.py --symbol AAPL --period 1y --trail-enabled --min-profit-to-trail 5.0

# Custom structure parameters
python strategies/higher_highs_strategy.py --symbol ETH-USD --period 6mo --pivot-lookback 3 --min-swings 2

# Daily timeframe with weekly HTF
python strategies/higher_highs_strategy.py --symbol MSFT --period 2y --interval 1d --htf-mult 5
```

### Pine Script Notes

The Pine Script version (`higher_highs_strategy.pine`) implements the core multi-timeframe structure detection and LTF entry logic using `request.security()` for HTF data. It does **not** yet include the exhaustion detector or trailing stop — those are only in the Python version. The Pine Script is useful for visual confirmation on TradingView charts.

---

## Buy and Protect Strategy

**Files:** `strategies/buy_and_protect_strategy.py` (Pine Script TBD)
**Type:** Buy-and-hold with downside protection | **Sides:** Long only

### How It Works

Designed to closely match buy-and-hold returns while protecting against sudden downturns. Enters long immediately on bar 1 and stays invested unless danger signals fire.

**Key Innovation: Signal Confluence**
Unlike traditional stop-loss strategies that exit on a single signal (causing whipsaws), Buy and Protect requires **2 out of 3 danger signals to fire simultaneously** before exiting. This dramatically reduces false exits and keeps you invested through normal pullbacks.

**Danger Signals (need 2+ to exit):**
1. **Rapid Decline:** Price drops X% from its rolling peak within Y bars (detects sharp crashes, not slow corrections)
2. **MA Breakdown:** Price closes below SMA(200) (long-term trend broken)
3. **Volatility Spike:** ATR exceeds 3.0x its moving average (crash-level volatility)

**Re-entry Modes:**
- `ma_reclaim` (default): Re-enter when price crosses back above the SMA
- `higher_low`: Re-enter when a new confirmed swing low forms above the previous swing low, AND price is above SMA

### Performance Comparison (2y, daily, 23 symbols)

| Metric | Buy & Protect | Buy & Hold |
|--------|--------------|------------|
| Avg Return | +151.92% | +176.23% |
| Gap vs B&H | -24.32% | — |
| Beat B&H | 5/23 symbols | — |
| Trades | 1-8 per symbol | 1 |

**Outperforms B&H on:**
- Assets with crashes: BTC-USD (+8.53% vs -4.67%), MSFT (+1.36% vs -15.20%), VXX (+28.41% vs -24.04%)
- Volatile momentum: PLTR (+583.53% vs +521.73%), SMR (+281.75% vs +93.97%)

**Near-identical to B&H on:** KGC (-0.30% gap), MU (-0.01% gap), AAPL (-6.09% gap)

**Trails B&H on:** Explosive movers where dip-exits cost upside (BE, NVTS, UUUU)

### Default Parameters

| Parameter | Value | Description |
|-----------|-------|-------------|
| `ma_period` | 200 | SMA period for trend / re-entry |
| `rapid_decline_pct` | 8.0 | Exit if price drops this % from rolling peak |
| `rapid_decline_bars` | 10 | Rolling window for peak tracking |
| `atr_period` | 14 | ATR calculation period |
| `atr_spike_mult` | 3.0 | Volatility spike threshold (ATR > 3x avg) |
| `atr_ma_period` | 50 | Period for average ATR baseline |
| `reentry_mode` | ma_reclaim | Re-entry trigger: "ma_reclaim" or "higher_low" |
| `pivot_lookback` | 5 | Swing detection lookback (higher_low mode) |
| `interval` | 1d | Daily candles (position-level strategy) |

### Parameter Variant Comparison (10 symbols, 2y, 2+ signal confluence)

| Variant | Avg Return | B&H Avg | vs B&H | Trades |
|---------|-----------|---------|--------|--------|
| SMA50 / 5% / 2.5x | +111.9% | +159.3% | -47.5% | 3-20 |
| SMA100 / 7% / 2.5x | +116.0% | +159.3% | -43.3% | 2-10 |
| **SMA200 / 8% / 3.0x [DEFAULT]** | **+154.3%** | **+159.3%** | **-5.0%** | **1-6** |
| SMA200 / 10% / 3.0x | +151.6% | +159.3% | -7.7% | 1-5 |

### Usage

```bash
# Default (SPY, 2y, daily, SMA200, 8% decline, 3.0x ATR spike)
python strategies/buy_and_protect_strategy.py

# Different symbol and period
python strategies/buy_and_protect_strategy.py --symbol QQQ --period 5y

# Hourly candles for crypto
python strategies/buy_and_protect_strategy.py --symbol BTC-USD --period 2y --interval 1h

# Tighter protection
python strategies/buy_and_protect_strategy.py --symbol NVDA --ma-period 100 --rapid-decline-pct 5

# Higher-low re-entry mode
python strategies/buy_and_protect_strategy.py --symbol AAPL --reentry-mode higher_low
```

---

## Straight Line Strategy

**Files:** `strategies/straight_line_strategy.py` (Pine Script TBD)
**Type:** Trendline break | **Sides:** Long only (short optional via `--enable-short`) | **MCP key:** `straight_line`

### How It Works

A trendline-based strategy that draws support and resistance lines connecting swing points, then trades the breaks.

**Core Concept:**
- In an **uptrend**, draw a support trendline connecting ascending swing lows. When price closes below this line, the trend is considered broken — sell.
- In a **downtrend**, draw a resistance trendline connecting descending swing highs. When price closes above this line, the trend is considered reversing — buy.

**Trendline Construction (4-point confirmation):**
1. Find two prominent swing lows (for support) or swing highs (for resistance) as anchor points
2. Draw a straight line through these two points and extend it forward
3. Require 2+ additional swing points to land **near** the trendline (within a configurable tolerance, e.g. 1.5%) to confirm validity
4. A trendline is only active/tradeable once it has 4+ touching points (2 anchor + 2 confirmations)

**Trendline Anchoring:**
- Anchored from the first point and extended indefinitely
- The line is NOT redrawn when new points form — it maintains its original slope
- A new trendline is constructed only after the previous one breaks

**Break Confirmation:**
- The candle must **close** below (support) or above (resistance) the trendline
- Requires 1 bar confirmation: the break bar's close triggers the signal on the next bar's open

**Initial Trend Detection:**
- Determined by whether the most recent swing lows are ascending (bullish → start long) or descending (bearish → start in cash or short)

**Proximity Tolerance:**
- A swing point is considered "touching" the trendline if it's within X% of the projected trendline value at that bar
- This handles real-world price action where swings rarely land exactly on a mathematical line

### Default Parameters

| Parameter | Value | Description |
|-----------|-------|-------------|
| `pivot_lookback` | 5 | Bars left/right for swing point detection |
| `min_confirmations` | 2 | Additional points near trendline to confirm (total 4 = 2 anchor + 2 confirm) |
| `trendline_tolerance` | 0.015 | 1.5% tolerance for "touching" the trendline |
| `enable_short` | false | Enable short positions on support break (default: long only) |
| `interval` | 1h | Hourly candles |
| `period` | 2y | Data lookback |

### Usage

```bash
# Default (SPY, 2y, 1h, long-only)
python strategies/straight_line_strategy.py

# Different symbol
python strategies/straight_line_strategy.py --symbol BTC-USD --period 1y

# Enable short selling
python strategies/straight_line_strategy.py --symbol QQQ --enable-short

# Tighter trendline tolerance (stricter point matching)
python strategies/straight_line_strategy.py --symbol AAPL --trendline-tolerance 0.01

# More confirmation points required
python strategies/straight_line_strategy.py --symbol NVDA --min-confirmations 3
```

### Visual Example

```
Uptrend support trendline (sell when price closes below):

    Price
     |        *
     |      *   *
     |    *  HL3  *     * ← price closes below trendline = SELL
     |  *  HL2      *  /
     | * HL1      ----*--- trendline projected
     |*-----------
     +---------------------- Time
      ^anchor    ^confirm

Downtrend resistance trendline (buy when price closes above):

     Price
     |*
     | * LH1
     |   *-----------
     |  LH2 *       ---- trendline projected
     |     *  LH3  *  \
     |       *   *      * ← price closes above trendline = BUY
     |         *
     +---------------------- Time
```

---

## Sloped Lines Strategy

**Files:** `strategies/sloped_lines/sloped_lines_strategy.py` | `strategies/sloped_lines/sloped_lines_visual.html`
**Type:** Alternating trendline breakout | **Sides:** Long only (short optional via `--enable-short`) | **MCP key:** `sloped_lines`

### Overview

An alternating trendline breakout strategy. While price is falling, draw a descending resistance line
connecting two lower swing highs (green lines). When price breaks above → BUY. While holding, draw an
ascending support line connecting two higher swing lows (blue lines). When price breaks below → SELL.
Repeat.

### How It Works

**Phase 1 — Waiting for Buy (out of market):**
1. Detect swing highs or candle tops
2. Find candidate resistance anchors where `high₂ < high₁` (lower highs → descending)
3. Validate: no candle close breaks above the line between the two anchor points
4. Optional filters: Confirmation Candles, Inverse Color Trigger (Red to Green), Line Angle threshold
5. When price **closes above** the projected resistance → **BUY**
6. Alternatively, if `stop_loss_mode` is `exit_peak_reclaim`, re-enter immediately if price clears the prior sell candle high

**Phase 2 — Holding (long position):**
1. Buy candle low forms Anchor 1 immediately
2. Subsequent higher lows or candle bottoms form Anchor 2
3. Validate: no candle close breaks below the line between the two anchor points
4. When price **closes below** the projected support → **SELL**
5. Fallback stop: initial stop below entry low (buffered by ATR if `atr_stop_buffer` is active)
6. Return to Phase 1

### Default Parameters

| Parameter | Value | Description |
|-----------|-------|-------------|
| `pivot_lookback` | 5 | Bars left/right for swing point detection |
| `trendline_tolerance` | 0.015 | 1.5% tolerance for line validation |
| `confirm_bars` | 1 | Consecutive bars beyond trendline to confirm break |
| `peak_reclaim_full_candle` | false | Require Peak Reclaim buys to close strictly above the sell reference peak and fill at that close; independent of Full Candle |
| `compounding` | true | Reinvest available equity; off uses a fixed starting-capital budget capped by cash |
| `initial_capital` | 10000 | Starting account balance in dollars; fractional shares supported |
| `line_breakout_buy` | false | Enable descending-resistance breakout buys; other entry signals remain independent |
| `entry_barrier_sell` | false | Enable entry-low protection before support forms, including ATR buffered protection |
| `confirm_candles` | 0 | Additional supporting confirmation candles required |
| `line_angle` | 3.0 | Minimum slope angle percentage between anchors |
| `min_anchor_bars` | 2 | Minimum bar distance between anchors (0-5) |
| `inverse_color_trigger` | false | Ascending support green->red, descending resistance red->green, triggers green/red |
| `stop_loss_mode` | exit_peak_reclaim | Stop loss mode: none, exit_peak_reclaim, barrier_trap_reentry, atr_stop_buffer |
| `enable_short` | false | Enable short positions on support break |
| `interval` | 1d | Daily candles (or 1h) |
| `period` | 1y | Data lookback |

---

## Enhanced Straight Lines Strategy

**Files:** `strategies/enhanced_lines_strategy.py` | `strategies/enhanced_lines_strategy.html`
**Type:** Channel trend following | **Sides:** Long + Short (short optional via `--no-short`) | **MCP key:** `enhanced_lines`

### Overview

Channel-based trend following that trades **bounces within a trendline channel** rather than breaks through one. Pairs a support trendline (ascending swing lows) with a resistance trendline (ascending swing highs) in uptrends, and the mirror image in downtrends.

Volume-weighted position sizing scales each trade by recent volume activity relative to its moving average, so high-conviction entries (surging volume) get larger allocations automatically.

### How It Works

**Trendline Construction (Last-N-Touches):**
- Support line: fit through the last `min_touches` swing lows, minimising residuals
- Resistance line: fit through the last `min_touches` swing highs
- A point is "touching" if it is within `tolerance` (1.5%) of the projected line value
- Lines are refit continuously as new swing points form (unlike Straight Line, which locks its anchors)

**Trend Determination:**
- Uptrend: the fitted support slope is positive (ascending swing lows)
- Downtrend: the fitted resistance slope is negative (descending swing highs)
- Regime change: trend flips → close all open positions immediately (100%)

**Bounce Detection (Confirmed over `confirm_bars` consecutive bars):**
- Support bounce (long entry): candle low touches support line from above, then price recovers
- Resistance bounce (partial sell / short entry): candle high touches resistance line from below, then price retreats

### Trading Rules

| Signal | Condition | Action |
|--------|-----------|--------|
| Long entry | Support bounce confirmed in uptrend | Buy volume-weighted fraction of available capital |
| Partial sell | Resistance bounce confirmed in uptrend | Sell volume-weighted fraction of current position (FIFO) |
| Short entry | Resistance bounce confirmed in downtrend | Short volume-weighted fraction of available capital |
| Partial cover | Support bounce confirmed in downtrend | Cover volume-weighted fraction of current short (FIFO) |
| Regime change | Trend flips | Close all positions at full size immediately |

### Volume-Weighted Sizing

```
vol_ratio  = recent_vol / vol_SMA(vol_ma_period)
size_frac  = clamp(vol_ratio * vol_base_pct, vol_floor_pct, vol_ceiling_pct)
trade_size = size_frac * available_capacity   # buys
           = size_frac * current_position     # partial sells / covers
```

This means a 2x volume bar doubles the base allocation (subject to ceiling), while a low-volume bar falls back to the floor — keeping position sizing proportional to market conviction.

### Default Parameters

| Parameter | Value | Description |
|-----------|-------|-------------|
| `pivot_lookback` | 5 | Bars left/right for swing point detection |
| `min_touches` | 3 | Points required to fit/confirm a trendline (last N) |
| `tolerance` | 0.015 | 1.5% proximity tolerance for trendline touches |
| `confirm_bars` | 2 | Consecutive bars needed to confirm a bounce |
| `vol_ma_period` | 20 | Volume moving average lookback |
| `vol_base_pct` | 0.25 | Base allocation (25% of available capacity) |
| `vol_floor_pct` | 0.20 | Minimum allocation per trade |
| `vol_ceiling_pct` | 0.80 | Maximum allocation per trade |
| `enable_short` | true | Enable short positions in downtrends |
| `interval` | 1h | Candle size |
| `period` | 2y | Data lookback |

### Key Differences from Straight Line

| Dimension | Straight Line | Enhanced Lines |
|-----------|--------------|----------------|
| Trade trigger | Trendline **break** | Trendline **bounce** |
| Trendline anchoring | Fixed at first two anchor points | Refit continuously to last N touches |
| Position sizing | Fixed (all-in / all-out) | Volume-weighted fractional |
| Partial exits | Not supported | Yes — scales out at resistance/covers at support |
| Short support | Optional (`--enable-short`) | Enabled by default (`--no-short` to disable) |
| Regime change exit | Re-enters after break | Immediate full close on trend flip |

### Usage

```bash
# Default (SPY, 2y, 1h, long+short)
python strategies/enhanced_lines_strategy.py

# Different symbol
python strategies/enhanced_lines_strategy.py --symbol BTC-USD --period 1y

# Long-only mode
python strategies/enhanced_lines_strategy.py --symbol QQQ --no-short

# Fewer touch requirements (more signals)
python strategies/enhanced_lines_strategy.py --symbol AAPL --min-touches 2

# Tighter tolerance (stricter trendline matching)
python strategies/enhanced_lines_strategy.py --symbol NVDA --tolerance 0.01

# Compare Enhanced Lines vs Straight Line vs B&H
python strategies/compare_enhanced_lines.py
```

### Future Enhancements

- Pine Script v6 port (trendline refit via `array` built-ins)
- ATR-based stop loss as fourth exit layer
- Dynamic `confirm_bars` scaling with ATR (fewer confirmations in low-vol, more in high-vol)
- Multi-channel stacking (trade inner and outer channel separately)
- MCP server integration (`run_backtest` with `strategy="enhanced_lines"`)

---

## Volatility Harvester Strategy

**Files:** `strategies/volatility_harvester_strategy.py` (Pine Script TBD)
**Type:** Mean reversion (choppy markets) | **Sides:** Long + Short (or long-only with `--long-only`) | **MCP key:** `volatility_harvester`

### How It Works

A counter-trend strategy designed specifically for choppy/volatile markets. Uses a Kaufman Efficiency Ratio gate to detect when the market is directionless, then buys panic dips and shorts sharp rips, betting on mean reversion.

**Regime Gate (Kaufman Efficiency Ratio):**
The ER measures how "efficient" price movement is. ER < 0.25 means lots of movement but no net direction (choppy) — the strategy only opens new positions in this regime. When ER >= 0.25 (trending), the strategy sits in cash.

**Entry (ATR Z-Score + Volume Confirmation):**
- Long: close is >= 3.0 ATR below SMA(20) AND volume >= 1.5x its MA (panic dip)
- Short: close is >= 3.0 ATR above SMA(20) AND volume >= 1.5x its MA (sharp rip)

**Exit (Triple Layer — first to fire wins):**
1. **Mean Reversion:** Price returns to SMA(20) — thesis complete
2. **Time Exit:** Position held for 15 bars — thesis expired
3. **Stop Loss:** Price moves 2.0 ATR against entry (ATR frozen at entry) — thesis wrong

### Default Parameters

| Parameter | Value | Description |
|-----------|-------|-------------|
| `atr_period` | 14 | ATR calculation period |
| `sma_period` | 20 | Mean for deviation + reversion target |
| `deviation_mult` | 3.0 | ATR multiples from SMA to trigger entry |
| `stop_mult` | 2.0 | ATR multiples for stop loss |
| `max_hold_bars` | 15 | Max bars to hold a position |
| `vol_ma_period` | 20 | Volume MA period |
| `vol_spike_mult` | 1.5 | Volume spike multiplier for confirmation |
| `er_period` | 50 | Efficiency Ratio lookback |
| `er_threshold` | 0.25 | Below = choppy (trade), above = trending (cash) |
| `volume_filter` | true | Require volume confirmation |
| `long_only` | false | Disable short positions |

### Usage

```bash
# Default (SPY, 2y, 1h, long+short)
python strategies/volatility_harvester_strategy.py

# Crypto (high choppiness expected)
python strategies/volatility_harvester_strategy.py --symbol BTC-USD --period 2y

# Long-only mode
python strategies/volatility_harvester_strategy.py --symbol QQQ --long-only

# Without volume filter (for thin-volume assets)
python strategies/volatility_harvester_strategy.py --symbol UUUU --no-volume-filter

# Wider entry threshold (fewer but higher-conviction trades)
python strategies/volatility_harvester_strategy.py --symbol VXX --deviation-mult 2.5
```

---

## Resistance Lines Strategy

Horizontal support/resistance **bounce** strategy, long only. Files: `strategies/resistance_lines/resistance_lines_strategy.py` (backtester), `resistance_lines_strategy.pine` (TradingView v6), `compare_resistance_lines.py` (variant comparison). MCP key: `resistance_lines`.

How it differs from its neighbours: `straight_line` trades **breaks** of sloped trendlines; `enhanced_lines` trades **bounces** inside a sloped channel; `resistance_lines` trades **bounces** off **horizontal** price levels.

### Logic

**Levels (no lookahead):**
1. Swing highs and lows via pivots (`pivot_lookback` bars each side); a pivot is usable only once confirmed.
2. All confirmed pivots (highs and lows together) from the last `level_lookback` bars are clustered by price; a pivot joins a cluster if within `zone_atr_mult` × ATR of the cluster mean.
3. Clusters with ≥ `min_touches` pivots become levels, each with a zone of ± `zone_atr_mult` × ATR. Levels below price = support, above = resistance, so a broken support becomes resistance automatically.

**Buy (support bounce):** the bar (or the previous bar) dips into a support zone, the previous close was above the level, the bar closes above the level, and the bar is a **hammer** or **bullish engulfing** candle. Reward/risk must be ≥ `min_rr`. Signal on close, fill at next open.

**Exits:**

| Exit | Rule |
|---|---|
| Stop loss | level − `stop_atr_mult` × ATR, frozen at entry (gap-through fills at open) |
| Target | bottom of the next resistance zone above entry |
| Resistance bounce (sell) | bar touches a resistance zone from below and prints a **shooting star** or **bearish engulfing**; exit at next open |
| End of data | close at last price |

If a bar hits both stop and target, the stop is assumed first (conservative).

### Parameters

| Parameter | Default | Description |
|---|---|---|
| `interval` / `period` | 1d / 5y | Daily bars (see test results — 1h is not viable after costs) |
| `pivot_lookback` | 5 | Bars left/right for swing detection |
| `level_lookback` | 500 | Bars of pivots used to build levels |
| `min_touches` | 2 | Pivots required to form a level |
| `zone_atr_mult` | 0.75 | Zone half-width and cluster radius, in ATR |
| `stop_atr_mult` | 1.0 | Stop distance beyond the level, in ATR |
| `min_rr` | 1.5 | Minimum reward/risk (0 disables; trades with no resistance above skip the check) |
| `atr_period` | 14 | Wilder ATR |
| `hammer_wick_ratio` | 2.0 | Hammer / shooting star: long wick ≥ ratio × body |

### Variant test (2026-09-21, 23 symbols, 0.30% round-trip costs)

Daily, 5y:

| Variant | Avg ret | Median ret | Beat B&H | Trades | Win rate | Avg PF | Avg DD |
|---|---|---|---|---|---|---|---|
| stop 0.5, zone 0.5 | +39.8% | +4.4% | 2/23 | 248 | 26.1% | 2.29 | −24.4% |
| stop 1.0, zone 0.5 | +42.0% | −2.8% | 3/23 | 164 | 30.4% | 2.57 | −21.7% |
| stop 1.5, zone 0.5 | +45.3% | −2.7% | 1/23 | 134 | 33.2% | 2.86 | −23.3% |
| stop 1.0, zone 0.5, touches 3 | +41.7% | +3.9% | 3/23 | 152 | 28.2% | 2.25 | −22.1% |
| stop 1.0, zone 0.5, RR 1.0 | +41.9% | −5.3% | 1/23 | 236 | 35.6% | 2.33 | −25.9% |
| stop 1.0, zone 0.5, RR 2.0 | +40.7% | −9.7% | 1/23 | 139 | 26.7% | 2.50 | −21.4% |
| **stop 1.0, zone 0.75 (default)** | **+70.0%** | **+2.3%** | **3/23** | **196** | **34.8%** | **3.13** | **−23.3%** |
| stop 1.0, zone 1.0 | +56.8% | +5.8% | 2/23 | 213 | 33.8% | 2.55 | −26.2% |

Buy & hold averaged +343.6% over the same window. Hourly (2y) variants averaged between −1.7% and +13.7% with medians of −4% to −8.5%: bounce moves on 1h bars are about the size of the round-trip cost.

**Caveats:** averages are driven by a few outliers (MU +841%, STX +338%, META +166%); the median is near zero. Long-only and flat most of the time, it lags buy & hold badly in a bull market; it helped on flat/down names (VXX +20.5% vs −96.2%, SMR +1.8% vs −11.8%). The default was chosen on this single sample — treat it as a starting point, and validate with `walk_forward_backtest_strategy` before relying on it.

---

## Strategy Best Parameters Configuration (`best_parameters.json`)

To track the optimal parameter combinations for each strategy and ticker (yielding maximum profit or optimal risk-adjusted returns), parameter profiles are tracked in [`strategies/best_parameters.json`](file:///Users/spaul11/Projects/tradingview-mcp/strategies/best_parameters.json).

### Format & Schema

Each entry maps `strategy` -> `ticker` -> parameters and performance metrics (including Buy & Hold comparison):

```json
{
  "strategies": {
    "sloped_lines": {
      "name": "Sloped Lines Strategy",
      "tickers": {
        "AAPL": {
          "timeframe": "1d",
          "period": "1y",
          "parameters": {
            "full_candle": false,
            "use_wick": false,
            "confirm_candles": 0,
            "inverse_color_trigger": false,
            "line_angle": 3.0,
            "stop_loss_mode": "exit_peak_reclaim",
            "min_anchor_bars": 2
          },
          "performance": {
            "total_pnl": 4670.62,
            "total_pnl_pct": 46.71,
            "buy_and_hold_pct": 33.72,
            "beats_bnh_pct": 12.99,
            "win_rate_pct": 42.1,
            "total_trades": 38
          },
          "notes": "Optimal parameter set yielding +46.71% return, beating buy & hold (+33.72%) by +12.99%.",
          "last_updated": "2026-09-23"
        }
      }
    }
  }
}
```

### Sloped Lines Current Tracked Best Parameters (1Y Daily)

| Ticker | PnL (%) | Buy & Hold (%) | Beats B&H (%) | Win Rate | Trades | Key Parameters |
|---|---|---|---|---|---|---|
| **AMD** | **+384.75%** | +282.55% | **+102.20%** | 45.5% | 22 | Angle 0%, Stop: Barrier Trap, Conf: 1, Anchor: 4 |
| **NVDA** | **+55.77%** | +27.74% | **+28.03%** | 37.0% | 27 | Angle 3%, Stop: Barrier Trap, Inverse Color: Yes, Anchor: 3 |
| **AAPL** | **+46.71%** | +33.72% | **+12.99%** | 42.1% | 38 | Angle 3%, Stop: Exit Peak Reclaim, Anchor: 2 |
| **SPY** | **+17.07%** | +17.89% | **-0.82%** | 72.7% | 11 | Angle 0%, Stop: ATR Buffer, Conf: 1, Anchor: 2 |

### Programmatic Access

- **Python**: Use `tradingview_mcp.core.services.strategy_config.get_best_parameters(strategy, symbol)`
- **REST API**: Query `GET /api/best-parameters?strategy=sloped_lines&symbol=NVDA`

Sloped Lines position accounting uses the existing rounded per-trade net returns. Estimated round-trip commissions and slippage are settled at exit. Trade quantities, dollar P&L, and balances follow the same ledger used by the account summary.


### Adaptive line tightening

Optional on both chart pages and the standalone CLI (`--adaptive-tightening`).
Off by default, preserving existing Saved Best trade ledgers. The default adaptive
confirmation is two candles; one candle is the faster option. The minimum
improvement is 0.25 ATR (UI also offers 0.5 and 1.0).

The engine searches confirmed local pivots from the last 20 candles, including
reuse of the active line's latest anchor when recent enough. Support must move
up, resistance down. It selects the closest valid boundary rather than the
largest slope. Existing candle-boundary validation, minimum anchor spacing,
anchor-move percentage and inverse-color rules still apply. A replacement must
not have been crossed before activation. Replacements are promoted after the
current candle's break checks and can trade only from the next candle.

When legacy Staggered Lines is also enabled, legacy and adaptive candidates share
one selection step, one active trading line, and the same ATR improvement floor.
Replaced lines are faint, adaptive levels carry A badges on the dashboard, and
formation is dashed until actual activation. The older `line_angle` parameter
retains its saved meaning; the UI now labels it Minimum anchor move (%).

`compare_adaptive_lines.py` runs offline against immutable SQLite snapshots,
comparing six preselected tracking profiles. It records net returns, trade costs,
daily-close drawdowns and turnover; reports are in `reports/adaptive_line_comparison.*`.
Earlier periods are robustness checks using the same preset parameters, not
independent prospective validation. Existing Saved Best records are not updated.

## 9 EMA Pullback Reclaim — US equity research

In Charts choose a Yahoo US stock, open Strategy, select **9 EMA Pullback Reclaim** and enable **Show strategy**. Start with 1W and switch between 5m and 15m. Open **Review** to inspect daily rejection counts and jump to a trade. Click an event candle for fill details. Daily EMA9 is blue, session VWAP purple, original stop red, breakeven orange and targets teal. The strategy uses regular hours and no broker orders.

Run the shared implementation from the repository root:

```sh
python strategies/ema9_pullback_reclaim_strategy.py NVDA --interval 5m --period 5d --output run.json
```

MCP tool `backtest_strategy` accepts `strategy="ema9_pullback_reclaim"`, `interval="15m"`, `period="5d"`. Set capital and percentage costs explicitly for comparisons. The CLI and Charts default to $100,000 and zero costs. MCP retains its existing defaults. The dedicated GET /api/backtests/reclaim returns stats, trades, events, equity_curve, overlays and input revisions. Generic compare and walk-forward runners do not support this multi-series strategy.

The daily screen uses 252 prior sessions, price above $10, $30M average dollar volume, rising 21 EMA with 9 > 21 > 50, 20-session return above 15% and QQQ, within 20% of the annual high, and 1–5 quieter days after a 20-session high. A flush up to half an ATR under yesterday's EMA9 must recover above it and VWAP with a green upper-30% close and 1.3× the previous 20 same-slot mean volume. A buy stop one cent above the high lasts three bars before 11:30 ET. Require 3R room, risk distance ≤2.5%, 0.25% equity risk and 20% exposure cap. Stop below the known session low by 0.05 ATR. Take quarters at 2R and 3R, move to entry after the 2R bar, and sell the balance next open after a daily close below EMA9. Two filled attempts per session. Open equity is marked to market. Closed trade count excludes partial fills and open positions.

Yahoo's short intraday retention can reduce the usable portion of 1M after warm-up. Missing warm-up sessions are reported. Costs, gaps, ambiguous bars and earnings can materially affect results. No earnings filter or portfolio risk controls. JSON export records the result, not an immutable provider snapshot. Pine is a reference for regular-session charts using TradingView's broker emulator. Same-bar fills, gaps, partial exits and timestamps can differ from the Python ledger.

### EMA9 presets

In Charts select **EMA9 preset**, pass `variant` to the MCP backtest tool or reclaim endpoint, or run `python strategies/ema9_pullback_reclaim_strategy.py NVDA --variant balanced --interval 15m --period 5d`. The default is baseline. Changing the preset resets the relative volume threshold. A subsequent explicit minimum RVOL overrides it.

| Preset | 20-day gain above | Sessions from peak | Max dip in ATR | RVOL | Minimum room | Cutoff (ET) | Contraction | Above VWAP |
|---|---:|---:|---:|---:|---:|---|---|---|
| baseline | 15% | 1–5 | 0.50 | 1.30 | 3R | 11:30 | Required | Required |
| balanced | 8% | 1–8 | 0.75 | 1.10 | 2.5R | 13:00 | Optional | Required |
| relaxed | 5% | 1–10 | 1.00 | 1.00 | 2R | 15:00 | Optional | Optional |

Cutoffs are exclusive. All presets retain QQQ relative strength, trend, price, liquidity, proximity to the yearly high, stop placement, sizing and exit rules. Minimum room screens the entry against prior resistance. Targets remain at 2R and 3R.

For offline research, `run_reclaim(..., allow_sparse=True)` accepts missing intervals when the session open exists and subsequent bars are strictly ordered and aligned. The order expires after three clock intervals even across gaps. No prices or volume are invented. Same-slot RVOL uses the last 20 observed values. Missing bars can hide intrabar stops. Production chart and MCP requests keep strict validation.

### Balanced Trend Rider

Choose **Balanced Trend Rider** in Charts, or pass `variant="balanced_trend_rider"` via the backtest API or MCP. CLI example:

```sh
python strategies/ema9_pullback_reclaim_strategy.py NVDA --variant balanced_trend_rider --interval 15m --period 5d
```

The Balanced entry conditions and position sizing are unchanged, including the 2.5R room check. Hold all shares with the initial protective stop. There are no target sales or automatic breakeven moves. The first completed daily close strictly below its 21 EMA schedules a full exit at the next regular open. A gap through the protective stop takes priority. The orange overlay is the last completed daily 21 EMA. The blue 9 EMA remains the entry reference. A longer holding period may prevent subsequent entries because the engine allows one position per symbol.
