import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,access} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';

const root=new URL('../src/tradingview_mcp/ui/static/charts/',import.meta.url);
const mime={html:'text/html',js:'text/javascript',css:'text/css'};
const server=createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  const name=url.pathname==='/charts'?'index.html':url.pathname.startsWith('/static/charts/')?url.pathname.slice('/static/charts/'.length):'';
  if(!/^(?:assets\/)?[a-z0-9._-]+$/i.test(name)){res.writeHead(404).end();return;}
  try{const bytes=await readFile(new URL(name,root));res.writeHead(200,{'content-type':mime[name.split('.').at(-1)]||'application/octet-stream'}).end(bytes);}
  catch{res.writeHead(404).end();}
});
let port;
for(const choice of [8001,8002,8003,8004]){
  if(await new Promise((resolve)=>{server.once('error',()=>resolve(false));server.listen(choice,'127.0.0.1',()=>resolve(true));})){port=choice;break;}
}
assert.ok(port,'No available isolated test port (8001–8004)');
const executablePath=process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
let browser;
const start=Date.UTC(2025,8,26)/1000;
const candles=Array.from({length:12},(_,i)=>({time:start+86400*i,open:100+i,high:104+i,low:99+i,close:102+i,volume:1000+i}));
const actual={type:'resistance',label:'Generated resistance',start_time:candles[1].time,start_price:104,anchor2_time:candles[8].time,anchor2_price:112,end_time:candles[9].time,end_price:113,
  points:[{time:candles[1].time,value:104},{time:candles[9].time,value:113}]};
