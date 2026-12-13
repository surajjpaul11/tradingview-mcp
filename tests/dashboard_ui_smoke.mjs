import assert from 'node:assert/strict';
import net from 'node:net';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const MAIN_TESTS_ONLY = process.env.MAIN_TESTS_ONLY === '1';
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
].filter(Boolean);

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(url, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`Dashboard did not start within ${timeoutMs}ms: ${url}`);
}

async function startDashboard() {
  if (process.env.DASHBOARD_URL) {
    return { url: process.env.DASHBOARD_URL.replace(/\/$/, ''), process: null };
  }
  const port = await freePort();
  // Run against pinned settings instead of whatever the dashboard last saved:
  // the trading window starts at regular market, and the test's own writes
  // (trading window, market-data cache) go to a throwaway copy.
  const fixtureDir = mkdtempSync(join(tmpdir(), 'dashboard-smoke-'));
  const marketHours = JSON.parse(readFileSync(`${ROOT}/config/market_hours.json`, 'utf8'));
  marketHours.active_trading_window = 'regular market';
  writeFileSync(join(fixtureDir, 'market_hours.json'), `${JSON.stringify(marketHours, null, 2)}\n`);
  const marketDb = `${ROOT}/data/market_data.sqlite3`;
  if (existsSync(marketDb)) copyFileSync(marketDb, join(fixtureDir, 'market_data.sqlite3'));
  process.on('exit', () => rmSync(fixtureDir, { recursive: true, force: true }));
  const python = existsSync(`${ROOT}/.venv/bin/python`) ? `${ROOT}/.venv/bin/python` : 'python3';
  const child = spawn(
    python,
    ['-m', 'uvicorn', 'tradingview_mcp.ui.server:app', '--host', '127.0.0.1', '--port', String(port)],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        PYTHONPATH: `${ROOT}/src`,
        MARKET_HOURS_CONFIG: join(fixtureDir, 'market_hours.json'),
        MARKET_DATA_DB_PATH: join(fixtureDir, 'market_data.sqlite3'),
        TRADES_DB_PATH: join(fixtureDir, 'trades.db'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const url = `http://127.0.0.1:${port}`;
  try {
    await waitForServer(url);
  } catch (error) {
    child.kill('SIGTERM');
    throw new Error(`${error.message}\n${output}`);
  }
  return { url, process: child };
}

async function waitForChart(page, resolution, timeframe) {
  await page.waitForFunction(
    ({ resolution, timeframe }) => {
      const chart = document.querySelector('#tv-chart');
      const loading = document.querySelector('#loading');
      return chart?.dataset.renderStatus === 'ready'
        && chart.dataset.resolution === resolution
        && chart.dataset.timeframe === timeframe
        && Number(chart.dataset.candleCount) > 0
        && !loading?.classList.contains('active');
    },
    { resolution, timeframe },
    { timeout: 90_000 },
  );
}

async function waitForAnyChart(page) {
  await page.waitForFunction(
    () => {
      const chart = document.querySelector('#tv-chart');
      const loading = document.querySelector('#loading');
      return chart?.dataset.renderStatus === 'ready'
        && Number(chart.dataset.candleCount) > 0
        && !loading?.classList.contains('active');
    },
    null,
    { timeout: 90_000 },
  );
}

async function waitForStrategyChart(page, strategy) {
  await page.waitForFunction(
    strategy => {
      const chart = document.querySelector('#tv-chart');
      const loading = document.querySelector('#loading');
      return chart?.dataset.renderStatus === 'ready'
        && chart.dataset.strategy === strategy
        && Number(chart.dataset.candleCount) > 0
        && document.querySelectorAll('#tv-chart canvas').length > 0
        && !loading?.classList.contains('active');
    },
    strategy,
    { timeout: 90_000 },
  );
}

async function readChartState(page) {
  return page.evaluate(() => {
    const chart = document.querySelector('#tv-chart');
    const rect = chart?.getBoundingClientRect();
    const firstBuyIndex = Number(chart?.dataset.firstBuyIndex ?? -1);
    const visibleStartIndex = Number(chart?.dataset.visibleStartIndex ?? -1);
    const visibleEndIndex = Number(chart?.dataset.visibleEndIndex ?? -1);
    return {
      candleCount: Number(chart?.dataset.candleCount ?? 0),
      resolution: chart?.dataset.resolution,
      timeframe: chart?.dataset.timeframe,
      strategy: chart?.dataset.strategy,
      symbol: chart?.dataset.symbol,
      width: rect?.width ?? 0,
      height: rect?.height ?? 0,
      canvases: document.querySelectorAll('#tv-chart canvas').length,
      firstBuyIndex,
      visibleStartIndex,
      visibleEndIndex,
      advancedActive: document.querySelector('#tab-advanced')?.classList.contains('active') ?? false,
      volumeCanvases: document.querySelectorAll('#volume-chart canvas').length,
      rsiCanvases: document.querySelectorAll('#rsi-chart canvas').length,
      volumePoints: Number(document.querySelector('#volume-chart')?.dataset.pointCount ?? 0),
      rsiPoints: Number(document.querySelector('#rsi-chart')?.dataset.pointCount ?? 0),
      tradeCount: Number(chart?.dataset.tradeCount ?? 0),
      markerCount: Number(chart?.dataset.markerCount ?? 0),
      trendlinesReturned: Number(chart?.dataset.trendlinesReturned ?? 0),
      trendlinesDrawn: Number(chart?.dataset.trendlinesDrawn ?? 0),
    };
  });
}

function assertRenderedGraph(state, context) {
  assert.ok(state.candleCount > 0, `${context}: no candle data`);
  assert.ok(state.canvases > 0, `${context}: chart canvas missing`);
  assert.ok(state.width > 300 && state.height > 300, `${context}: chart has invalid dimensions`);
  assert.ok(state.visibleEndIndex >= state.visibleStartIndex, `${context}: viewport is invalid`);
  if (state.firstBuyIndex >= 0) {
    assert.ok(
      state.firstBuyIndex >= state.visibleStartIndex && state.firstBuyIndex <= state.visibleStartIndex + 3,
      `${context}: first buy is not at the left edge of the viewport`,
    );
  }
}

async function waitForSlopedChart(page, resolution, timeframe) {
  await page.waitForFunction(
    ({ resolution, timeframe }) => {
      const chart = document.querySelector('#tv-chart');
      const loading = document.querySelector('#loading');
      return chart?.dataset.renderStatus === 'ready'
        && chart.dataset.strategy === 'sloped_lines'
        && chart.dataset.resolution === resolution
        && chart.dataset.timeframe === timeframe
        && Number(chart.dataset.candleCount) > 0
        && !loading?.classList.contains('active');
    },
    { resolution, timeframe },
    { timeout: 90_000 },
  );
}

function assertSlopedOverlays(state, context) {
  assert.equal(state.strategy, 'sloped_lines', `${context}: wrong strategy`);
  assert.ok(state.trendlinesReturned > 0, `${context}: backend returned no sloped trendlines`);
  assert.ok(state.trendlinesDrawn > 0, `${context}: ${state.trendlinesReturned} trendlines returned but none drawn`);
  assert.ok(state.tradeCount > 0, `${context}: no sloped-lines trades to mark`);
  assert.ok(state.markerCount > 0, `${context}: ${state.tradeCount} trades but no chart markers`);
}

const dashboard = await startDashboard();
const executablePath = CHROME_CANDIDATES.find(existsSync);
assert.ok(executablePath, 'Chrome or Edge is required. Set CHROME_PATH to its executable.');

const browser = await chromium.launch({ executablePath, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
const pageErrors = [];
page.on('pageerror', error => pageErrors.push(error.message));

try {
  await page.goto(`${dashboard.url}/?ui-smoke=${Date.now()}`, { waitUntil: 'domcontentloaded' });
  await waitForAnyChart(page);
  assert.equal(await page.locator('#sloped-line-breakout-buy-checkbox').isChecked(), false);
  assert.equal(await page.locator('#sloped-entry-barrier-sell-checkbox').isChecked(), false);
  // Existing baseline checks explicitly opt into the original trading rules.
  await page.locator('#sloped-line-breakout-buy-checkbox').check();
  await page.locator('#sloped-entry-barrier-sell-checkbox').check();
  await waitForAnyChart(page);

  async function readSavedBestState(symbol) {
    await page.locator('#ticker-select').selectOption(symbol);
    await page.waitForFunction(expectedSymbol => {
      const chart = document.querySelector('#tv-chart');
      const badge = document.querySelector('#best-params-badge');
      return chart?.dataset.renderStatus === 'ready'
        && chart.dataset.symbol === expectedSymbol
        && chart.dataset.resolution === '1d'
        && chart.dataset.timeframe === '1y'
        && badge?.title.includes(expectedSymbol);
    }, symbol, { timeout: 90_000 });
    const savedResponse = page.waitForResponse(response => response.url().includes('/api/stats?')
      && new URL(response.url()).searchParams.get('symbol') === symbol);
    await page.locator('#best-params-badge').click();
    await savedResponse;
    await waitForAnyChart(page);
    return page.evaluate(() => ({
      badge: document.querySelector('#best-params-badge')?.textContent.trim(),
      confirmation: document.querySelector('#sloped-confirm-candles-select')?.value,
      pivotLookback: document.querySelector('#sloped-pivot-lookback-select')?.value,
      anchorSource: document.querySelector('#sloped-anchor-source-select')?.value,
      validationBoundary: document.querySelector('#sloped-validation-boundary-select')?.value,
      tolerance: document.querySelector('#sloped-tolerance-select')?.value,
      gapUp: document.querySelector('#sloped-gap-up-checkbox')?.checked,
      gapDown: document.querySelector('#sloped-gap-down-checkbox')?.checked,
      staggeredLines: document.querySelector('#sloped-staggered-lines-checkbox')?.checked,
      trendlineLabels: document.querySelector('#sloped-trendline-labels-checkbox')?.checked,
      angle: document.querySelector('#sloped-line-angle-select')?.value,
      stopLoss: document.querySelector('#sloped-stop-loss-select')?.value,
      anchors: document.querySelector('#sloped-anchor-bars-select')?.value,
      resolution: document.querySelector('#tv-chart')?.dataset.resolution,
      timeframe: document.querySelector('#tv-chart')?.dataset.timeframe,
      resolutionHint: document.querySelector('#active-res-hint')?.textContent,
      timeframeHint: document.querySelector('#active-range-hint')?.textContent,
    }));
  }

  assert.deepEqual(await readSavedBestState('SPY'), {
    badge: '★ Saved Best (+17.07%) baseline',
    confirmation: '1',
    pivotLookback: '5',
    anchorSource: 'any_valid_candle',
    validationBoundary: 'close',
    tolerance: '0.015',
    gapUp: false,
    gapDown: false,
    staggeredLines: false,
    trendlineLabels: false,
    angle: '0',
    stopLoss: 'atr_stop_buffer',
    anchors: '2',
    resolution: '1d',
    timeframe: '1y',
    resolutionHint: 'Daily (1D)',
    timeframeHint: '2025-09-23 → 2026-09-22',
  });
  assert.deepEqual(await readSavedBestState('AAPL'), {
    badge: '★ Saved Best (+49.01%) baseline',
    confirmation: '0',
    pivotLookback: '5',
    anchorSource: 'any_valid_candle',
    validationBoundary: 'close',
    tolerance: '0.015',
    gapUp: false,
    gapDown: false,
    staggeredLines: false,
    trendlineLabels: false,
    angle: '3',
    stopLoss: 'exit_peak_reclaim',
    anchors: '2',
    resolution: '1d',
    timeframe: '1y',
    resolutionHint: 'Daily (1D)',
    timeframeHint: '2025-09-26 → 2026-09-25',
  });

  const manualToleranceResponse = page.waitForResponse(
    response => response.url().includes('/api/stats?') && response.url().includes('trendline_tolerance=0'),
    { timeout: 90_000 },
  );
  await page.locator('#sloped-tolerance-select').selectOption('0');
  await manualToleranceResponse;

  const restoredBestResponses = Promise.all([
    page.waitForResponse(response => response.url().includes('/api/best-parameters?') && response.url().includes('symbol=AAPL'), { timeout: 90_000 }),
    page.waitForResponse(response => response.url().includes('/api/stats?') && response.url().includes('trendline_tolerance=0.015'), { timeout: 90_000 }),
  ]);
  await page.locator('#best-params-badge').click();
  await restoredBestResponses;
  assert.equal(await page.locator('#sloped-tolerance-select').inputValue(), '0.015');
  await page.waitForFunction(() => document.querySelector('#best-params-message')?.textContent.includes('Loaded saved best parameters'));

  await page.locator('#strategy-select').selectOption('bollinger');
  await waitForStrategyChart(page, 'bollinger');
  await page.locator('#best-params-badge').click();
  await page.waitForFunction(() => {
    const message = document.querySelector('#best-params-message');
    return message?.classList.contains('error')
      && message.textContent.includes('No saved best parameters exist for AAPL and bollinger.');
  });

  await page.locator('#strategy-select').selectOption('sloped_lines');
  await waitForStrategyChart(page, 'sloped_lines');

  assert.equal(await page.locator('#sloped-reentry-mode-select').inputValue(), 'none');
  assert.deepEqual(
    await page.locator('#sloped-reentry-mode-select option').evaluateAll(options => options.map(option => option.value)),
    ['none', 'any', 'any_two', 'any_three', 'all'],
  );
  for (const selector of [
    '#sloped-reentry-rsi-checkbox',
    '#sloped-reentry-ema-checkbox',
    '#sloped-reentry-price-checkbox',
    '#sloped-reentry-volume-checkbox',
  ]) {
    assert.equal(await page.locator(selector).isChecked(), false);
  }

  const insufficientTwoResponse = page.waitForResponse(
    response => response.url().includes('/api/stats?')
      && response.url().includes('reentry_mode=none')
      && response.url().includes('reentry_rsi=true')
      && response.url().includes('reentry_ema=true'),
    { timeout: 90_000 },
  );
  await page.evaluate(() => {
    document.querySelector('#sloped-reentry-rsi-checkbox').checked = true;
    document.querySelector('#sloped-reentry-ema-checkbox').checked = true;
    const mode = document.querySelector('#sloped-reentry-mode-select');
    mode.value = 'any_two';
    mode.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await insufficientTwoResponse;
  assert.equal(await page.locator('#sloped-reentry-mode-select').inputValue(), 'none');
  await page.locator('#sloped-reentry-warning').waitFor({ state: 'visible' });
  assert.match(await page.locator('#sloped-reentry-warning').textContent(), /Please select at least three checkboxes for Any Two/);

  const reentryResponse = page.waitForResponse(
    response => response.url().includes('/api/stats?')
      && response.url().includes('reentry_mode=any_two')
      && response.url().includes('reentry_rsi=true')
      && response.url().includes('reentry_ema=true')
      && response.url().includes('reentry_price_breakout=true'),
    { timeout: 90_000 },
  );
  await page.evaluate(() => {
    document.querySelector('#sloped-reentry-mode-select').value = 'any_two';
    document.querySelector('#sloped-reentry-rsi-checkbox').checked = true;
    document.querySelector('#sloped-reentry-price-checkbox').checked = true;
    const ema = document.querySelector('#sloped-reentry-ema-checkbox');
    ema.checked = true;
    ema.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await reentryResponse;
  await waitForStrategyChart(page, 'sloped_lines');

  const anyThreeResponse = page.waitForResponse(
    response => response.url().includes('/api/stats?')
      && response.url().includes('reentry_mode=any_three')
      && response.url().includes('reentry_rsi=true')
      && response.url().includes('reentry_ema=true')
      && response.url().includes('reentry_price_breakout=true')
      && response.url().includes('reentry_volume=true'),
    { timeout: 90_000 },
  );
  await page.evaluate(() => {
    const mode = document.querySelector('#sloped-reentry-mode-select');
    mode.value = 'any_three';
    mode.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await anyThreeResponse;
  assert.equal(await page.locator('#sloped-reentry-mode-select').inputValue(), 'any_three');
  for (const selector of [
    '#sloped-reentry-rsi-checkbox',
    '#sloped-reentry-ema-checkbox',
    '#sloped-reentry-price-checkbox',
    '#sloped-reentry-volume-checkbox',
  ]) {
    assert.equal(await page.locator(selector).isChecked(), true);
  }
  assert.equal(await page.locator('#sloped-reentry-warning').isHidden(), true);

  await page.evaluate(() => {
    document.querySelector('#sloped-reentry-mode-select').value = 'any';
    document.querySelector('#sloped-reentry-rsi-checkbox').checked = false;
    document.querySelector('#sloped-reentry-price-checkbox').checked = false;
    document.querySelector('#sloped-reentry-volume-checkbox').checked = false;
    const ema = document.querySelector('#sloped-reentry-ema-checkbox');
    ema.checked = false;
    ema.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await waitForStrategyChart(page, 'sloped_lines');

  const pivotResponses = Promise.all([
    page.waitForResponse(response => response.url().includes('/api/trades?') && response.url().includes('pivot_lookback=2'), { timeout: 90_000 }),
    page.waitForResponse(response => response.url().includes('/api/stats?') && response.url().includes('pivot_lookback=2'), { timeout: 90_000 }),
    page.waitForResponse(response => response.url().includes('/api/trendlines?') && response.url().includes('pivot_lookback=2'), { timeout: 90_000 }),
  ]);
  await page.locator('#sloped-pivot-lookback-select').selectOption('2');
  await pivotResponses;
  await waitForStrategyChart(page, 'sloped_lines');
  assert.equal(await page.locator('#sloped-pivot-lookback-select').inputValue(), '2');

  const staggeredResponses = Promise.all([
    page.waitForResponse(response => response.url().includes('/api/stats?') && response.url().includes('staggered_lines=true'), { timeout: 90_000 }),
    page.waitForResponse(response => response.url().includes('/api/trendlines?') && response.url().includes('staggered_lines=true'), { timeout: 90_000 }),
  ]);
  await page.locator('#sloped-staggered-lines-checkbox').check();
  await staggeredResponses;
  await waitForStrategyChart(page, 'sloped_lines');
  assert.equal(await page.locator('#sloped-staggered-lines-checkbox').isChecked(), true);
  const staggeredPresentation = await page.evaluate(() => ({
    count: Number(document.querySelector('#tv-chart')?.dataset.staggeredTrendlineCount ?? 0),
    maxLevel: Number(document.querySelector('#tv-chart')?.dataset.maxTrendlineLevel ?? 1),
    badges: Number(document.querySelector('#tv-chart')?.dataset.trendlineLevelBadgeCount ?? 0),
    l1Resistance: getSlopedTrendlinePresentation({ type: 'resistance', level: 1 }),
    l2Resistance: getSlopedTrendlinePresentation({ type: 'resistance', level: 2 }),
    l2Support: getSlopedTrendlinePresentation({ type: 'support', level: 2 }),
  }));
  assert.notEqual(staggeredPresentation.l1Resistance.color, staggeredPresentation.l2Resistance.color);
  assert.notEqual(staggeredPresentation.l2Resistance.color, staggeredPresentation.l2Support.color);
  assert.ok(staggeredPresentation.l2Resistance.width > staggeredPresentation.l1Resistance.width);
  assert.equal(staggeredPresentation.l2Resistance.badge, 'L2');
  if (staggeredPresentation.count > 0) {
    assert.ok(staggeredPresentation.maxLevel >= 2);
    assert.ok(staggeredPresentation.badges > 0);
  }
  await page.locator('#sloped-staggered-lines-checkbox').uncheck();
  await waitForStrategyChart(page, 'sloped_lines');

  const labelResponse = page.waitForResponse(
    response => response.url().includes('/api/trendlines?') && response.url().includes('strategy=sloped_lines'),
    { timeout: 90_000 },
  );
  await page.locator('#sloped-trendline-labels-checkbox').check();
  await labelResponse;
  await page.waitForFunction(() => document.querySelector('#tv-chart')?.dataset.trendlineLabelsVisible === 'true');
  assert.equal(await page.locator('#sloped-trendline-labels-checkbox').isChecked(), true);
  await page.locator('#sloped-trendline-labels-checkbox').uncheck();
  await page.waitForFunction(() => document.querySelector('#tv-chart')?.dataset.trendlineLabelsVisible === 'false');

  const restoredPivotResponse = page.waitForResponse(
    response => response.url().includes('/api/stats?') && response.url().includes('pivot_lookback=5'),
    { timeout: 90_000 },
  );
  await page.locator('#sloped-pivot-lookback-select').selectOption('5');
  await restoredPivotResponse;
  await waitForStrategyChart(page, 'sloped_lines');

  const tuningResponses = Promise.all([
    page.waitForResponse(response => response.url().includes('/api/trades?') && response.url().includes('anchor_source=any_valid_candle') && response.url().includes('validation_boundary=close') && response.url().includes('trendline_tolerance=0.015'), { timeout: 90_000 }),
    page.waitForResponse(response => response.url().includes('/api/stats?') && response.url().includes('anchor_source=any_valid_candle') && response.url().includes('validation_boundary=close') && response.url().includes('trendline_tolerance=0.015'), { timeout: 90_000 }),
    page.waitForResponse(response => response.url().includes('/api/trendlines?') && response.url().includes('anchor_source=any_valid_candle') && response.url().includes('validation_boundary=close') && response.url().includes('trendline_tolerance=0.015'), { timeout: 90_000 }),
  ]);
  await page.evaluate(() => {
    document.querySelector('#sloped-anchor-source-select').value = 'any_valid_candle';
    document.querySelector('#sloped-validation-boundary-select').value = 'close';
    const tolerance = document.querySelector('#sloped-tolerance-select');
    tolerance.value = '0.015';
    tolerance.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await tuningResponses;
  await waitForStrategyChart(page, 'sloped_lines');

  const chartControlLayout = await page.evaluate(() => {
    const chart = document.querySelector('#tv-chart')?.getBoundingClientRect();
    const rail = document.querySelector('.chart-control-rail')?.getBoundingClientRect();
    const tabs = document.querySelector('.tab-sidebar')?.getBoundingClientRect();
    const chartWrapper = document.querySelector('.chart-wrapper')?.getBoundingClientRect();
    const volumeChart = document.querySelector('#volume-chart')?.getBoundingClientRect();
    const rsiChart = document.querySelector('#rsi-chart')?.getBoundingClientRect();
    const railElement = document.querySelector('.chart-control-rail');
    const tabElement = document.querySelector('.tab-sidebar');
    return {
      tabsInsideRail: Boolean(railElement && tabElement && railElement.contains(tabElement)),
      tabButtonCount: document.querySelectorAll('.rail-tab-buttons .tab-btn').length,
      railIsAboveChart: Boolean(chart && rail && rail.bottom <= chart.top + 2),
      railWidth: rail?.width ?? 0,
      tabsWidth: tabs?.width ?? 0,
      chartWrapperWidth: chartWrapper?.width ?? 0,
      volumeChartWidth: volumeChart?.width ?? 0,
      rsiChartWidth: rsiChart?.width ?? 0,
    };
  });
  assert.equal(chartControlLayout.tabsInsideRail, true, 'Regular/Advanced controls must be inside the chart rail');
  assert.equal(chartControlLayout.tabButtonCount, 2, 'Regular/Advanced controls are incomplete');
  assert.equal(chartControlLayout.railIsAboveChart, true, 'chart controls must remain above the graph');
  assert.ok(
    Math.abs(chartControlLayout.railWidth - chartControlLayout.chartWrapperWidth) <= 2,
    `chart toolbar and graph widths differ: ${chartControlLayout.railWidth}px vs ${chartControlLayout.chartWrapperWidth}px`,
  );
  assert.ok(chartControlLayout.tabsWidth > 0, 'Regular/Advanced controls have no width');

  const axisLabels = await page.evaluate(() => ({
    hover: formatMarketChartTime(Date.UTC(2026, 6, 21, 16) / 1000, true, true),
    fourAm: formatMarketAxisTick(Date.UTC(2026, 6, 21, 8) / 1000, 3),
    fiveAm: formatMarketAxisTick(Date.UTC(2026, 6, 21, 9) / 1000, 3),
    dateBoundary: formatMarketAxisTick(Date.UTC(2026, 6, 21, 8) / 1000, 2),
  }));
  assert.match(axisLabels.hover, /2026/);
  delete axisLabels.hover;
  assert.deepEqual(axisLabels, {
    fourAm: '4',
    fiveAm: '5',
    dateBoundary: 'Jul 21',
  });

  const slopedMarkerStyles = await page.evaluate(() => ({
    lineBuy: getSlopedEntryMarkerStyle('breakout', true),
    reclaimBuy: getSlopedEntryMarkerStyle('exit_peak_reclaim', true),
    lineSell: getSlopedExitMarkerStyle('support_break', true, false),
    protectionSell: getSlopedExitMarkerStyle('entry_barrier_break', true, false),
    endOfDataSell: getSlopedExitMarkerStyle('end_of_data', true, true),
    savedBadge: document.querySelector('#best-params-badge')?.textContent,
  }));
  assert.deepEqual(slopedMarkerStyles.lineBuy, {
    markerClass: 'sloped-line-signal', prefix: 'LINE BREAKOUT ', color: '#059669',
  });
  assert.deepEqual(slopedMarkerStyles.reclaimBuy, {
    markerClass: 'sloped-reentry', prefix: 'PEAK RECLAIM ', color: '#6EE7B7',
  });
  assert.deepEqual(slopedMarkerStyles.lineSell, {
    markerClass: 'sloped-line-signal', prefix: 'LINE SUPPORT BREAK ', color: '#DC2626',
  });
  assert.deepEqual(slopedMarkerStyles.protectionSell, {
    markerClass: 'sloped-protection', prefix: 'ENTRY BARRIER ', color: '#F59E0B',
  });
  assert.deepEqual(slopedMarkerStyles.endOfDataSell, {
    markerClass: 'sloped-end-of-data', prefix: 'END OF DATA ', color: '#94A3B8',
  });
  assert.match(slopedMarkerStyles.savedBadge || '', /Saved Best.*baseline/);

  const sessionControls = await page.evaluate(() => {
    const select = document.querySelector('#trading-window-select');
    const originalValue = select.value;
    const windows = {};
    for (const value of ['regular market', 'pre-market', 'after hours', 'extended hours', 'overnight']) {
      select.value = value;
      windows[value] = {
        active: getActiveTradingWindow(),
        preMarket: activeTradingWindowIncludes('pre-market'),
        regular: activeTradingWindowIncludes('regular market'),
        afterHours: activeTradingWindowIncludes('after hours'),
        overnight: activeTradingWindowIncludes('overnight'),
      };
    }
    select.value = originalValue;
    return {
      optionValues: Array.from(select.options, option => option.value),
      optionLabels: Array.from(select.options, option => option.textContent),
      legacyCheckboxes: document.querySelectorAll('#before-hours-checkbox, #after-hours-checkbox').length,
      windows,
    };
  });
  assert.deepEqual(sessionControls.optionValues, [
    'regular market', 'pre-market', 'after hours', 'extended hours', 'overnight',
  ]);
  assert.deepEqual(sessionControls.optionLabels, [
    'Regular market (9:30 AM–4:00 PM)',
    'Pre-market + regular (4:00 AM–4:00 PM)',
    'Regular + after hours (9:30 AM–8:00 PM)',
    'Extended session (4:00 AM–8:00 PM)',
    'All sessions / overnight (12:00 AM–11:59 PM)',
  ]);
  assert.equal(sessionControls.legacyCheckboxes, 0);
  assert.deepEqual(sessionControls.windows, {
    'regular market': { active: 'regular market', preMarket: false, regular: true, afterHours: false, overnight: false },
    'pre-market': { active: 'pre-market', preMarket: true, regular: true, afterHours: false, overnight: false },
    'after hours': { active: 'after hours', preMarket: false, regular: true, afterHours: true, overnight: false },
    'extended hours': { active: 'extended hours', preMarket: true, regular: true, afterHours: true, overnight: false },
    overnight: { active: 'overnight', preMarket: true, regular: true, afterHours: true, overnight: true },
  });
  const legacyWindows = await page.evaluate(() => ({
    neither: tradingWindowFromLegacySessionPreferences('false', 'false'),
    before: tradingWindowFromLegacySessionPreferences('true', 'false'),
    after: tradingWindowFromLegacySessionPreferences('false', 'true'),
    both: tradingWindowFromLegacySessionPreferences('true', 'true'),
  }));
  assert.deepEqual(legacyWindows, {
    neither: null,
    before: 'pre-market',
    after: 'after hours',
    both: 'extended hours',
  });

  await page.locator('#tab-advanced').click();
  await page.locator('#volume-profile-indicator-checkbox').check();
  await page.waitForFunction(() => {
    const chart = document.querySelector('#tv-chart');
    const layer = document.querySelector('.chart-wrapper > .volume-profile-layer');
    if (!layer || layer.hidden || layer.width <= 0 || layer.height <= 0) return false;
    const pixels = layer.getContext('2d').getImageData(0, 0, layer.width, layer.height).data;
    let paintedPixels = 0;
    for (let index = 3; index < pixels.length; index += 4) {
      if (pixels[index] > 0) paintedPixels += 1;
      if (paintedPixels >= 50) break;
    }
    return chart?.dataset.volumeProfileVisible === 'true'
      && Number(chart.dataset.volumeProfileBinCount) === 30
      && Number(chart.dataset.volumeProfileCandleCount) > 0
      && layer.parentElement?.classList.contains('chart-wrapper')
      && paintedPixels >= 50;
  }, null, { timeout: 90_000 });
  await page.locator('#volume-profile-indicator-checkbox').uncheck();
  await page.waitForFunction(() => document.querySelector('#tv-chart')?.dataset.volumeProfileVisible === 'false');
  await page.locator('#tab-regular').click();

  const results = [];

  if (!MAIN_TESTS_ONLY) {
  const configuredTradingWindow = await page.locator('#trading-window-select').inputValue();
  await page.evaluate(() => {
    document.querySelector('#trading-window-select').value = 'extended hours';
  });
  await page.locator('#btn-res-30m').click();
  await page.locator('#btn-range-3mo').click();
  await waitForChart(page, '30m', '3mo');
  assertRenderedGraph(await readChartState(page), 'extended-hours default 30m/3mo');
  await page.evaluate(value => {
    document.querySelector('#trading-window-select').value = value;
  }, configuredTradingWindow);

  const indicatorToggleOrder = await page.evaluate(() => (
    Array.from(document.querySelectorAll('#advanced-indicator-controls input'), input => input.id)
  ));
  assert.deepEqual(indicatorToggleOrder, [
    'volume-indicator-checkbox',
    'volume-profile-indicator-checkbox',
    'rsi-indicator-checkbox',
    'vix-indicator-checkbox',
  ]);

  await page.locator('#tab-advanced').click();
  await page.locator('#btn-res-1d').click();
  await page.locator('#btn-range-1y').click();
  await waitForChart(page, '1d', '1y');
  await page.locator('#vix-indicator-checkbox').check();
  await page.waitForFunction(() => {
    const chart = document.querySelector('#tv-chart');
    return chart?.dataset.vixVisible === 'true'
      && Number(chart.dataset.vixPointCount) > 0
      && chart.dataset.vixResolution === '1d'
      && chart.dataset.vixTimeframe === '1y';
  }, null, { timeout: 90_000 });
  const vixState = await page.evaluate(() => {
    const chart = document.querySelector('#tv-chart');
    return {
      points: Number(chart?.dataset.vixPointCount ?? 0),
      resolution: chart?.dataset.vixResolution,
      timeframe: chart?.dataset.vixTimeframe,
      tradingWindow: chart?.dataset.vixTradingWindow,
      selectedTradingWindow: getActiveTradingWindow(),
    };
  });
  assert.ok(vixState.points > 0, 'VIX overlay has no data');
  assert.equal(vixState.resolution, '1d');
  assert.equal(vixState.timeframe, '1y');
  assert.equal(vixState.tradingWindow, vixState.selectedTradingWindow);
  await page.locator('#vix-indicator-checkbox').uncheck();
  await page.waitForFunction(() => document.querySelector('#tv-chart')?.dataset.vixVisible === 'false');

  const panes = ['regular', 'advanced'];
  const resolutions = ['1d', '4h', '12h'];
  const timeframes = ['3mo', '1y', '5y'];
  for (const pane of panes) {
    await page.locator(`#tab-${pane}`).click();
    for (const resolution of resolutions) {
      await page.locator(`#btn-res-${resolution}`).click();
      for (const timeframe of timeframes) {
        console.log(`Checking ${pane} ${resolution}/${timeframe}`);
        await page.locator(`#btn-range-${timeframe}`).click();
        await waitForChart(page, resolution, timeframe);
        const state = await readChartState(page);
        const context = `${pane} ${resolution}/${timeframe}`;
        assert.equal(state.advancedActive, pane === 'advanced', `${context}: wrong pane active`);
        assertRenderedGraph(state, context);
        if (pane === 'advanced') {
          assert.ok(state.volumeCanvases > 0 && state.volumePoints > 0, `${context}: volume graph missing`);
          assert.ok(state.rsiCanvases > 0 && state.rsiPoints > 0, `${context}: RSI graph missing`);
          const paneWidths = await page.evaluate(() => ({
            main: document.querySelector('#tv-chart')?.getBoundingClientRect().width ?? 0,
            volume: document.querySelector('#volume-chart')?.getBoundingClientRect().width ?? 0,
            rsi: document.querySelector('#rsi-chart')?.getBoundingClientRect().width ?? 0,
          }));
          assert.ok(Math.abs(paneWidths.main - paneWidths.volume) <= 2, `${context}: Volume width differs from main chart`);
          assert.ok(Math.abs(paneWidths.main - paneWidths.rsi) <= 2, `${context}: RSI width differs from main chart`);
        }
        results.push({ pane, resolution, timeframe, candles: state.candleCount });
      }
    }
  }

  await page.locator('#strategy-select').selectOption('sloped_lines');
  await waitForStrategyChart(page, 'sloped_lines');
  assertRenderedGraph(await readChartState(page), 'advanced sloped lines before strategy switch');

  await page.locator('#strategy-select').selectOption('bollinger');
  await waitForStrategyChart(page, 'bollinger');
  assertRenderedGraph(await readChartState(page), 'advanced Bollinger after strategy switch');

  await page.locator('#strategy-select').selectOption('sloped_lines');
  await waitForStrategyChart(page, 'sloped_lines');
  assertRenderedGraph(await readChartState(page), 'advanced sloped lines after strategy switch');

  }

  // Five years of daily bars reliably contains sloped-line breakouts, so lines and markers must be drawn.
  await page.locator('#btn-res-1d').click();
  await page.locator('#btn-range-5y').click();
  await waitForSlopedChart(page, '1d', '5y');
  const slopedState = await readChartState(page);
  assertRenderedGraph(slopedState, 'sloped lines 1d/5y');
  assertSlopedOverlays(slopedState, 'sloped lines 1d/5y');
  results.push({
    strategy: 'sloped_lines',
    resolution: '1d',
    timeframe: '5y',
    candles: slopedState.candleCount,
    trades: slopedState.tradeCount,
    markers: slopedState.markerCount,
    trendlines: slopedState.trendlinesDrawn,
  });

  assert.deepEqual(pageErrors, [], `Browser errors: ${pageErrors.join('; ')}`);
  console.log(JSON.stringify({ passed: results.length, results }, null, 2));
} finally {
  await browser.close();
  if (dashboard.process) {
    dashboard.process.kill('SIGTERM');
    await new Promise(resolve => dashboard.process.once('exit', resolve));
  }
}
