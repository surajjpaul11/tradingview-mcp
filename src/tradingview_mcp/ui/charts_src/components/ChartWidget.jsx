import { useCallback, useState } from 'react';
import IndicatorToggles from './IndicatorToggles.jsx';
import DrawingToolbar from './DrawingToolbar.jsx';
import LightweightChart from './LightweightChart.jsx';
import SegmentedControl from './SegmentedControl.jsx';
import ComboWarning from './ComboWarning.jsx';
import StatusBadge from './StatusBadge.jsx';
import SymbolSelector from './SymbolSelector.jsx';
import { findSymbol } from '../symbols.js';
import { getAvailability,rangeOptions,resolutionOptions,resolveResolution } from '../timeframes.js';
import { useStrategyData } from '../hooks/useStrategyData.js';
import { drawingHint } from '../drawings.js';

export default function ChartWidget({pane,active,symbolGroups,onActivate,onPaneChange,onOpenStrategy}){
  const [status,setStatus]=useState({state:'loading'}); const symbol=findSymbol(pane.symbolId,symbolGroups);
  const [drawingTool,setDrawingTool]=useState('cursor'); const [drawingProgress,setDrawingProgress]=useState(0);
  const [selectedDrawingId,setSelectedDrawingId]=useState(null);
  const selectedDrawing=active&&drawingTool==='cursor'?(pane.drawings||[]).find((drawing)=>drawing.id===selectedDrawingId):null;
  const cancelDrawing=useCallback(()=>{setDrawingTool('cursor');setDrawingProgress(0);},[]);
  const strategy=useStrategyData(symbol,pane,status);
  // A clicked-but-unavailable pair, or a saved layout whose pair no longer fits the source.
  const [conflict,setConflict]=useState(null);
  const currentAvailable=getAvailability(symbol.source,pane.resolution,pane.range).available;
  const shownConflict=conflict??(currentAvailable?null:{resolution:pane.resolution,range:pane.range});
  const applyCombo=({resolution,range})=>{setConflict(null);onPaneChange(range===pane.range?{resolution}:{resolution,range,backtestWindow:null});};
  const symbolChange=(symbolId)=>{setConflict(null);setSelectedDrawingId(null);setDrawingTool('cursor');setDrawingProgress(0);onPaneChange((current)=>{const next=findSymbol(symbolId,symbolGroups);return {symbolId,backtestWindow:next.source==='yahoo'&&current.backtestWindow?{...current.backtestWindow,snapshot_id:undefined}:null,source:next.source,resolution:resolveResolution(next.source,current.resolution,current.range),drawings:[]};});};
  const toggle=(key)=>onPaneChange((current)=>({indicators:{...current.indicators,[key]:!current.indicators[key]}}));
  const addDrawing=(drawing)=>{setSelectedDrawingId(null);onPaneChange((current)=>({drawings:[...(current.drawings||[]),drawing]}));setDrawingTool('cursor');setDrawingProgress(0);};
  const undoDrawing=()=>onPaneChange((current)=>({drawings:(current.drawings||[]).slice(0,-1)}));
  const clearDrawings=()=>{onPaneChange({drawings:[]});setDrawingTool('cursor');setDrawingProgress(0);};
  const deleteDrawing=()=>{
    if(!selectedDrawing)return;
    onPaneChange((current)=>({drawings:(current.drawings||[]).filter((drawing)=>drawing.id!==selectedDrawing.id)}));
    setSelectedDrawingId(null);
  };
  const drawingKeyDown=(event)=>{
    if(!selectedDrawing||event.target.closest('input,textarea,select,[contenteditable]'))return;
    if(event.key==='Escape'){event.preventDefault();setSelectedDrawingId(null);}
    if(event.key==='Delete'||event.key==='Backspace'){event.preventDefault();deleteDrawing();}
  };
  return <section className={`chart-widget ${active?'active':''}`} tabIndex={0} aria-label={`${symbol.id} chart`} onKeyDown={drawingKeyDown} onPointerDown={(event)=>{onActivate();if(event.target.closest('.lightweight-chart'))event.currentTarget.focus({preventScroll:true});}}>
    <header className="chart-widget__header">
      <SymbolSelector value={pane.symbolId} groups={symbolGroups} onChange={symbolChange}/>
      <DrawingToolbar tool={drawingTool} progress={drawingProgress} drawingCount={pane.drawings?.length||0} selectedDrawing={selectedDrawing} onDelete={deleteDrawing} onToolChange={(tool)=>{setSelectedDrawingId(null);setDrawingTool(tool);setDrawingProgress(0);}} onUndo={undoDrawing} onClear={clearDrawings}/>
      <SegmentedControl className="chart-widget__resolutions" label="Candle resolution" options={resolutionOptions(symbol.source,pane.range)} value={pane.resolution} onChange={(resolution)=>{setConflict(null);onPaneChange({resolution});}} onUnavailable={(resolution)=>setConflict({resolution,range:pane.range})}/>
      <IndicatorToggles value={pane.indicators} onToggle={toggle}/>
      <button type="button" className={`strategy-toggle ${pane.strategy.enabled?'enabled':''}`} onClick={(e)=>{e.stopPropagation();onOpenStrategy();}}>Strategy</button>
      <StatusBadge status={strategy.error?{state:'error',message:strategy.error}:status}/>
    </header>
    <div className="chart-widget__body" data-drawing-tool={drawingTool}>
      {shownConflict&&<ComboWarning source={symbol.source} resolution={shownConflict.resolution} range={shownConflict.range} onSelect={applyCombo} onDismiss={currentAvailable?()=>setConflict(null):null}/>}
      <LightweightChart symbol={symbol} pane={pane} strategyData={strategy} drawingTool={drawingTool} selectedDrawingId={selectedDrawing?.id||null} onDrawingSelect={setSelectedDrawingId} onDrawingProgress={setDrawingProgress} onDrawingComplete={addDrawing} onDrawingCancel={cancelDrawing} onStatusChange={setStatus}/>
      {drawingTool!=='cursor'&&<div className="drawing-guide">
        <span role="status">{status.state==='loading'?'Waiting for candles…':status.state==='error'?'Candles unavailable. Retry after the chart loads.':drawingHint(drawingTool,drawingProgress)}</span>
        <button type="button" onClick={cancelDrawing}>Cancel (Esc)</button>
      </div>}
    </div>
    <footer className="chart-widget__footer">
      {Boolean(pane.drawings?.length)&&drawingTool==='cursor'&&<span className="drawing-selection-hint" role="status">{selectedDrawing?`${selectedDrawing.type==='parallel_channel'?'Channel':'Line'} selected · Delete / Backspace to remove · Esc to deselect`:'Click a line or channel to select it, then Delete to remove.'}</span>}
      {pane.backtestWindow&&<span className="strategy-empty">{pane.backtestWindow.start_date} → {pane.backtestWindow.end_date}</span>}
      <SegmentedControl label="Timeline" options={rangeOptions(symbol.source,pane.resolution)} value={pane.range} onChange={(range)=>{setConflict(null);onPaneChange({range,backtestWindow:null});}} onUnavailable={(range)=>setConflict({resolution:pane.resolution,range})}/>
      {pane.strategy.enabled&&strategy.stats&&<div className="pane-stats"><span>P&L <b className={(strategy.stats.total_pnl_pct??0)>=0?'positive':'negative'}>{strategy.stats.total_pnl_pct??0}%</b></span><span>B&H {strategy.stats.buy_and_hold_pct??0}%</span><span>Win {strategy.stats.win_rate_pct??0}%</span><span>{strategy.stats.total_trades??0} trades</span></div>}
      {pane.strategy.enabled&&!strategy.loading&&!strategy.error&&pane.strategy.name==='sloped_lines'&&strategy.trendlines.length===0&&<span className="strategy-empty">No Sloped Lines for these settings</span>}
    </footer>
  </section>;
}
