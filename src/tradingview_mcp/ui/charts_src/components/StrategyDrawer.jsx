import { useState } from 'react';
import { DEFAULT_STRATEGY } from '../layouts.js';
import { RANGES } from '../timeframes.js';
const STRATEGIES=['sloped_lines','enhanced_channel','ema9_pullback_reclaim'];
const RECLAIM_PRESETS={
  baseline:{volume:1.3,summary:'15% momentum · 5 days · 0.5 ATR · 3R · 11:30 ET · VWAP and volume contraction'},
  balanced:{volume:1.1,summary:'8% momentum · 8 days · 0.75 ATR · 2.5R · 13:00 ET · VWAP required'},
  balanced_trend_rider:{volume:1.1,summary:'Balanced entry · Hold 100% with the initial stop. Exit next open after a daily close below EMA21 (orange).'},
  relaxed:{volume:1,summary:'5% momentum · 10 days · 1 ATR · 2R · 15:00 ET · VWAP optional'},
};
const STRATEGY_PRESETS={
  ema9_pullback_reclaim:{resolution:'5m',range:'1W',parameters:{
    variant:'baseline',initial_capital:100000,risk_pct:0.25,min_rvol:1.3,stop_buffer:0.05,commission_pct:0,slippage_pct:0,
  }},
  sloped_lines:{resolution:'1h',range:'1M',parameters:{line_angle:0,pivot_lookback:5,anchor_source:'confirmed_pivots'}},
  enhanced_channel:{resolution:'1d',range:'1Y',parameters:{}},
};
const SLOPED_FIELDS=[
  ['pivot_lookback','Pivot','select',[2,3,4,5,6,7,8,10]],
  ['anchor_source','Anchors','select',['confirmed_pivots','any_valid_candle']],
  ['validation_boundary','Validation','select',['body','close','wick']],
  ['trendline_tolerance','Tolerance','select',[0,0.005,0.01,0.015,0.02]],
  ['confirm_candles','Confirm','select',[0,1,2,3]],
  ['line_angle','Min anchor move (%)','select',[0,2,3,4,5,6,7,8]],
  ['stop_loss_mode','Stop','select',['none','exit_peak_reclaim','barrier_trap_reentry','atr_stop_buffer']],
  ['min_anchor_bars','Anchor bars','select',[0,1,2,3,4,5]],
];
function label(value){if(value==='ema9_pullback_reclaim')return '9 EMA Pullback Reclaim';return String(value).replaceAll('_',' ');}
export default function StrategyDrawer({pane,symbol,onChange,onClose}){
  const [message,setMessage]=useState('');
  const variant=pane.strategy.parameters.variant||'baseline';
  const patchStrategy=(patch)=>onChange({strategy:{...pane.strategy,...patch}});
  const patchParam=(key,value)=>patchStrategy({parameters:{...pane.strategy.parameters,[key]:value}});
  const applyStrategy=(name,enabled=true)=>{
    const preset=STRATEGY_PRESETS[name]||{};
    const previous=pane.strategy.parameters;
    const reclaim=name==='ema9_pullback_reclaim';
    const base=previous.min_rvol!=null?DEFAULT_STRATEGY.parameters:previous;
    const parameters=reclaim
      ? {...preset.parameters,...(previous.min_rvol!=null?previous:{})}
      : {...base,...preset.parameters};
    onChange({
      backtestWindow:null,
      ...(name==='ema9_pullback_reclaim'?{tradingWindow:'regular market'}:{}),
      resolution:preset.resolution||pane.resolution,
      range:preset.range||pane.range,
      strategy:{...pane.strategy,name,enabled,parameters},
    });
    if(enabled)setMessage(`Applied ${label(name)} with ${preset.resolution} candles and a ${preset.range} timeline.`);
  };
  const loadBest=async()=>{
    setMessage('Loading…');
    const response=await fetch(`/api/best-parameters?strategy=${encodeURIComponent(pane.strategy.name)}&symbol=${encodeURIComponent(symbol.id)}&capture_snapshot=true`);
    const result=await response.json();
    if(!response.ok){setMessage(result.detail||`HTTP ${response.status}`);return;}
    if(!result.found){setMessage(`No saved best parameters for ${symbol.label} and ${pane.strategy.name}.`);return;}
    const window=result.data.backtest_window?{...result.data.backtest_window,timeframe:result.data.timeframe,symbol:symbol.id,source:symbol.source,snapshot_id:result.data.snapshot_id}:null;
    onChange({
      resolution:result.data.timeframe||pane.resolution,
      range:RANGES.find((item)=>item.period===result.data.period||item.hyperliquidPeriod===result.data.period)?.id||pane.range,
      tradingWindow:window?.trading_window||pane.tradingWindow,
      backtestWindow:window,
      strategy:{...pane.strategy,parameters:{...pane.strategy.parameters,adaptive_tightening:false,adaptive_pivot_bars:2,adaptive_min_improvement_atr:.25,peak_reclaim_full_candle:false,compounding:true,initial_capital:10000,...result.data.parameters,...result.data.costs}},
    });
    setMessage(`Loaded saved best${result.data.performance?.total_pnl_pct!==undefined?` (${result.data.performance.total_pnl_pct}%)`:''}.${result.data.snapshot_origin?` Candle snapshot: ${result.data.snapshot_origin}.`:''}${result.data.engine_changed?' Strategy code has changed since capture.':''}`);
  };
  return <aside className="strategy-drawer" aria-label="Strategy controls">
    <header><strong>Strategy · {symbol.label}</strong><button type="button" onClick={onClose} aria-label="Close strategy drawer">×</button></header>
    <div className="strategy-row">
      {symbol.source==='yahoo'&&<label className="session-field"><span>Market session</span><select value={pane.tradingWindow||'regular market'} onChange={(e)=>onChange({tradingWindow:e.target.value})}>
        <option value="regular market">Regular</option><option value="pre-market">Pre-market + regular</option><option value="after hours">Regular + after hours</option><option value="extended hours">Extended</option><option value="overnight">All sessions</option>
      </select></label>}
      <label><input type="checkbox" checked={pane.strategy.enabled} onChange={(e)=>e.target.checked?applyStrategy(pane.strategy.name):patchStrategy({enabled:false})}/> Show strategy</label>
      <select value={pane.strategy.name} onChange={(e)=>pane.strategy.enabled?applyStrategy(e.target.value):patchStrategy({name:e.target.value})}>
        {STRATEGIES.map((item)=><option key={item} value={item}>{label(item)}</option>)}
      </select>
      {pane.strategy.name!=='ema9_pullback_reclaim'&&<button type="button" onClick={loadBest}>★ Saved Best</button>}
    </div>
    {pane.strategy.name==='ema9_pullback_reclaim'&&<>
      <p className="drawer-message">US stocks · regular session · 5m or 15m. Blue daily EMA9, purple session VWAP. Simulated fills only.</p>
      <div className="strategy-fields">
        <label><span>EMA9 preset</span>
          <select value={variant} onChange={e=>{
            const name=e.target.value;
            patchStrategy({parameters:{...pane.strategy.parameters,variant:name,min_rvol:RECLAIM_PRESETS[name].volume}});
          }}>
            <option value="baseline">Baseline</option>
            <option value="balanced">Balanced</option>
            <option value="balanced_trend_rider">Balanced Trend Rider</option>
            <option value="relaxed">Relaxed</option>
          </select>
        </label>
        <p className="drawer-message">{RECLAIM_PRESETS[variant]?.summary}</p>
        {Object.entries({initial_capital:'Capital ($)',risk_pct:'Risk (%)',min_rvol:'Min relative volume',stop_buffer:'Stop buffer (ATR)',commission_pct:'Commission (%)',slippage_pct:'Slippage (%)'}).map(([key,title])=>
          <label key={key}><span>{title}</span><input type="number" min="0" step="any"
            value={pane.strategy.parameters[key]??STRATEGY_PRESETS.ema9_pullback_reclaim.parameters[key]}
            onChange={e=>patchParam(key,e.target.value)}/></label>)}
      </div>
    </>}
    {pane.strategy.name==='sloped_lines'&&<div className="strategy-fields">
      <label title="Reinvest available equity. Off: use the starting-capital budget, capped by available cash."><span>Compounding</span><input type="checkbox" checked={pane.strategy.parameters.compounding!==false} onChange={(e)=>patchParam('compounding',e.target.checked)}/></label>
      <label><span>Starting Capital ($)</span><input type="number" required min="0.01" step="0.01" value={pane.strategy.parameters.initial_capital??10000} onChange={(e)=>{if(e.target.checkValidity())patchParam('initial_capital',Number(e.target.value));}}/></label>
      {SLOPED_FIELDS.map(([key,title,,options])=><label key={key}><span>{title}</span><select value={pane.strategy.parameters[key]} onChange={(e)=>{
        const sample=options[0]; patchParam(key,typeof sample==='number'?Number(e.target.value):e.target.value);
      }}>{options.map((value)=><option key={value} value={value}>{key==='trendline_tolerance'?`${Number(value)*100}%`:label(value)}</option>)}</select></label>)}
      <label title="Enable buys when descending resistance breaks"><span>Line Breakout Buy</span><input type="checkbox" checked={Boolean(pane.strategy.parameters.line_breakout_buy)} onChange={(e)=>patchParam('line_breakout_buy',e.target.checked)}/></label>
      <label title="Enable entry-low protection before support forms, including ATR Stop Buffer"><span>Entry Barrier Sell</span><input type="checkbox" checked={Boolean(pane.strategy.parameters.entry_barrier_sell)} onChange={(e)=>patchParam('entry_barrier_sell',e.target.checked)}/></label>
      <label title="Use closing prices for line breaks, trap re-entry and entry protection; excludes Peak Reclaim"><span>Full candle</span><input type="checkbox" checked={Boolean(pane.strategy.parameters.full_candle)} onChange={(e)=>patchParam('full_candle',e.target.checked)}/></label>
      <label title="Peak Reclaim only: require a close strictly above the sell peak and buy at that close"><span>Peak Reclaim Full Candle</span><input type="checkbox" checked={Boolean(pane.strategy.parameters.peak_reclaim_full_candle)} onChange={(e)=>patchParam('peak_reclaim_full_candle',e.target.checked)}/></label>
      <label><span>Wick anchors</span><input type="checkbox" checked={Boolean(pane.strategy.parameters.use_wick)} onChange={(e)=>patchParam('use_wick',e.target.checked)}/></label>
      <label><span>Gap Up</span><input type="checkbox" checked={Boolean(pane.strategy.parameters.gap_up)} onChange={(e)=>patchParam('gap_up',e.target.checked)}/></label>
      <label><span>Gap Down</span><input type="checkbox" checked={Boolean(pane.strategy.parameters.gap_down)} onChange={(e)=>patchParam('gap_down',e.target.checked)}/></label>
      <label title="Build tighter resistance from the latest touch and local maximum; build tighter support from later higher-low pivots"><span>Staggered Lines</span><input type="checkbox" checked={Boolean(pane.strategy.parameters.staggered_lines)} onChange={(e)=>patchParam('staggered_lines',e.target.checked)}/></label>
      <label title="Tighten both buy and sell lines with recent confirmed swings; replacements trade from the next candle"><span>Adaptive line tightening</span><input type="checkbox" checked={Boolean(pane.strategy.parameters.adaptive_tightening)} onChange={(e)=>patchParam('adaptive_tightening',e.target.checked)}/></label>
      <label><span>Adaptive confirmation</span><select aria-label="Adaptive confirmation" value={pane.strategy.parameters.adaptive_pivot_bars??2} onChange={(e)=>patchParam('adaptive_pivot_bars',Number(e.target.value))}><option value="1">1 candle (fast)</option><option value="2">2 candles</option></select></label>
      <label><span>Minimum tightening (ATR)</span><select aria-label="Minimum tightening (ATR)" value={pane.strategy.parameters.adaptive_min_improvement_atr??.25} onChange={(e)=>patchParam('adaptive_min_improvement_atr',Number(e.target.value))}>{[.25,.5,1].map((v)=><option key={v} value={v}>{v}</option>)}</select></label>
      <label title="Show a price-axis label only for the currently active support or resistance"><span>Active Line Labels</span><input type="checkbox" checked={Boolean(pane.strategy.parameters.trendline_labels)} onChange={(e)=>patchParam('trendline_labels',e.target.checked)}/></label>
    </div>}
    {pane.strategy.name==='enhanced_channel'&&<div className="strategy-fields">
      <label><span>Channel width</span><input type="number" min="1" max="3" step="0.1" value={pane.strategy.parameters.channel_mult??1.7} onChange={(e)=>patchParam('channel_mult',Number(e.target.value))}/></label>
      <label><span>Lookback</span><input type="number" min="10" max="200" value={pane.strategy.parameters.lookback??50} onChange={(e)=>patchParam('lookback',Number(e.target.value))}/></label>
    </div>}
    {pane.backtestWindow&&<div className="drawer-message"><span>Saved window: {pane.backtestWindow.start_date} → {pane.backtestWindow.end_date}</span> <button type="button" onClick={()=>onChange({backtestWindow:null})}>Use rolling range</button></div>}
    {message&&<p className={message.startsWith('No ')?'drawer-message error':'drawer-message'}>{message}</p>}
  </aside>;
}
