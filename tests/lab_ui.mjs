// Offline UI test using real research calculations on saved prices.
import { chromium } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const {saved, html} = JSON.parse(execFileSync(process.env.PYTHON || '.venv/bin/python', ['-c', `
import json,tempfile
from tradingview_mcp.core.services.quant_lab import run_lab
from tradingview_mcp.core.services.research_store import history
data = json.load(open("docs/returns_baseline_completed_2026-09-18.json"))["data"]
with tempfile.TemporaryDirectory() as tmp:
    run_lab(["GOOGL","AAPL","MELI","NVDA"],fetcher=lambda s,*_:data[s]["candles"],path=tmp+"/db")
    from scripts.export_lab_report import export
    saved=history(1,tmp+"/db")
    export(saved,tmp+"/report.html")
    print(json.dumps(dict(saved=saved,html=open(tmp+"/report.html").read())))
`], {env:{...process.env,PYTHONPATH:'src'}}));
const browser = await chromium.launch({channel:'chrome'});
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [], requests = [];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('http://localhost/**',route=>{
    const url = new URL(route.request().url());
    if (url.pathname === '/api/lab/run') {
      requests.push(route.request().postDataJSON());
      return route.fulfill({json:saved.result});
    }
    if (url.pathname === '/api/lab/runs') return route.fulfill({json:[saved]});
    if (url.pathname === '/api/lab/runs/1') return route.fulfill({json:saved});
    const js = url.pathname.endsWith('.js');
    return route.fulfill({contentType:js?'text/javascript':'text/html',
      body:readFileSync('src/tradingview_mcp/ui/static/lab.'+(js?'js':'html'))});
  });
  await page.goto('http://localhost/static/lab.html');
  await page.click('#run');
  await page.waitForSelector('#risk tr');
  assert.equal(await page.locator('#risk tr').count(),12);
  assert.equal(await page.locator('#folds tr').count(),4);
  assert.match(await page.innerText('#crisis'),/Unavailable/);
  assert.match(await page.inputValue('#prompt'),/research_report/);
  await page.click('#replay');
  await page.waitForSelector('#replay');
  assert.equal(requests[1].snapshot,saved.snapshot);
  await page.click('#load');
  await page.waitForSelector('#report');
  await page.fill('#symbols','AAPL');
  await page.locator('summary').first().click();
  await page.fill('#filings','{');
  await page.click('#run');
  await page.waitForSelector('#run:enabled');
  assert.equal(await page.isVisible('#report'),false);
  assert.equal(requests.length,2);
  await page.goto('about:blank');
  await page.setContent(html);
  assert.equal(await page.locator('#risk tr').count(),12);
  assert.equal(await page.isVisible('#replay'),false);
  assert.deepEqual(errors,[]);
} finally {await browser.close();}
