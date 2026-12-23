const MINUTE = 60;
const HOUR = 3600;
export const DAY = 86400;
export const RESOLUTIONS = [
  { id:'1m',label:'1m',seconds:MINUTE }, { id:'5m',label:'5m',seconds:5*MINUTE },
  { id:'15m',label:'15m',seconds:15*MINUTE }, { id:'30m',label:'30m',seconds:30*MINUTE },
  { id:'1h',label:'1h',seconds:HOUR }, { id:'2h',label:'2h',seconds:2*HOUR },
  { id:'4h',label:'4h',seconds:4*HOUR }, { id:'12h',label:'12h',seconds:12*HOUR },
  { id:'1d',label:'1D',seconds:DAY }, { id:'5d',label:'5D',seconds:5*DAY },
];
// `period` is Yahoo's vocabulary (1W = 5 trading sessions). 24/7 Hyperliquid
// markets use `hyperliquidPeriod` so a week really is 7 calendar days.
export const RANGES = [
  { id:'1D',label:'1D',period:'1d',seconds:DAY }, { id:'1W',label:'1W',period:'5d',hyperliquidPeriod:'7d',seconds:7*DAY },
  { id:'1M',label:'1M',period:'1mo',seconds:30*DAY }, { id:'3M',label:'3M',period:'3mo',seconds:90*DAY },
  { id:'1Y',label:'1Y',period:'1y',seconds:365*DAY }, { id:'5Y',label:'5Y',period:'5y',seconds:5*365*DAY },
  { id:'MAX',label:'Max',period:'max',seconds:null },
];
export const findResolution=(id)=>RESOLUTIONS.find((item)=>item.id===id) ?? RESOLUTIONS[0];
export const findRange=(id)=>RANGES.find((item)=>item.id===id) ?? RANGES[0];
export const rangePeriod=(source,rangeId)=>{
  const range=findRange(rangeId);
  return (source==='hyperliquid'&&range.hyperliquidPeriod)||range.period;
};
// Hyperliquid's candleSnapshot only serves the most recent 5,000 candles of each
// interval. The server requests whole UTC days through tomorrow's midnight, so
// keep a margin below the hard limit.
export const HL_MAX_CANDLES=5000;
const HL_SAFE_CANDLES=4990;
const hlBaseSeconds=(resolution)=>resolution.id==='5d'?DAY:resolution.seconds;
// Days of history Hyperliquid retains for a resolution (what "Max" can show).
export const hyperliquidRetentionDays=(resolutionId)=>HL_SAFE_CANDLES*hlBaseSeconds(findResolution(resolutionId))/DAY;
const formatDays=(days)=>days>=365?`${(days/365).toFixed(1).replace(/\.0$/,'')}y`:`${Math.floor(days)}d`;
export function rangeLabel(source,rangeId,resolutionId){
  const range=findRange(rangeId);
  if(source!=='hyperliquid'||range.seconds!==null) return range.label;
  const days=hyperliquidRetentionDays(resolutionId);
  // Daily history is longer than any Hyperliquid listing, so Max is complete.
  return days>=10*365?range.label:`${range.label} (≈${formatDays(days)})`;
}
const MIN_BARS=3;
const YAHOO_LIMIT={ '1m':7, '5m':60, '15m':60, '30m':60, '1h':730, '2h':730, '4h':730, '12h':730 };
const fmt=(n)=>Math.round(n).toLocaleString('en-US');
export function getAvailability(source,resolutionId,rangeId){
  const resolution=findResolution(resolutionId); const range=findRange(rangeId);
  if(source==='yahoo' && ['5m','15m'].includes(resolutionId) && range.seconds===null)
    return {available:false,reason:'Yahoo intraday history is limited to 60 days'};
  if(range.seconds===null) return {available:true,reason:''};
  const bars=range.seconds/resolution.seconds;
  if(bars<MIN_BARS) return {available:false,reason:`${range.label} has fewer than ${MIN_BARS} ${resolution.label} candles`};
  if(source==='hyperliquid'){
    // The server's window starts at a UTC midnight, so it can span one extra day.
    const needed=(range.seconds+DAY)/hlBaseSeconds(resolution);
    if(needed>HL_SAFE_CANDLES) return {available:false,reason:`${resolution.label} candles over ${range.label} need ≈${fmt(needed)} candles; Hyperliquid keeps only the latest ${fmt(HL_MAX_CANDLES)}`};
  }
  const limit=YAHOO_LIMIT[resolutionId];
  if(source==='yahoo' && limit && range.seconds>limit*DAY) return {available:false,reason:`Yahoo limits ${resolution.label} history to ${limit} days`};
  return {available:true,reason:''};
}
export function resolveResolution(source,resolutionId,rangeId){
  if(getAvailability(source,resolutionId,rangeId).available) return resolutionId;
  const current=RESOLUTIONS.findIndex((item)=>item.id===resolutionId);
  return [...RESOLUTIONS].sort((a,b)=>Math.abs(RESOLUTIONS.indexOf(a)-current)-Math.abs(RESOLUTIONS.indexOf(b)-current) || b.seconds-a.seconds)
    .find((item)=>getAvailability(source,item.id,rangeId).available)?.id ?? resolutionId;
}
// Valid alternatives for an unavailable resolution/range pair: keep the
// candle size and change the timeline, or keep the timeline and change the
// candle size. Each choice is a complete, loadable combination.
export function validCombinations(source,resolutionId,rangeId){
  const choice=(resolution,range)=>({resolution,range,label:`${findResolution(resolution).label} · ${rangeLabel(source,range,resolution)}`});
  return {
    reason:getAvailability(source,resolutionId,rangeId).reason,
    keepResolution:RANGES.filter((item)=>getAvailability(source,resolutionId,item.id).available).map((item)=>choice(resolutionId,item.id)),
    keepRange:RESOLUTIONS.filter((item)=>getAvailability(source,item.id,rangeId).available).map((item)=>choice(item.id,rangeId)),
  };
}
const option=(item,a,label=item.label)=>({id:item.id,label,disabled:!a.available,title:a.reason});
export const resolutionOptions=(source,rangeId)=>RESOLUTIONS.map((item)=>option(item,getAvailability(source,item.id,rangeId)));
export const rangeOptions=(source,resolutionId)=>RANGES.map((item)=>option(item,getAvailability(source,resolutionId,item.id),rangeLabel(source,item.id,resolutionId)));
