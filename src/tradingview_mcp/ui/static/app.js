// ============================================================
// Trade Visualizer — app.js
// ============================================================

// ----- Core DOM References -----
const tickerSelect = document.getElementById('ticker-select');
const strategySelect = document.getElementById('strategy-select');
const tradingWindowSelect = document.getElementById('trading-window-select');
const channelMultGroup = document.getElementById('channel-mult-group');
const channelMultSelect = document.getElementById('channel-mult-select');
const channelLookbackGroup = document.getElementById('channel-lookback-group');
const channelLookbackSelect = document.getElementById('channel-lookback-select');
const channelStoplossGroup = document.getElementById('channel-stoploss-group');
const channelStoplossCheckbox = document.getElementById('channel-stoploss-checkbox');
const channelMidlineGroup = document.getElementById('channel-midline-group');
const channelMidlineCheckbox = document.getElementById('channel-midline-checkbox');
const channelLowerReclaimGroup = document.getElementById('channel-lower-reclaim-group');
const channelLowerReclaimCheckbox = document.getElementById('channel-lower-reclaim-checkbox');
const channelCurlGroup = document.getElementById('channel-curl-group');
const channelCurlSelect = document.getElementById('channel-curl-select');
const loadingOverlay = document.getElementById('loading');
const pnlVal = document.getElementById('pnl-val');
const pnlPctVal = document.getElementById('pnl-pct-val');
const bnhVal = document.getElementById('bnh-val');
const winrateVal = document.getElementById('winrate-val');
const totalTradesVal = document.getElementById('total-trades-val');
const marketRefreshStatus = document.getElementById('market-refresh-status');
const volumeIndicatorCheckbox = document.getElementById('volume-indicator-checkbox');
const volumeProfileIndicatorCheckbox = document.getElementById('volume-profile-indicator-checkbox');
const rsiIndicatorCheckbox = document.getElementById('rsi-indicator-checkbox');
const vixIndicatorCheckbox = document.getElementById('vix-indicator-checkbox');
const indicatorStack = document.getElementById('indicator-stack');
const volumeIndicatorPane = document.getElementById('volume-indicator-pane');
const rsiIndicatorPane = document.getElementById('rsi-indicator-pane');
let lastDataRefreshAt = 0;
let marketStatusTimer = null;
let autoRefreshInFlight = false;
let filtersLoaded = false;
const ACTIVE_TAB_STORAGE_KEY = 'trade-visualizer-active-tab';
const LEGACY_BEFORE_HOURS_STORAGE_KEY = 'trade-visualizer-before-hours';
const LEGACY_AFTER_HOURS_STORAGE_KEY = 'trade-visualizer-after-hours';
const MARKET_TIME_ZONE = 'America/New_York';

function chartTimeToDate(time) {
    if (typeof time === 'number') return new Date(time * 1000);
    if (typeof time === 'string') return new Date(`${time}T12:00:00Z`);
    if (time && typeof time === 'object') {
        return new Date(Date.UTC(time.year, time.month - 1, time.day, 12));
    }
    return null;
}

function formatMarketChartTime(time, includeDate = true, includeZone = false) {
    const date = chartTimeToDate(time);
    if (!date || Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('en-US', {
        timeZone: MARKET_TIME_ZONE,
        ...(includeDate ? { month: 'short', day: 'numeric', year: 'numeric' } : {}),
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
        ...(includeZone ? { timeZoneName: 'short' } : {}),
    }).format(date);
}

function formatMarketAxisTick(time, tickMarkType) {
    const date = chartTimeToDate(time);
    if (!date || Number.isNaN(date.getTime())) return '';

    // Lightweight Charts uses 0/1/2 for year, month, and day ticks, and
    // 3/4 for intraday time ticks. Keep session-heavy intraday charts compact
    // while still marking each date boundary selected by the chart library.
    if (tickMarkType === 0) {
        return new Intl.DateTimeFormat('en-US', {
            timeZone: MARKET_TIME_ZONE,
            year: 'numeric',
        }).format(date);
    }
    if (tickMarkType === 1) {
        return new Intl.DateTimeFormat('en-US', {
            timeZone: MARKET_TIME_ZONE,
            month: 'short',
        }).format(date);
    }
    if (tickMarkType === 2) {
        return new Intl.DateTimeFormat('en-US', {
            timeZone: MARKET_TIME_ZONE,
            month: 'short',
            day: 'numeric',
        }).format(date);
    }

    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: MARKET_TIME_ZONE,
        hour: 'numeric',
        minute: '2-digit',
        hourCycle: 'h23',
    }).formatToParts(date);
    const hour = Number(parts.find(part => part.type === 'hour')?.value ?? 0);
    const minute = parts.find(part => part.type === 'minute')?.value ?? '00';
    return minute === '00' ? String(hour) : `${hour}:${minute}`;
}

const marketChartOptions = {
    localization: {
        locale: 'en-US',
        timeFormatter: time => formatMarketChartTime(time, true, true),
    },
    timeScale: {
        tickMarkFormatter: (time, tickMarkType) => formatMarketAxisTick(time, tickMarkType),
    },
};

const VIEWPORT_CANDLES_BY_RESOLUTION = {
    '30m': 120,
    '1h': 120,
    '4h': 110,
    '12h': 100,
    '1d': 180,
    '5d': 160,
};

const VIEWPORT_CANDLES_BY_RANGE = {
    '3mo': 90,
    '1y': 140,
    '5y': 180,
    'max': 220,
};

function visibleCandleTarget(resolution, range) {
    const resolutionTarget = VIEWPORT_CANDLES_BY_RESOLUTION[resolution] || 120;
    const rangeTarget = VIEWPORT_CANDLES_BY_RANGE[range] || 140;
    return Math.min(resolutionTarget, rangeTarget);
}

function firstBuyCandleIndex(candles, tradesData) {
    const entryTimes = (tradesData?.trades || [])
        .filter(trade => ['buy', 'long'].includes(String(trade.side || '').toLowerCase()))
        .map(trade => toChartTime(trade.created_at))
        .filter(Number.isFinite)
        .sort((a, b) => a - b);
    if (!entryTimes.length) return -1;
    const firstBuyTime = entryTimes[0];
    let nearestIndex = 0;
    let nearestDistance = Math.abs(candles[0].time - firstBuyTime);
    for (let index = 1; index < candles.length; index += 1) {
        const distance = Math.abs(candles[index].time - firstBuyTime);
        if (distance < nearestDistance) {
            nearestDistance = distance;
            nearestIndex = index;
        }
    }
    return nearestIndex;
}

function applyInitialChartViewport(targetChart, candles, tradesData, resolution, range) {
    if (!targetChart || !candles?.length) return null;
    const target = Math.max(20, visibleCandleTarget(resolution, range));
    const buyIndex = firstBuyCandleIndex(candles, tradesData);
    const startIndex = buyIndex >= 0
        ? Math.max(0, buyIndex - 2)
        : Math.max(0, candles.length - target);
    const endIndex = Math.min(candles.length - 1, startIndex + target - 1);
    const logicalRange = { from: startIndex - 0.5, to: endIndex + 0.5 };
    targetChart.timeScale().setVisibleLogicalRange(logicalRange);
    return { startIndex, endIndex, buyIndex, target };
}

function recordChartRenderState(candles, tradesData, resolution, range, viewport, strategy, symbol, overlays = {}) {
    const container = document.getElementById('tv-chart');
    if (!container) return;
    container.dataset.renderStatus = candles.length ? 'ready' : 'empty';
    container.dataset.candleCount = String(candles.length);
    container.dataset.resolution = resolution;
    container.dataset.timeframe = range;
    container.dataset.strategy = strategy || '';
    container.dataset.symbol = symbol || '';
    container.dataset.firstBuyIndex = String(viewport?.buyIndex ?? -1);
    container.dataset.visibleStartIndex = String(viewport?.startIndex ?? -1);
    container.dataset.visibleEndIndex = String(viewport?.endIndex ?? -1);
    container.dataset.tradeCount = String(tradesData?.trades?.length ?? 0);
    container.dataset.markerCount = String(overlays.markerCount ?? 0);
    container.dataset.trendlinesReturned = String(overlays.trendlinesReturned ?? 0);
    container.dataset.trendlinesDrawn = String(overlays.trendlinesDrawn ?? 0);
}

function refreshMainChartLayout() {
    const container = document.getElementById('tv-chart');
    if (!container || !chart) return;
    const width = container.clientWidth || 800;
    const height = container.clientHeight || 500;
    if (width > 50 && height > 50) chart.applyOptions({ width, height });
}

function initChartWindowControls() {
    const host = document.getElementById('chart-window');
    const minimize = document.getElementById('chart-minimize');
    const restore = document.getElementById('chart-restore');
    const fullscreen = document.getElementById('chart-fullscreen');
    if (!host || !minimize || !restore || !fullscreen) return;

    let fullscreenRequestPending = false;
    function setMode(mode) {
        host.dataset.displayMode = mode;
        document.body.classList.toggle('chart-fullscreen-active', mode === 'fullscreen');
        minimize.disabled = mode === 'minimized';
        minimize.setAttribute('aria-expanded', String(mode !== 'minimized'));
        restore.disabled = mode === 'normal';
        fullscreen.disabled = mode === 'fullscreen';
        // A collapsed chart keeps its header available for keyboard restoration.
        if (mode === 'minimized') restore.focus();
        else if (mode === 'normal') fullscreen.focus();
        else minimize.focus();
    }

    async function leaveFullscreen(mode) {
        setMode(mode);
        if (document.fullscreenElement === host) {
            try { await document.exitFullscreen(); } catch { /* CSS layout is already restored. */ }
        }
    }

    minimize.addEventListener('click', () => { void leaveFullscreen('minimized'); });
    restore.addEventListener('click', () => { void leaveFullscreen('normal'); });
    fullscreen.addEventListener('click', async () => {
        setMode('fullscreen');
        if (!host.requestFullscreen) return; // Viewport fullscreen fallback.
        fullscreenRequestPending = true;
        try {
            await host.requestFullscreen();
            // Handle restore/minimize clicked while the native request was pending.
            if (host.dataset.displayMode !== 'fullscreen' && document.fullscreenElement === host) {
                await document.exitFullscreen();
            }
        } catch { /* Keep the viewport fullscreen fallback when native fullscreen is blocked. */ }
        finally { fullscreenRequestPending = false; }
    });
    document.addEventListener('fullscreenchange', () => {
        if (!document.fullscreenElement && !fullscreenRequestPending && host.dataset.displayMode === 'fullscreen') {
            setMode('normal');
        }
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && host.dataset.displayMode === 'fullscreen') {
            void leaveFullscreen('normal');
        }
        if (event.key === 'Tab' && host.dataset.displayMode === 'fullscreen') {
            const controls = [...host.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href]')]
                .filter(control => control.getClientRects().length > 0);
            const first = controls[0];
            const last = controls[controls.length - 1];
            if (first && (event.shiftKey ? document.activeElement === first : document.activeElement === last)) {
                event.preventDefault();
                (event.shiftKey ? last : first).focus();
            }
        }
    });
}

function getActiveTradingWindow() {
    return tradingWindowSelect?.value || 'regular market';
}

function tradingWindowFromLegacySessionPreferences(beforeValue, afterValue) {
    const beforeHours = beforeValue === 'true';
    const afterHours = afterValue === 'true';
    if (beforeHours && afterHours) return 'extended hours';
    if (beforeHours) return 'pre-market';
    if (afterHours) return 'after hours';
    return null;
}

function consumeLegacyTradingWindow() {
    const beforeValue = localStorage.getItem(LEGACY_BEFORE_HOURS_STORAGE_KEY);
    const afterValue = localStorage.getItem(LEGACY_AFTER_HOURS_STORAGE_KEY);
    if (beforeValue === null && afterValue === null) return null;
    localStorage.removeItem(LEGACY_BEFORE_HOURS_STORAGE_KEY);
    localStorage.removeItem(LEGACY_AFTER_HOURS_STORAGE_KEY);
    return tradingWindowFromLegacySessionPreferences(beforeValue, afterValue);
}

const TRADING_WINDOW_SESSIONS = {
    'regular market': ['regular market'],
    'pre-market': ['pre-market', 'regular market'],
    'after hours': ['regular market', 'after hours'],
    'extended hours': ['pre-market', 'regular market', 'after hours'],
    overnight: ['overnight', 'pre-market', 'regular market', 'after hours'],
};

function activeTradingWindowIncludes(session) {
    const sessions = TRADING_WINDOW_SESSIONS[getActiveTradingWindow()] || TRADING_WINDOW_SESSIONS['regular market'];
    return sessions.includes(session);
}

function filterCandlesForVisibleSessions(candles) {
    return candles.filter(candle => activeTradingWindowIncludes(sessionLabelForCandle(candle)));
}

function ensureIntradayResolutionForExtendedWindow() {
    const extended = getActiveTradingWindow() !== 'regular market';
    if (!extended) return;
    if (!['30m', '1h', '4h', '12h'].includes(activeResolution)) {
        activeResolution = '30m';
        activeTimeframe = '3mo';
        document.querySelectorAll('#resolution-btn-group .res-btn').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.res === '30m');
        });
        document.querySelectorAll('#timeframe-btn-group .range-btn').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.range === '3mo');
        });
        const resHint = document.getElementById('active-res-hint');
        const rangeHint = document.getElementById('active-range-hint');
        if (resHint) resHint.textContent = '30 Minutes (30m)';
        if (rangeHint) rangeHint.textContent = '3 Months (Yahoo 60d Max Intraday)';
    }
}

function getSelectedChannelMult() {
    if (!channelMultSelect) return 1.7;
    return parseFloat(channelMultSelect.value) || 1.7;
}

function getSelectedChannelLookback() {
    if (!channelLookbackSelect) return 50;
    return parseInt(channelLookbackSelect.value, 10) || 50;
}

function getChannelStoplossEnabled() {
    if (!channelStoplossCheckbox) return false;
    return channelStoplossCheckbox.checked;
}

function getChannelMidlineEnabled() {
    if (!channelMidlineCheckbox) return false;
    return channelMidlineCheckbox.checked;
}

function getChannelLowerReclaimEnabled() {
    if (!channelLowerReclaimCheckbox) return false;
    return channelLowerReclaimCheckbox.checked;
}

function getChannelCurlMode() {
    if (!channelCurlSelect) return 'both';
    return channelCurlSelect.value || 'both';
}

function getChannelCurlEnabled() {
    const mode = getChannelCurlMode();
    return mode !== 'none';
}

const slopedAccountingGroup = document.getElementById('sloped-accounting-group');
const slopedCompoundingCheckbox = document.getElementById('sloped-compounding-checkbox');
const slopedInitialCapitalInput = document.getElementById('sloped-initial-capital');
const slopedLineBreakoutBuyGroup = document.getElementById('sloped-line-breakout-buy-group');
const slopedLineBreakoutBuyCheckbox = document.getElementById('sloped-line-breakout-buy-checkbox');
const slopedEntryBarrierSellGroup = document.getElementById('sloped-entry-barrier-sell-group');
const slopedEntryBarrierSellCheckbox = document.getElementById('sloped-entry-barrier-sell-checkbox');
const slopedPeakReclaimFullCandleGroup = document.getElementById('sloped-peak-reclaim-full-candle-group');
const slopedPeakReclaimFullCandleCheckbox = document.getElementById('sloped-peak-reclaim-full-candle-checkbox');
const slopedFullCandleGroup = document.getElementById('sloped-full-candle-group');
const slopedFullCandleCheckbox = document.getElementById('sloped-full-candle-checkbox');
const slopedWickGroup = document.getElementById('sloped-wick-group');
const slopedWickCheckbox = document.getElementById('sloped-wick-checkbox');
const slopedGapUpGroup = document.getElementById('sloped-gap-up-group');
const slopedGapUpCheckbox = document.getElementById('sloped-gap-up-checkbox');
const slopedGapDownGroup = document.getElementById('sloped-gap-down-group');
const slopedGapDownCheckbox = document.getElementById('sloped-gap-down-checkbox');
const slopedAdaptiveGroup = document.getElementById('sloped-adaptive-group');
const slopedAdaptiveCheckbox = document.getElementById('sloped-adaptive-checkbox');
const slopedAdaptivePivotsGroup = document.getElementById('sloped-adaptive-pivots-group');
const slopedAdaptivePivotsSelect = document.getElementById('sloped-adaptive-pivots-select');
const slopedAdaptiveMarginGroup = document.getElementById('sloped-adaptive-margin-group');
const slopedAdaptiveMarginSelect = document.getElementById('sloped-adaptive-margin-select');
function getAdaptiveLineQueryParams() {
    return `&adaptive_tightening=${Boolean(slopedAdaptiveCheckbox?.checked)}&adaptive_pivot_bars=${Number(slopedAdaptivePivotsSelect?.value ?? 2)}&adaptive_min_improvement_atr=${Number(slopedAdaptiveMarginSelect?.value ?? .25)}`;
}
const slopedStaggeredLinesGroup = document.getElementById('sloped-staggered-lines-group');
const slopedStaggeredLinesCheckbox = document.getElementById('sloped-staggered-lines-checkbox');
const slopedTrendlineLabelsGroup = document.getElementById('sloped-trendline-labels-group');
const slopedTrendlineLabelsCheckbox = document.getElementById('sloped-trendline-labels-checkbox');
const slopedConfirmCandlesGroup = document.getElementById('sloped-confirm-candles-group');
const slopedConfirmCandlesSelect = document.getElementById('sloped-confirm-candles-select');
const slopedPivotLookbackGroup = document.getElementById('sloped-pivot-lookback-group');
const slopedPivotLookbackSelect = document.getElementById('sloped-pivot-lookback-select');
const slopedAnchorSourceGroup = document.getElementById('sloped-anchor-source-group');
const slopedAnchorSourceSelect = document.getElementById('sloped-anchor-source-select');
const slopedValidationBoundaryGroup = document.getElementById('sloped-validation-boundary-group');
const slopedValidationBoundarySelect = document.getElementById('sloped-validation-boundary-select');
const slopedToleranceGroup = document.getElementById('sloped-tolerance-group');
const slopedToleranceSelect = document.getElementById('sloped-tolerance-select');
const slopedInverseColorGroup = document.getElementById('sloped-inverse-color-group');
const slopedInverseColorCheckbox = document.getElementById('sloped-inverse-color-checkbox');
const slopedLineAngleGroup = document.getElementById('sloped-line-angle-group');
const slopedLineAngleSelect = document.getElementById('sloped-line-angle-select');
const slopedStopLossGroup = document.getElementById('sloped-stop-loss-group');
const slopedStopLossSelect = document.getElementById('sloped-stop-loss-select');
const slopedAnchorBarsGroup = document.getElementById('sloped-anchor-bars-group');
const slopedAnchorBarsSelect = document.getElementById('sloped-anchor-bars-select');
const slopedReentryRow = document.getElementById('sloped-reentry-row');
const slopedReentryModeSelect = document.getElementById('sloped-reentry-mode-select');
const slopedReentryRsiCheckbox = document.getElementById('sloped-reentry-rsi-checkbox');
const slopedReentryEmaCheckbox = document.getElementById('sloped-reentry-ema-checkbox');
const slopedReentryPriceCheckbox = document.getElementById('sloped-reentry-price-checkbox');
const slopedReentryVolumeCheckbox = document.getElementById('sloped-reentry-volume-checkbox');
const slopedReentryWarning = document.getElementById('sloped-reentry-warning');

