// Offline smoke test. Use local assets and a deterministic scan response.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const stats = { count: 10, mean_net_pct: -1, win_rate_pct: 30, profit_factor: 0.5, longest_loss_streak: 4 };
  const pair = { symbol: 'ABC', strategy: 'rsi', signal: 'buy', closed_trades: 20, fill_model: 'next_open',
    health: { 10: { recent: stats, previous: stats, status: 'negative' },
      20: { recent: { ...stats, count: 20 }, previous: {}, status: 'limited' } } };
  const scan = { rows: [pair], active_buy_signals: [pair], watchlist: ['ABC'], strategies_scanned: ['rsi'],
    as_of_completed_bar: {}, errors: [] };
  await page.route('http://localhost/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/opportunities') return route.fulfill({ json: scan });
    const js = path.endsWith('.js');
    return route.fulfill({ contentType: js ? 'text/javascript' : 'text/html',
      body: readFileSync('src/tradingview_mcp/ui/static/opportunities.' + (js ? 'js' : 'html')) });
  });
  await page.goto('http://localhost/opportunities');
  await page.click('#scan');
  await page.waitForSelector('#health-table tbody tr');
  for (const id of ['health-table', 'active-table', 'all-table']) {
    assert.equal(await page.locator('#' + id + ' th').count(), await page.locator('#' + id + ' td').count());
  }
  await page.check('#negative-only');
  assert.match(await page.innerText('#health-table'), /Next open/);
  await page.selectOption('#window-size', '20');
  assert.equal(await page.isVisible('#health-table'), false);
  await page.uncheck('#negative-only');
  assert.match(await page.innerText('#health-table'), /Limited · 20\/40/);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
