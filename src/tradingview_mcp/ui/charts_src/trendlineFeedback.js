import { RANGES, RESOLUTIONS } from './timeframes.js';

export const CASE_FORMAT = 'tradingview-mcp.trendline-feedback';
export const MAX_CASE_BYTES = 8 * 1024 * 1024;
export const SNAPS = { high: 'Wick high', low: 'Wick low', body_high: 'Body top', body_low: 'Body bottom', free: 'Free price' };
export const ROLES = ['higher_high', 'higher_low', 'lower_high', 'lower_low', 'resistance', 'support', 'other'];
const actions = ['add_missing', 'replace', 'remove'];
const validTime = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 253402300799;
const number = (value) => typeof value === 'number' && Number.isFinite(value);
const short = (value, max=180) => typeof value === 'string' && value.length <= max ? value : null;
const plain = (value) => value && typeof value === 'object' && !Array.isArray(value);
const dateOnly = (value) => /^\d{4}-\d\d-\d\d$/.test(value || '') && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;
const epoch = (value, date) => {
  if (value !== null && value !== undefined && value !== '' && validTime(Number(value))) return Number(value);
  const parsed = Date.parse(date || value || '');
  return Number.isFinite(parsed) ? parsed / 1000 : null;
};

export function pickFeedbackAnchor(logical, clickedPrice, candles, snap) {
  if (!number(logical) || !number(clickedPrice) || !Object.hasOwn(SNAPS, snap)) return null;
  const candle = candles[Math.round(logical)];
  if (!candle || !validTime(candle.time)) return null;
  const price = {high:candle.high, low:candle.low, body_high:Math.max(candle.open,candle.close),
    body_low:Math.min(candle.open,candle.close), free:clickedPrice}[snap];
  return number(price) ? {time:candle.time, price, snap} : null;
}

export function observedLine(line) {
  const first = line.points?.[0], last = line.points?.at(-1);
  const point = (time, date, price) => ({time:epoch(time,date), price:Number(price), snap:'free'});
  const anchors = [
    point(line.start_time ?? first?.time,line.start_date ?? first?.date,line.start_price ?? first?.value),
    point(line.anchor2_time ?? last?.time,line.anchor2_date ?? last?.date,line.anchor2_price ?? last?.value),
  ];
  if (!anchors.every(validAnchor) || anchors[0].time === anchors[1].time) return null;
  const end = point(line.end_time ?? last?.time,line.end_date ?? last?.date,line.end_price ?? last?.value);
  return {anchors, end:validAnchor(end)?end:null, label:short(line.label)||short(line.type)||'Generated line',
    role:ROLES.includes(line.type)?line.type:'other',
    activationTime:epoch(line.activation_time,line.activation_date ?? line.confirmation_date)};
}

const validAnchor = (value) => plain(value) && validTime(value.time) && number(value.price) && Object.hasOwn(SNAPS,value.snap);
function anchorsOf(value) {
  if (!Array.isArray(value) || value.length !== 2 || !value.every(validAnchor) || value[0].time === value[1].time) {
    throw new Error('Each line needs two valid anchors on different candles.');
  }
  return value.map(({time,price,snap})=>({time,price,snap}));
}

export function portableCandles(candles) {
  return candles.map(({time,open,high,low,close,volume})=>({time,open,high,low,close,volume:volume??0}));
}