function getFullCandleEnabled() {
    if (!slopedFullCandleCheckbox) return false;
    return slopedFullCandleCheckbox.checked;
}

function getWickEnabled() {
    if (!slopedWickCheckbox) return false;
    return slopedWickCheckbox.checked;
}

function getGapUpEnabled() {
    return Boolean(slopedGapUpCheckbox?.checked);
}

function getGapDownEnabled() {
    return Boolean(slopedGapDownCheckbox?.checked);
}

function getStaggeredLinesEnabled() {
    return Boolean(slopedStaggeredLinesCheckbox?.checked);
}

function getTrendlineLabelsEnabled() {
    return Boolean(slopedTrendlineLabelsCheckbox?.checked);
}

function getConfirmCandles() {
    if (!slopedConfirmCandlesSelect) return 0;
    return parseInt(slopedConfirmCandlesSelect.value, 10) || 0;
}

function getPivotLookback() {
    if (!slopedPivotLookbackSelect) return 5;
    const val = parseInt(slopedPivotLookbackSelect.value, 10);
    return Number.isFinite(val) ? val : 5;
}

function getAnchorSource() {
    if (!slopedAnchorSourceSelect) return 'confirmed_pivots';
    return slopedAnchorSourceSelect.value || 'confirmed_pivots';
}

function getValidationBoundary() {
    if (!slopedValidationBoundarySelect) return 'body';
    return slopedValidationBoundarySelect.value || 'body';
}

function getTrendlineTolerance() {
    if (!slopedToleranceSelect) return 0;
    const val = parseFloat(slopedToleranceSelect.value);
    return Number.isFinite(val) ? val : 0;
}

function getInverseColorTriggerEnabled() {
    if (!slopedInverseColorCheckbox) return false;
    return slopedInverseColorCheckbox.checked;
}

function getLineAngle() {
    if (!slopedLineAngleSelect) return 3.0;
    const val = parseFloat(slopedLineAngleSelect.value);
    return isNaN(val) ? 3.0 : val;
}

function getStopLossMode() {
    if (!slopedStopLossSelect) return 'exit_peak_reclaim';
    return slopedStopLossSelect.value || 'exit_peak_reclaim';
}

function getMinAnchorBars() {
    if (!slopedAnchorBarsSelect) return 2;
    const val = parseInt(slopedAnchorBarsSelect.value, 10);
    return isNaN(val) ? 2 : val;
}

function getReentryMode() {
    const mode = slopedReentryModeSelect?.value;
    return ['none', 'any', 'any_two', 'any_three', 'all'].includes(mode) ? mode : 'none';
}

function getReentryRsiEnabled() {
    return Boolean(slopedReentryRsiCheckbox?.checked);
}

function getReentryEmaEnabled() {
    return Boolean(slopedReentryEmaCheckbox?.checked);
}

function getReentryPriceEnabled() {
    return Boolean(slopedReentryPriceCheckbox?.checked);
}

function getReentryVolumeEnabled() {
    return Boolean(slopedReentryVolumeCheckbox?.checked);
}

function getEnabledReentrySignalCount() {
    return [
        slopedReentryRsiCheckbox,
        slopedReentryEmaCheckbox,
        slopedReentryPriceCheckbox,
        slopedReentryVolumeCheckbox,
    ].filter(control => control?.checked).length;
}

function validateReentrySelection() {
    const mode = getReentryMode();
    const requiredCount = mode === 'any_two' ? 3 : mode === 'any_three' ? 3 : 0;
    const enabledCount = getEnabledReentrySignalCount();
    if (requiredCount > 0 && enabledCount < requiredCount) {
        if (slopedReentryWarning) {
            slopedReentryWarning.textContent = mode === 'any_two'
                ? 'Please select at least three checkboxes for Any Two. Recovery Re-entry was reset to None.'
                : 'Any Three requires at least three enabled signals. Recovery Re-entry was reset to None.';
            slopedReentryWarning.hidden = false;
        }
        if (slopedReentryModeSelect) slopedReentryModeSelect.value = 'none';
        return false;
    }
    if (slopedReentryWarning) {
        slopedReentryWarning.textContent = '';
        slopedReentryWarning.hidden = true;
    }
    return true;
}

const slopedCommissionInput = document.getElementById('sloped-commission-input');
const slopedSlippageInput = document.getElementById('sloped-slippage-input');
const slopedCostsGroup = document.getElementById('sloped-costs-group');
const compactMarkersCheckbox = document.getElementById('compact-markers-checkbox');
const tickerSearchInput = document.getElementById('ticker-search');
const autoApplyCheckbox = document.getElementById('auto-apply-checkbox');
const runBacktestBtn = document.getElementById('run-backtest-btn');
const toggleParamsDrawerBtn = document.getElementById('toggle-params-drawer');
const strategyParamsDrawer = document.getElementById('strategy-params-drawer');
let dashboardDebounceTimer = null;

function scheduleDashboardUpdate(immediate = false) {
    if (autoApplyCheckbox && !autoApplyCheckbox.checked && !immediate) return;
    if (dashboardDebounceTimer) clearTimeout(dashboardDebounceTimer);
    if (immediate) {
        updateDashboard();
        return;
    }
    dashboardDebounceTimer = setTimeout(() => {
        dashboardDebounceTimer = null;
        updateDashboard();
    }, 180);
}

let activeSlopedCosts = { commission_pct: 0.1, slippage_pct: 0.05 };

function getSlopedAccountingQueryParams() {
    const comm = slopedCommissionInput && slopedCommissionInput.value !== '' ? Number(slopedCommissionInput.value) : activeSlopedCosts.commission_pct;
    const slip = slopedSlippageInput && slopedSlippageInput.value !== '' ? Number(slopedSlippageInput.value) : activeSlopedCosts.slippage_pct;
    activeSlopedCosts = {
        commission_pct: Number.isFinite(comm) && comm >= 0 ? comm : 0.1,
        slippage_pct: Number.isFinite(slip) && slip >= 0 ? slip : 0.05,
    };
    return `&compounding=${slopedCompoundingCheckbox?.checked !== false}&initial_capital=${Number(slopedInitialCapitalInput?.value ?? 10000)}&commission_pct=${activeSlopedCosts.commission_pct}&slippage_pct=${activeSlopedCosts.slippage_pct}`;
}

function getSlopedSignalQueryParams() {
    return `&peak_reclaim_full_candle=${Boolean(slopedPeakReclaimFullCandleCheckbox?.checked)}&line_breakout_buy=${Boolean(slopedLineBreakoutBuyCheckbox?.checked)}&entry_barrier_sell=${Boolean(slopedEntryBarrierSellCheckbox?.checked)}${getAdaptiveLineQueryParams()}`;
}

function getReentryQueryParams() {
    return `&reentry_mode=${encodeURIComponent(getReentryMode())}&reentry_rsi=${getReentryRsiEnabled()}&reentry_ema=${getReentryEmaEnabled()}&reentry_price_breakout=${getReentryPriceEnabled()}&reentry_volume=${getReentryVolumeEnabled()}`;
}

function syncChannelMultVisibility(strategy) {
    const currentStrat = strategy || (strategySelect ? strategySelect.value : '');
    const isChannel = (currentStrat === 'enhanced_channel');
    const isSloped = (currentStrat === 'sloped_lines' || currentStrat === 'slope_lines');
    if (channelMultGroup) channelMultGroup.style.display = isChannel ? 'flex' : 'none';
    if (channelLookbackGroup) channelLookbackGroup.style.display = isChannel ? 'flex' : 'none';
    if (channelStoplossGroup) channelStoplossGroup.style.display = isChannel ? 'flex' : 'none';
    if (channelMidlineGroup) channelMidlineGroup.style.display = isChannel ? 'flex' : 'none';
    if (channelLowerReclaimGroup) channelLowerReclaimGroup.style.display = isChannel ? 'flex' : 'none';
    if (channelCurlGroup) channelCurlGroup.style.display = isChannel ? 'flex' : 'none';
    if (slopedPeakReclaimFullCandleGroup) slopedPeakReclaimFullCandleGroup.style.display = isSloped ? 'flex' : 'none';
    if (slopedAccountingGroup) slopedAccountingGroup.style.display = isSloped ? 'flex' : 'none';
    if (slopedCostsGroup) slopedCostsGroup.style.display = isSloped ? 'flex' : 'none';
    if (slopedLineBreakoutBuyGroup) slopedLineBreakoutBuyGroup.style.display = isSloped ? 'flex' : 'none';
    if (slopedEntryBarrierSellGroup) slopedEntryBarrierSellGroup.style.display = isSloped ? 'flex' : 'none';
    if (slopedFullCandleGroup) slopedFullCandleGroup.style.display = isSloped ? 'flex' : 'none';
    if (slopedWickGroup) slopedWickGroup.style.display = isSloped ? 'flex' : 'none';
    if (slopedGapUpGroup) slopedGapUpGroup.style.display = isSloped ? 'flex' : 'none';
    if (slopedGapDownGroup) slopedGapDownGroup.style.display = isSloped ? 'flex' : 'none';
    for (const group of [slopedAdaptiveGroup, slopedAdaptivePivotsGroup, slopedAdaptiveMarginGroup]) { if (group) group.style.display = isSloped ? 'flex' : 'none'; }
    if (slopedStaggeredLinesGroup) slopedStaggeredLinesGroup.style.display = isSloped ? 'flex' : 'none';
    if (slopedTrendlineLabelsGroup) slopedTrendlineLabelsGroup.style.display = isSloped ? 'flex' : 'none';
    if (slopedConfirmCandlesGroup) slopedConfirmCandlesGroup.style.display = isSloped ? 'flex' : 'none';
    if (slopedPivotLookbackGroup) slopedPivotLookbackGroup.style.display = isSloped ? 'flex' : 'none';
    if (slopedAnchorSourceGroup) slopedAnchorSourceGroup.style.display = isSloped ? 'flex' : 'none';
    if (slopedValidationBoundaryGroup) slopedValidationBoundaryGroup.style.display = isSloped ? 'flex' : 'none';
    if (slopedToleranceGroup) slopedToleranceGroup.style.display = isSloped ? 'flex' : 'none';
    if (slopedInverseColorGroup) slopedInverseColorGroup.style.display = isSloped ? 'flex' : 'none';
    if (slopedLineAngleGroup) slopedLineAngleGroup.style.display = isSloped ? 'flex' : 'none';
    if (slopedStopLossGroup) slopedStopLossGroup.style.display = isSloped ? 'flex' : 'none';
    if (slopedAnchorBarsGroup) slopedAnchorBarsGroup.style.display = isSloped ? 'flex' : 'none';
    if (slopedReentryRow) slopedReentryRow.style.display = isSloped ? 'flex' : 'none';

    document.querySelectorAll('#strategy-params-drawer .param-group').forEach(group => {
        const items = [...group.querySelectorAll('.filter-group, .sloped-reentry-row')];
        if (!items.length) return;
        const anyVisible = items.some(el => el.style.display !== 'none');
        group.hidden = !anyVisible;
    });
}

const bestParamsBadgeGroup = document.getElementById('best-params-badge-group');
const bestParamsBadge = document.getElementById('best-params-badge');
const bestParamsMessage = document.getElementById('best-params-message');
let bestParametersRequestGeneration = 0;

function showMarketDataStatus(data) {
    let node = document.getElementById('market-data-status');
    if (!node) {
        node = document.createElement('div');
        node.id = 'market-data-status';
        node.setAttribute('role', 'status');
        node.style.cssText = 'padding:6px 12px;color:var(--text-secondary);font-size:12px';
        document.querySelector('main')?.prepend(node);
        if (!node.isConnected) document.body.prepend(node);
    }
    const status = data?.data_status;
    node.textContent = status
        ? `${status.source === 'snapshot' ? `Saved candle snapshot (${status.origin})` : 'Local SQLite history'} · ${status.as_of ? `through ${new Date(status.as_of * 1000).toLocaleString()}` : 'no bars'}${status.stale ? ' · stale' : ''}${status.refreshing ? ' · updating in background' : ''}${status.complete ? '' : ' · incomplete history'}${status.error ? ` · ${status.error}` : ''}`
        : '';
}

async function checkedMarketResponse(response) {
    if (response.ok) return response;
    const body = await response.json().catch(() => ({}));
    throw new Error(body.detail || `Market data request failed (HTTP ${response.status})`);
}

function showBestParamsMessage(message, isError = false) {
    if (!bestParamsMessage) return;
    bestParamsMessage.textContent = message || '';
    bestParamsMessage.classList.toggle('error', isError);
    bestParamsMessage.hidden = !message;
}

function resetBestParamsButton() {
    if (!bestParamsBadge) return;
    bestParamsBadge.innerHTML = '<span class="star-icon">★</span> Load Saved Best';
    bestParamsBadge.title = 'Load saved best parameters for this ticker and strategy';
}

