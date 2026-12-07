import { useCallback, useMemo, useRef, useState } from 'react';
import IndicatorToggles from './IndicatorToggles.jsx';
import DrawingToolbar from './DrawingToolbar.jsx';
import LightweightChart from './LightweightChart.jsx';
import SegmentedControl from './SegmentedControl.jsx';
import StatusBadge from './StatusBadge.jsx';
import SymbolSelector from './SymbolSelector.jsx';
import TrendlineFeedback from './TrendlineFeedback.jsx';
import { findSymbol } from '../symbols.js';
import { rangeOptions,resolutionOptions,resolveResolution } from '../timeframes.js';
import { useStrategyData } from '../hooks/useStrategyData.js';
import { historyRequestKey } from '../feeds/history.js';
import { drawingHint } from '../drawings.js';
import { CASE_FORMAT,candleFingerprint,observedLine,parseFeedback,portableCandles } from '../trendlineFeedback.js';

const newDraft=()=>({action:'add_missing',selected:'',role:'higher_high',snap:'high',extendRight:false,note:'',asOf:null});
const EMPTY_CANDLES=[];
export default function ChartWidget({pane:sourcePane,active,symbolGroups,onActivate,onPaneChange,onOpenStrategy}){
  const [status,setStatus]=useState({state:'loading'});
  const [drawingTool,setDrawingTool]=useState('cursor'); const [drawingProgress,setDrawingProgress]=useState(0);
  const [feedbackOpen,setFeedbackOpen]=useState(false);
  const [draft,setDraft]=useState(newDraft);
  const [captured,setCaptured]=useState(null);
  const [reopened,setReopened]=useState(null);
  const pane=useMemo(()=>{
    if(!reopened)return sourcePane;
    const {chart,replay}=reopened;
    const session=chart.session==='24/7'?'regular market':chart.session;
    return {...sourcePane,symbolId:chart.symbol,source:chart.source,resolution:chart.timeframe,range:chart.range,tradingWindow:session,drawings:[],
      backtestWindow:chart.dateWindow?{...chart.dateWindow,timeframe:chart.timeframe,trading_window:session,symbol:chart.symbol,source:chart.source,
        ...(replay.snapshotId?{snapshot_id:replay.snapshotId}:{})}:null};
  },[sourcePane,reopened]);
  const symbol=findSymbol(pane.symbolId,symbolGroups);
  const [candles,setCandles]=useState(EMPTY_CANDLES);
  const chartAPI=useRef(null);
  const registerChartAPI=useCallback((api)=>{chartAPI.current=api;},[]);
  const cancelDrawing=useCallback(()=>{setDrawingTool('cursor');setDrawingProgress(0);},[]);
  const strategy=useStrategyData(symbol,pane,status,Boolean(reopened));
  const historyKey=historyRequestKey(symbol,pane.resolution,pane.range,pane.tradingWindow||'regular market',pane.backtestWindow);
  const canDraw=candles.length>=2&&status.historyKey===historyKey&&['live','stale'].includes(status.state);
  const candleTimes=useMemo(()=>candles.map((c)=>c.time),[candles]);
  const candleSet=useMemo(()=>new Set(candleTimes),[candleTimes]);
  const lines=useMemo(()=>pane.strategy.name==='sloped_lines'?(strategy.trendlines||[]).flatMap((line,i)=>{
    const clean=observedLine(line);
    return clean?[{key:String(i)+':'+clean.anchors.map((p)=>p.time+'/'+p.price).join(':'),line:clean,overlay:line}]:[];
  }):[],[strategy.trendlines,pane.strategy.name]);
  const selected=lines.find((entry)=>entry.key===draft.selected)?.line;
  const resetFeedback=()=>{cancelDrawing();setDraft(newDraft());setCaptured(null);setReopened(null);};
  const closeFeedback=()=>{resetFeedback();setFeedbackOpen(false);};
  const capture=(anchors,actual)=>({
    anchors, actual, candles, historyKey,
    visibleWindow:chartAPI.current?.visibleWindow()||null,
    status:status.dataStatus||{},
    metadata:strategy.feedbackMeta,
    parameters:pane.strategy.parameters,
    query:strategy.query,
    hasSlopedOverlay:pane.strategy.enabled&&pane.strategy.name==='sloped_lines',
  });
  const changeDraft=(patch)=>{
    if('action' in patch||'selected' in patch) {
      cancelDrawing();
      const action=patch.action||draft.action;
      const line=lines.find((entry)=>entry.key===(patch.selected??draft.selected))?.line;
      setCaptured(action==='remove'&&line&&canDraw?capture([],line):null);
    }
    setDraft((current)=>({...current,...patch}));
  };
  const symbolChange=(symbolId)=>{resetFeedback();onPaneChange((current)=>{const next=findSymbol(symbolId,symbolGroups);return {symbolId,backtestWindow:next.source==='yahoo'&&current.backtestWindow?{...current.backtestWindow,snapshot_id:undefined}:null,source:next.source,resolution:resolveResolution(next.source,current.resolution,current.range),drawings:[]};});};
  const toggle=(key)=>onPaneChange((current)=>({indicators:{...current.indicators,[key]:!current.indicators[key]}}));
  const addDrawing=(drawing)=>{onPaneChange((current)=>({drawings:[...(current.drawings||[]),drawing]}));cancelDrawing();};
  const acceptFeedback=(anchors)=>{if(canDraw)setCaptured(capture(anchors,draft.action==='replace'?selected:null));cancelDrawing();};
  const undoDrawing=()=>onPaneChange((current)=>({drawings:(current.drawings||[]).slice(0,-1)}));
  const clearDrawings=()=>{onPaneChange({drawings:[]});cancelDrawing();};

  const caseData=reopened||(!captured||captured.historyKey!==historyKey?null:{
    format:CASE_FORMAT,version:1,action:draft.action,role:draft.role,actual:captured.actual??null,
    expected:draft.action==='remove'?null:{anchors:captured.anchors,extendRight:draft.extendRight},note:draft.note,asOf:draft.asOf,
    chart:{symbol:symbol.id,source:symbol.source,timeframe:pane.resolution,range:pane.range,
      session:symbol.source==='hyperliquid'?'24/7':pane.tradingWindow||'regular market',exchange:symbol.source==='hyperliquid'?'Hyperliquid':captured.status.exchange??null,
      timezone:captured.status.exchange_timezone??null,priceBasis:captured.status.price_basis??null,dateWindow:pane.backtestWindow??null,
      visibleWindow:captured.visibleWindow},
    replay:{strategy:'sloped_lines',parameters:captured.hasSlopedOverlay?(captured.metadata?.parameters??Object.fromEntries(Object.entries(captured.parameters||{}).filter(([key])=>new URLSearchParams(captured.query).has(key)))):{},
      engineRevision:captured.metadata?.engine_revision??null,snapshotId:captured.status.snapshot_id??null,
      dataRevision:captured.status.data_revision??null,loadedWindow:{from:captured.candles[0].time,to:captured.candles.at(-1).time}},
  });
  const anchors=caseData?.expected?.anchors??EMPTY_CANDLES;
  const missingAnchors=Boolean(caseData && canDraw && [...anchors,...(caseData.actual?.anchors||[])].some(({time})=>!candleSet.has(time)));
  const importCase=(item)=>{
    const {chart}=item;
    const target=findSymbol(chart.symbol,symbolGroups);
    if (target.id!==chart.symbol||target.source!==chart.source)throw new Error('This symbol and data source aren’t available in the chart workspace.');
    setCaptured(null);cancelDrawing();setReopened(item);
    setDraft({...newDraft(),action:item.action,role:item.role,note:item.note,asOf:item.asOf});

  };
  const prepare=async(embed)=>{
    if(!caseData)throw new Error('Draw an expected line or select an unwanted line first.');
    const rows=reopened?(reopened.candles||null):captured.candles;
    const item={...caseData};delete item.candles;
    const fingerprint=reopened?item.replay.fingerprint:await candleFingerprint(rows);
    return parseFeedback({...item,replay:{...item.replay,fingerprint},...(embed&&rows?{candles:portableCandles(rows)}:{})});
  };
  return <section className={`chart-widget ${active?'active':''} ${feedbackOpen?'chart-widget--feedback':''}`} onPointerDown={onActivate}>
    <header className="chart-widget__header">
      <SymbolSelector value={pane.symbolId} groups={symbolGroups} onChange={symbolChange}/>
      <DrawingToolbar tool={drawingTool==='feedback'?'cursor':drawingTool} progress={drawingProgress} drawingCount={pane.drawings?.length||0} onToolChange={(tool)=>{setDrawingTool(tool);setDrawingProgress(0);}} onUndo={undoDrawing} onClear={clearDrawings}/>
      <SegmentedControl className="chart-widget__resolutions" label="Candle resolution" options={resolutionOptions(symbol.source,pane.range)} value={pane.resolution} onChange={(resolution)=>{resetFeedback();onPaneChange({resolution});}}/>
      <IndicatorToggles value={pane.indicators} onToggle={toggle}/>
      <button type="button" className={`strategy-toggle ${pane.strategy.enabled?'enabled':''}`} onClick={(e)=>{e.stopPropagation();onOpenStrategy();}}>Strategy</button>
      <button type="button" className="strategy-toggle" aria-expanded={feedbackOpen} onClick={()=>feedbackOpen?closeFeedback():setFeedbackOpen(true)}>Line feedback</button>
      <StatusBadge status={strategy.error?{state:'error',message:strategy.error}:status}/>
    </header>
    <div className="chart-widget__body" data-drawing-tool={drawingTool}>
      <LightweightChart symbol={symbol} pane={pane} strategyData={strategy} drawingTool={drawingTool} onDrawingProgress={setDrawingProgress} onDrawingComplete={addDrawing} onDrawingCancel={cancelDrawing} onStatusChange={setStatus}
        feedbackItem={feedbackOpen?caseData:null} feedbackSelection={feedbackOpen&&draft.action!=='add_missing'?selected:null}
        feedbackCandidates={feedbackOpen&&!reopened&&draft.action!=='add_missing'?lines:EMPTY_CANDLES} onFeedbackSelect={(key)=>changeDraft({selected:key})}
        feedbackSnap={draft.snap} onFeedbackComplete={acceptFeedback} onChartCandles={setCandles} registerChartAPI={registerChartAPI} imported={reopened}/>
      {drawingTool!=='cursor'&&<div className="drawing-guide">
        <span role="status">{status.state==='loading'?'Waiting for candles…':status.state==='error'?'Candles unavailable. Retry after the chart loads.':drawingTool==='feedback'?`Click candle ${drawingProgress?'B':'A'} for the expected line.`:drawingHint(drawingTool,drawingProgress)}</span>
        <button type="button" onClick={cancelDrawing}>Cancel (Esc)</button>
      </div>}
    </div>
    {feedbackOpen&&<TrendlineFeedback draft={{...draft,candleTimes:reopened?EMPTY_CANDLES:captured?.candles.map((c)=>c.time)??candleTimes}} onChange={changeDraft} lines={lines} caseData={caseData}
      anchors={anchors} onDraw={()=>{setDrawingTool('feedback');setDrawingProgress(0);}} onImport={importCase} onClose={closeFeedback}
      prepare={prepare} screenshot={()=>chartAPI.current?.screenshot()} canDraw={canDraw&&(draft.action==='add_missing'||Boolean(selected))}
      missingAnchors={missingAnchors} reopened={Boolean(reopened)}/>}
    <footer className="chart-widget__footer">
      {pane.backtestWindow&&<span className="strategy-empty">{pane.backtestWindow.start_date} → {pane.backtestWindow.end_date}</span>}
      <SegmentedControl label="Timeline" options={rangeOptions(symbol.source,pane.resolution)} value={pane.range} onChange={(range)=>{resetFeedback();onPaneChange({range,backtestWindow:null});}}/>
      {pane.strategy.enabled&&strategy.stats&&<div className="pane-stats"><span>P&L <b className={(strategy.stats.total_pnl_pct??0)>=0?'positive':'negative'}>{strategy.stats.total_pnl_pct??0}%</b></span><span>B&H {strategy.stats.buy_and_hold_pct??0}%</span><span>Win {strategy.stats.win_rate_pct??0}%</span><span>{strategy.stats.total_trades??0} trades</span></div>}
      {pane.strategy.enabled&&!reopened&&!strategy.loading&&!strategy.error&&pane.strategy.name==='sloped_lines'&&strategy.trendlines.length===0&&<span className="strategy-empty">No Sloped Lines for these settings</span>}
    </footer>
  </section>;
}