export function parseFeedback(value) {
  if (typeof value === 'string' && value.length > MAX_CASE_BYTES) throw new Error('Feedback file exceeds 8 MB.');
  const raw = typeof value==='string'?JSON.parse(value):value;
  if (raw?.format!==CASE_FORMAT || raw?.version!==1) throw new Error('Unsupported trendline feedback format or version.');
  const {chart,replay,action,role,actual,expected} = raw;
  if (!plain(chart) || !plain(replay) || !actions.includes(action) || !ROLES.includes(role)
      || !/^[A-Z0-9^.=/_:-]{1,32}$/.test(chart.symbol||'') || !['yahoo','hyperliquid'].includes(chart.source)
      || !RESOLUTIONS.some((v)=>v.id===chart.timeframe) || !RANGES.some((v)=>v.id===chart.range)
      || !['regular market','extended hours','24/7'].includes(chart.session)) throw new Error('Invalid chart or feedback context.');
  const actualLine = action === 'add_missing' ? null : {anchors:anchorsOf(actual?.anchors),
    end:validAnchor(actual?.end)?{time:actual.end.time,price:actual.end.price,snap:actual.end.snap}:null,
    label:short(actual?.label),role:ROLES.includes(actual?.role)?actual.role:null,activationTime:validTime(actual?.activationTime)?actual.activationTime:null};
  const expectedLine = action === 'remove' ? null : {anchors:anchorsOf(expected?.anchors),extendRight:expected?.extendRight===true};
  const dateWindow = plain(chart.dateWindow)&&dateOnly(chart.dateWindow.start_date)&&dateOnly(chart.dateWindow.end_date)
    && chart.dateWindow.start_date <= chart.dateWindow.end_date
    ? {start_date:chart.dateWindow.start_date,end_date:chart.dateWindow.end_date} : null;
  let candles;
  if (Object.hasOwn(raw,'candles')) {
    if (!Array.isArray(raw.candles)||raw.candles.length===0||raw.candles.length>50000
      ||raw.candles.some((c,i)=>!plain(c)||!validTime(c.time)||(i>0&&c.time<=raw.candles[i-1].time)
        ||![c.open,c.high,c.low,c.close,c.volume].every(number)||c.high<Math.max(c.open,c.close)||c.low>Math.min(c.open,c.close)||c.volume<0)) {
      throw new Error('Candle data is invalid or too large.');
    }
    candles=portableCandles(raw.candles);
  }
  if (![null,undefined].includes(raw.asOf) && !validTime(raw.asOf)) throw new Error('Invalid as-of candle.');
  const params=Object.fromEntries(Object.entries(plain(replay.parameters)?replay.parameters:{}).slice(0,100)
    .filter(([key,val])=>/^[a-z][a-z0-9_]{0,80}$/.test(key) && (typeof val==='boolean'||number(val)||short(val)!==null)));
  const bounds=(v)=>plain(v)&&validTime(v.from)&&validTime(v.to)&&v.from<=v.to?{from:v.from,to:v.to}:null;
  return {format:CASE_FORMAT,version:1,action,role,actual:actualLine,expected:expectedLine,note:short(raw.note,4000)||'',asOf:raw.asOf??null,
    chart:{symbol:chart.symbol,source:chart.source,timeframe:chart.timeframe,range:chart.range,session:chart.session,
      exchange:short(chart.exchange),timezone:short(chart.timezone),priceBasis:short(chart.priceBasis),dateWindow,
      visibleWindow:bounds(chart.visibleWindow)},
    replay:{strategy:'sloped_lines',parameters:params,engineRevision:short(replay.engineRevision),
      dataRevision:short(replay.dataRevision),snapshotId:short(replay.snapshotId),fingerprint:short(replay.fingerprint),
      loadedWindow:bounds(replay.loadedWindow)},
    ...(candles?{candles}:{})};
}

export function feedbackDrawings(item, candles, selection) {
  const times=new Map(candles.map((c,i)=>[c.time,i]));
  const rendering=(line,variant)=>{
    if (!line || !line.anchors.every((p)=>times.has(p.time))) return null;
    const points=line.anchors;
    const [a,b]=[...points].sort((p,q)=>p.time-q.time);
    const last=candles.at(-1);
    const end=line.extendRight && last && last.time>b.time ? {time:last.time,
      price:a.price+(b.price-a.price)*(times.get(last.time)-times.get(a.time))/(times.get(b.time)-times.get(a.time))}
      : line.end&&times.has(line.end.time)?line.end:b;
    return {id:variant,type:'trendline',variant,points,renderPoints:[a,end]};
  };
  return [rendering(item?.actual??selection,'feedback-actual'),rendering(item?.expected,'feedback-expected')].filter(Boolean);
}

export function distanceToSegment(point, a, b) {
  const dx=b.x-a.x, dy=b.y-a.y, squared=dx*dx+dy*dy;
  const t=squared?Math.max(0,Math.min(1,((point.x-a.x)*dx+(point.y-a.y)*dy)/squared)):0;
  return Math.hypot(point.x-a.x-t*dx,point.y-a.y-t*dy);
}

export async function candleFingerprint(candles) {
  if (!globalThis.crypto?.subtle || !candles.length) return null;
  const bytes = new TextEncoder().encode(JSON.stringify(portableCandles(candles)));
  const digest = await globalThis.crypto.subtle.digest('SHA-256',bytes);
  return 'sha256:'+Array.from(new Uint8Array(digest),(b)=>b.toString(16).padStart(2,'0')).join('');
}

export const feedbackText = (item) => 'Review this Sloped Lines chart correction. Treat the actual and expected lines as separate evidence; do not change trading settings based on one annotation.\n\n'+JSON.stringify(item,null,2);