async function applyBestParametersIfAvailable(strategy, symbol, { showFeedback = false, refresh = false, restoreSavedSettings = false } = {}) {
    const requestGeneration = ++bestParametersRequestGeneration;
    if (bestParamsBadgeGroup) bestParamsBadgeGroup.style.display = symbol ? 'flex' : 'none';
    if (!strategy || !symbol || strategy === 'all') {
        resetBestParamsButton();
        if (showFeedback) showBestParamsMessage('Choose a ticker and a specific strategy to load saved parameters.', true);
        return false;
    }
    if (!showFeedback) showBestParamsMessage('');
    try {
        const res = await fetch(`/api/best-parameters?strategy=${encodeURIComponent(strategy)}&symbol=${encodeURIComponent(symbol)}${restoreSavedSettings ? "&capture_snapshot=true" : ""}`);
        if (!res.ok) {
            resetBestParamsButton();
            if (showFeedback) showBestParamsMessage(`Could not load saved parameters for ${symbol} and ${strategy}.`, true);
            return false;
        }
        const result = await res.json();
        if (
            requestGeneration !== bestParametersRequestGeneration
            || strategySelect?.value !== strategy
            || tickerSelect?.value !== symbol
        ) return false;
        if (!result.found || !result.data || !result.data.parameters) {
            resetBestParamsButton();
            if (showFeedback) showBestParamsMessage(`No saved best parameters exist for ${symbol} and ${strategy}.`, true);
            return false;
        }

        // Loading badge metadata must not change the active setup. Only an
        // explicit Saved Best click restores strategy controls and captured dates.
        if (restoreSavedSettings) {
            const p = result.data.parameters;
            activeSlopedCosts = { commission_pct: 0.1, slippage_pct: 0.05, ...result.data.costs };

            // Sloped Lines strategy controls
            if (strategy === 'sloped_lines' || strategy === 'slope_lines') {
                if (slopedCompoundingCheckbox) slopedCompoundingCheckbox.checked = p.compounding !== false;
                if (slopedInitialCapitalInput) slopedInitialCapitalInput.value = String(p.initial_capital ?? 10000);
                if (slopedPeakReclaimFullCandleCheckbox) slopedPeakReclaimFullCandleCheckbox.checked = Boolean(p.peak_reclaim_full_candle);
                if (typeof p.full_candle === 'boolean' && slopedFullCandleCheckbox) {
                    slopedFullCandleCheckbox.checked = p.full_candle;
                }
                if (typeof p.use_wick === 'boolean' && slopedWickCheckbox) {
                    slopedWickCheckbox.checked = p.use_wick;
                }
                if (slopedLineBreakoutBuyCheckbox && p.line_breakout_buy !== undefined) slopedLineBreakoutBuyCheckbox.checked = Boolean(p.line_breakout_buy);
                if (slopedEntryBarrierSellCheckbox && p.entry_barrier_sell !== undefined) slopedEntryBarrierSellCheckbox.checked = Boolean(p.entry_barrier_sell);
                if (slopedGapUpCheckbox) {
                    slopedGapUpCheckbox.checked = Boolean(p.gap_up);
                }
                if (slopedGapDownCheckbox) {
                    slopedGapDownCheckbox.checked = Boolean(p.gap_down);
                }
                if (slopedAdaptiveCheckbox) slopedAdaptiveCheckbox.checked = Boolean(p.adaptive_tightening);
                if (slopedAdaptivePivotsSelect) slopedAdaptivePivotsSelect.value = String(p.adaptive_pivot_bars ?? 2);
                if (slopedAdaptiveMarginSelect) slopedAdaptiveMarginSelect.value = String(p.adaptive_min_improvement_atr ?? .25);
                if (slopedStaggeredLinesCheckbox) {
                    slopedStaggeredLinesCheckbox.checked = Boolean(p.staggered_lines);
                }
                if (slopedTrendlineLabelsCheckbox) {
                    slopedTrendlineLabelsCheckbox.checked = Boolean(p.trendline_labels);
                }
                if (p.confirm_candles !== undefined && slopedConfirmCandlesSelect) {
                    slopedConfirmCandlesSelect.value = String(p.confirm_candles);
                }
                if (p.pivot_lookback !== undefined && slopedPivotLookbackSelect) {
                    slopedPivotLookbackSelect.value = String(p.pivot_lookback);
                } else if (slopedPivotLookbackSelect) {
                    slopedPivotLookbackSelect.value = '5';
                }
                if (slopedAnchorSourceSelect) {
                    slopedAnchorSourceSelect.value = p.anchor_source || 'confirmed_pivots';
                }
                if (slopedValidationBoundarySelect) {
                    slopedValidationBoundarySelect.value = p.validation_boundary || 'body';
                }
                if (slopedToleranceSelect) {
                    slopedToleranceSelect.value = String(p.trendline_tolerance ?? 0);
                }
                if (typeof p.inverse_color_trigger === 'boolean' && slopedInverseColorCheckbox) {
                    slopedInverseColorCheckbox.checked = p.inverse_color_trigger;
                }
                if (p.line_angle !== undefined && slopedLineAngleSelect) {
                    const angleTarget = parseFloat(p.line_angle);
                    for (const opt of slopedLineAngleSelect.options) {
                        if (parseFloat(opt.value) === angleTarget) {
                            slopedLineAngleSelect.value = opt.value;
                            break;
                        }
                    }
                }
                if (p.stop_loss_mode && slopedStopLossSelect) {
                    slopedStopLossSelect.value = p.stop_loss_mode;
                }
                if (p.min_anchor_bars !== undefined && slopedAnchorBarsSelect) {
                    slopedAnchorBarsSelect.value = String(p.min_anchor_bars);
                }
                if (slopedReentryModeSelect) {
                    const reentryMode = p.reentry_mode;
                    slopedReentryModeSelect.value = ['none', 'any', 'any_two', 'any_three', 'all'].includes(reentryMode)
                        ? reentryMode
                        : 'none';
                }
                if (slopedReentryRsiCheckbox) {
                    slopedReentryRsiCheckbox.checked = Boolean(p.reentry_rsi);
                }
                if (slopedReentryEmaCheckbox) {
                    slopedReentryEmaCheckbox.checked = Boolean(p.reentry_ema);
                }
                if (slopedReentryPriceCheckbox) {
                    slopedReentryPriceCheckbox.checked = Boolean(p.reentry_price_breakout);
                }
                if (slopedReentryVolumeCheckbox) {
                    slopedReentryVolumeCheckbox.checked = Boolean(p.reentry_volume);
                }
                validateReentrySelection();
            }

            // Enhanced Channel strategy controls
            if (strategy === 'enhanced_channel') {
                if (p.channel_multiplier !== undefined && channelMultSelect) {
                    channelMultSelect.value = String(p.channel_multiplier);
                } else if (p.channel_mult !== undefined && channelMultSelect) {
                    channelMultSelect.value = String(p.channel_mult);
                }
                if (p.lookback !== undefined && channelLookbackSelect) {
                    channelLookbackSelect.value = String(p.lookback);
                }
                if (typeof p.use_stop_loss === 'boolean' && channelStoplossCheckbox) {
                    channelStoplossCheckbox.checked = p.use_stop_loss;
                }
                if (typeof p.midline_cross === 'boolean' && channelMidlineCheckbox) {
                    channelMidlineCheckbox.checked = p.midline_cross;
                }
                if (typeof p.lower_reclaim === 'boolean' && channelLowerReclaimCheckbox) {
                    channelLowerReclaimCheckbox.checked = p.lower_reclaim;
                }
                if (p.channel_curl_mode && channelCurlSelect) {
                    channelCurlSelect.value = p.channel_curl_mode;
                }
            }

            // Timeframe & Resolution if specified in config
            if (result.data.timeframe && result.data.timeframe !== activeResolution) {
                activeResolution = result.data.timeframe;
                document.querySelectorAll('#resolution-btn-group .res-btn').forEach(btn => {
                    btn.classList.toggle('active', btn.dataset.res === activeResolution);
                });
            }
            const resolutionLabels = {
                '30m': '30 Minutes (30m)', '1h': '1 Hour (1H)', '4h': '4 Hours (4H)',
                '12h': '12 Hours (12H)', '1d': 'Daily (1D)', '5d': '5 Days (5D)',
            };
            const resolutionHint = document.getElementById('active-res-hint');
            if (resolutionHint && result.data.timeframe) {
                resolutionHint.textContent = resolutionLabels[activeResolution] || activeResolution;
            }
            if (result.data.period && result.data.period !== activeTimeframe) {
                activeTimeframe = result.data.period;
                document.querySelectorAll('#timeframe-btn-group .range-btn').forEach(btn => {
                    btn.classList.toggle('active', btn.dataset.range === activeTimeframe);
                });
            }
            const timeframeLabels = {
                '3mo': '3 Months (3M)', '1y': '1-Year (1Y)',
                '5y': '5-Year (5Y)', 'max': 'Max History (MAX)',
            };
            const timeframeHint = document.getElementById('active-range-hint');
            if (timeframeHint && result.data.period) {
                timeframeHint.textContent = timeframeLabels[activeTimeframe] || activeTimeframe;
            }

            const window = result.data.backtest_window;
            setCapturedBacktestWindow(window?.start_date && window?.end_date
                ? { ...window, symbol, strategy, timeframe: result.data.timeframe, snapshot_id: result.data.snapshot_id } : null);
            if (window?.trading_window && tradingWindowSelect) tradingWindowSelect.value = window.trading_window;
        }

        // Display Best Params badge
        if (bestParamsBadgeGroup && bestParamsBadge) {
            const perf = result.data.performance || {};
            const pnlText = perf.total_pnl_pct !== undefined
                ? ` (${perf.total_pnl_pct >= 0 ? '+' : ''}${perf.total_pnl_pct}%)`
                : '';
            const beatsText = perf.beats_bnh_pct !== undefined
                ? ` · ${perf.beats_bnh_pct >= 0 ? '+' : ''}${perf.beats_bnh_pct}% vs B&H (B&H: ${perf.buy_and_hold_pct}%)`
                : '';
            const baselineContext = [result.data.timeframe, result.data.period].filter(Boolean).join(' / ').toUpperCase();
            const updatedText = result.data.last_updated ? ` · captured ${result.data.last_updated}` : '';
            bestParamsBadge.innerHTML = `<span class="star-icon">★</span> Saved Best${pnlText} baseline`;
            bestParamsBadge.title = `Click to apply this preset. Changing tickers retains your active settings. Historical optimization snapshot for ${symbol} · ${strategy}${baselineContext ? ` · ${baselineContext}` : ''}${updatedText}${beatsText}. Current P&L cards are recalculated using the current strategy engine, data, range, and trading window.`;
            bestParamsBadgeGroup.style.display = 'flex';
        }
        if (showFeedback) {
            const dates = capturedBacktestWindow
                ? ` Window: ${capturedBacktestWindow.start_date} through ${capturedBacktestWindow.end_date}.`
                : ' No captured dates are recorded for this preset; using the rolling range.';
            showBestParamsMessage(`Loaded saved best parameters for ${symbol} and ${strategy}.${dates}${result.data.snapshot_origin ? ` Candle snapshot: ${result.data.snapshot_origin}.` : ""}${result.data.engine_changed ? " Strategy code has changed since this snapshot was recorded." : ""}`);
        }
        if (refresh) {
            if (slopedCommissionInput) slopedCommissionInput.value = String(activeSlopedCosts.commission_pct);
            if (slopedSlippageInput) slopedSlippageInput.value = String(activeSlopedCosts.slippage_pct);
            await updateDashboard();
        }
        return true;
    } catch (e) {
        console.warn('[TV] Error applying best parameters:', e);
        resetBestParamsButton();
        if (showFeedback) showBestParamsMessage(`Could not load saved parameters for ${symbol} and ${strategy}.`, true);
        return false;
    }
}

// ----- Chart Globals (Regular Tab) -----
let chart = null;
let candlestickSeries = null;
let activeResolution = '1d'; // Default: 1D candles
let capturedBacktestWindow = null;
let activeTimeframe = '1y';  // Default: 1-Year range
let trendlineSeries = []; // LineSeries for trendline overlays
let volumeChart = null;
let volumeSeries = null;
let rsiChart = null;
let rsiSeries = null;
let rsiUpperGuide = null;
let rsiLowerGuide = null;
let rsiBoundsSeries = null;
let vixSeries = null;
let currentVixCandles = [];
let currentCandles = [];
let currentTrades = [];
let currentTradeMap = new Map();
let allSymbols = [];
let wbSortKey = 'index';
let wbSortDir = 'asc';
let equityChart = null;
let equityStrategySeries = null;
let equityBnhSeries = null;
let drawdownChart = null;
let drawdownSeries = null;
let sessionZoneFrame = null;
let volumeProfileFrame = null;
let chartDataUpdateInProgress = false;
let dashboardRequestGeneration = 0;

// ----- Tab State -----
let activeTab = 'regular';

function sessionLabelForCandle(candle) {
    if (candle?.session) return candle.session;
    if (!candle?.time) return 'regular market';
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(candle.time * 1000));
    const hour = Number(parts.find(part => part.type === 'hour')?.value || 0);
    const minute = Number(parts.find(part => part.type === 'minute')?.value || 0);
    const clock = (hour * 60) + minute;
    if (clock >= 240 && clock < 570) return 'pre-market';
    if (clock >= 570 && clock < 960) return 'regular market';
    if (clock >= 960 && clock < 1200) return 'after hours';
    return 'overnight';
}

function ensureSessionZoneLayer(container) {
    if (!container) return null;
    let layer = container.querySelector(':scope > .session-zone-layer');
    if (!layer) {
        layer = document.createElement('div');
        layer.className = 'session-zone-layer';
        container.appendChild(layer);
    }
    return layer;
}

function renderSessionZones(targetChart, containerId, candles) {
    const container = document.getElementById(containerId);
    const layer = ensureSessionZoneLayer(container);
    if (!layer) return 0;
    layer.replaceChildren();
    if (!targetChart || !candles?.length || !['30m', '1h', '4h', '12h'].includes(activeResolution)) return 0;

    const points = candles.map(candle => ({
        candle,
        session: sessionLabelForCandle(candle),
        x: targetChart.timeScale().timeToCoordinate(candle.time),
    }));
    const groups = [];
    for (let index = 0; index < points.length; index += 1) {
        const point = points[index];
        if (!['pre-market', 'after hours'].includes(point.session) || point.x == null) continue;
        if (!activeTradingWindowIncludes(point.session)) continue;
        const previous = groups.at(-1);
        if (previous && previous.session === point.session && previous.end === index - 1) {
            previous.end = index;
        } else {
            groups.push({ session: point.session, start: index, end: index });
        }
    }

    const containerWidth = container.clientWidth;
    groups.forEach(group => {
        const first = points[group.start];
        const last = points[group.end];
        const previousX = points[group.start - 1]?.x;
        const nextX = points[group.end + 1]?.x;
        const fallbackStep = Math.max(2, Math.abs((nextX ?? last.x + 8) - (previousX ?? first.x - 8)) / Math.max(2, group.end - group.start + 2));
        const left = previousX == null ? first.x - fallbackStep / 2 : (previousX + first.x) / 2;
        const right = nextX == null ? last.x + fallbackStep / 2 : (last.x + nextX) / 2;
        const clippedLeft = Math.max(0, left);
        const clippedRight = Math.min(containerWidth, right);
        if (clippedRight <= clippedLeft) return;
        const zone = document.createElement('div');
        zone.className = `session-zone ${group.session.replace(' ', '-')}`;
        zone.style.left = `${clippedLeft}px`;
        zone.style.width = `${clippedRight - clippedLeft}px`;
        zone.title = group.session;
        layer.appendChild(zone);
    });
    return layer.childElementCount;
}

function renderAllSessionZones() {
    sessionZoneFrame = null;
    const zoneCount = renderSessionZones(chart, 'tv-chart', currentCandles);
    if (volumeChart) renderSessionZones(volumeChart, 'volume-chart', currentCandles);
    if (rsiChart) renderSessionZones(rsiChart, 'rsi-chart', currentCandles);
    const legend = document.getElementById('session-zone-legend');
    if (legend) {
        const visibleSessions = new Set(currentCandles.map(sessionLabelForCandle));
        const preMarketItem = legend.querySelector('.session-swatch.pre-market')?.parentElement;
        const afterHoursItem = legend.querySelector('.session-swatch.after-hours')?.parentElement;
        if (preMarketItem) preMarketItem.hidden = !activeTradingWindowIncludes('pre-market') || !visibleSessions.has('pre-market');
        if (afterHoursItem) afterHoursItem.hidden = !activeTradingWindowIncludes('after hours') || !visibleSessions.has('after hours');
        legend.hidden = zoneCount === 0;
    }
}

function scheduleSessionZoneRender() {
    if (sessionZoneFrame != null) cancelAnimationFrame(sessionZoneFrame);
    sessionZoneFrame = requestAnimationFrame(renderAllSessionZones);
}

function ensureVolumeProfileLayer() {
    const container = document.getElementById('tv-chart');
    const host = container?.closest('.chart-wrapper');
    if (!container || !host) return null;
    let canvas = host.querySelector(':scope > .volume-profile-layer');
    if (!canvas) {
        canvas = document.createElement('canvas');
        canvas.className = 'volume-profile-layer';
        canvas.setAttribute('aria-hidden', 'true');
        host.appendChild(canvas);
    }
    canvas.style.left = `${container.offsetLeft}px`;
    canvas.style.top = `${container.offsetTop}px`;
    return canvas;
}

function buildVisibleVolumeProfile(candles, binCount = 30) {
    if (!candles.length || binCount < 1) return null;
    const priceLow = Math.min(...candles.map(candle => Number(candle.low)));
    const priceHigh = Math.max(...candles.map(candle => Number(candle.high)));
    const binSize = (priceHigh - priceLow) / binCount || 1;
    const volumes = new Array(binCount).fill(0);
    candles.forEach(candle => {
        const volume = Number(candle.volume || 0);
        const range = Math.max(Number(candle.high) - Number(candle.low), 0);
        const first = Math.max(0, Math.min(binCount - 1, Math.floor((Number(candle.low) - priceLow) / binSize)));
        const last = Math.max(0, Math.min(binCount - 1, Math.floor((Number(candle.high) - priceLow) / binSize)));
        if (range === 0 || first === last) {
            volumes[first] += volume;
            return;
        }
        for (let index = first; index <= last; index += 1) {
            const low = priceLow + index * binSize;
            const overlap = Math.min(Number(candle.high), low + binSize) - Math.max(Number(candle.low), low);
            volumes[index] += volume * Math.max(overlap, 0) / range;
        }
    });
    const maxVolume = Math.max(...volumes);
    return {
        maxVolume,
        pocIndex: volumes.indexOf(maxVolume),
        bins: volumes.map((volume, index) => ({
            low: priceLow + index * binSize,
            high: priceLow + (index + 1) * binSize,
            volume,
        })),
    };
}

