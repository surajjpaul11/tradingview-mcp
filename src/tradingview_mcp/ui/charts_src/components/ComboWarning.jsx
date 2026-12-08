import { findRange, findResolution, rangeLabel, validCombinations } from '../timeframes.js';

// Explains why a candle size / timeline pair cannot load and offers every
// loadable pair that keeps one of the two choices, as one-click buttons.
export default function ComboWarning({source,resolution,range,onSelect,onDismiss}){
  const {reason,keepResolution,keepRange}=validCombinations(source,resolution,range);
  const resolutionLabel=findResolution(resolution).label;
  const timelineLabel=rangeLabel(source,range,resolution)||findRange(range).label;
  const group=(title,choices)=>choices.length>0&&<div className="combo-warning__group">
    <span className="combo-warning__title">{title}</span>
    {choices.map((choice)=><button type="button" key={`${choice.resolution}-${choice.range}`} className="combo-warning__choice" onClick={()=>onSelect(choice)}>{choice.label}</button>)}
  </div>;
  return <div className="combo-warning" role="alert">
    <div className="combo-warning__message">
      {onDismiss&&<button type="button" className="combo-warning__dismiss" aria-label="Dismiss" onClick={onDismiss}>×</button>}
      <strong>{resolutionLabel} candles · {timelineLabel} timeline can't load.</strong> {reason}. Pick a combination that fits:
    </div>
    {group(`Keep ${resolutionLabel} candles`,keepResolution)}
    {group(`Keep ${timelineLabel} timeline`,keepRange)}
  </div>;
}
