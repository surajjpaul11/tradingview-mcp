// Basic UI check: the dashboard opens, draws a chart, and nothing on the page is broken.
//
// This is the check GitHub runs on every push to develop before main is moved up
// to develop (.github/workflows/develop-to-main.yml). It is meant to be boring and
// reliable, so it uses made-up market data and no internet (tests/ui_offline_server.py).
// The deeper live-data checks stay in tests/dashboard_ui_smoke.mjs.
//
//   npm ci && npm run test:ui:basic
//
// Needs Chrome, Edge or Chromium. Set CHROME_PATH if it isn't found by itself.
// On failure it saves a screenshot of the page in test-results/.
import assert from 'node:assert/strict';
import net from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const RESULTS_DIR = join(ROOT, 'test-results');
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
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

async function waitForServer(url, child, getOutput, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Dashboard exited early:\n${getOutput()}`);
    try {
      if ((await fetch(url)).ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`Dashboard did not start within ${timeoutMs}ms: ${url}\n${getOutput()}`);
}

async function startOfflineDashboard() {
  const port = await freePort();
  // Every file the dashboard writes goes to a throwaway folder, never ~/.tradingview-mcp.
  const fixtureDir = mkdtempSync(join(tmpdir(), 'dashboard-basic-'));
  const marketHours = JSON.parse(readFileSync(`${ROOT}/config/market_hours.json`, 'utf8'));
  marketHours.active_trading_window = 'regular market';
  writeFileSync(join(fixtureDir, 'market_hours.json'), `${JSON.stringify(marketHours, null, 2)}\n`);
  const python = existsSync(`${ROOT}/.venv/bin/python`) ? `${ROOT}/.venv/bin/python` : 'python3';
  const child = spawn(python, [`${ROOT}/tests/ui_offline_server.py`, '--port', String(port)], {
    cwd: ROOT,
    env: {
      ...process.env,
      PYTHONPATH: `${ROOT}/src`,
      MARKET_HOURS_CONFIG: join(fixtureDir, 'market_hours.json'),
      MARKET_DATA_DB_PATH: join(fixtureDir, 'market_data.sqlite3'),
      TRADES_DB_PATH: join(fixtureDir, 'trades.db'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const url = `http://127.0.0.1:${port}`;
  const stop = () => {
    if (child.exitCode === null) child.kill('SIGTERM');
    rmSync(fixtureDir, { recursive: true, force: true });
  };
  process.on('exit', stop);
  try {
    await waitForServer(url, child, () => output);
  } catch (error) {
    stop();
    throw error;
  }
  return { url, stop, output: () => output };
}

// Everything that counts as "broken": script errors, console errors, and any
// request to the dashboard itself that fails or comes back 4xx/5xx.
function watchForProblems(page, baseUrl) {
  const problems = [];
  page.on('pageerror', error => problems.push(`page error: ${error.message}`));
  page.on('console', message => {
    if (message.type() === 'error') problems.push(`console error: ${message.text()}`);
  });
  page.on('requestfailed', request => {
    if (request.url().startsWith(baseUrl)) {
      problems.push(`request failed: ${request.method()} ${request.url()} (${request.failure()?.errorText})`);
    }
  });
  page.on('response', response => {
    if (response.url().startsWith(baseUrl) && response.status() >= 400) {
      problems.push(`HTTP ${response.status()}: ${response.request().method()} ${response.url()}`);
    }
  });
  return problems;
}

function assertNoProblems(problems, context) {
  assert.deepEqual(problems, [], `${context}: the page reported problems:\n${problems.join('\n')}`);
}

async function waitForChart(page, { symbol, strategy } = {}) {
  await page.waitForFunction(
    ({ symbol, strategy }) => {
      const chart = document.querySelector('#tv-chart');
      const loading = document.querySelector('#loading');
      return chart?.dataset.renderStatus === 'ready'
        && Number(chart.dataset.candleCount) > 0
        && document.querySelectorAll('#tv-chart canvas').length > 0
        && !loading?.classList.contains('active')
        && (!symbol || chart.dataset.symbol === symbol)
        && (!strategy || chart.dataset.strategy === strategy);
    },
    { symbol, strategy },
    { timeout: 60_000 },
  );
  const state = await page.evaluate(() => {
    const chart = document.querySelector('#tv-chart');
    const rect = chart.getBoundingClientRect();
    return {
      symbol: chart.dataset.symbol,
      strategy: chart.dataset.strategy,
      candles: Number(chart.dataset.candleCount),
      width: rect.width,
      height: rect.height,
    };
  });
  assert.ok(state.width > 300 && state.height > 300, `chart is too small to see: ${state.width}x${state.height}`);
  return state;
}

async function pickOtherOption(select, current, preferred) {
  const values = await select.locator('option').evaluateAll(options => options.map(option => option.value).filter(Boolean));
  assert.ok(values.length > 1, 'the dropdown should offer more than one choice');
  return preferred.find(value => value !== current && values.includes(value)) ?? values.find(value => value !== current);
}