function renderVolumeProfile() {
    volumeProfileFrame = null;
    const container = document.getElementById('tv-chart');
    const canvas = ensureVolumeProfileLayer();
    if (!container || !canvas) return;
    const enabled = activeTab === 'advanced' && Boolean(volumeProfileIndicatorCheckbox?.checked);
    container.dataset.volumeProfileVisible = String(enabled);
    if (!enabled || !chart || !candlestickSeries || !currentCandles.length) {
        canvas.hidden = true;
        container.dataset.volumeProfileBinCount = '0';
        container.dataset.volumeProfileCandleCount = '0';
        return;
    }

    let logicalRange = null;
    try { logicalRange = chart.timeScale().getVisibleLogicalRange(); } catch (_) {}
    const first = Math.max(0, Math.floor(logicalRange?.from ?? 0));
    const last = Math.min(currentCandles.length - 1, Math.ceil(logicalRange?.to ?? (currentCandles.length - 1)));
    const visibleCandles = currentCandles.slice(first, last + 1);
    const profile = buildVisibleVolumeProfile(visibleCandles, 30);
    if (!profile || profile.maxVolume <= 0) {
        canvas.hidden = true;
        container.dataset.volumeProfileBinCount = '0';
        container.dataset.volumeProfileCandleCount = String(visibleCandles.length);
        return;
    }

    canvas.hidden = false;
    const width = container.clientWidth;
    const height = container.clientHeight;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(width * ratio));
    canvas.height = Math.max(1, Math.round(height * ratio));
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const context = canvas.getContext('2d');
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    const paneRight = Math.min(width, chart.timeScale().width?.() || width);
    const maxBarWidth = paneRight * 0.24;
    profile.bins.forEach((bin, index) => {
        const top = candlestickSeries.priceToCoordinate(bin.high);
        const bottom = candlestickSeries.priceToCoordinate(bin.low);
        if (top == null || bottom == null || bin.volume <= 0) return;
        const barWidth = (bin.volume / profile.maxVolume) * maxBarWidth;
        context.fillStyle = index === profile.pocIndex ? 'rgba(255, 183, 77, 0.58)' : 'rgba(59, 130, 246, 0.28)';
        context.fillRect(paneRight - barWidth, top, barWidth, Math.max(1, bottom - top - 1));
    });
    container.dataset.volumeProfileBinCount = String(profile.bins.length);
    container.dataset.volumeProfileCandleCount = String(visibleCandles.length);
}

function scheduleVolumeProfileRender() {
    if (volumeProfileFrame != null) cancelAnimationFrame(volumeProfileFrame);
    volumeProfileFrame = requestAnimationFrame(renderVolumeProfile);
}

// ============================================================
// TAB SWITCHING
// ============================================================
function initTabs() {
    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const tab = btn.dataset.tab;
            if (tab === activeTab) return;
            switchTab(tab);
        });
    });
}

function switchTab(tab) {
    activeTab = tab;
    localStorage.setItem(ACTIVE_TAB_STORAGE_KEY, tab);

    // Update tab buttons
    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.tab === tab);
    });

    const sidebar = document.querySelector('.tab-sidebar');
    sidebar?.classList.toggle('advanced-mode', tab === 'advanced');
    document.getElementById('panel-regular')?.classList.add('active');
    updateIndicatorVisibility();

    refreshMainChartLayout();
    requestAnimationFrame(() => requestAnimationFrame(refreshMainChartLayout));
    scheduleSessionZoneRender();
    if (filtersLoaded) {
        updateDashboard();
    }
}

// ============================================================
// STEP 1: Initialize Regular TradingView chart
// ============================================================
function initChart() {
    const container = document.getElementById('tv-chart');
    if (!container) {
        console.error('[TV] No chart container found');
        return;
    }

    // Clear any previous child nodes
    container.innerHTML = '';

    chart = LightweightCharts.createChart(container, {
        ...marketChartOptions,
        width: container.clientWidth || 800,
        height: container.clientHeight || 500,
        layout: {
            background: { type: 'solid', color: 'transparent' },
            textColor: '#94A3B8',
        },
        grid: {
            vertLines: { color: 'rgba(255, 255, 255, 0.05)' },
            horzLines: { color: 'rgba(255, 255, 255, 0.05)' },
        },
        timeScale: {
            ...marketChartOptions.timeScale,
            borderColor: 'rgba(255, 255, 255, 0.1)',
            timeVisible: true,
            secondsVisible: false,
        },
        crosshair: {
            mode: 1,
            vertLine: { color: '#3B82F6', labelBackgroundColor: '#3B82F6' },
            horzLine: { color: '#3B82F6', labelBackgroundColor: '#3B82F6' }
        }
    });

    // Support both LightweightCharts v4 and v5 APIs
    if (typeof chart.addCandlestickSeries === 'function') {
        candlestickSeries = chart.addCandlestickSeries({
            upColor: '#10B981',
            downColor: '#EF4444',
            borderVisible: false,
            wickUpColor: '#10B981',
            wickDownColor: '#EF4444'
        });
    } else if (typeof chart.addSeries === 'function' && typeof LightweightCharts.CandlestickSeries !== 'undefined') {
        candlestickSeries = chart.addSeries(LightweightCharts.CandlestickSeries, {
            upColor: '#10B981',
            downColor: '#EF4444',
            borderVisible: false,
            wickUpColor: '#10B981',
            wickDownColor: '#EF4444'
        });
    } else {
        console.error('[TV] Could not create candlestick series with loaded chart library.');
    }

    vixSeries = addLineSeriesCompat(chart, {
        color: '#FF9800',
        lineWidth: 2,
        lastValueVisible: true,
        priceLineVisible: false,
        crosshairMarkerVisible: true,
        priceScaleId: 'vix',
        title: 'VIX',
        visible: false,
    });
    if (vixSeries) {
        chart.priceScale('vix').applyOptions({
            scaleMargins: { top: 0.05, bottom: 0.3 },
            borderVisible: true,
            borderColor: '#FF9800',
            textColor: '#FF9800',
            visible: false,
        });
        vixSeries.createPriceLine({ price: 25, color: 'rgba(255,152,0,0.3)', lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: 'VIX 25' });
        vixSeries.createPriceLine({ price: 30, color: 'rgba(255,87,34,0.3)', lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: 'VIX 30' });
        vixSeries.createPriceLine({ price: 35, color: 'rgba(244,67,54,0.3)', lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: 'VIX 35' });
    }

    new ResizeObserver(entries => {
        if (chart && container) {
            const width = container.clientWidth || (entries[0] && entries[0].contentRect.width) || 800;
            const height = container.clientHeight || (entries[0] && entries[0].contentRect.height) || 500;
            if (width > 50 && height > 50) {
                const visibleRange = chart.timeScale().getVisibleLogicalRange();
                chart.applyOptions({ width, height });
                if (visibleRange) chart.timeScale().setVisibleLogicalRange(visibleRange);
                scheduleSessionZoneRender();
                scheduleVolumeProfileRender();
            }
        }
    }).observe(container);

    chart.timeScale().subscribeVisibleTimeRangeChange(range => {
        scheduleSessionZoneRender();
        scheduleVolumeProfileRender();
        if (!range || chartDataUpdateInProgress) return;
        safelySetIndicatorRange(equityChart, true, range);
        safelySetIndicatorRange(drawdownChart, true, range);
        if (activeTab !== 'advanced') return;
        safelySetIndicatorRange(volumeChart, volumeIndicatorCheckbox?.checked, range);
        safelySetIndicatorRange(rsiChart, rsiIndicatorCheckbox?.checked, range);
    });

    initCrosshairHud();
}

function createIndicatorChart(container, height) {
    const indicatorChart = LightweightCharts.createChart(container, {
        ...marketChartOptions,
        width: container.clientWidth || 800,
        height,
        layout: {
            background: { type: 'solid', color: 'transparent' },
            textColor: '#94A3B8',
        },
        grid: {
            vertLines: { color: 'rgba(255, 255, 255, 0.04)' },
            horzLines: { color: 'rgba(255, 255, 255, 0.04)' },
        },
        timeScale: {
            ...marketChartOptions.timeScale,
            borderColor: 'rgba(255, 255, 255, 0.1)',
            timeVisible: true,
            secondsVisible: false,
        },
        rightPriceScale: {
            borderColor: 'rgba(255, 255, 255, 0.1)',
            scaleMargins: { top: 0.12, bottom: 0.12 },
        },
        crosshair: {
            mode: 1,
            vertLine: { color: '#3B82F6', labelBackgroundColor: '#3B82F6' },
            horzLine: { color: '#3B82F6', labelBackgroundColor: '#3B82F6' },
        },
        handleScroll: false,
        handleScale: false,
    });

    new ResizeObserver(entries => {
        const width = container.clientWidth || entries[0]?.contentRect?.width || 800;
        if (width > 50) {
            const visibleRange = indicatorChart.timeScale().getVisibleLogicalRange();
            indicatorChart.applyOptions({ width, height });
            if (visibleRange) indicatorChart.timeScale().setVisibleLogicalRange(visibleRange);
            scheduleSessionZoneRender();
        }
    }).observe(container);
    return indicatorChart;
}

function addLineSeriesCompat(targetChart, options) {
    if (typeof targetChart.addLineSeries === 'function') return targetChart.addLineSeries(options);
    if (typeof targetChart.addSeries === 'function' && LightweightCharts.LineSeries) {
        return targetChart.addSeries(LightweightCharts.LineSeries, options);
    }
    return null;
}

function initIndicatorCharts() {
    const volumeContainer = document.getElementById('volume-chart');
    if (!volumeChart && volumeContainer) {
        volumeChart = createIndicatorChart(volumeContainer, 138);
        const options = {
            priceFormat: { type: 'volume' },
            priceLineVisible: false,
            lastValueVisible: true,
        };
        if (typeof volumeChart.addHistogramSeries === 'function') {
            volumeSeries = volumeChart.addHistogramSeries(options);
        } else if (typeof volumeChart.addSeries === 'function' && LightweightCharts.HistogramSeries) {
            volumeSeries = volumeChart.addSeries(LightweightCharts.HistogramSeries, options);
        }
    }

    const rsiContainer = document.getElementById('rsi-chart');
    if (!rsiChart && rsiContainer) {
        rsiChart = createIndicatorChart(rsiContainer, 138);
        rsiSeries = addLineSeriesCompat(rsiChart, {
            color: '#A78BFA',
            lineWidth: 2,
            priceLineVisible: false,
            lastValueVisible: true,
        });
        rsiUpperGuide = addLineSeriesCompat(rsiChart, {
            color: 'rgba(239, 68, 68, 0.55)',
            lineWidth: 1,
            lineStyle: 2,
            priceLineVisible: false,
            lastValueVisible: false,
        });
        rsiLowerGuide = addLineSeriesCompat(rsiChart, {
            color: 'rgba(16, 185, 129, 0.55)',
            lineWidth: 1,
            lineStyle: 2,
            priceLineVisible: false,
            lastValueVisible: false,
        });
        rsiBoundsSeries = addLineSeriesCompat(rsiChart, {
            color: 'rgba(0, 0, 0, 0)',
            lineWidth: 1,
            priceLineVisible: false,
            lastValueVisible: false,
        });
    }
}

function calculateRSI(candles, period = 14) {
    if (!candles || candles.length <= period) return [];
    let gains = 0;
    let losses = 0;
    for (let i = 1; i <= period; i += 1) {
        const change = candles[i].close - candles[i - 1].close;
        gains += Math.max(change, 0);
        losses += Math.max(-change, 0);
    }
    let avgGain = gains / period;
    let avgLoss = losses / period;
    const values = [];
    const rsiValue = () => avgLoss === 0 ? 100 : 100 - (100 / (1 + (avgGain / avgLoss)));
    values.push({ time: candles[period].time, value: Number(rsiValue().toFixed(2)) });

    for (let i = period + 1; i < candles.length; i += 1) {
        const change = candles[i].close - candles[i - 1].close;
        avgGain = ((avgGain * (period - 1)) + Math.max(change, 0)) / period;
        avgLoss = ((avgLoss * (period - 1)) + Math.max(-change, 0)) / period;
        values.push({ time: candles[i].time, value: Number(rsiValue().toFixed(2)) });
    }
    return values;
}

function safelySetIndicatorRange(indicatorChart, enabled, range) {
    if (!indicatorChart || !enabled || !range) return;
    try {
        indicatorChart.timeScale().setVisibleRange(range);
    } catch (_) {
        // A series can briefly have no logical range while its data is replaced.
        // The post-render synchronization below will retry once every series is ready.
    }
}

function syncIndicatorRanges() {
    if (!chart || chartDataUpdateInProgress) return;
    let range;
    try {
        range = chart.timeScale().getVisibleRange();
    } catch (_) {
        return;
    }
    if (!range) return;
    safelySetIndicatorRange(volumeChart, volumeIndicatorCheckbox?.checked, range);
    safelySetIndicatorRange(rsiChart, rsiIndicatorCheckbox?.checked, range);
}

function renderAdvancedIndicators(candles) {
    if (!candles || activeTab !== 'advanced') return;
    initIndicatorCharts();

    if (volumeSeries) {
        const volumeData = candles.map(candle => ({
            time: candle.time,
            value: Number(candle.volume || 0),
            color: candle.close >= candle.open ? 'rgba(16, 185, 129, 0.65)' : 'rgba(239, 68, 68, 0.65)',
        }));
        volumeSeries.setData(volumeData);
        const latestVolume = volumeData.at(-1)?.value;
        const value = document.getElementById('volume-indicator-value');
        if (value) value.textContent = latestVolume == null ? '—' : Intl.NumberFormat(undefined, { notation: 'compact' }).format(latestVolume);
        const volumeContainer = document.getElementById('volume-chart');
        if (volumeContainer) volumeContainer.dataset.pointCount = String(volumeData.length);
    }

    const rsiData = calculateRSI(candles);
    if (rsiSeries) rsiSeries.setData(rsiData);
    if (rsiData.length > 0) {
        const firstTime = rsiData[0].time;
        const lastTime = rsiData[rsiData.length - 1].time;
        rsiUpperGuide?.setData([{ time: firstTime, value: 70 }, { time: lastTime, value: 70 }]);
        rsiLowerGuide?.setData([{ time: firstTime, value: 30 }, { time: lastTime, value: 30 }]);
        rsiBoundsSeries?.setData([{ time: firstTime, value: 0 }, { time: lastTime, value: 100 }]);
    }
    const rsiValue = document.getElementById('rsi-indicator-value');
    if (rsiValue) rsiValue.textContent = rsiData.length ? rsiData[rsiData.length - 1].value.toFixed(2) : '—';
    const rsiContainer = document.getElementById('rsi-chart');
    if (rsiContainer) rsiContainer.dataset.pointCount = String(rsiData.length);
    requestAnimationFrame(() => {
        syncIndicatorRanges();
        scheduleSessionZoneRender();
    });
}

function renderVixOverlay(candles, metadata = {}) {
    const enabled = activeTab === 'advanced' && Boolean(vixIndicatorCheckbox?.checked);
    currentVixCandles = (candles || [])
        .filter(candle => candle && typeof candle.time === 'number' && Number.isFinite(Number(candle.close)))
        .sort((a, b) => a.time - b.time)
        .filter((candle, index, values) => index === 0 || candle.time !== values[index - 1].time);
    const points = currentVixCandles.map(candle => ({
        time: candle.time,
        value: Number(candle.close),
    }));
    vixSeries?.setData(points);
    const visible = enabled && points.length > 0;
    vixSeries?.applyOptions({ visible });
    chart?.priceScale('vix').applyOptions({ visible });
    const container = document.getElementById('tv-chart');
    if (container) {
        container.dataset.vixPointCount = String(points.length);
        container.dataset.vixVisible = String(visible);
        container.dataset.vixResolution = metadata.timeframe || '';
        container.dataset.vixTimeframe = metadata.period || '';
        container.dataset.vixTradingWindow = metadata.trading_window || '';
    }
}

function updateIndicatorVisibility() {
    const advanced = activeTab === 'advanced';
    const showVolume = advanced && Boolean(volumeIndicatorCheckbox?.checked);
    const showRsi = advanced && Boolean(rsiIndicatorCheckbox?.checked);
    indicatorStack?.classList.toggle('active', advanced && (showVolume || showRsi));
    volumeIndicatorPane?.classList.toggle('active', showVolume);
    rsiIndicatorPane?.classList.toggle('active', showRsi);
    const showVix = advanced && Boolean(vixIndicatorCheckbox?.checked) && currentVixCandles.length > 0;
    vixSeries?.applyOptions({ visible: showVix });
    chart?.priceScale('vix').applyOptions({ visible: showVix });
    const chartContainer = document.getElementById('tv-chart');
    if (chartContainer) chartContainer.dataset.vixVisible = String(showVix);
    scheduleVolumeProfileRender();
    if (advanced) {
        requestAnimationFrame(() => {
            renderAdvancedIndicators(currentCandles);
            syncIndicatorRanges();
            refreshMainChartLayout();
        });
    }
}

// ============================================================
// STEP 1b: Floating Crosshair Inspection HUD & Backtest Workbench
// ============================================================
function initCrosshairHud() {
    const hud = document.getElementById('chart-inspection-hud');
    if (!chart || !candlestickSeries || !hud) return;
    chart.subscribeCrosshairMove(param => {
        if (!param || !param.time || !param.seriesData) {
            hud.hidden = true;
            return;
        }
        const bar = param.seriesData.get(candlestickSeries);
        if (!bar) {
            hud.hidden = true;
            return;
        }
        const candle = currentCandles.find(c => c.time === param.time);
        const vol = candle?.volume != null ? Intl.NumberFormat(undefined, { notation: 'compact' }).format(candle.volume) : '—';
        const dt = formatMarketChartTime(param.time, true, false);
        const tradesAtBar = currentTradeMap.get(param.time) || [];
        let tradeHtml = '';
        if (tradesAtBar.length) {
            tradeHtml = tradesAtBar.map(item => {
                const cls = item.pnl >= 0 ? 'profit' : 'loss';
                return `<div class="hud-trade"><strong>${item.label}</strong> <span class="${cls}">${item.detail}</span></div>`;
            }).join('');
        }
        hud.innerHTML = `<div class="hud-ohlc"><span>${dt}</span><span>O ${Number(bar.open).toFixed(2)}</span><span>H ${Number(bar.high).toFixed(2)}</span><span>L ${Number(bar.low).toFixed(2)}</span><span>C ${Number(bar.close).toFixed(2)}</span><span>Vol ${vol}</span></div>${tradeHtml}`;
        hud.hidden = false;
    });
}

