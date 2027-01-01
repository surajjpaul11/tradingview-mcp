const $ = id => document.getElementById(id);
const pct = n => n == null ? '—' : (100*n).toFixed(2)+'%';
const num = n => n == null ? '—' : n.toFixed(3);
const dump = obj => JSON.stringify(obj, null, 2);
const entries = Object.entries;
let saved;

function table(id, headings, rows) {
  const t = document.createElement('table');
  [headings, ...rows].forEach((values, i) => {
    const row = t.insertRow();
    values.forEach(value => {
      const cell = document.createElement(i ? 'td' : 'th');
      cell.textContent = value;
      row.append(cell);
    });
  });
  $(id).replaceChildren(t);
}

function plot(data) {
  const ctx = $('plot').getContext('2d');
  ctx.clearRect(0,0,1100,240);
  const lines = {ridge:'#70e7cb',equal_hold:'#ffcd80',SPY:'#91caff'};
  if (data.lightgbm) lines.lightgbm = '#ed9ae9';
  const values = Object.keys(lines).flatMap(k => data[k]);
  const low = Math.min(...values), high = Math.max(...values);
  $('legend').replaceChildren();
  ctx.font = '16px system-ui';
  for (let i=0;i<5;i++) {
    const y = 20+i*50;
    ctx.fillStyle = '#b6c5d9';
    ctx.fillText((high-(high-low)*i/4).toFixed(2),0,y+4);
    ctx.fillStyle = '#304059';
    ctx.fillRect(65,y,1035,1);
  }
  for (const [k,color] of entries(lines)) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    data[k].forEach((v,i) => ctx.lineTo(65+1034*i/(data[k].length-1),20+200*(high-v)/(high-low||1)));
    ctx.stroke();
    const item = document.createElement('span');
    item.style.color = color;
    item.textContent = '━ '+k;
    $('legend').append(item);
  }
}

function show(record) {
  const {result:r,...meta} = record;
  if (!r || record.kind !== 'portfolio') throw Error(record.error || 'Choose a completed portfolio study.');
  saved = record;
  $('meta').textContent = dump({...meta,runtime:r.runtime,policy:r.policy});
  $('period').textContent = `Run #${r.id} · ${r.symbols.join(', ')} · Evaluation ${r.dates[0]} through ${r.dates.at(-1)} · History from ${r.first}`;
  $('warnings').textContent = r.warnings.join(' · ');
  plot(r.curves);
  const metrics = ['total','annual','volatility','beta','alpha','sharpe','sortino','calmar','max_drawdown','var95','es95','tracking_error','underwater_days'];
  table('risk',['Portfolio',...metrics.map(m=>m.replaceAll('_',' '))],entries(r.portfolios).map(([k,v]) =>
    [k,...metrics.map(m=>m==='underwater_days'? v.risk[m] : ['beta','sharpe','sortino','calmar'].includes(m)?num(v.risk[m]):pct(v.risk[m]))]));
  table('weights',['Portfolio',...r.symbols,'Cash','Costs','Turnover'],entries(r.portfolios).filter(([,v])=>v.ledger).map(([k,v]) =>
    [k,...r.symbols.map(s=>pct(v.current_weights[s])),num(v.ledger.cash),num(v.ledger.costs),num(v.ledger.turnover)]));
  table('ranking',['Model','Symbol','Latest score'],entries(r.folds.at(-1).models).flatMap(([k,m]) =>
    m.latest.map((v,i)=>[k,r.symbols[i],v]).sort((a,b)=>b[2]-a[2]).map(([a,b,v])=>[a,b,pct(v)])));
  table('folds',['Block','Model','Test begins','Test ends','Periods','Validation IC','Test IC','Top excess','Score spread','Leader change'],
    r.folds.flatMap((f,i)=>entries(f.models).map(([k,m])=>[f.final?'Final':i+1,k,f.test_start,f.test_end,f.test_samples,
      num(m.validation.rank_ic),num(m.test.rank_ic),pct(m.test.top_excess),pct(m.test.spread),pct(m.leader_change)])));
  $('drift').textContent = dump({features:r.features,blocks:r.folds});
  $('choices').textContent = dump(r.regime_selection);
  table('stress',['Portfolio','5th percentile return','95th percentile drawdown','Loss frequency'],
    entries(r.stress.paths).map(([k,v])=>[k,pct(v.p05),pct(v.dd95),pct(v.loss_frequency)]));
  const sc = r.stress.ridge_scenarios;
  $('shocks').textContent = `Ridge · Final largest holding down 15% would change equity by ${pct(r.stress.largest_position_gap)}. Full evaluation returns with tripled costs ${pct(sc.triple_cost)}, skipping every fifth rebalance ${pct(sc.miss_every_fifth)}.`;
  const strategies = Object.keys(r.stress.historical['2020']||r.stress.historical['2022']||{});
  table('crisis',['Historical year','Coverage',...strategies],entries(r.stress.historical).map(([y,v]) =>
    [y,v?'Fixed strategies':'Unavailable',...strategies.map(k=>pct(v?.[k]))]));
  table('pairs',['Group','Pair','Prior','Recent'],entries(r.correlations).flatMap(([k,rows])=>
    rows.map(p=>[k,p.left+' / '+p.right,num(p.prior),num(p.recent)])));
  table('facts',['Symbol','Positive margin periods','Mean','Other reported periods','Mean'], entries(r.fundamentals).map(([s,f])=>
    [s,f.positive_margin.count,pct(f.positive_margin.forward),f.other.count,pct(f.other.forward)]));
  $('prompt').value = `Use research_report for run ${r.id}, sections portfolios, folds, stress and features. Compare the shadow strategies to SPY and equal_hold, explain rankings and flag drift, sampling limits and downside. Do not submit orders.`;
  $('report').hidden = $('replay').hidden = false;
}

async function request(path, body) {
  const response = await fetch('/api/lab/'+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
  const data = await response.json();
  if (!response.ok) throw Error(typeof data.detail === 'string'?data.detail:'Check your study inputs.');
  return data;
}

async function journal() {
  const runs = await request('runs');
  $('journal').replaceChildren(...runs.filter(r=>r.kind==='portfolio').map(r=>
    new Option(`#${r.id} · ${r.created} UTC · ${r.state}`,r.id)));
}

async function study(action) {
  $('report').hidden = $('replay').hidden = true;
  $('status').textContent = 'Loading experiment…';
  const buttons = ['run','load','replay'].map($);
  buttons.forEach(b=>b.disabled=true);
  try {
    const id = await action();
    await journal();
    $('journal').value = id;
    show(await request('runs/'+id));
    $('status').textContent = '';
  } catch (e) {
    $('status').textContent = e.message;
    await journal().catch(()=>{});
  } finally {
    buttons.forEach(b=>b.disabled=false);
  }
}
$('form').onsubmit = e => {
  e.preventDefault();
  study(async()=> (await request('run',{symbols:$('symbols').value.split(','),period:$('years').value,
    sectors:JSON.parse($('sectors').value||'{}'), filings:JSON.parse($('filings').value||'{}'),
    trees:$('trees').checked,hypothesis:$('hypothesis').value})).id);
};
$('load').onclick = ()=>study(()=>{if (!$('journal').value) throw Error('No saved experiments.'); return $('journal').value;});
$('replay').onclick = ()=>study(async()=> (await request('run',{...saved.params,snapshot:saved.snapshot})).id);
journal().catch(e=>$('status').textContent=e.message);
