// A candle can contain several fills. Never snap events across gaps.
export function reclaimMarkers(events,candles){
  const times=new Set(candles.map(c=>c.time));
  const details=new Map();
  const markers=[];
  for(const event of events){
    const {time,kind}=event;
    if(!times.has(time))continue;
    if(!details.has(time))details.set(time,[]);
    details.get(time).push(event);
    const below=['Flush','Reclaim','BUY','BE next bar'].includes(kind);
    const color=({Flush:'#eab308',Reclaim:'#06b6d4',BUY:'#22c55e','BE next bar':'#f59e0b',
      T1:'#14b8a6',T2:'#14b8a6'})[kind]||'#ef4444';
    markers.push({time,color,text:kind,position:below?'belowBar':'aboveBar',
      shape:kind==='BUY'?'arrowUp':below?'circle':'arrowDown'});
  }
  return {markers,details};
}