function initWorkbenchCharts() {
    const eqEl = document.getElementById('equity-chart');
    const ddEl = document.getElementById('drawdown-chart');
    if (eqEl && !equityChart && typeof LightweightCharts !== 'undefined') {
        equityChart = LightweightCharts.createChart(eqEl, {
            ...marketChartOptions,
            width: eqEl.clientWidth || 500,
            height: 210,
            layout: { background: { type: 'solid', color: 'transparent' }, textColor: '#94A3B8' },
            grid: { vertLines: { color: 'rgba(255,255,255,0.04)' }, horzLines: { color: 'rgba(255,255,255,0.04)' } },
            timeScale: { ...marketChartOptions.timeScale, borderColor: 'rgba(255,255,255,0.1)', timeVisible: true },
            rightPriceScale: { borderColor: 'rgba(255,255,255,0.1)' },
        });
        equityStrategySeries = addLineSeriesCompat(equityChart, { color: '#3B82F6', lineWidth: 2, title: 'Strategy' });
        equityBnhSeries = addLineSeriesCompat(equityChart, { color: '#94A3B8', lineWidth: 1, lineStyle: 2, title: 'B&H' });
        new ResizeObserver(() => { if (equityChart && eqEl.clientWidth > 50) equityChart.applyOptions({ width: eqEl.clientWidth, height: 210 }); }).observe(eqEl);
    }
    if (ddEl && !drawdownChart && typeof LightweightCharts !== 'undefined') {
        drawdownChart = LightweightCharts.createChart(ddEl, {
            ...marketChartOptions,
            width: ddEl.clientWidth || 400,
            height: 210,
            layout: { background: { type: 'solid', color: 'transparent' }, textColor: '#94A3B8' },
            grid: { vertLines: { color: 'rgba(255,255,255,0.04)' }, horzLines: { color: 'rgba(255,255,255,0.04)' } },
            timeScale: { ...marketChartOptions.timeScale, borderColor: 'rgba(255,255,255,0.1)', timeVisible: true },
            rightPriceScale: { borderColor: 'rgba(255,255,255,0.1)' },
        });
        if (typeof drawdownChart.addAreaSeries === 'function') {
            drawdownSeries = drawdownChart.addAreaSeries({ lineColor: '#EF4444', topColor: 'rgba(239,68,68,0.05)', bottomColor: 'rgba(239,68,68,0.35)', lineWidth: 2 });
        } else {
            drawdownSeries = addLineSeriesCompat(drawdownChart, { color: '#EF4444', lineWidth: 2 });
        }
        new ResizeObserver(() => { if (drawdownChart && ddEl.clientWidth > 50) drawdownChart.applyOptions({ width: ddEl.clientWidth, height: 210 }); }).observe(ddEl);
    }
}

function renderBacktestWorkbench(statsData, tradesData) {
    const trades = Array.isArray(tradesData?.trades) ? tradesData.trades : [];
    currentTrades = trades;
    const badge = document.getElementById('wb-trades-badge');
    if (badge) badge.textContent = String(trades.length);

    const setText = (id, text, cls = '') => {
        const el = document.getElementById(id);
        if (!el) return;
        el.textContent = text;
        el.className = 'wb-kpi-val' + (cls ? ` ${cls}` : '');
    };
    const maxDd = statsData?.max_drawdown_pct;
    setText('wb-max-dd', maxDd != null ? `${Number(maxDd).toFixed(2)}%` : '--', maxDd < 0 ? 'loss' : '');
    const pf = statsData?.profit_factor;
    setText('wb-profit-factor', pf != null ? (pf >= 999 ? '∞' : Number(pf).toFixed(2)) : '--', pf >= 1 ? 'profit' : pf > 0 ? 'loss' : '');
    const sharpe = statsData?.sharpe_ratio;
    setText('wb-sharpe', sharpe != null ? Number(sharpe).toFixed(2) : '--', sharpe >= 1 ? 'profit' : '');
    const exp = statsData?.expectancy_pct;
    setText('wb-expectancy', exp != null ? `${exp >= 0 ? '+' : ''}${Number(exp).toFixed(2)}%` : '--', exp >= 0 ? 'profit' : 'loss');
    const avgG = statsData?.avg_gain_pct;
    const avgL = statsData?.avg_loss_pct;
    setText('wb-avg-win-loss', avgG != null && avgL != null ? `+${Number(avgG).toFixed(2)}% / ${Number(avgL).toFixed(2)}%` : '--');
    const wins = statsData?.winning_trades;
    const losses = statsData?.losing_trades;
    setText('wb-win-loss-count', wins != null && losses != null ? `${wins}W / ${losses}L` : '--');
    const longs = statsData?.long_trades ?? trades.filter(t => ['buy', 'long'].includes(String(t.side || '').toLowerCase())).length;
    const shorts = statsData?.short_trades ?? (trades.length - longs);
    setText('wb-long-short', `${longs}L / ${shorts}S`);

    initWorkbenchCharts();
    const curve = Array.isArray(statsData?.equity_curve) ? statsData.equity_curve : [];
    if (equityStrategySeries && equityBnhSeries) {
        equityStrategySeries.setData(curve.map(pt => ({ time: pt.time, value: pt.strategy_equity })));
        equityBnhSeries.setData(curve.map(pt => ({ time: pt.time, value: pt.bnh_equity })));
        equityChart?.timeScale().fitContent();
    }
    if (drawdownSeries) {
        drawdownSeries.setData(curve.map(pt => ({ time: pt.time, value: pt.drawdown_pct })));
        drawdownChart?.timeScale().fitContent();
    }

    renderTradesLedger(trades);
    renderExitBreakdown(trades);
}

function renderTradesLedger(trades) {
    const tbody = document.getElementById('trades-ledger-body');
    if (!tbody) return;
    if (!trades.length) {
        tbody.innerHTML = '<tr><td colspan="11" class="wb-empty">No trades for the current filter.</td></tr>';
        return;
    }
    const indexed = trades.map((t, idx) => ({ ...t, index: idx + 1 }));
    indexed.sort((a, b) => {
        const av = a[wbSortKey] ?? '';
        const bv = b[wbSortKey] ?? '';
        const cmp = (typeof av === 'number' && typeof bv === 'number') ? av - bv : String(av).localeCompare(String(bv));
        return wbSortDir === 'asc' ? cmp : -cmp;
    });
    tbody.innerHTML = indexed.map(t => {
        const pnlUsd = Number(t.pnl_usd || 0);
        const pnlPct = Number(t.pnl_pct || 0);
        const cls = pnlPct >= 0 ? 'profit' : 'loss';
        const sideLabel = ['buy', 'long'].includes(String(t.side || '').toLowerCase()) ? 'LONG' : 'SHORT';
        const entryDate = t.created_at ? String(t.created_at).slice(0, 16).replace('T', ' ') : '—';
        const exitDate = t.closed_at ? String(t.closed_at).slice(0, 16).replace('T', ' ') : 'Open';
        const shares = t.quantity != null ? Number(t.quantity).toFixed(4).replace(/0+$/, '').replace(/\.$/, '') : '—';
        const bal = t.balance_after != null ? `$${Number(t.balance_after).toFixed(2)}` : '—';
        return `<tr data-entry-at="${t.created_at || ''}" data-exit-at="${t.closed_at || ''}"><td>${t.index}</td><td>${sideLabel}</td><td>${entryDate}</td><td>$${Number(t.entry_price || 0).toFixed(2)}</td><td>${exitDate}</td><td>${t.exit_price != null ? `$${Number(t.exit_price).toFixed(2)}` : '—'}</td><td>${t.exit_reason || t.entry_reason || '—'}</td><td>${shares}</td><td class="${cls}">${pnlUsd >= 0 ? '+' : '-'}$${Math.abs(pnlUsd).toFixed(2)}</td><td class="${cls}">${pnlPct >= 0 ? '+' : ''}${pnlPct.toFixed(2)}%</td><td>${bal}</td></tr>`;
    }).join('');

    tbody.querySelectorAll('tr[data-entry-at]').forEach(row => {
        row.addEventListener('click', () => {
            if (!chart || !currentCandles.length) return;
            const tStart = findNearestCandleTime(toChartTime(row.dataset.entryAt), currentCandles);
            const tEnd = row.dataset.exitAt ? findNearestCandleTime(toChartTime(row.dataset.exitAt), currentCandles) : tStart;
            const iStart = currentCandles.findIndex(c => c.time === tStart);
            const iEnd = currentCandles.findIndex(c => c.time === tEnd);
            if (iStart >= 0) {
                const from = Math.max(0, iStart - 10);
                const to = Math.min(currentCandles.length - 1, Math.max(iStart, iEnd) + 10);
                chart.timeScale().setVisibleLogicalRange({ from: from - 0.5, to: to + 0.5 });
            }
        });
    });
}

function renderExitBreakdown(trades) {
    const tbody = document.getElementById('exit-breakdown-body');
    if (!tbody) return;
    if (!trades.length) {
        tbody.innerHTML = '<tr><td colspan="5" class="wb-empty">No exit breakdown available.</td></tr>';
        return;
    }
    const groups = new Map();
    trades.forEach(t => {
        const key = t.exit_reason || (t.status === 'open' ? 'open' : 'signal_exit');
        if (!groups.has(key)) groups.set(key, { count: 0, wins: 0, pnlUsd: 0, sumPct: 0 });
        const g = groups.get(key);
        g.count += 1;
        if (Number(t.pnl_pct || 0) > 0) g.wins += 1;
        g.pnlUsd += Number(t.pnl_usd || 0);
        g.sumPct += Number(t.pnl_pct || 0);
    });
    tbody.innerHTML = Array.from(groups.entries()).map(([reason, g]) => {
        const wr = ((g.wins / g.count) * 100).toFixed(1);
        const avg = (g.sumPct / g.count).toFixed(2);
        const cls = g.pnlUsd >= 0 ? 'profit' : 'loss';
        return `<tr><td>${reason}</td><td>${g.count}</td><td>${wr}%</td><td class="${cls}">${g.pnlUsd >= 0 ? '+' : '-'}$${Math.abs(g.pnlUsd).toFixed(2)}</td><td class="${Number(avg) >= 0 ? 'profit' : 'loss'}">${Number(avg) >= 0 ? '+' : ''}${avg}%</td></tr>`;
    }).join('');
}