async function setup({blockAapl=false}={}){
  const context=await browser.newContext({viewport:{width:1440,height:900},acceptDownloads:true,permissions:['clipboard-read','clipboard-write']});
  const page=await context.newPage();
  page.setDefaultTimeout(8000);
  const errors=[];page.on('pageerror',(e)=>errors.push(e.message));
  await page.routeWebSocket('**/*',()=>{});
  await page.route('**/api/**',(route)=>{
    const request=new URL(route.request().url());
    const path=request.pathname;
    if(path.endsWith('/filters'))return route.fulfill({json:{symbols:['AAPL']}});
    if(path.endsWith('/candles')){
      if(blockAapl&&request.searchParams.get('symbol')==='AAPL')return route.abort();
      return route.fulfill({json:{candles,data_status:{source:'sqlite',complete:true,data_revision:'fixture:1',exchange_timezone:'America/New_York',price_basis:'adjusted'}}});
    }
    if(path.endsWith('/trendlines'))return route.fulfill({json:{trendlines:[actual],feedback_meta:{engine_revision:'fixture-engine',parameters:{pivot_lookback:5}}}});
    if(path.endsWith('/trades'))return route.fulfill({json:{trades:[]}});
    return route.fulfill({json:{}});
  });
  await page.goto('http://127.0.0.1:'+port+'/charts');
  return {page,errors};
}
const count=(page,value)=>page.waitForFunction((n)=>Number(document.querySelector('.lightweight-chart')?.dataset.feedbackOverlayCount)===n,value);
const download=async(page,label)=>{
  const event=page.waitForEvent('download');await page.getByRole('button',{name:label,exact:true}).click();
  return readFileSync(await (await event).path());
};
try{
  await access(executablePath);
  browser=await chromium.launch({executablePath,headless:true});
  const {page,errors}=await setup();
  const search=page.getByRole('combobox',{name:'Symbol'});
  await search.fill('AAPL');await page.getByRole('option',{name:/^AAPL/}).click();
  await page.getByRole('button',{name:'Strategy',exact:true}).click();
  await page.getByRole('checkbox',{name:'Show strategy'}).check();
  await page.getByRole('group',{name:'Candle resolution'}).getByRole('button',{name:'1D',exact:true}).click();
  await page.getByRole('group',{name:'Candle resolution'}).getByRole('button',{name:'1D',exact:true}).waitFor();
  assert.equal(await page.getByRole('group',{name:'Candle resolution'}).getByRole('button',{name:'1D',exact:true}).getAttribute('aria-pressed'),'true');
  await page.getByRole('button',{name:'Line feedback',exact:true}).click();
  await page.getByLabel('Feedback type').selectOption('replace');
  await page.getByLabel('Generated line').locator('option').nth(1).waitFor({state:'attached'});
  const overlayLocation=()=>page.locator('.lightweight-chart').evaluate((element)=>{
    const bounds=element.getBoundingClientRect();
    for(const canvas of element.querySelectorAll('canvas')){
      if(canvas.width<200||canvas.height<200)continue;
      const rect=canvas.getBoundingClientRect(), {data}=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height);
      for(let x=Math.round(canvas.width*.45);x<canvas.width*.7;x++){
        for(let y=15;y<canvas.height-15;y++){
          const i=4*(y*canvas.width+x);
          if(data[i]===16&&data[i+1]===185&&data[i+2]===129)return {x:rect.x-bounds.x+x*rect.width/canvas.width,y:rect.y-bounds.y+y*rect.height/canvas.height};
        }
      }
    }
    return null;
  });
  let linePoint;
  for(let attempt=0;attempt<20&&!linePoint;attempt++){linePoint=await overlayLocation();if(!linePoint)await page.waitForTimeout(100);}
  assert.ok(linePoint,'The generated line should be visible for direct selection.');
  await page.locator('.lightweight-chart').click({position:linePoint});
  await count(page,1);
  assert.notEqual(await page.getByLabel('Generated line').inputValue(),'');
  await page.waitForTimeout(550);
  await page.getByRole('button',{name:'Draw expected line'}).click();
  const chart=page.locator('.lightweight-chart');
  await chart.click({position:{x:320,y:160}});
  await page.getByText('Click candle B for the expected line.').waitFor();
  await page.waitForTimeout(550);
  await chart.click({position:{x:650,y:160}});
  await count(page,2).catch(async(error)=>{
    console.log(await chart.evaluate((el)=>({data:{...el.dataset},width:el.clientWidth,height:el.clientHeight})));
    console.log(await page.getByLabel('Trendline feedback').innerText(),errors);throw error;
  });
  await page.getByLabel('Why? (optional)').fill('Prefer the wick highs on these candles.');
  await page.getByLabel('As-of candle (optional)').selectOption(String(candles.at(-1).time));
  await page.getByLabel('Extend right').check();
  await page.getByRole('button',{name:'Copy for AI'}).click();
  await page.getByText('AI handoff copied.').waitFor();
  assert.match(await page.evaluate(()=>navigator.clipboard.readText()),/wick highs/);
  const payload=await download(page,'Download JSON');
  const item=JSON.parse(payload.toString());
  assert.equal(item.chart.symbol,'AAPL');assert.equal(item.chart.timeframe,'1d');
  assert.equal(item.chart.timezone,'America/New_York');
  assert.equal(item.replay.engineRevision,'fixture-engine');
  assert.equal(item.replay.parameters.pivot_lookback,5);
  assert.equal(item.actual.anchors[1].time,candles[8].time);
  for(const anchor of item.expected.anchors){assert.equal(anchor.snap,'high');assert.equal(anchor.price,candles.find((c)=>c.time===anchor.time).high);}
  assert.deepEqual(item.candles,candles);
  assert.match(item.replay.fingerprint,/^sha256:[a-f0-9]{64}$/);
  assert.equal(item.asOf,candles.at(-1).time);
  assert.equal((await download(page,'Download PNG')).subarray(1,4).toString(),'PNG');
  const firstAnchors=await page.getByLabel('Expected anchors').innerText();
  const fresh=await setup({blockAapl:true});
  await fresh.page.getByRole('button',{name:'Line feedback',exact:true}).click();
  await fresh.page.getByLabel('Import feedback JSON file').setInputFiles({name:'case.json',mimeType:'application/json',buffer:payload});
  await count(fresh.page,2);
  assert.equal(await fresh.page.getByLabel('Expected anchors').innerText(),firstAnchors);
  await fresh.page.locator('.lightweight-chart').hover();
  await fresh.page.mouse.wheel(0,-400);
  await count(fresh.page,2);
  assert.deepEqual(JSON.parse((await download(fresh.page,'Download JSON')).toString()).expected,item.expected);
  await page.getByLabel('Feedback type').selectOption('remove');
  await count(page,1);
  assert.equal(JSON.parse((await download(page,'Download JSON')).toString()).expected,null);
  assert.deepEqual([...errors,...fresh.errors],[]);
  console.log('Chart feedback browser test passed: drawing, screenshot, copy, import with embedded candles, zoom and removal.');
}finally{await browser?.close();await new Promise((resolve)=>server.close(resolve));}
