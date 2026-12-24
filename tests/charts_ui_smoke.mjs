import assert from 'node:assert/strict';
import net from 'node:net';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';

const ROOT=new URL('..',import.meta.url).pathname.replace(/\/$/,'');
const chrome=['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'].find(existsSync);
const freePort=async()=>{
  for(let port=8001;port<=8004;port++){
    const available=await new Promise((resolve)=>{const server=net.createServer();server.once('error',()=>resolve(false));server.listen(port,'127.0.0.1',()=>server.close(()=>resolve(true)));});
    if(available)return port;
  }
  throw new Error('No free test port in 8001–8004');
};
async function start(){const port=await freePort();const python=process.env.PYTHON_BIN||(existsSync(`${ROOT}/.venv/bin/python`)?`${ROOT}/.venv/bin/python`:'python3');const child=spawn(python,['-m','uvicorn','tradingview_mcp.ui.server:app','--host','127.0.0.1','--port',String(port)],{cwd:ROOT,env:{...process.env,PYTHONPATH:`${ROOT}/src`,TRADES_DB_PATH:join(mkdtempSync(join(tmpdir(),'charts-smoke-')),'trades.db')},stdio:'ignore'});const url=`http://127.0.0.1:${port}`;for(let i=0;i<100;i++){try{if((await fetch(`${url}/charts`)).ok)return{url,child};}catch{}await new Promise((r)=>setTimeout(r,100));}throw new Error('charts server did not start');}
assert.ok(chrome,'Chrome or Edge is required');
const dashboard=await start();const browser=await chromium.launch({executablePath:chrome,headless:true});const page=await browser.newPage({viewport:{width:1440,height:900}});const errors=[];page.on('pageerror',(error)=>errors.push(error.message));page.setDefaultTimeout(15000);
await page.addInitScript(()=>{
  class FakeWebSocket{
    static OPEN=1; constructor(){this.readyState=0;setTimeout(()=>{this.readyState=1;this.onopen?.();},0);}
    send(value){const message=JSON.parse(value);if(message.method==='subscribe'&&message.subscription.type==='candle'){setTimeout(()=>this.onmessage?.({data:JSON.stringify({channel:'candle',data:{s:message.subscription.coin,i:message.subscription.interval,t:240000,o:'13',h:'15',l:'12',c:'14',v:'40'}})}),40);}}
    close(){this.readyState=3;}
  }
  window.WebSocket=FakeWebSocket;
});
const candles=[
  {time:60,date:'1970-01-01 00:01',open:10,high:11,low:9,close:10.5,volume:10},
  {time:120,date:'1970-01-01 00:02',open:10.5,high:12,low:10,close:11.5,volume:20},
  {time:180,date:'1970-01-01 00:03',open:13,high:14,low:13,close:13.5,volume:30},
];
await page.route('**/api/chart/candles?**',(route)=>route.fulfill({json:{source:new URL(route.request().url()).searchParams.get('source'),candles,timeframe:'1m',period:'1d',data_status:{source:'sqlite',complete:true,stale:false,data_revision:'1:2',as_of:180}}}));
await page.route('**/api/filters',(route)=>route.fulfill({json:{symbols:['AAPL','SNDK','WULF'],strategies:['sloped_lines','enhanced_channel']}}));
await page.route('**/api/best-parameters?**',(route)=>route.fulfill({json:{found:true,data:{timeframe:'1d',period:'1y',backtest_window:{start_date:'2025-09-26',end_date:'2026-09-25',trading_window:'regular market'},snapshot_id:'test-snapshot',snapshot_origin:'reconstructed',parameters:{line_breakout_buy:true,entry_barrier_sell:true,pivot_lookback:5,anchor_source:'any_valid_candle',validation_boundary:'close',trendline_tolerance:.015},performance:{total_pnl_pct:47.61}}}}));
await page.route('**/api/stats?**',(route)=>route.fulfill({json:{total_pnl_pct:12.5,buy_and_hold_pct:8.1,win_rate_pct:55,total_trades:2}}));
await page.route('**/api/trades?**',(route)=>route.fulfill({json:{trades:[{created_at:'1970-01-01T00:01:00Z',closed_at:'1970-01-01T00:03:00Z',entry_price:10,exit_price:13,pnl_pct:30,entry_reason:'breakout',exit_reason:'support break'}]}}));
await page.route('**/api/trendlines?**',(route)=>route.fulfill({json:{trendlines:[{type:'resistance',status:'active',color:'#10b981',points:[{time:60,value:11},{time:180,value:14}]}]}}));
await page.route('**/api/channels?**',(route)=>route.fulfill({json:{overlays:[]}}));
try{
  await page.goto(`${dashboard.url}/charts`,{waitUntil:'networkidle'});
  await page.waitForFunction(()=>Number(document.querySelector('.lightweight-chart')?.dataset.candleCount)>=4);
  assert.equal(await page.locator('.chart-widget').count(),1);assert.ok(await page.locator('canvas').count()>0);
  if(process.env.EMA9_SMOKE){
  await page.route('**/api/backtests/reclaim?**',route=>route.fulfill({json:{
    stats:{total_pnl_pct:1.25,total_trades:1,tested_sessions:5,open_trades:0,skipped_sessions:0,rejections:{trend:1}},
    events:[{time:60,kind:'BUY',quantity:100,price:10},{time:120,kind:'T1',price:11},{time:120,kind:'T2',price:12}],
    trades:[{id:1,begin:60,end:120,created_at:'1970-01-01',quantity:100,r:2,pnl_usd:125,exit_reason:'STOP'}],
    overlays:[{color:'#3b82f6',points:[{time:60,value:10},{time:180,value:10}]}],
  }}));
  const equityPane=page.locator('.chart-widget').first();
  const field=equityPane.getByRole('combobox',{name:'Symbol'});
  await field.fill('AAPL');
  await equityPane.getByRole('option',{name:/AAPL/}).click();
  await equityPane.getByRole('button',{name:'Strategy',exact:true}).click();
  const reclaimRequest=page.waitForRequest(req=>req.url().includes('/api/backtests/reclaim?'));
  await page.locator('.strategy-drawer select').filter({has:page.locator('option[value="ema9_pullback_reclaim"]')}).selectOption('ema9_pullback_reclaim');
  await page.getByRole('checkbox',{name:'Show strategy'}).check();
  const params=new URL((await reclaimRequest).url()).searchParams;
  assert.equal(params.get('timeframe'),'5m');
  assert.equal(params.get('trading_window'),'regular market');
  assert.equal(params.get('risk_pct'),'0.25');
  await equityPane.locator('.reclaim-review summary').click();
  assert.equal(await equityPane.locator('.lightweight-chart').getAttribute('data-marker-count'),'3');
  assert.equal(await equityPane.locator('.lightweight-chart').getAttribute('data-overlay-count'),'1');
  await equityPane.locator('.reclaim-review button').click();
  assert.match(await equityPane.locator('.signal-detail').innerText(),/BUY.*100 shares/);
  for(const [variant,volume] of [['balanced','1.1'],['balanced_trend_rider','1.1'],['relaxed','1'],['baseline','1.3']]){
    const changed=page.waitForRequest(req=>req.url().includes('/api/backtests/reclaim?')&&new URL(req.url()).searchParams.get('variant')===variant);
    await page.getByLabel('EMA9 preset').selectOption(variant);
    assert.equal(new URL((await changed).url()).searchParams.get('min_rvol'),volume);
  }
  assert.deepEqual(errors,[]);
  console.log('EMA9 strategy controls, overlays, markers and trade review passed');
  }else{
  await page.getByTitle('Fair Value Gaps').click();await page.getByTitle('Volume Profile (visible range)').click();
  assert.equal(await page.getByTitle('Fair Value Gaps').getAttribute('aria-pressed'),'true');
  const firstChartBody=page.locator('.chart-widget').first().locator('.chart-widget__body');
  const moveOnChart=async(x,y)=>{const box=await firstChartBody.boundingBox();await page.mouse.move(box.x+x,box.y+y);};
  const drawingPixels=async(color)=>page.locator('.lightweight-chart').first().evaluate((element,color)=>{
    let count=0;
    for(const canvas of element.querySelectorAll('canvas')){
      const data=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
      for(let i=0;i<data.length;i+=4){
        if(color==='line'?data[i]===245&&data[i+1]===158&&data[i+2]===11:data[i]===34&&data[i+1]===211&&data[i+2]===238)count++;
      }
    }
    return count;
  },color);
  const selectDrawing=async(color,{expectSelected=true}={})=>{
    const position=await page.locator('.lightweight-chart').first().evaluate((element,color)=>{
      const bounds=element.getBoundingClientRect();
      for(const canvas of element.querySelectorAll('canvas')){
        const rect=canvas.getBoundingClientRect();
        const data=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
        for(let x=8;x<canvas.width-8;x++)for(let y=8;y<canvas.height-8;y++){
          const i=(y*canvas.width+x)*4;
          if(color==='line'?data[i]===245&&data[i+1]===158&&data[i+2]===11:data[i]===34&&data[i+1]===211&&data[i+2]===238)
            return {x:rect.left-bounds.left+x*rect.width/canvas.width,y:rect.top-bounds.top+y*rect.height/canvas.height};
        }
      }
      return null;
    },color);
    assert.ok(position,`visible ${color} drawing to select`);
    await page.waitForTimeout(550);
    await page.locator('.lightweight-chart').first().click({position});
    if(expectSelected)await page.waitForFunction(()=>Boolean(document.querySelector('.lightweight-chart').dataset.selectedDrawingId));
    else await page.waitForTimeout(400);
  };
  assert.equal(await page.getByRole('button',{name:'Delete selected drawing'}).isDisabled(),true);
  await page.locator('.chart-widget').first().getByRole('button',{name:'Line',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.chart-widget__body')?.dataset.drawingTool==='trendline');
  assert.match(await page.locator('.drawing-guide').innerText(),/Click the start point/);
  await firstChartBody.click({position:{x:180,y:260}});await page.waitForFunction(()=>document.querySelector('.drawing-toolbar button[aria-pressed="true"]')?.textContent.includes('1/2'));
  assert.match(await page.locator('.drawing-guide').innerText(),/Click the end point/);
  await moveOnChart(620,150);await page.waitForFunction(()=>document.querySelector('.lightweight-chart').dataset.drawingPreviewPoints==='2');
  await page.waitForTimeout(100);assert.ok(await drawingPixels('line')>50,'line preview must be painted on the chart');
  await page.waitForTimeout(550);await firstChartBody.click({position:{x:620,y:150}});
  await page.waitForFunction(()=>Number(document.querySelector('.chart-widget .lightweight-chart')?.dataset.drawingCount)===1);
  await page.waitForTimeout(100);assert.ok(await drawingPixels('line')>50,'completed line must remain visible');
  assert.equal(await page.locator('.drawing-guide').count(),0);
  await page.locator('.chart-widget').first().getByRole('button',{name:'Channel'}).click();
  await page.waitForFunction(()=>document.querySelector('.chart-widget__body')?.dataset.drawingTool==='parallel_channel');
  await page.waitForTimeout(550);
  await firstChartBody.click({position:{x:220,y:300}});await page.waitForFunction(()=>document.querySelector('.drawing-toolbar button[aria-pressed="true"]')?.textContent.includes('1/3'));await page.waitForTimeout(550);
  await firstChartBody.click({position:{x:650,y:210}});await page.waitForFunction(()=>document.querySelector('.drawing-toolbar button[aria-pressed="true"]')?.textContent.includes('2/3'));await page.waitForTimeout(550);
  assert.match(await page.locator('.drawing-guide').innerText(),/Click to set the channel width/);
  await moveOnChart(400,120);await page.waitForFunction(()=>document.querySelector('.lightweight-chart').dataset.drawingPreviewPoints==='3');
  await page.waitForTimeout(100);assert.ok(await drawingPixels('channel')>100,'channel boundaries must preview before the third click');
  await firstChartBody.click({position:{x:400,y:120}});
  await page.waitForFunction(()=>Number(document.querySelector('.chart-widget .lightweight-chart')?.dataset.drawingCount)===2);
  await page.waitForTimeout(100);assert.ok(await drawingPixels('channel')>100,'completed channel must remain visible');
  if(process.env.CHARTS_SCREENSHOT)await firstChartBody.screenshot({path:process.env.CHARTS_SCREENSHOT});
  // Delete the older line, leaving the newer channel intact.
  await selectDrawing('line');
  assert.match(await page.locator('.drawing-selection-hint').innerText(),/Line selected/);
  assert.equal(await page.getByRole('button',{name:'Delete selected drawing'}).isEnabled(),true);
  const firstSymbol=page.getByRole('combobox',{name:'Symbol'}).first();
  await firstSymbol.click();await firstSymbol.press('Backspace');
  assert.equal(await page.locator('.lightweight-chart').getAttribute('data-drawing-count'),'2','typing must not delete drawings');
  await firstSymbol.fill('BTC');await firstSymbol.press('Escape');
  await page.getByRole('button',{name:'Delete selected drawing'}).click();
  await page.waitForFunction(()=>document.querySelector('.lightweight-chart').dataset.drawingCount==='1');
  // The chart redraw is scheduled separately from React's drawing count update.
  for(let attempt=0;attempt<50&&await drawingPixels('line')>0;attempt++)await page.waitForTimeout(100);
  assert.equal(await drawingPixels('line'),0);assert.ok(await drawingPixels('channel')>100);
  assert.equal(await page.getByRole('button',{name:'Delete selected drawing'}).isDisabled(),true);
  await page.reload({waitUntil:'networkidle'});
  await page.waitForFunction(()=>Number(document.querySelector('.lightweight-chart')?.dataset.candleCount)>=4);
  assert.equal(await page.locator('.lightweight-chart').getAttribute('data-drawing-count'),'1');
  await page.waitForTimeout(100);assert.equal(await drawingPixels('line'),0);assert.ok(await drawingPixels('channel')>100,'only the channel survives reload');
  await selectDrawing('channel');
  assert.match(await page.locator('.drawing-selection-hint').innerText(),/Channel selected/);
  await page.keyboard.press('Backspace');
  await page.waitForFunction(()=>document.querySelector('.lightweight-chart').dataset.drawingCount==='0');
  await page.waitForTimeout(100);assert.equal(await drawingPixels('channel'),0,'all channel segments are deleted together');
  await page.reload({waitUntil:'networkidle'});
  await page.waitForFunction(()=>Number(document.querySelector('.lightweight-chart')?.dataset.candleCount)>=4);
  assert.equal(await page.locator('.lightweight-chart').getAttribute('data-drawing-count'),'0','channel deletion survives reload');
  // Recreate both drawings to retain the existing undo/clear/persistence checks.
  await page.getByRole('button',{name:'Line',exact:true}).click();
  await firstChartBody.click({position:{x:180,y:260}});await page.waitForTimeout(550);await firstChartBody.click({position:{x:620,y:150}});
  await page.waitForFunction(()=>document.querySelector('.lightweight-chart').dataset.drawingCount==='1');
  await page.getByRole('button',{name:'Channel',exact:true}).click();
  await page.waitForTimeout(550);await firstChartBody.click({position:{x:220,y:300}});
  await page.waitForTimeout(550);await firstChartBody.click({position:{x:650,y:210}});
  await page.waitForTimeout(550);await firstChartBody.click({position:{x:400,y:120}});
  await page.waitForFunction(()=>document.querySelector('.lightweight-chart').dataset.drawingCount==='2');
  // While Line feedback is open it owns chart clicks: your own drawings can't be selected or deleted.
  const feedbackToggle=page.locator('.chart-widget').first().getByRole('button',{name:'Line feedback',exact:true});
  await feedbackToggle.click();
  await page.waitForFunction(()=>document.querySelector('.chart-widget [aria-expanded="true"]'));
  await selectDrawing('line',{expectSelected:false});
  assert.equal(await page.locator('.lightweight-chart').first().getAttribute('data-selected-drawing-id'),'','feedback mode must not select your drawings');
  assert.equal(await page.getByRole('button',{name:'Delete selected drawing'}).first().isDisabled(),true);
  await page.keyboard.press('Delete');await page.keyboard.press('Backspace');await page.waitForTimeout(200);
  assert.equal(await page.locator('.lightweight-chart').first().getAttribute('data-drawing-count'),'2','feedback mode must not delete your drawings');
  assert.equal(await page.locator('.drawing-selection-hint').count(),0,'selection hint is hidden in feedback mode');
  await feedbackToggle.click();
  await page.waitForFunction(()=>!document.querySelector('.chart-widget [aria-expanded="true"]'));
  await page.locator('.chart-widget').first().getByRole('button',{name:'Undo last drawing'}).click();
  await page.waitForFunction(()=>Number(document.querySelector('.chart-widget .lightweight-chart')?.dataset.drawingCount)===1);
  await page.locator('.chart-widget').first().getByRole('button',{name:'Channel'}).click();
  await page.waitForTimeout(550);await firstChartBody.click({position:{x:220,y:300}});
  await page.waitForFunction(()=>document.querySelector('.drawing-toolbar button[aria-pressed="true"]')?.textContent.includes('1/3'));
  // A same-candle second anchor must not silently throw the draft away.
  await page.waitForTimeout(550);await firstChartBody.click({position:{x:220,y:250}});
  assert.match(await page.locator('.drawing-guide').innerText(),/second point/);
  await page.keyboard.press('Escape');
  await page.waitForFunction(()=>document.querySelector('.chart-widget__body').dataset.drawingTool==='cursor'&&document.querySelector('.lightweight-chart').dataset.drawingPreviewPoints==='0');
  assert.equal(await page.locator('.drawing-guide').count(),0);
  await page.locator('.chart-widget').first().getByRole('button',{name:'Line',exact:true}).click();
  await page.getByRole('button',{name:'Cancel (Esc)'}).click();
  await page.waitForFunction(()=>document.querySelector('.chart-widget__body').dataset.drawingTool==='cursor');
  await page.locator('.pane-selector select').selectOption('2');await page.waitForFunction(()=>document.querySelectorAll('.chart-widget').length===2);
  const symbolSearch=page.locator('.chart-widget').nth(1).getByRole('combobox',{name:'Symbol'});
  await symbolSearch.fill('WULF');
  await page.locator('.chart-widget').nth(1).getByRole('option',{name:/WULF/}).click();
  assert.equal(await symbolSearch.inputValue(),'WULF');
  await page.locator('.chart-widget').first().getByRole('button',{name:'Strategy'}).click();
  await page.getByRole('checkbox',{name:'Show strategy'}).check();
  assert.equal(await page.getByRole('checkbox',{name:'Line Breakout Buy',exact:true}).isChecked(),false);
  assert.equal(await page.getByRole('checkbox',{name:'Entry Barrier Sell',exact:true}).isChecked(),false);
  const adaptive=page.getByRole('checkbox',{name:'Adaptive line tightening',exact:true});
  assert.equal(await adaptive.isChecked(),false);
  const adaptiveResponse=page.waitForResponse(response=>response.url().includes('/api/stats?')&&response.url().includes('adaptive_tightening=true')&&response.url().includes('adaptive_pivot_bars=1')&&response.url().includes('adaptive_min_improvement_atr=0.5'));
  await adaptive.check();
  await page.getByLabel('Adaptive confirmation',{exact:true}).selectOption('1');
  await page.getByLabel('Minimum tightening (ATR)',{exact:true}).selectOption('0.5');
  await adaptiveResponse;
  const peakFull=page.getByRole('checkbox',{name:'Peak Reclaim Full Candle',exact:true});
  const generalFull=page.getByRole('checkbox',{name:'Full candle',exact:true});
  assert.equal(await peakFull.isChecked(),false);
  await peakFull.check();
  assert.equal(await generalFull.isChecked(),false);
  await generalFull.check();
  assert.equal(await peakFull.isChecked(),true);
  await generalFull.uncheck();
  await page.getByRole('checkbox',{name:'Line Breakout Buy',exact:true}).check();
  await page.getByRole('checkbox',{name:'Entry Barrier Sell',exact:true}).check();
  await page.getByRole('checkbox',{name:'Staggered Lines'}).check();
  assert.equal(await page.getByRole('checkbox',{name:'Staggered Lines'}).isChecked(),true);
  assert.equal(await page.getByRole('checkbox',{name:'Active Line Labels'}).isChecked(),false);
  await page.getByRole('checkbox',{name:'Active Line Labels'}).check();
  assert.equal(await page.getByRole('checkbox',{name:'Active Line Labels'}).isChecked(),true);
  await page.waitForFunction(()=>document.querySelector('.chart-widget [role="group"][aria-label="Candle resolution"] [aria-pressed="true"]')?.textContent==='1h'&&document.querySelector('.chart-widget [role="group"][aria-label="Timeline"] [aria-pressed="true"]')?.textContent==='1M');
  await page.waitForFunction(()=>Number(document.querySelector('.chart-widget .lightweight-chart')?.dataset.markerCount)>=2&&Number(document.querySelector('.chart-widget .lightweight-chart')?.dataset.overlayCount)>=1);
  assert.match(await page.locator('.pane-stats').first().innerText(),/12.5%/);
  assert.equal(await adaptive.isChecked(),true);
  assert.equal(await page.getByRole('checkbox',{name:'Compounding',exact:true}).isChecked(),true);
  await page.getByRole('checkbox',{name:'Compounding',exact:true}).uncheck();
  await page.getByLabel('Starting Capital ($)',{exact:true}).fill('500');
  await page.getByRole('checkbox',{name:'Line Breakout Buy',exact:true}).uncheck();
  await page.getByRole('checkbox',{name:'Entry Barrier Sell',exact:true}).uncheck();
  await page.getByRole('button',{name:/Saved Best/}).click();await page.waitForFunction(()=>[...document.querySelectorAll('.drawer-message')].some((element)=>element.textContent.includes('47.61%')));
  assert.equal(await adaptive.isChecked(),false);
  assert.equal(await page.getByLabel('Adaptive confirmation',{exact:true}).inputValue(),'2');
  assert.equal(await page.getByLabel('Minimum tightening (ATR)',{exact:true}).inputValue(),'0.25');
  assert.equal(await page.getByRole('checkbox',{name:'Line Breakout Buy',exact:true}).isChecked(),true);
  assert.equal(await page.getByRole('checkbox',{name:'Entry Barrier Sell',exact:true}).isChecked(),true);
  assert.equal(await page.getByRole('checkbox',{name:'Compounding',exact:true}).isChecked(),true);
  assert.equal(await page.getByLabel('Starting Capital ($)',{exact:true}).inputValue(),'10000');
  assert.equal(await peakFull.isChecked(),false);
  assert.ok(await page.getByText('Saved window: 2025-09-26 → 2026-09-25').isVisible());
  await page.locator('.chart-widget').nth(1).locator('.chart-widget__body').click({position:{x:20,y:20}});
  assert.equal(await page.locator('.chart-widget').first().getByRole('button',{name:'Strategy',exact:true}).evaluate((element)=>element.classList.contains('enabled')),false);
  await page.reload({waitUntil:'networkidle'});await page.waitForFunction(()=>document.querySelectorAll('.chart-widget').length===2);
  await page.waitForFunction(()=>Number(document.querySelector('.chart-widget .lightweight-chart')?.dataset.drawingCount)===1);
  await page.waitForTimeout(100);assert.ok(await drawingPixels('line')>50,'saved line must render after reload');
  await selectDrawing('line');await page.keyboard.press('Escape');
  await page.waitForFunction(()=>document.querySelector('.lightweight-chart').dataset.selectedDrawingId==='');
  await page.keyboard.press('Delete');
  assert.equal(await page.locator('.lightweight-chart').first().getAttribute('data-drawing-count'),'1','Delete without selection must do nothing');
  await selectDrawing('line');
  await page.locator('.chart-widget').nth(1).locator('.chart-widget__body').click({position:{x:20,y:20}});
  await page.keyboard.press('Delete');
  assert.equal(await page.locator('.lightweight-chart').first().getAttribute('data-drawing-count'),'1','keyboard deletion must be scoped to the focused pane');
  await selectDrawing('line');await page.keyboard.press('Delete');
  await page.waitForFunction(()=>document.querySelector('.lightweight-chart').dataset.drawingCount==='0');
  // Draw one final line so Clear still exercises rendered annotations.
  await page.locator('.chart-widget').first().getByRole('button',{name:'Line',exact:true}).click();
  await page.waitForTimeout(550);await firstChartBody.click({position:{x:100,y:260}});
  await page.waitForFunction(()=>document.querySelector('.drawing-toolbar button[aria-pressed="true"]')?.textContent.includes('1/2'));
  await page.waitForTimeout(550);await firstChartBody.click({position:{x:400,y:150}});
  await page.waitForFunction(()=>document.querySelector('.lightweight-chart').dataset.drawingCount==='1');
  await page.locator('.chart-widget').first().getByRole('button',{name:'Clear',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.lightweight-chart').dataset.drawingCount==='0');
  await page.waitForTimeout(100);assert.equal(await drawingPixels('line'),0,'clear must remove the rendered line');
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({passed:true,panes:2,liveCandles:4,strategyMarkers:2,overlays:1,drawingPreviews:true,drawingPersistence:true,drawingCancellation:true,drawingClear:true,drawingDeletion:true}));
  }
}finally{await browser.close();dashboard.child.kill('SIGTERM');}