function initBacktestWorkbench() {
    document.querySelectorAll('.wb-tab-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const target = btn.dataset.wbTab;
            document.querySelectorAll('.wb-tab-btn').forEach(b => {
                const active = b === btn;
                b.classList.toggle('active', active);
                b.setAttribute('aria-selected', String(active));
            });
            document.querySelectorAll('.wb-panel').forEach(p => p.classList.toggle('active', p.id === `wb-panel-${target}`));
            if (target === 'overview') {
                equityChart?.timeScale().fitContent();
                drawdownChart?.timeScale().fitContent();
            }
        });
    });
    document.querySelectorAll('#trades-ledger-table th[data-sort]').forEach(th => {
        th.addEventListener('click', () => {
            const key = th.dataset.sort;
            if (wbSortKey === key) wbSortDir = wbSortDir === 'asc' ? 'desc' : 'asc';
            else { wbSortKey = key; wbSortDir = 'asc'; }
            renderTradesLedger(currentTrades);
        });
    });
    document.getElementById('export-trades-csv')?.addEventListener('click', () => {
        if (!currentTrades.length) return;
        const cols = ['side', 'created_at', 'entry_price', 'closed_at', 'exit_price', 'exit_reason', 'quantity', 'pnl_usd', 'pnl_pct', 'balance_after'];
        const lines = [cols.join(','), ...currentTrades.map(t => cols.map(c => JSON.stringify(t[c] ?? '')).join(','))];
        const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${tickerSelect.value || 'trades'}_${strategySelect.value || 'strategy'}.csv`;
        a.click();
        URL.revokeObjectURL(url);
    });
}

// ============================================================
// STEP 2: Candle Resolution & Timeframe / Range Handling (Regular Tab)
// ============================================================
function setResolution(res) {
    activeResolution = res;
    document.querySelectorAll('#resolution-btn-group .res-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.res === res);
    });
    const resLabels = {
        '30m': '30 Minutes (30m)',
        '1h': '1 Hour (1H)',
        '4h': '4 Hours (4H)',
        '12h': '12 Hours (12H)',
        '1d': 'Daily (1D)',
        '5d': '5 Days (5D)'
    };
    const hintEl = document.getElementById('active-res-hint');
    if (hintEl) hintEl.textContent = resLabels[res] || res;
    updateDashboard();
}

function getCapturedWindowQuery(timeframe = activeResolution, includeSnapshot = true) {
    const window = capturedBacktestWindow;
    if (!window || window.symbol !== tickerSelect.value || window.strategy !== strategySelect.value) return '';
    const snapshotMatches = includeSnapshot && window.snapshot_id && (!window.timeframe || window.timeframe === timeframe) && (!window.trading_window || window.trading_window === getActiveTradingWindow());
    return `&start_date=${encodeURIComponent(window.start_date)}&end_date=${encodeURIComponent(window.end_date)}${snapshotMatches ? `&snapshot_id=${encodeURIComponent(window.snapshot_id)}` : ""}`;
}

function setCapturedBacktestWindow(window = null) {
    capturedBacktestWindow = window;
    const controls = document.getElementById('saved-window-controls');
    const label = document.getElementById('saved-window-label');
    if (controls) controls.hidden = !window;
    if (label) label.textContent = window ? `Saved window: ${window.start_date} → ${window.end_date}` : '';
    const hint = document.getElementById('active-range-hint');
    if (hint) hint.textContent = window
        ? `${window.start_date} → ${window.end_date}` : `${activeTimeframe.toUpperCase()} (rolling)`;
}

function setTimeframe(range) {
    setCapturedBacktestWindow();
    activeTimeframe = range;
    document.querySelectorAll('#timeframe-btn-group .range-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.range === range);
    });
    const rangeLabels = {
        '3mo': '3 Months (3M)',
        '1y': '1-Year (1Y)',
        '5y': '5-Year (5Y)',
        'max': 'Max History (MAX)'
    };
    const hintEl = document.getElementById('active-range-hint');
    if (hintEl) hintEl.textContent = rangeLabels[range] || range;
    updateDashboard();
}

function initTimeframeButtons() {
    document.querySelectorAll('#resolution-btn-group .res-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const res = e.currentTarget.dataset.res;
            if (res && res !== activeResolution) {
                setResolution(res);
            }
        });
    });

    document.querySelectorAll('#timeframe-btn-group .range-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const range = e.currentTarget.dataset.range;
            if (range && (range !== activeTimeframe || capturedBacktestWindow)) {
                setTimeframe(range);
            }
        });
    });
}

// ============================================================
// STEP 2b: Advanced Timeframe Handler (fetches new data)


// ============================================================
// STEP 3: Load filter dropdowns from /api/filters
// ============================================================
async function loadFilters() {
    try {
        const [res, marketRes] = await Promise.all([
            fetch('/api/filters'),
            fetch('/api/market-status', { cache: 'no-store' }),
        ]);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (marketRes.ok && tradingWindowSelect) {
            const marketData = await marketRes.json();
            const configuredWindow = marketData.configured_default_window || 'regular market';
            const migratedWindow = consumeLegacyTradingWindow();
            tradingWindowSelect.value = migratedWindow || configuredWindow;
            if (migratedWindow && migratedWindow !== configuredWindow) {
                try {
                    const selectedWindow = encodeURIComponent(migratedWindow);
                    const response = await fetch(`/api/trading-window?trading_window=${selectedWindow}`, { method: 'POST' });
                    if (!response.ok) throw new Error(`HTTP ${response.status}`);
                } catch (err) {
                    console.warn('[TV] Could not persist migrated trading window:', err);
                }
            }
            ensureIntradayResolutionForExtendedWindow();
        }

        // Populate ticker dropdown
        allSymbols = Array.isArray(data.symbols) ? data.symbols : [];
        const renderTickerOptions = (filterText = '') => {
            const prev = tickerSelect.value;
            const q = filterText.trim().toUpperCase();
            const list = q ? allSymbols.filter(s => s.toUpperCase().includes(q)) : allSymbols;
            tickerSelect.innerHTML = '';
            if (!list.length) {
                tickerSelect.innerHTML = '<option value="">No matching ticker</option>';
                return;
            }
            list.forEach(sym => {
                const opt = document.createElement('option');
                opt.value = sym;
                opt.textContent = sym;
                tickerSelect.appendChild(opt);
            });
            if (prev && list.includes(prev)) tickerSelect.value = prev;
        };
        renderTickerOptions();
        if (tickerSearchInput) {
            tickerSearchInput.oninput = () => renderTickerOptions(tickerSearchInput.value);
            tickerSearchInput.onkeydown = (e) => {
                if (e.key === 'Enter' && tickerSelect.value) {
                    tickerSelect.dispatchEvent(new Event('change'));
                }
            };
        }

        // Populate strategy dropdown
        strategySelect.innerHTML = '<option value="all">All Strategies</option>';
        if (data.strategies && data.strategies.length > 0) {
            data.strategies.forEach(strat => {
                const opt = document.createElement('option');
                opt.value = strat;
                opt.textContent = strat;
                strategySelect.appendChild(opt);
            });
        }

        // Default to sloped_lines strategy if available
        const defaultStrategy = 'sloped_lines';
        const hasDefault = data.strategies && data.strategies.includes(defaultStrategy);
        if (hasDefault) {
            strategySelect.value = defaultStrategy;
        }
        syncChannelMultVisibility(strategySelect.value);

        // Wire up change listeners — update both tabs
        if (bestParamsBadge) {
            bestParamsBadge.onclick = async () => {
                bestParamsBadge.disabled = true;
                try {
                    await applyBestParametersIfAvailable(strategySelect.value, tickerSelect.value, {
                        showFeedback: true,
                        restoreSavedSettings: true,
                        refresh: true,
                    });
                } finally {
                    bestParamsBadge.disabled = false;
                }
            };
        }
        tickerSelect.onchange = async () => {
            if (capturedBacktestWindow) {
                setCapturedBacktestWindow({ ...capturedBacktestWindow, symbol: tickerSelect.value, snapshot_id: undefined });
            }
            await applyBestParametersIfAvailable(strategySelect.value, tickerSelect.value);
            scheduleDashboardUpdate(true);
        };
        strategySelect.onchange = async () => {
            setCapturedBacktestWindow();
            syncChannelMultVisibility(strategySelect.value);
            await applyBestParametersIfAvailable(strategySelect.value, tickerSelect.value);
            scheduleDashboardUpdate(true);
        };
        if (tradingWindowSelect) {
            tradingWindowSelect.onchange = async () => {
                ensureIntradayResolutionForExtendedWindow();
                try {
                    const selectedWindow = encodeURIComponent(getActiveTradingWindow());
                    const response = await fetch(`/api/trading-window?trading_window=${selectedWindow}`, { method: 'POST' });
                    if (!response.ok) throw new Error(`HTTP ${response.status}`);
                } catch (err) {
                    console.warn('[TV] Could not persist trading window:', err);
                }
                scheduleDashboardUpdate(true);
                checkMarketAndRefresh();
            };
        }
        for (const control of [
            channelMultSelect, channelLookbackSelect, channelStoplossCheckbox, channelMidlineCheckbox,
            channelLowerReclaimCheckbox, channelCurlSelect, slopedFullCandleCheckbox, slopedWickCheckbox,
            slopedAdaptiveCheckbox, slopedGapUpCheckbox, slopedGapDownCheckbox, slopedStaggeredLinesCheckbox,
            slopedTrendlineLabelsCheckbox, slopedConfirmCandlesSelect, slopedPivotLookbackSelect,
            slopedAnchorSourceSelect, slopedValidationBoundarySelect, slopedToleranceSelect,
            slopedInverseColorCheckbox, slopedAdaptivePivotsSelect, slopedAdaptiveMarginSelect,
            slopedLineAngleSelect, slopedStopLossSelect, slopedAnchorBarsSelect,
            slopedCommissionInput, slopedSlippageInput, compactMarkersCheckbox,
        ]) {
            if (control) {
                control.onchange = () => scheduleDashboardUpdate();
            }
        }
        if (slopedReentryModeSelect) {
            slopedReentryModeSelect.onchange = () => {
                if (getReentryMode() === 'any_three') {
                    for (const checkbox of [
                        slopedReentryRsiCheckbox,
                        slopedReentryEmaCheckbox,
                        slopedReentryPriceCheckbox,
                        slopedReentryVolumeCheckbox,
                    ]) {
                        if (checkbox) checkbox.checked = true;
                    }
                }
                validateReentrySelection();
                scheduleDashboardUpdate();
            };
        }
        for (const control of [
            slopedReentryRsiCheckbox,
            slopedReentryEmaCheckbox,
            slopedReentryPriceCheckbox,
            slopedReentryVolumeCheckbox,
        ]) {
            if (control) {
                control.onchange = () => {
                    validateReentrySelection();
                    scheduleDashboardUpdate();
                };
            }
        }
        syncChannelMultVisibility(strategySelect.value);
        filtersLoaded = true;
        ensureIntradayResolutionForExtendedWindow();

        // Trigger initial data load with best parameters if combination exists
        if (data.symbols && data.symbols.length > 0) {
            await applyBestParametersIfAvailable(strategySelect.value, tickerSelect.value);
            await updateDashboard();
        }

    } catch (err) {
        console.error('[TV] loadFilters failed:', err);
        tickerSelect.innerHTML = '<option value="">Error loading data</option>';
    }
}

// ============================================================
// Yahoo Finance auto-refresh during the configured market session
// ============================================================
function formatMarketTime(isoValue) {
    if (!isoValue) return '';
    const value = new Date(isoValue);
    if (Number.isNaN(value.getTime())) return '';
    return value.toLocaleString([], {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZoneName: 'short',
    });
}

function renderMarketStatus(status, failed = false) {
    if (!marketRefreshStatus) return;
    const text = marketRefreshStatus.querySelector('.market-status-text');
    marketRefreshStatus.classList.toggle('open', Boolean(status?.is_open));
    marketRefreshStatus.classList.toggle('error', failed);
    if (failed) {
        if (text) text.textContent = 'Yahoo refresh status unavailable';
        return;
    }
    if (status.is_open) {
        const last = lastDataRefreshAt
            ? ` · updated ${new Date(lastDataRefreshAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
            : '';
        if (text) text.textContent = `${status.active_trading_window} active · Yahoo every ${status.refresh_minutes} min${last}`;
    } else {
        const next = formatMarketTime(status.next_refresh_at);
        if (text) text.textContent = next ? `Market closed · resumes ${next}` : 'Market closed';
    }
    marketRefreshStatus.title = `${status.market} · ${status.timezone}`;
}

async function checkMarketAndRefresh() {
    try {
        const tradingWindow = getActiveTradingWindow();
        const response = await fetch(`/api/market-status?trading_window=${encodeURIComponent(tradingWindow)}`, { cache: 'no-store' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const status = await response.json();
        renderMarketStatus(status);

        const refreshMs = Number(status.refresh_minutes) * 60 * 1000;
        const refreshDue = !lastDataRefreshAt || Date.now() - lastDataRefreshAt >= refreshMs;
        if (!status.is_open || !refreshDue || autoRefreshInFlight) return;

        autoRefreshInFlight = true;
        try {
            await updateDashboard();
            renderMarketStatus(status);
        } finally {
            autoRefreshInFlight = false;
        }
    } catch (err) {
        console.warn('[TV] Market refresh check failed:', err);
        renderMarketStatus(null, true);
    }
}

function startMarketRefresh() {
    if (marketStatusTimer) clearInterval(marketStatusTimer);
    checkMarketAndRefresh();
    marketStatusTimer = setInterval(checkMarketAndRefresh, 60 * 1000);
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) checkMarketAndRefresh();
    });
}

// ============================================================
// Helpers
// ============================================================
function setLoading(active, overlayId = 'loading') {
    const overlay = document.getElementById(overlayId);
    if (!overlay) return;
    if (active) overlay.classList.add('active');
    else overlay.classList.remove('active');
}

function toChartTime(isoString) {
    if (!isoString) return Math.floor(Date.now() / 1000);
    let str = String(isoString).trim();
    // Handle double-timestamp corrupted strings like "2024-05-01 14:30T09:30:00+00:00"
    if (str.includes(' ') && str.includes('T')) {
        str = str.split('T')[0].replace(' ', 'T');
        if (str.split(':').length === 2) str += ':00';
    } else {
        str = str.replace(' ', 'T');
    }
    let ts = new Date(str).getTime();
    if (isNaN(ts)) {
        const match = str.match(/\d{4}-\d{2}-\d{2}/);
        if (match) {
            ts = new Date(match[0] + 'T12:00:00Z').getTime();
        }
    }
    if (isNaN(ts)) return Math.floor(Date.now() / 1000);
    return Math.floor(ts / 1000);
}

function findNearestCandleTime(tradeTime, candles) {
    if (!candles || candles.length === 0) return tradeTime;
    let closest = candles[0].time;
    let minDiff = Math.abs(tradeTime - closest);
    for (let i = 1; i < candles.length; i++) {
        const diff = Math.abs(tradeTime - candles[i].time);
        if (diff < minDiff) {
            minDiff = diff;
            closest = candles[i].time;
        }
    }
    return closest;
}

function isTimeInCandleRange(tradeTime, candles) {
    if (!candles || candles.length === 0) return false;
    const minTime = candles[0].time;
    const maxTime = candles[candles.length - 1].time;
    const step = candles.length > 1 ? (candles[1].time - candles[0].time) : 86400;
    const margin = step >= 86400 ? Math.max(step, 86400 * 4) : Math.max(step * 2, 3600);
    return tradeTime >= (minTime - margin) && tradeTime <= (maxTime + margin);
}

function isStopLossReason(reason) {
    if (!reason || typeof reason !== 'string') return false;
    const r = reason.toLowerCase();
    return r.includes('stop') || r.includes('stopgap') || r.includes('trailing');
}

function getSlopedEntryMarkerStyle(reason, isLong) {
    if (reason === 'breakout' || reason === 'support_break') {
        return {
            markerClass: 'sloped-line-signal',
            prefix: reason === 'support_break' ? 'LINE SUPPORT BREAK ' : 'LINE BREAKOUT ',
            color: isLong ? '#059669' : '#DC2626',
        };
    }
    if (reason === 'gap_up') {
        return { markerClass: 'sloped-gap-up', prefix: 'BODY GAP UP ', color: '#14B8A6' };
    }
    if (reason === 'recovery_reentry') {
        return { markerClass: 'sloped-reentry', prefix: 'RECOVERY REENTRY ', color: '#22D3EE' };
    }
    if (reason === 'exit_peak_reclaim') {
        return { markerClass: 'sloped-reentry', prefix: 'PEAK RECLAIM ', color: '#6EE7B7' };
    }
    if (reason === 'barrier_trap_reentry') {
        return { markerClass: 'sloped-reentry', prefix: 'TRAP REENTRY ', color: '#22D3EE' };
    }
    return { markerClass: 'sloped-other-entry', prefix: 'OTHER SIGNAL ', color: '#A78BFA' };
}

function getSlopedExitMarkerStyle(reason, isLong, isWin) {
    if (reason === 'support_break' || reason === 'resistance_break') {
        return {
            markerClass: 'sloped-line-signal',
            prefix: reason === 'support_break' ? 'LINE SUPPORT BREAK ' : 'LINE RESISTANCE BREAK ',
            color: reason === 'support_break' ? '#DC2626' : '#059669',
        };
    }
    if (reason === 'gap_down') {
        return { markerClass: 'sloped-gap-down', prefix: 'BODY GAP DOWN ', color: '#E11D48' };
    }
    if (reason === 'entry_barrier_break') {
        return { markerClass: 'sloped-protection', prefix: 'ENTRY BARRIER ', color: '#F59E0B' };
    }
    if (reason === 'atr_stop_buffer') {
        return { markerClass: 'sloped-protection', prefix: 'ATR STOP ', color: '#F97316' };
    }
    if (reason === 'end_of_data') {
        return { markerClass: 'sloped-end-of-data', prefix: 'END OF DATA ', color: '#94A3B8' };
    }
    return {
        markerClass: 'sloped-other-exit',
        prefix: 'OTHER EXIT ',
        color: isWin ? '#A78BFA' : '#7C3AED',
    };
}

function buildMarkers(tradesData, sorted, strategy) {
    if (!sorted || sorted.length === 0 || !tradesData || !Array.isArray(tradesData.trades)) {
        return [];
    }

    const markers = [];
    const showStrategy = strategy === 'all';

    tradesData.trades.forEach(trade => {
        const entryTime = toChartTime(trade.created_at);
        if (isTimeInCandleRange(entryTime, sorted)) {
            const snappedEntry = findNearestCandleTime(entryTime, sorted);
            const sideStr = (trade.side || '').toLowerCase();
            const isLong = sideStr === 'buy' || sideStr === 'long';
            const stratPrefix = showStrategy ? `${trade.strategy} ` : '';
            const isSlopedTrade = (trade.strategy === 'sloped_lines') || (strategy === 'sloped_lines');
            const isExitPeakReclaim = trade.entry_reason === 'exit_peak_reclaim';
            const isBarrierTrapReentry = trade.entry_reason === 'barrier_trap_reentry';
            const isMidlineCross = (trade.entry_reason === 'midline_cross') || (trade.notes && trade.notes.includes('midline_cross'));
            const isMidlineReclaim = (trade.entry_reason === 'midline_reclaim') || (trade.notes && trade.notes.includes('midline_reclaim'));
            const isChannelReclaim = (trade.entry_reason === 'channel_reclaim') || (trade.notes && trade.notes.includes('channel_reclaim'));
            const isChannelInflection = (trade.entry_reason === 'channel_inflection') || (trade.notes && trade.notes.includes('channel_inflection'));
            const isStopEntry = isStopLossReason(trade.entry_reason) || isStopLossReason(trade.notes);
            const slopedStyle = isSlopedTrade ? getSlopedEntryMarkerStyle(trade.entry_reason, isLong) : null;
            const entryPrefix = slopedStyle?.prefix || (isExitPeakReclaim ? 'EXIT PEAK RECLAIM ' : (isBarrierTrapReentry ? 'BARRIER TRAP REENTRY ' : (isStopEntry ? 'STOP LOSS ' : (isMidlineCross ? 'MID CROSS ' : (isMidlineReclaim ? 'MID RECLAIM ' : (isChannelReclaim ? 'LOWER RECLAIM ' : (isChannelInflection ? 'CHANNEL CURL ' : '')))))));
            const entryColor = slopedStyle?.color || (isMidlineCross ? '#0EA5E9' : (isMidlineReclaim ? '#3B82F6' : (isChannelReclaim ? '#06B6D4' : (isChannelInflection ? '#FACC15' : (isLong ? '#10B981' : '#F59E0B')))));

            // 1. Entry Marker
            markers.push({
                time: snappedEntry,
                position: isLong ? 'belowBar' : 'aboveBar',
                color: entryColor,
                shape: isLong ? 'arrowUp' : 'arrowDown',
                markerClass: slopedStyle?.markerClass || 'default-entry',
                text: `${stratPrefix}${entryPrefix}${isLong ? 'BUY' : 'SHORT'} $${Number(trade.entry_price || 0).toFixed(2)}${trade.quantity != null ? ` · ${Number(trade.quantity).toFixed(6).replace(/0+$/, '').replace(/\.$/, '')} shares` : ''}`
            });
        }

        // 2. Exit Marker (if trade has an exit recorded)
        if (trade.status === 'closed' && trade.exit_price != null && trade.closed_at) {
            const exitTime = toChartTime(trade.closed_at);
            if (isTimeInCandleRange(exitTime, sorted)) {
                const snappedExit = findNearestCandleTime(exitTime, sorted);
                const sideStr = (trade.side || '').toLowerCase();
                const isLong = sideStr === 'buy' || sideStr === 'long';
                const isWin = (trade.pnl_usd || 0) >= 0;
                const pnlPct = Number(trade.pnl_pct || 0);
                const pnlSign = pnlPct >= 0 ? '+' : '';
                const stratPrefix = showStrategy ? `${trade.strategy} ` : '';
                const isSlopedTrade = (trade.strategy === 'sloped_lines') || (strategy === 'sloped_lines');
                const isSupportBreak = (trade.exit_reason === 'support_break');
                const isResistanceBreak = (trade.exit_reason === 'resistance_break');
                const isStopExit = isStopLossReason(trade.exit_reason) || isStopLossReason(trade.notes);
                const isMidlineCrossExit = (trade.exit_reason === 'midline_cross_exit') || (trade.notes && trade.notes.includes('midline_cross_exit'));
                const isMidStop = (trade.exit_reason === 'midline_stop_exit') || (trade.notes && trade.notes.includes('midline_stop'));
                const isChannelCurlExit = (trade.exit_reason === 'channel_curl_exit') || (trade.notes && trade.notes.includes('channel_curl_exit')) || (trade.exit_reason === 'channel_curl_sell');
                const slopedStyle = isSlopedTrade ? getSlopedExitMarkerStyle(trade.exit_reason, isLong, isWin) : null;
                const exitPrefix = slopedStyle?.prefix || (isSupportBreak ? 'SUPPORT BREAK ' : (isResistanceBreak ? 'RESISTANCE BREAK ' : (isChannelCurlExit ? 'CHANNEL CURL ' : (isMidlineCrossExit ? 'MID CROSS ' : (isMidStop ? 'MID STOP ' : (isStopExit ? 'STOP LOSS ' : ''))))));
                const action = isLong ? 'SELL' : 'COVER';
                const exitColor = slopedStyle?.color || (isSupportBreak ? '#3B82F6' : (isChannelCurlExit ? '#EC4899' : ((isMidStop || isStopExit) ? '#F43F5E' : (isWin ? '#10B981' : '#EF4444'))));

                markers.push({
                    time: snappedExit,
                    position: isLong ? 'aboveBar' : 'belowBar',
                    color: exitColor,
                    shape: isLong ? 'arrowDown' : 'arrowUp',
                    markerClass: slopedStyle?.markerClass || 'default-exit',
                    text: `${stratPrefix}${exitPrefix}${action} $${Number(trade.exit_price).toFixed(2)} (${pnlSign}${pnlPct.toFixed(1)}%)${trade.quantity != null ? ` · ${Number(trade.quantity).toFixed(6)} shares · P&L $${Number(trade.pnl_usd).toFixed(2)} · balance $${Number(trade.balance_after).toFixed(2)}` : ''}`
                });
            }
        }
    });

    // Consolidate markers sharing exact same candle time & position
    const consolidatedMap = new Map();
    markers.forEach(m => {
        const key = `${m.time}_${m.position}_${m.markerClass}`;
        if (!consolidatedMap.has(key)) {
            consolidatedMap.set(key, { ...m, count: 1 });
        } else {
            const existing = consolidatedMap.get(key);
            existing.count += 1;
            const isMidStop = (existing.text && existing.text.includes('MID STOP')) || (m.text && m.text.includes('MID STOP'));
            const isSL = (existing.text && existing.text.includes('STOP LOSS')) || (m.text && m.text.includes('STOP LOSS'));
            const isMid = (existing.text && existing.text.includes('MID RECLAIM')) || (m.text && m.text.includes('MID RECLAIM'));
            const isLowerReclaim = (existing.text && existing.text.includes('LOWER RECLAIM')) || (m.text && m.text.includes('LOWER RECLAIM'));
            const isCurlBuy = (existing.text && existing.text.includes('CHANNEL CURL BUY')) || (m.text && m.text.includes('CHANNEL CURL BUY'));
            const isCurlSell = (existing.text && existing.text.includes('CHANNEL CURL SELL')) || (m.text && m.text.includes('CHANNEL CURL SELL'));
            const action = m.position === 'belowBar' ? 'BUY' : 'SELL';
            let prefix = '';
            if (isCurlSell) prefix = 'CHANNEL CURL ';
            else if (isMidStop) prefix = 'MID STOP ';
            else if (isSL) prefix = 'STOP LOSS ';
            else if (isMid) prefix = 'MID RECLAIM ';
            else if (isLowerReclaim) prefix = 'LOWER RECLAIM ';
            else if (isCurlBuy) prefix = 'CHANNEL CURL ';
            existing.text = `${existing.count}x ${prefix}${action}`;
            if (isCurlSell && m.position === 'aboveBar') existing.color = '#EC4899';
            else if ((isMidStop || isSL) && m.position === 'aboveBar') existing.color = '#F43F5E';
            if (isMid && m.position === 'belowBar') existing.color = '#3B82F6';
            if (isLowerReclaim && m.position === 'belowBar') existing.color = '#06B6D4';
            if (isCurlBuy && m.position === 'belowBar') existing.color = '#FACC15';
        }
    });

    const useCompact = Boolean(compactMarkersCheckbox?.checked);
    const finalMarkers = Array.from(consolidatedMap.values()).map(({ markerClass, ...marker }) => {
        if (!useCompact) return marker;
        const dir = marker.position === 'belowBar' ? '▲' : '▼';
        return { ...marker, text: marker.count > 1 ? `${marker.count}x ${dir}` : dir };
    });

    // Buy & Hold Entry and Exit Markers (Silver color: #C0C0C0)
    const sortedTrades = [...tradesData.trades]
        .filter(t => t.created_at && t.entry_price != null)
        .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));

    if (sortedTrades.length > 0) {
        const firstTrade = sortedTrades[0];
        const closedTrades = sortedTrades.filter(t => t.status === 'closed' && t.exit_price != null && t.closed_at);
        const lastTrade = closedTrades.length > 0 ? closedTrades[closedTrades.length - 1] : sortedTrades[sortedTrades.length - 1];

        const entryPrice = Number(firstTrade.entry_price);
        const exitPrice = lastTrade.exit_price != null ? Number(lastTrade.exit_price) : Number(lastTrade.entry_price);

        if (entryPrice > 0) {
            const bnhPct = ((exitPrice - entryPrice) / entryPrice) * 100;
            const bnhSign = bnhPct >= 0 ? '+' : '';

            // B&H Entry
            const entryTime = toChartTime(firstTrade.created_at);
            if (isTimeInCandleRange(entryTime, sorted)) {
                const snappedEntry = findNearestCandleTime(entryTime, sorted);
                finalMarkers.push({
                    time: snappedEntry,
                    position: 'belowBar',
                    color: '#C0C0C0',
                    shape: 'circle',
                    size: 2,
                    text: `B&H BUY $${entryPrice.toFixed(2)}`
                });
            }

            // B&H Exit
            const exitTime = toChartTime(lastTrade.closed_at || lastTrade.created_at);
            if (isTimeInCandleRange(exitTime, sorted)) {
                const snappedExit = findNearestCandleTime(exitTime, sorted);
                finalMarkers.push({
                    time: snappedExit,
                    position: 'aboveBar',
                    color: '#C0C0C0',
                    shape: 'circle',
                    size: 2,
                    text: `B&H EXIT $${exitPrice.toFixed(2)} (${bnhSign}${bnhPct.toFixed(1)}%)`
                });
            }
        }
    }

    return finalMarkers.sort((a, b) => a.time - b.time);
}

