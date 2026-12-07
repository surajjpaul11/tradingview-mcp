import { useRef, useState } from 'react';
import { MAX_CASE_BYTES, ROLES, SNAPS, candleFingerprint, feedbackText, parseFeedback } from '../trendlineFeedback.js';

const showTime = (time) => new Date(time*1000).toISOString().replace('T',' ').replace('.000Z',' UTC');
const roles = Object.fromEntries(ROLES.map((role)=>[role,role.replaceAll('_',' ').replace(/^./,(x)=>x.toUpperCase())]));
function downloadBlob(name, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href=url; a.download=name; a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

export default function TrendlineFeedback({draft,onChange,lines,caseData,anchors,onDraw,onImport,onClose,prepare,screenshot,canDraw,missingAnchors,reopened}) {
  const [notice,setNotice]=useState('');
  const [embed,setEmbed]=useState(true);
  const file=useRef(null);
  const busy=useRef(false);
  const [working,setWorking]=useState(false);
  const action=draft.action;
  const ready=caseData && !missingAnchors && (caseData.action==='remove'||anchors.length===2);
  const save=async(kind)=>{
    if (busy.current) return;
    busy.current=true;setWorking(true);setNotice('');
    try {
      if(kind==='png'){
        const image=await screenshot();
        if(!image)throw new Error('Chart image unavailable.');
        downloadBlob(caseData.chart.symbol+'-trendline-feedback.png',image);setNotice('Chart image downloaded.');return;
      }
      const item=await prepare(kind==='json'&&embed);
      const value=kind==='copy'?feedbackText(item):JSON.stringify(item,null,2);
      const blob=new Blob([value],{type:'application/json'});
      if(blob.size>MAX_CASE_BYTES)throw new Error('Case is over 8 MB. Uncheck “Include candle data” and try again.');
      if(kind==='copy'){
        if(!navigator.clipboard?.writeText)throw new Error('Clipboard unavailable here. Use Download JSON instead.');
        await navigator.clipboard.writeText(value);setNotice('AI handoff copied.');
      }else{downloadBlob(item.chart.symbol+'-trendline-feedback.json',blob);setNotice('JSON case downloaded.');}
    } catch(error){setNotice(error.message||'Could not share the case.');}
    finally{busy.current=false;setWorking(false);}
  };
  return <section className="trendline-feedback" aria-label="Trendline feedback">
    <header><strong>Trendline feedback</strong><button type="button" onClick={onClose}>Close feedback</button></header>
    {reopened?<p>Reviewing an imported case. The original drawing is gray and your correction is blue.{caseData?.candles?' Using the saved candles.':' Chart candles are loaded from the current data source.'}</p>:<div className="trendline-feedback__controls">
      <label>Feedback type <select value={action} onChange={(e)=>onChange({action:e.target.value})}>
        <option value="add_missing">Add missing line</option><option value="replace">Correct this line</option><option value="remove">Mark as unwanted</option>
      </select></label>
      {action!=='add_missing'&&<label>Generated line <select value={draft.selected} onChange={(e)=>onChange({selected:e.target.value})}>
        <option value="">Click a line on the chart or choose here</option>{lines.map(({key,line})=><option key={key} value={key}>{line.label} · {showTime(line.anchors[0].time)} → {showTime(line.anchors[1].time)}</option>)}
      </select></label>}
      <label>Line role <select value={draft.role} onChange={(e)=>onChange({role:e.target.value})}>{ROLES.map((role)=><option key={role} value={role}>{roles[role]}</option>)}</select></label>
      {action!=='remove'&&<><label>Snap anchors to <select value={draft.snap} onChange={(e)=>onChange({snap:e.target.value})}>{Object.entries(SNAPS).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
        <label><input type="checkbox" checked={draft.extendRight} onChange={(e)=>onChange({extendRight:e.target.checked})}/> Extend right</label>
        <button type="button" onClick={onDraw} disabled={!canDraw}>{anchors.length?'Redraw expected line':'Draw expected line'}</button></>}
    </div>}
    {action!=='remove'&&anchors.length===2&&<div className="trendline-feedback__anchors" aria-label="Expected anchors">
      {anchors.map((point,i)=><span key={i}><b>{i===0?'A':'B'}</b> {showTime(point.time)} · {point.price} ({SNAPS[point.snap]})</span>)}
    </div>}
    {reopened&&caseData?.note&&<p className="trendline-feedback__note">{caseData.note}</p>}
    {!reopened&&<div className="trendline-feedback__controls">
      <label>Why? (optional) <input maxLength={4000} value={draft.note} onChange={(e)=>onChange({note:e.target.value})} placeholder="Use the wick high on B, not the close"/></label>
      <label>As-of candle (optional) <select value={draft.asOf??''} onChange={(e)=>onChange({asOf:e.target.value===''?null:Number(e.target.value)})}><option value="">Not specified</option>{draft.candleTimes.map((time)=><option value={time} key={time}>{showTime(time)}</option>)}</select></label>
    </div>}
    {missingAnchors&&<p role="alert">Some anchors aren’t in the loaded history. Load the original window or import a case with candle data. No anchor was moved.</p>}
    <div className="trendline-feedback__controls">
      <button type="button" disabled={!ready||working} onClick={()=>void save('copy')}>Copy for AI</button>
      <button type="button" disabled={!ready||working} onClick={()=>void save('json')}>Download JSON</button>
      <label><input type="checkbox" checked={embed} onChange={(e)=>setEmbed(e.target.checked)}/> Include candle data</label>
      <button type="button" disabled={!ready||working} onClick={()=>void save('png')}>Download PNG</button>
      <button type="button" onClick={()=>file.current?.click()}>Import JSON</button>
      <input ref={file} type="file" accept=".json,application/json" aria-label="Import feedback JSON file" hidden onChange={async(e)=>{
        const input=e.currentTarget, selected=input.files?.[0];input.value='';if(!selected)return;
        try{
          if(selected.size>MAX_CASE_BYTES)throw new Error('Feedback file exceeds 8 MB.');
          const item=parseFeedback(await selected.text());
          if(item.candles&&item.replay.fingerprint?.startsWith('sha256:')){
            const fingerprint=await candleFingerprint(item.candles);
            if(fingerprint&&fingerprint!==item.replay.fingerprint)throw new Error('Candle data no longer matches the case fingerprint.');
          }
          onImport(item);setNotice('Case imported.');
        }catch(error){setNotice(error.message||'Could not import case.');}
      }}/>
    </div>
    {notice&&<p role="status">{notice}</p>}
  </section>;
}
