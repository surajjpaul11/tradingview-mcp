// Run from the repo root with PYTHON set to the project interpreter.
import { chromium } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const body = execFileSync(process.env.PYTHON || '.venv/bin/python', ['-c', `
import json,tempfile
from tradingview_mcp.core.services.research import research
bars = json.load(open("docs/returns_baseline_completed_2026-09-18.json"))["data"]["MELI"]["candles"]
with tempfile.TemporaryDirectory() as tmp:
    print(json.dumps(research("MELI", "2y", fetcher=lambda *_: bars,path=tmp+"/lab")))
`], { env: { ...process.env, PYTHONPATH: 'src' } });
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://localhost/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/research') {
      if (url.searchParams.get('symbol') !== 'MELI') {
        return route.fulfill({status: 502, json: {detail: 'No history'}});
      }
      return route.fulfill({contentType: 'application/json', body});
    }
    const js = url.pathname.endsWith('.js');
    return route.fulfill({contentType: js ? 'text/javascript' : 'text/html',
      body: readFileSync('src/tradingview_mcp/ui/static/research.' + (js ? 'js' : 'html'))});
  });
  await page.goto('http://localhost/static/research.html');
  await page.fill('#symbols', 'MELI,BAD');
  await page.selectOption('#period', '2y');
  await page.click('#run');
  await page.waitForSelector('#grid button');
  assert.equal(await page.locator('#grid button').count(), 6);
  assert.match(await page.innerText('#status'), /No history/);
  assert.match(await page.innerText('#simulation'), /Requires/);
  await page.click('button[aria-label^="MELI MACD"]');
  assert.match(await page.innerText('#simulation'), /1000 paths/);
  assert.match(await page.innerText('#variants'), /Frontier/);
  assert.equal(await page.locator('#worst tr').count(), 6);
  assert.match(await page.inputValue('#prompt'), /strategy macd/);
  await page.selectOption('#period', '10y');
  await page.selectOption('#interval', '1h');
  assert.equal(await page.inputValue('#period'), '2y');
  await page.fill('#symbols', 'BAD');
  await page.click('#run');
  await page.waitForSelector('#run:enabled');
  assert.equal(await page.isVisible('#detail'), false);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