// ============================================================
// TRENDLINE OVERLAY
// ============================================================
const SLOPED_TRENDLINE_COLORS = {
    resistance: ['#10B981', '#34D399', '#6EE7B7', '#A7F3D0'],
    support: ['#3B82F6', '#60A5FA', '#93C5FD', '#BFDBFE'],
};

function getSlopedTrendlinePresentation(trendline) {
    const type = trendline?.type === 'resistance' ? 'resistance' : 'support';
    const level = Math.max(1, Number.parseInt(trendline?.level, 10) || 1);
    const palette = SLOPED_TRENDLINE_COLORS[type];
    return {
        level,
        color: trendline.status === 'superseded' ? (type === 'support' ? 'rgba(59,130,246,0.3)' : 'rgba(16,185,129,0.3)') : palette[Math.min(level - 1, palette.length - 1)],
        width: trendline.status === 'superseded' ? 1 : Math.min(4, level + 1),
        badge: trendline.adaptive ? `A${level}` : (level > 1 ? `L${level}` : ''),
        badgePosition: type === 'resistance' ? 'aboveBar' : 'belowBar',
    };
}

async function fetchAndRenderTrendlines(symbol, chartInstance, candleData, existingSeriesList, strategy = 'enhanced_lines', fullCandle = true, timeframe = '1d', period = '1y', useWick = false, confirmCandles = 0, pivotLookback = 5, inverseColorTrigger = false, lineAngle = 0, stopLossMode = 'none', minAnchorBars = 2, anchorSource = 'confirmed_pivots', validationBoundary = 'body', trendlineTolerance = 0, gapUp = false, gapDown = false, staggeredLines = false, showTrendlineLabels = false, isCurrent = () => true, revisionParam = '') {
    // Counts let the UI smoke test verify that returned trendlines were actually drawn.
    const summary = { returned: 0, drawn: 0, levelBadges: 0 };
    try {
        const fullCandleParam = (strategy === 'sloped_lines' || strategy === 'slope_lines') ? `&full_candle=${fullCandle}&use_wick=${useWick}&confirm_candles=${confirmCandles}&pivot_lookback=${pivotLookback}&anchor_source=${encodeURIComponent(anchorSource)}&validation_boundary=${encodeURIComponent(validationBoundary)}&trendline_tolerance=${trendlineTolerance}&gap_up=${gapUp}&gap_down=${gapDown}&staggered_lines=${staggeredLines}&inverse_color_trigger=${inverseColorTrigger}&line_angle=${lineAngle}&stop_loss_mode=${encodeURIComponent(stopLossMode)}&min_anchor_bars=${minAnchorBars}${getReentryQueryParams()}${getSlopedSignalQueryParams()}${getSlopedAccountingQueryParams()}` : '';
        const tradingWindow = encodeURIComponent(getActiveTradingWindow());
        const res = await fetch(`/api/trendlines?symbol=${encodeURIComponent(symbol)}&strategy=${encodeURIComponent(strategy)}&timeframe=${encodeURIComponent(timeframe)}&period=${encodeURIComponent(period)}&trading_window=${tradingWindow}${getCapturedWindowQuery(timeframe)}${fullCandleParam}${revisionParam}`);
        if (!res.ok) return summary;
        const data = await res.json();
        if (!isCurrent()) return summary;
        existingSeriesList.forEach(s => {
            try { chartInstance.removeSeries(s); } catch (_) {}
        });
        existingSeriesList.length = 0;
        if (!data.trendlines || data.trendlines.length === 0) return summary;
        summary.returned = data.trendlines.length;
        const chartContainer = document.getElementById('tv-chart');
        if (chartContainer && chartInstance === chart) {
            chartContainer.dataset.trendlineLabelsVisible = String(Boolean(showTrendlineLabels));
            chartContainer.dataset.activeTrendlineLabelCount = String(
                data.trendlines.filter(line => line.status === 'active').length
            );
        }

        if (candleData.length === 0) return summary;
        const firstCandle = candleData[0].time;
        const lastCandle = candleData[candleData.length - 1].time;

        data.trendlines.forEach(tl => {
            const showAxisLabel = Boolean(showTrendlineLabels && tl.status === 'active');
            const slopedPresentation = strategy === 'sloped_lines'
                ? getSlopedTrendlinePresentation(tl)
                : null;
            const startTime = tl.start_time || toChartTime(tl.start_date);
            const endTime = tl.end_time || toChartTime(tl.end_date);

            // Only render lines that overlap with visible candle data
            if (endTime < firstCandle || startTime > lastCandle) return;

            let color;
            let lineStyle = 2; // default dashed
            if (strategy === 'sloped_lines') {
                // Descending resistance = green (breakout = buy)
                // Ascending support = blue (breakdown = sell)
                color = slopedPresentation.color;
                lineStyle = 0; // Solid line for sloped lines
            } else {
                color = tl.color || (tl.type === 'support' ? 'rgba(16, 185, 129, 0.6)' : 'rgba(245, 158, 11, 0.6)');
                lineStyle = 2; // Dashed for enhanced_lines
            }

            const snappedStart = findNearestCandleTime(startTime, candleData);
            let snappedEnd = findNearestCandleTime(endTime, candleData);
            const candleTimes = new Set(candleData.map(candle => candle.time));
            const projectedPoints = Array.isArray(tl.points)
                ? tl.points
                    .map(point => ({
                        time: point.time || toChartTime(point.date),
                        value: Number(point.value),
                    }))
                    .filter(point => candleTimes.has(point.time) && Number.isFinite(point.value))
                : [];

            if (snappedEnd <= snappedStart) {
                // Ensure strictly ascending time for Lightweight Charts
                const startIdx = candleData.findIndex(c => c.time === snappedStart);
                if (startIdx !== -1 && startIdx + 1 < candleData.length) {
                    snappedEnd = candleData[startIdx + 1].time;
                } else {
                    return;
                }
            }

            const addTrendlineSeries = (dataPoints, style, width, title, showLevelBadge = false) => {
                if (dataPoints.length < 2 || dataPoints[1].time <= dataPoints[0].time) return false;
                const seriesOptions = {
                    color,
                    lineWidth: width,
                    lineStyle: style,
                    crosshairMarkerVisible: false,
                    lastValueVisible: showAxisLabel,
                    priceLineVisible: false,
                    title: showAxisLabel ? title : '',
                };
                let lineSeries;
                if (typeof chartInstance.addLineSeries === 'function') {
                    lineSeries = chartInstance.addLineSeries(seriesOptions);
                } else if (typeof chartInstance.addSeries === 'function' && typeof LightweightCharts.LineSeries !== 'undefined') {
                    lineSeries = chartInstance.addSeries(LightweightCharts.LineSeries, seriesOptions);
                }
                if (!lineSeries) return false;
                lineSeries.setData(dataPoints);
                if (showLevelBadge && slopedPresentation?.badge && typeof lineSeries.setMarkers === 'function') {
                    lineSeries.setMarkers([{
                        time: dataPoints[0].time,
                        position: slopedPresentation.badgePosition,
                        color: slopedPresentation.color,
                        shape: 'circle',
                        text: slopedPresentation.badge,
                    }]);
                    summary.levelBadges += 1;
                }
                existingSeriesList.push(lineSeries);
                return true;
            };

            const confirmationTime = tl.confirmation_time ? findNearestCandleTime(tl.confirmation_time, candleData) : null;
            if (tl.adaptive && confirmationTime != null && confirmationTime >= snappedEnd) {
                if (addTrendlineSeries(projectedPoints, 2, 1, `${tl.label || ''} (forming)`, false)) summary.drawn += 1;
            } else if (
                strategy === 'sloped_lines'
                && confirmationTime != null
                && confirmationTime > snappedStart
                && confirmationTime < snappedEnd
            ) {
                const formingData = projectedPoints.length
                    ? projectedPoints.filter(point => point.time <= confirmationTime)
                    : [
                        { time: snappedStart, value: tl.start_price },
                        { time: confirmationTime, value: tl.confirmation_price },
                    ];
                const activeData = projectedPoints.length
                    ? projectedPoints.filter(point => point.time >= confirmationTime)
                    : [
                        { time: confirmationTime, value: tl.confirmation_price },
                        { time: snappedEnd, value: tl.end_price },
                    ];
                const forming = addTrendlineSeries(
                    formingData,
                    2,
                    slopedPresentation ? Math.max(1, slopedPresentation.width - 1) : 1,
                    `${tl.label || ''} (forming)`,
                    !tl.adaptive,
                );
                const active = addTrendlineSeries(
                    activeData,
                    0,
                    slopedPresentation?.width || 2,
                    `${tl.label || ''} (active)`,
                    Boolean(tl.adaptive),
                );
                if (forming || active) summary.drawn += 1;
            } else if (addTrendlineSeries(
                projectedPoints.length ? projectedPoints : [
                    { time: snappedStart, value: tl.start_price },
                    { time: snappedEnd, value: tl.end_price },
                ],
                lineStyle,
                slopedPresentation?.width || 2,
                tl.label || '',
                true,
            )) {
                summary.drawn += 1;
            }
        });
        if (chartContainer && chartInstance === chart) {
            chartContainer.dataset.staggeredTrendlineCount = String(
                data.trendlines.filter(line => Number(line.level || 1) > 1).length
            );
            chartContainer.dataset.maxTrendlineLevel = String(
                Math.max(1, ...data.trendlines.map(line => Number(line.level || 1)))
            );
            chartContainer.dataset.trendlineLevelBadgeCount = String(summary.levelBadges);
        }
    } catch (err) {
        console.warn('[TV] Trendline fetch error:', err);
    }
    return summary;
}

// ============================================================
// ENHANCED CHANNEL OVERLAYS & LEGEND
// ============================================================
const channelSeries = [];
const advChannelSeries = [];

function updateChannelLegend(containerId, isVisible, strategy = 'enhanced_channel') {
    const el = document.getElementById(containerId);
    if (!el) return;
    if (!isVisible) {
        el.style.display = 'none';
        el.innerHTML = '';
        return;
    }
    el.style.display = 'flex';
    if (strategy === 'sloped_lines') {
        el.innerHTML = `
            <div class="channel-pill"><span class="channel-dot" style="background: #10B981;"></span>Descending Resistance (Break = Buy)</div>
            <div class="channel-pill"><span class="channel-dot" style="background: #3B82F6;"></span>Ascending Support (Break = Sell)</div>
            <div class="channel-pill">Dashed = forming · Brighter/thicker + L badge = staggered; A badge = adaptive</div>
            <div class="channel-pill"><span style="color: #059669;">▲</span> Line breakout buy</div>
            <div class="channel-pill"><span style="color: #6EE7B7;">▲</span> Reclaim / re-entry buy</div>
            <div class="channel-pill"><span style="color: #14B8A6;">▲</span> Body gap-up buy</div>
            <div class="channel-pill"><span style="color: #E11D48;">▼</span> Body gap-down sell</div>
            <div class="channel-pill"><span style="color: #DC2626;">▼</span> Line support-break sell</div>
            <div class="channel-pill"><span style="color: #F59E0B;">▼</span> Protection / other sell</div>
        `;
    } else if (strategy === 'enhanced_lines') {
        el.innerHTML = `
            <div class="channel-pill"><span class="channel-dot" style="background: #10B981;"></span>Support Trendline</div>
            <div class="channel-pill"><span class="channel-dot" style="background: #F59E0B;"></span>Resistance Trendline</div>
        `;
    } else {
        el.innerHTML = `
            <div class="channel-pill"><span class="channel-dot" style="background: #10B981;"></span>Tactical Lower (Buy Zone)</div>
            <div class="channel-pill"><span class="channel-dot" style="background: #EF4444;"></span>Tactical Upper (Take Profit)</div>
            <div class="channel-pill"><span class="channel-dot" style="background: #3B82F6;"></span>Tactical Mid (50b)</div>
            <div class="channel-pill"><span class="channel-dot" style="background: #F59E0B;"></span>Intermediate Mid (200b)</div>
            <div class="channel-pill"><span class="channel-dot" style="background: #A855F7;"></span>Macro Mid (1000b)</div>
        `;
    }
}

