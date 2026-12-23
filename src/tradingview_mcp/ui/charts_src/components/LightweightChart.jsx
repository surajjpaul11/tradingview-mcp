import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CandlestickSeries, LineSeries, createChart, createSeriesMarkers } from 'lightweight-charts';
import { CANDLESTICK_OPTIONS, CHART_OPTIONS } from '../chartConfig.js';
import { createDrawing, DRAWING_TOOLS, drawingPoint } from '../drawings.js';
import { useCandleFeed } from '../hooks/useCandleFeed.js';
import { useSeriesPrimitive } from '../hooks/useSeriesPrimitive.js';
import { FairValueGapPrimitive } from '../primitives/FairValueGapPrimitive.js';
import { VolumeProfilePrimitive } from '../primitives/VolumeProfilePrimitive.js';
import { DrawingPrimitive } from '../primitives/DrawingPrimitive.js';
import { reclaimMarkers } from '../reclaimMarkers.js';
import { findResolution } from '../timeframes.js';
import { distanceToSegment, feedbackDrawings, observedLine, pickFeedbackAnchor } from '../trendlineFeedback.js';

const unix=(value)=>{const time=Date.parse(value||'');return Number.isFinite(time)?Math.floor(time/1000):null;};
function nearest(time,candles) {
  if(!candles.length)return time;
  let lo=0,hi=candles.length-1;
  while(lo<hi){const mid=(lo+hi)>>1;if(candles[mid].time<time)lo=mid+1;else hi=mid;}
  const right=candles[lo].time, left=candles[Math.max(0,lo-1)].time;
  return Math.abs(time-left)<=Math.abs(time-right)?left:right;
}
function markerData(trades,candles){
  const details=new Map(); const markers=[];
  trades.forEach((trade)=>{
    const entry=unix(trade.created_at); if(entry&&candles.length){const time=nearest(entry,candles);markers.push({time,position:'belowBar',color:'#22c55e',shape:'arrowUp',text:''});details.set(time,{kind:'BUY',price:trade.entry_price,reason:trade.entry_reason,quantity:trade.quantity,balance:trade.balance_before});}
    const exit=unix(trade.closed_at); if(exit&&candles.length){const time=nearest(exit,candles);markers.push({time,position:'aboveBar',color:'#ef4444',shape:'arrowDown',text:''});details.set(time,{kind:'SELL',price:trade.exit_price,reason:trade.exit_reason,pnl:trade.pnl_pct,quantity:trade.quantity,balance:trade.balance_after,pnlUsd:trade.pnl_usd});}
  });
  return {markers:markers.sort((a,b)=>a.time-b.time),details};
}
function linePoints(line,candles){
  if(Array.isArray(line.points)&&line.points.length>1)return line.points.map((point)=>{
    const parsed=Number(point.time)||unix(point.time)||unix(point.date);
    return {time:parsed&&candles.length?nearest(parsed,candles):parsed,value:Number(point.value??point.price)};
  }).filter((p)=>p.time&&Number.isFinite(p.value)).sort((a,b)=>a.time-b.time).filter((point,index,items)=>index===0||point.time!==items[index-1].time);
  const start=Number(line.start_time)||unix(line.start_date); const end=Number(line.end_time)||unix(line.end_date);
  return start&&end?[{time:nearest(start,candles),value:Number(line.start_price)},{time:nearest(end,candles),value:Number(line.end_price)}]:[];
}
function exactLine(raw,actual){
  const line=observedLine(raw);
  return line?.role===actual.role&&line.anchors.every((p,i)=>p.time===actual.anchors[i].time&&p.price===actual.anchors[i].price)
    &&line.end?.time===actual.end?.time&&line.activationTime===actual.activationTime;
}
export default function LightweightChart({symbol,pane,strategyData,drawingTool,selectedDrawingId,onDrawingSelect,onDrawingProgress,onDrawingComplete,onDrawingCancel,onStatusChange,feedbackItem,feedbackSelection,feedbackSnap,onFeedbackComplete,onChartCandles,registerChartAPI,imported,feedbackCandidates,onFeedbackSelect}){
  const containerRef=useRef(null); const chartRef=useRef(null); const seriesRef=useRef(null); const markerRef=useRef(null); const overlayRef=useRef([]); const drawingPrimitiveRef=useRef(null);
  const drawingToolRef=useRef(drawingTool); const drawingStateRef=useRef({tool:drawingTool,points:[]}); const drawingCompleteRef=useRef(onDrawingComplete); const drawingProgressRef=useRef(onDrawingProgress);
  const feedbackRef=useRef(null);
  useLayoutEffect(()=>{feedbackRef.current={snap:feedbackSnap,complete:onFeedbackComplete,candidates:feedbackCandidates,select:onFeedbackSelect};},[feedbackSnap,onFeedbackComplete,feedbackCandidates,onFeedbackSelect]);
  const drawingSelectRef=useRef(onDrawingSelect);
  useLayoutEffect(()=>{drawingSelectRef.current=onDrawingSelect;},[onDrawingSelect]);
  const intervalRef=useRef(findResolution(pane.resolution).seconds);
  const candlesRef=useRef([]); const [candles,setCandles]=useState([]); const [selected,setSelected]=useState(null);
  useLayoutEffect(()=>{drawingToolRef.current=drawingTool;drawingCompleteRef.current=onDrawingComplete;drawingProgressRef.current=onDrawingProgress;if(drawingStateRef.current.tool!==drawingTool)drawingStateRef.current={tool:drawingTool,points:[]};},[drawingTool,onDrawingComplete,onDrawingProgress]);
  useLayoutEffect(()=>{
    drawingStateRef.current={tool:drawingTool,points:[]};
    intervalRef.current=findResolution(pane.resolution).seconds;
    drawingPrimitiveRef.current?.update({draft:null,interval:intervalRef.current});
    if(containerRef.current)containerRef.current.dataset.drawingPreviewPoints='0';onDrawingProgress?.(0);
  },[drawingTool,symbol.id,pane.resolution,pane.range,onDrawingProgress]);
  useEffect(()=>{
    if(drawingTool==='cursor')return;
    chartRef.current?.applyOptions({handleScroll:false,handleScale:false});
    const cancel=(event)=>{if(event.key==='Escape'){event.preventDefault();onDrawingCancel?.();}};
    window.addEventListener('keydown',cancel);
    return()=>{window.removeEventListener('keydown',cancel);chartRef.current?.applyOptions({handleScroll:true,handleScale:true});};
  },[drawingTool,onDrawingCancel]);
  const onCandles=useCallback((value)=>{candlesRef.current=[...value];setCandles([...value]);onChartCandles?.(value);},[onChartCandles]);
  useEffect(()=>{
    const chart=createChart(containerRef.current,CHART_OPTIONS); const series=chart.addSeries(CandlestickSeries,CANDLESTICK_OPTIONS);
    chartRef.current=chart;seriesRef.current=series;markerRef.current=createSeriesMarkers(series,[]);
    registerChartAPI?.({
      visibleWindow:()=>chart.timeScale().getVisibleRange(),
      screenshot:()=>new Promise((resolve,reject)=>{
        try{chart.takeScreenshot(true,false).toBlob(resolve,'image/png');}catch(error){reject(error);}
      }),
    });
    const primitive=new DrawingPrimitive();series.attachPrimitive(primitive);drawingPrimitiveRef.current=primitive;
    const pointAt=(param)=>{
      if(!param.point||param.point.x<0||param.point.y<0||param.point.x>chart.timeScale().width()||param.point.y>chart.panes()[0].getHeight())return null;
      const logical=chart.timeScale().coordinateToLogical(param.point.x), price=series.coordinateToPrice(param.point.y);
      return drawingToolRef.current==='feedback'
        ?pickFeedbackAnchor(logical,price,candlesRef.current,feedbackRef.current.snap)
        :drawingPoint(logical,price,candlesRef.current,intervalRef.current);
    };
    const preview=(point)=>{
      const {tool,points}=drawingStateRef.current;
      let draft=null;
      if(tool!=='cursor'&&points.length){
        const next=point?[...points,point]:points;
        draft={type:tool==='parallel_channel'&&next.length===3?'parallel_channel':'trendline',points:next,variant:tool==='feedback'?'feedback-expected':null};
      }
      primitive.update({draft});containerRef.current.dataset.drawingPreviewPoints=String(draft?.points.length||0);
    };
    const move=(param)=>{if(drawingToolRef.current!=='cursor')preview(pointAt(param));};
    const click=(param)=>{
      if(!param.point)return;
      const tool=drawingToolRef.current;
      if(tool!=='cursor'){
        const point=pointAt(param);if(!point)return;
        const state=drawingStateRef.current.tool===tool?drawingStateRef.current:{tool,points:[]};
        // Keep the first anchor if the next click cannot define a baseline.
        if(state.points.length===1&&point.time===state.points[0].time&&(tool==='parallel_channel'||tool==='feedback'||point.price===state.points[0].price))return;
        const points=[...state.points,point]; const required=tool==='feedback'?2:DRAWING_TOOLS[tool]?.points||0;
        drawingStateRef.current={tool,points};drawingProgressRef.current?.(points.length);
        if(required&&points.length===required){
          const id=globalThis.crypto?.randomUUID?.()||`${tool}-${Date.now()}`;const drawing=createDrawing(tool,points,id);
          drawingStateRef.current={tool,points:[]};primitive.update({draft:null});if(containerRef.current)containerRef.current.dataset.drawingPreviewPoints='0';drawingProgressRef.current?.(0);if(tool==='feedback')feedbackRef.current.complete?.(points);else if(drawing)drawingCompleteRef.current?.(drawing);
        }else preview(null);
        return;
      }
      const {candidates,select}=feedbackRef.current||{};
      if(candidates?.length && select){
        let selectedKey=null, distance=9;
        for(const {key,overlay} of candidates){
          const coords=linePoints(overlay,candlesRef.current).map(({time,value})=>({
            x:chart.timeScale().timeToCoordinate(time),y:series.priceToCoordinate(value),
          }));
          for(let i=1;i<coords.length;i++){
            const a=coords[i-1], b=coords[i];
            if([a.x,a.y,b.x,b.y].some((v)=>v===null))continue;
            const d=distanceToSegment(param.point,a,b);
            if(d<distance){distance=d;selectedKey=key;}
          }
        }
        if(selectedKey!==null){select(selectedKey);return;}
      }
      const selectDrawing=drawingSelectRef.current;
      if(selectDrawing){
        if(param.point.x<0||param.point.x>chart.timeScale().width()||param.point.y<0||param.point.y>chart.panes()[0].getHeight())return;
        const drawingId=primitive.drawingAt(param.point);
        selectDrawing(drawingId);
        if(drawingId){setSelected(null);return;}
      }
      if(!param.time)return;
      setSelected((current)=>current?.time===param.time?null:{time:param.time});
    }; chart.subscribeClick(click);chart.subscribeCrosshairMove(move);
    return()=>{chart.unsubscribeClick(click);chart.unsubscribeCrosshairMove(move);series.detachPrimitive(primitive);drawingPrimitiveRef.current=null;registerChartAPI?.(null);chart.remove();chartRef.current=null;seriesRef.current=null;markerRef.current=null;};
  },[registerChartAPI]);
  useCandleFeed({chartRef,seriesRef},{symbol,resolutionId:pane.resolution,rangeId:pane.range,tradingWindow:pane.tradingWindow||'regular market',backtestWindow:pane.backtestWindow,imported},onStatusChange,onCandles);
  useSeriesPrimitive(seriesRef,pane.indicators.fvg,FairValueGapPrimitive);
  useSeriesPrimitive(seriesRef,pane.indicators.volumeProfile,VolumeProfilePrimitive);
  const markerBundle=useMemo(()=>strategyData.events?reclaimMarkers(strategyData.events,candles):markerData(strategyData.trades||[],candles),[strategyData.events,strategyData.trades,candles]);
  useEffect(()=>{markerRef.current?.setMarkers(markerBundle.markers);},[markerBundle.markers]);
  useEffect(()=>{
    const chart=chartRef.current;if(!chart)return;overlayRef.current.forEach((series)=>{try{chart.removeSeries(series);}catch{}});overlayRef.current=[];
    const overlays=[...(strategyData.trendlines||[]),...(strategyData.channels||[])];
    const actual=feedbackItem?.actual??feedbackSelection;
    overlays.forEach((overlay)=>{
      if(actual && exactLine(overlay,actual))return;
      const points=strategyData.events?overlay.points.filter((point,i,all)=>!i||point.time>all[i-1].time):linePoints(overlay,candles); if(points.length<2)return;
      const showLabel=Boolean(pane.strategy.parameters.trendline_labels&&overlay.status==='active');
      const color=overlay.status==='superseded'?(overlay.type==='support'?'rgba(59,130,246,.3)':'rgba(16,185,129,.3)'):(overlay.color||(overlay.type==='support'?'#3b82f6':'#10b981'));
      const activation=overlay.adaptive?Number(overlay.activation_time):null;
      const segments=activation?[{points:points.filter((p)=>p.time<=activation),forming:true},{points:points.filter((p)=>p.time>=activation),forming:false}]:[{points,forming:overlay.status==='forming'}];
      segments.forEach((segment)=>{
        if(segment.points.length<2)return;
        const series=chart.addSeries(LineSeries,{color,lineWidth:overlay.status==='superseded'||segment.forming?1:overlay.adaptive?3:2,lineStyle:segment.forming?2:0,priceLineVisible:false,lastValueVisible:showLabel&&!segment.forming,title:showLabel&&!segment.forming?(overlay.label||overlay.type||''):''});
        series.setData(segment.points);overlayRef.current.push(series);
      });
    });
  },[strategyData.events,strategyData.trendlines,strategyData.channels,candles,pane.strategy.parameters.trendline_labels,feedbackItem?.actual,feedbackSelection]);
  const feedbackOverlay=useMemo(()=>feedbackDrawings(feedbackItem,candles,feedbackSelection),[feedbackItem,candles,feedbackSelection]);
  useEffect(()=>{
    drawingPrimitiveRef.current?.update({drawings:[...(imported?[]:pane.drawings||[]),...feedbackOverlay],candles,interval:intervalRef.current,selectedId:selectedDrawingId});
  },[pane.drawings,candles,pane.resolution,feedbackOverlay,imported,selectedDrawingId]);
  const detail=selected?markerBundle.details.get(selected.time):null;
  return <><div ref={containerRef} className="lightweight-chart" data-source={symbol.source} data-symbol={symbol.id} data-candle-count={candles.length} data-marker-count={markerBundle.markers.length} data-overlay-count={(strategyData.trendlines?.length||0)+(strategyData.channels?.length||0)} data-drawing-count={pane.drawings?.length||0} data-selected-drawing-id={selectedDrawingId||''} data-drawing-preview-points="0" data-feedback-overlay-count={feedbackOverlay.length}/>
    {strategyData.events&&<div className="reclaim-review">
      <details><summary>{strategyData.stats.tested_sessions} sessions · {strategyData.trades.length} entries · {strategyData.stats.open_trades} open · Review</summary>
        <div>Drawdown {strategyData.stats.max_drawdown_pct}% · Mean {strategyData.stats.expectancy_r??'—'} R</div>
        <div>Warm-up sessions excluded: {strategyData.stats.skipped_sessions}</div>
        {Object.entries(strategyData.stats.rejections).map(([name,count])=><div key={name}>{name.replaceAll('_',' ')} · {count}</div>)}
        {strategyData.trades.map(trade=><button key={trade.id} type="button" onClick={()=>{
          chartRef.current?.timeScale().setVisibleRange({from:trade.begin-3600,to:trade.end+3600});
          setSelected({time:trade.begin});
        }}>#{trade.id} · {trade.created_at.slice(0,10)} · {trade.quantity} shares · {trade.exit_reason||'Open'} {trade.r!=null?' · '+trade.r+'R · $'+trade.pnl_usd:''}</button>)}
      </details>
    </div>}
    {Array.isArray(detail)?<button type="button" className="signal-detail" onClick={()=>setSelected(null)}>
      {detail.map((e,i)=><div key={i}>{e.kind} · ${Number(e.price).toFixed(2)} {e.quantity>0&&' · '+e.quantity+' shares'} {e.remaining!=null&&' · '+e.remaining+' left'} {e.rvol&&' · RVOL '+e.rvol+' · Stop $'+e.stop}</div>)}
    </button>:detail&&<button type="button" className="signal-detail" onClick={()=>setSelected(null)}><b>{detail.kind}</b> {detail.price?`$${Number(detail.price).toFixed(2)}`:''} {detail.reason||''} {detail.quantity!=null?`· ${Number(detail.quantity).toFixed(6)} shares`:''} {detail.balance!=null?`· balance $${Number(detail.balance).toFixed(2)}`:''} {detail.pnlUsd!=null?`· P&L $${Number(detail.pnlUsd).toFixed(2)}`:''} {detail.pnl!==undefined?`· ${Number(detail.pnl).toFixed(1)}%`:''}</button>}</>;
}