// The browser stays offline too: anything outside the dashboard (Google Fonts,
// the Hyperliquid live feed) gets an empty answer instead of the real site, so
// the result never depends on someone else's server.
async function keepBrowserOffline(context, baseUrl) {
  const outside = new Set();
  await context.route(url => !url.href.startsWith(baseUrl), route => {
    outside.add(new URL(route.request().url()).host);
    const type = route.request().resourceType();
    const contentType = type === 'stylesheet' ? 'text/css' : type === 'script' ? 'text/javascript' : 'text/plain';
    return route.fulfill({ status: 200, contentType, body: '' });
  });
  // Live price sockets open but never send anything.
  await context.routeWebSocket(url => !url.href.startsWith(baseUrl.replace(/^http/, 'ws')), ws => {
    outside.add(new URL(ws.url()).host);
  });
  return outside;
}

const executablePath = CHROME_CANDIDATES.find(existsSync);
const dashboard = await startOfflineDashboard();
const browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}), headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const outsideHosts = await keepBrowserOffline(context, dashboard.url);
const page = await context.newPage();
const problems = watchForProblems(page, dashboard.url);
const passed = [];
let step = 'starting';

try {
  step = 'main dashboard opens and draws a chart';
  const response = await page.goto(`${dashboard.url}/`, { waitUntil: 'domcontentloaded' });
  assert.equal(response?.status(), 200);
  const first = await waitForChart(page);
  for (const control of ['#ticker-select', '#strategy-select', '#trading-window-select', '#run-backtest-btn']) {
    await assert.doesNotReject(page.locator(control).waitFor({ state: 'visible', timeout: 10_000 }), `${control} is not visible`);
  }
  assertNoProblems(problems, step);
  passed.push(`${step}: ${first.symbol} ${first.strategy}, ${first.candles} candles`);

  step = 'changing the ticker redraws the chart';
  const tickerSelect = page.locator('#ticker-select');
  const symbol = await pickOtherOption(tickerSelect, first.symbol, ['AAPL', 'SPY', 'QQQ']);
  await tickerSelect.selectOption(symbol);
  const second = await waitForChart(page, { symbol });
  assertNoProblems(problems, step);
  passed.push(`${step}: ${second.symbol}, ${second.candles} candles`);

  step = 'changing the strategy redraws the chart';
  const strategySelect = page.locator('#strategy-select');
  const strategy = await pickOtherOption(strategySelect, second.strategy, ['ema_cross', 'rsi', 'bollinger', 'sloped_lines']);
  await strategySelect.selectOption(strategy);
  const third = await waitForChart(page, { strategy });
  assertNoProblems(problems, step);
  passed.push(`${step}: ${third.strategy}, ${third.candles} candles`);

  step = 'Run Backtest finishes without errors';
  const rerun = page.waitForResponse(r => r.url().startsWith(`${dashboard.url}/api/stats?`), { timeout: 60_000 });
  await page.locator('#run-backtest-btn').click();
  await rerun;
  await waitForChart(page, { strategy });
  assertNoProblems(problems, step);
  passed.push(step);

  step = 'charts page opens and draws a chart';
  assert.equal((await page.goto(`${dashboard.url}/charts`, { waitUntil: 'domcontentloaded' }))?.status(), 200);
  await page.waitForFunction(
    () => Number(document.querySelector('.lightweight-chart')?.dataset.candleCount) > 0
      && document.querySelectorAll('canvas').length > 0,
    null,
    { timeout: 60_000 },
  );
  assertNoProblems(problems, step);
  passed.push(step);

  step = 'opportunities page opens';
  assert.equal((await page.goto(`${dashboard.url}/opportunities`, { waitUntil: 'networkidle' }))?.status(), 200);
  assert.ok((await page.locator('body').innerText()).trim().length > 0, 'opportunities page is blank');
  assertNoProblems(problems, step);
  passed.push(step);

  console.log(`Basic UI check passed (${passed.length} steps):\n- ${passed.join('\n- ')}`);
  if (outsideHosts.size) console.log(`Outside sites the pages asked for (answered empty): ${[...outsideHosts].sort().join(', ')}`);
} catch (error) {
  mkdirSync(RESULTS_DIR, { recursive: true });
  const shot = join(RESULTS_DIR, 'dashboard-basic-failure.png');
  await page.screenshot({ path: shot, fullPage: true }).catch(() => {});
  console.error(`Basic UI check FAILED at: ${step}`);
  if (passed.length) console.error(`Passed before that:\n- ${passed.join('\n- ')}`);
  console.error(`Screenshot: ${shot}`);
  const serverLog = dashboard.output().trim();
  if (serverLog) console.error(`Dashboard log (last 4000 characters):\n${serverLog.slice(-4000)}`);
  throw error;
} finally {
  await browser.close();
  dashboard.stop();
}