async function fetchAndRenderChannels(symbol, chartInstance, candleData, existingSeriesList, timeframe = '1d', period = '5y', isCurrent = () => true, revisionParam = '') {
    try {
        const mult = getSelectedChannelMult();
        const lb = getSelectedChannelLookback();
        const tradingWindow = encodeURIComponent(getActiveTradingWindow());
        const res = await fetch(`/api/channels?symbol=${encodeURIComponent(symbol)}&timeframe=${encodeURIComponent(timeframe)}&period=${encodeURIComponent(period)}&trading_window=${tradingWindow}${getCapturedWindowQuery(timeframe)}&channel_mult=${mult}&lookback=${lb}${revisionParam}`);
        if (!res.ok) return;
        const data = await res.json();
        if (!isCurrent()) return;
        existingSeriesList.forEach(s => {
            try { chartInstance.removeSeries(s); } catch (_) {}
        });
        existingSeriesList.length = 0;
        if (!data.overlays || data.overlays.length === 0) return;

        if (candleData.length === 0) return;
        const firstCandle = candleData[0].time;
        const lastCandle = candleData[candleData.length - 1].time;

        data.overlays.forEach(ov => {
            if (!ov.points || ov.points.length === 0) return;

            // Map each point to nearest candle and ensure strictly ascending timestamps
            const mappedPoints = [];
            const seenTimes = new Set();

            ov.points.forEach(pt => {
                if (pt.time >= firstCandle && pt.time <= lastCandle) {
                    const snapped = findNearestCandleTime(pt.time, candleData);
                    if (!seenTimes.has(snapped)) {
                        seenTimes.add(snapped);
                        mappedPoints.push({ time: snapped, value: pt.value });
                    }
                }
            });

            if (mappedPoints.length < 2) return;
            mappedPoints.sort((a, b) => a.time - b.time);

            let lineSeries;
            const seriesOptions = {
                color: ov.color,
                lineWidth: ov.lineWidth || 2,
                lineStyle: ov.lineStyle || 0,
                crosshairMarkerVisible: false,
                lastValueVisible: true,
                priceLineVisible: false,
                title: ov.label,
            };

            if (typeof chartInstance.addLineSeries === 'function') {
                lineSeries = chartInstance.addLineSeries(seriesOptions);
            } else if (typeof chartInstance.addSeries === 'function' && typeof LightweightCharts.LineSeries !== 'undefined') {
                lineSeries = chartInstance.addSeries(LightweightCharts.LineSeries, seriesOptions);
            }

            if (lineSeries) {
                lineSeries.setData(mappedPoints);
                existingSeriesList.push(lineSeries);
            }
        });
    } catch (err) {
        console.warn('[TV] Channel overlay error:', err);
    }
}

// ============================================================
// STEP 4: Update Regular chart + stats
// ============================================================
async function updateDashboard() {
    const symbol = tickerSelect.value;
    const strategy = strategySelect.value || 'all';
    if (!symbol) return;
    if (['sloped_lines', 'slope_lines'].includes(strategy) && slopedInitialCapitalInput && !slopedInitialCapitalInput.checkValidity()) return;
    const requestGeneration = ++dashboardRequestGeneration;
    const isCurrentRequest = () => requestGeneration === dashboardRequestGeneration;

    setLoading(true, 'loading');

    try {
        const reqResolution = activeResolution || '1d';
        const reqPeriod = activeTimeframe || '1y';
        const strategyWindow = getActiveTradingWindow();
        const strategyWindowParam = `&trading_window=${encodeURIComponent(strategyWindow)}${getCapturedWindowQuery()}`;

        const slopedParam = (strategy === 'sloped_lines' || strategy === 'slope_lines')
            ? `&full_candle=${getFullCandleEnabled()}&use_wick=${getWickEnabled()}&confirm_candles=${getConfirmCandles()}&pivot_lookback=${getPivotLookback()}&anchor_source=${encodeURIComponent(getAnchorSource())}&validation_boundary=${encodeURIComponent(getValidationBoundary())}&trendline_tolerance=${getTrendlineTolerance()}&gap_up=${getGapUpEnabled()}&gap_down=${getGapDownEnabled()}&staggered_lines=${getStaggeredLinesEnabled()}&inverse_color_trigger=${getInverseColorTriggerEnabled()}&line_angle=${getLineAngle()}&stop_loss_mode=${encodeURIComponent(getStopLossMode())}&min_anchor_bars=${getMinAnchorBars()}${getReentryQueryParams()}${getSlopedSignalQueryParams()}${getSlopedAccountingQueryParams()}`
            : '';
        const multParam = (strategy === 'enhanced_channel')
            ? `&channel_mult=${getSelectedChannelMult()}&lookback=${getSelectedChannelLookback()}&use_stop_loss=${getChannelStoplossEnabled()}&midline_reentry=${getChannelMidlineEnabled()}&midline_cross=${getChannelMidlineEnabled()}&lower_reclaim=${getChannelLowerReclaimEnabled()}&channel_curl_mode=${encodeURIComponent(getChannelCurlMode())}&channel_inflection=${getChannelCurlEnabled()}`
            : slopedParam;

        const vixRequested = Boolean(vixIndicatorCheckbox?.checked);
        const candleResponse = await checkedMarketResponse(await fetch(`/api/candles?symbol=${encodeURIComponent(symbol)}&timeframe=${encodeURIComponent(reqResolution)}&period=${encodeURIComponent(reqPeriod)}${strategyWindowParam}`));
        const candlePayload = await candleResponse.clone().json();
        showMarketDataStatus(candlePayload);
        const revisionParam = candlePayload.data_status?.data_revision && !candlePayload.data_status?.snapshot_id
            ? `&data_revision=${encodeURIComponent(candlePayload.data_status.data_revision)}` : '';
        const [candlesRes, tradesRes, statsRes, vixRes] = await Promise.all([
            Promise.resolve(candleResponse),
            fetch(`/api/trades?symbol=${encodeURIComponent(symbol)}&strategy=${encodeURIComponent(strategy)}&timeframe=${encodeURIComponent(reqResolution)}&period=${encodeURIComponent(reqPeriod)}${strategyWindowParam}${multParam}${revisionParam}`),
            fetch(`/api/stats?symbol=${encodeURIComponent(symbol)}&strategy=${encodeURIComponent(strategy)}&timeframe=${encodeURIComponent(reqResolution)}&period=${encodeURIComponent(reqPeriod)}${strategyWindowParam}${multParam}${revisionParam}`),
            vixRequested
                ? fetch(`/api/candles?symbol=${encodeURIComponent('^VIX')}&timeframe=${encodeURIComponent(reqResolution)}&period=${encodeURIComponent(reqPeriod)}&trading_window=${encodeURIComponent(strategyWindow)}${getCapturedWindowQuery(reqResolution, false)}`)
                : Promise.resolve(null),
        ]);
        await Promise.all([tradesRes, statsRes].map(checkedMarketResponse));

        const candlesData = candlesRes.ok ? await candlesRes.json() : { candles: [] };
        const tradesData = tradesRes.ok ? await tradesRes.json() : { trades: [] };
        const statsData = statsRes.ok ? await statsRes.json() : {};
        const vixData = vixRes?.ok ? await vixRes.json() : { candles: [] };
        if (!isCurrentRequest()) return;

        // Update range hint if actual period was clamped by Yahoo Finance (e.g. 30m max 60d)
        if (candlesData.period && candlesData.period !== reqPeriod) {
            const hintEl = document.getElementById('active-range-hint');
            if (hintEl) hintEl.textContent = `${reqPeriod.toUpperCase()} (${candlesData.period} Max Intraday)`;
        }

        // -- Candles --
        const rawCandles = filterCandlesForVisibleSessions(candlesData.candles || []);
        const sorted = rawCandles
            .filter(c => c && typeof c.time === 'number' && !isNaN(c.open) && !isNaN(c.high) && !isNaN(c.low) && !isNaN(c.close))
            .sort((a, b) => a.time - b.time)
            .filter((c, i, arr) => i === 0 || c.time !== arr[i - 1].time); // deduplicate

        currentCandles = sorted;

        chartDataUpdateInProgress = true;
        try {
            // Drop old overlays before swapping candles: removing them afterwards shifts the shared
            // time scale under the new candles and the library throws "Value is null" (BUG-001 in bugs_to_fix.json).
            if (chart) {
                trendlineSeries.forEach(s => { try { chart.removeSeries(s); } catch (_) {} });
                trendlineSeries.length = 0;
                channelSeries.forEach(s => { try { chart.removeSeries(s); } catch (_) {} });
                channelSeries.length = 0;
            }
            if (candlestickSeries) {
                candlestickSeries.setData(sorted);
                scheduleVolumeProfileRender();
            }
            renderVixOverlay(vixData.candles || [], vixData);
            renderAdvancedIndicators(sorted);
        } finally {
            chartDataUpdateInProgress = false;
        }

        // -- Trade Markers --
        const overlays = { markerCount: 0, trendlinesReturned: 0, trendlinesDrawn: 0 };
        if (candlestickSeries && tradesData.trades && sorted.length > 0) {
            try {
                const finalMarkers = buildMarkers(tradesData, sorted, strategy);
                if (typeof candlestickSeries.setMarkers === 'function') {
                    candlestickSeries.setMarkers(finalMarkers);
                    overlays.markerCount = finalMarkers.length;
                }
            } catch (markerErr) {
                console.warn('[TV] Marker setting warning:', markerErr);
            }
        } else if (candlestickSeries) {
            candlestickSeries.setMarkers([]);
        }

        // -- Overlays (enhanced_lines, sloped_lines, or enhanced_channel regression channels) --
        if (chart && (strategy === 'enhanced_lines' || strategy === 'sloped_lines') && sorted.length > 0) {
            channelSeries.forEach(s => { try { chart.removeSeries(s); } catch (_) {} });
            channelSeries.length = 0;
            updateChannelLegend('channel-legend', true, strategy);
            const trendlineSummary = await fetchAndRenderTrendlines(symbol, chart, sorted, trendlineSeries, strategy, getFullCandleEnabled(), reqResolution, reqPeriod, getWickEnabled(), getConfirmCandles(), getPivotLookback(), getInverseColorTriggerEnabled(), getLineAngle(), getStopLossMode(), getMinAnchorBars(), getAnchorSource(), getValidationBoundary(), getTrendlineTolerance(), getGapUpEnabled(), getGapDownEnabled(), getStaggeredLinesEnabled(), getTrendlineLabelsEnabled(), isCurrentRequest, revisionParam);
            overlays.trendlinesReturned = trendlineSummary.returned;
            overlays.trendlinesDrawn = trendlineSummary.drawn;
        } else if (chart && strategy === 'enhanced_channel' && sorted.length > 0) {
            trendlineSeries.forEach(s => { try { chart.removeSeries(s); } catch (_) {} });
            trendlineSeries.length = 0;
            updateChannelLegend('channel-legend', true, strategy);
            await fetchAndRenderChannels(symbol, chart, sorted, channelSeries, reqResolution, reqPeriod, isCurrentRequest, revisionParam);
        } else {
            updateChannelLegend('channel-legend', false);
            trendlineSeries.forEach(s => { try { chart.removeSeries(s); } catch (_) {} });
            trendlineSeries.length = 0;
            channelSeries.forEach(s => { try { chart.removeSeries(s); } catch (_) {} });
            channelSeries.length = 0;
        }

        if (!isCurrentRequest()) return;
        if (chart) {
            const viewport = applyInitialChartViewport(chart, sorted, tradesData, reqResolution, reqPeriod);
            recordChartRenderState(sorted, tradesData, reqResolution, reqPeriod, viewport, strategy, symbol, overlays);
            requestAnimationFrame(() => {
                syncIndicatorRanges();
                scheduleSessionZoneRender();
                refreshMainChartLayout();
                setTimeout(scheduleSessionZoneRender, 250);
            });
        }

        // -- Stats --
        const pnl = statsData.total_pnl_usd || 0;
        const pnlSign = pnl >= 0 ? '+' : '-';
        pnlVal.textContent = `${pnlSign}$${Math.abs(pnl).toFixed(2)}`;
        pnlVal.className = 'stat-value' + (pnl > 0 ? ' profit' : pnl < 0 ? ' loss' : '');

        const pnlPct = statsData.total_pnl_pct != null
            ? statsData.total_pnl_pct
            : (statsData.total_pnl_usd ? (statsData.total_pnl_usd / 100) : 0);
        const pnlPctSign = pnlPct >= 0 ? '+' : '';
        if (pnlPctVal) {
            pnlPctVal.textContent = `${pnlPctSign}${Number(pnlPct).toFixed(2)}%`;
            pnlPctVal.className = 'stat-value' + (pnlPct > 0 ? ' profit' : pnlPct < 0 ? ' loss' : '');
        }

        // -- Buy & Hold Return --
        let bnh = statsData.buy_and_hold_pct;
        if ((bnh == null || bnh === 0) && sorted.length >= 2) {
            bnh = ((sorted[sorted.length - 1].close - sorted[0].close) / sorted[0].close) * 100;
        }
        if (bnhVal) {
            if (bnh != null) {
                const bnhSign = bnh >= 0 ? '+' : '';
                bnhVal.textContent = `${bnhSign}${Number(bnh).toFixed(2)}%`;
                bnhVal.className = 'stat-value' + (bnh > 0 ? ' profit' : bnh < 0 ? ' loss' : '');
            } else {
                bnhVal.textContent = '--';
                bnhVal.className = 'stat-value';
            }
        }

        winrateVal.textContent = `${statsData.win_rate_pct || 0}%`;
        totalTradesVal.textContent = (tradesData.trades ? tradesData.trades.length : statsData.total_trades) || 0;
        lastDataRefreshAt = Date.now();

        currentTradeMap = new Map();
        (tradesData.trades || []).forEach(t => {
            if (t.created_at && sorted.length) {
                const et = findNearestCandleTime(toChartTime(t.created_at), sorted);
                const list = currentTradeMap.get(et) || [];
                list.push({ label: `${String(t.side || '').toUpperCase()} ENTRY`, detail: `$${Number(t.entry_price || 0).toFixed(2)} (${t.entry_reason || 'signal'})`, pnl: 0 });
                currentTradeMap.set(et, list);
            }
            if (t.closed_at && t.exit_price != null && sorted.length) {
                const xt = findNearestCandleTime(toChartTime(t.closed_at), sorted);
                const list = currentTradeMap.get(xt) || [];
                const p = Number(t.pnl_pct || 0);
                list.push({ label: `${String(t.side || '').toUpperCase()} EXIT`, detail: `$${Number(t.exit_price).toFixed(2)} (${p >= 0 ? '+' : ''}${p.toFixed(2)}% · ${t.exit_reason || 'exit'})`, pnl: p });
                currentTradeMap.set(xt, list);
            }
        });
        renderBacktestWorkbench(statsData, tradesData);

    } catch (err) {
        if (isCurrentRequest()) { showBestParamsMessage(err.message, true); console.error('[TV] updateDashboard failed:', err); }
    } finally {
        if (isCurrentRequest()) setLoading(false, 'loading');
    }
}

// ============================================================
// Bootstrap — runs once DOM scripts have executed
// ============================================================
(function bootstrap() {
    initChartWindowControls();
    initBacktestWorkbench();
    toggleParamsDrawerBtn?.addEventListener('click', () => {
        if (!strategyParamsDrawer) return;
        const nextHidden = !strategyParamsDrawer.hidden;
        strategyParamsDrawer.hidden = nextHidden;
        toggleParamsDrawerBtn.setAttribute('aria-expanded', String(!nextHidden));
    });
    runBacktestBtn?.addEventListener('click', () => updateDashboard());
    document.getElementById('saved-window-clear')?.addEventListener('click', () => setTimeframe(activeTimeframe));
    try {
        if (typeof LightweightCharts === 'undefined') {
            console.error('[TV] LightweightCharts not loaded');
            const tvContainer = document.getElementById('tv-chart');
            if (tvContainer) {
                tvContainer.innerHTML =
                    '<p style="color:#EF4444;padding:2rem;text-align:center;">Chart library failed to load from CDN.<br>Check your internet connection and reload the page.</p>';
            }
            loadFilters().finally(startMarketRefresh);
            return;
        }
        initChart();
    } catch (err) {
        console.error('[TV] Chart initialization failed:', err);
    }
    [slopedLineBreakoutBuyCheckbox, slopedEntryBarrierSellCheckbox, slopedPeakReclaimFullCandleCheckbox, slopedCompoundingCheckbox, slopedInitialCapitalInput].forEach(control => {
        control?.addEventListener('change', () => {
            if (control === slopedInitialCapitalInput && !control.reportValidity()) return;
            scheduleDashboardUpdate();
        });
    });
    initTabs();
    initTimeframeButtons();
    volumeIndicatorCheckbox?.addEventListener('change', updateIndicatorVisibility);
    volumeProfileIndicatorCheckbox?.addEventListener('change', updateIndicatorVisibility);
    rsiIndicatorCheckbox?.addEventListener('change', updateIndicatorVisibility);
    vixIndicatorCheckbox?.addEventListener('change', () => {
        updateIndicatorVisibility();
        if (vixIndicatorCheckbox.checked && filtersLoaded) updateDashboard();
        if (!vixIndicatorCheckbox.checked) renderVixOverlay([]);
    });
    const savedActiveTab = localStorage.getItem(ACTIVE_TAB_STORAGE_KEY);
    if (savedActiveTab === 'advanced') switchTab('advanced');
    loadFilters().finally(startMarketRefresh);
})();

throw new Error("probe: deliberately broken dashboard");
