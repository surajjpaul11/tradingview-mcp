import { drawingSegments } from '../drawings.js';

// Draw directly on the candle pane so previews and annotations never change
// the price range or insert extra bars into the chart's shared time scale.
export class DrawingPrimitive {
  constructor() {
    this.drawings = [];
    this.draft = null;
    this.candles = [];
    this.interval = 60;
    this.paneView = {
      zOrder: () => 'top',
      renderer: () => ({ draw: (target) => this.draw(target) }),
    };
  }

  attached({ chart, series, requestUpdate }) {
    this.chart = chart;
    this.series = series;
    this.requestUpdate = requestUpdate;
  }

  detached() {
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
  }

  paneViews() { return [this.paneView]; }

  update({ drawings = this.drawings, draft = this.draft, candles = this.candles, interval = this.interval }) {
    Object.assign(this, { drawings, draft, candles, interval });
    this.requestUpdate?.();
  }

  coordinate(point) {
    const scale = this.chart.timeScale();
    let x = scale.timeToCoordinate(point.time);
    if (x === null && this.candles.length) {
      const first = this.candles[0].time;
      const last = this.candles.at(-1).time;
      const logical = point.time < first ? (point.time - first) / this.interval
        : point.time > last ? this.candles.length - 1 + (point.time - last) / this.interval
          : scale.timeToIndex(point.time, true);
      if (logical !== null) x = scale.logicalToCoordinate(logical);
    }
    const y = this.series.priceToCoordinate(point.price);
    return x === null || y === null ? null : { x, y };
  }

  draw(target) {
    if (!this.series) return;
    target.useMediaCoordinateSpace(({ context }) => {
      context.save();
      for (const drawing of [...this.drawings, ...(this.draft ? [this.draft] : [])]) {
        const draft = drawing === this.draft;
        const actual=drawing.variant==='feedback-actual', expected=drawing.variant==='feedback-expected';
        const color=actual?'#9ca3af':expected?'#60a5fa':null;
        const segments=drawing.renderPoints?[{role:'line',points:drawing.renderPoints}]:drawingSegments(drawing);
        for (const segment of segments) {
          const [first, second] = segment.points.map((point) => this.coordinate(point));
          if (!first || !second) continue;
          context.strokeStyle = color || (segment.role === 'line' ? '#f59e0b' : '#22d3ee');
          context.lineWidth = 2;
          context.setLineDash(draft || actual || segment.role === 'midline' ? [6, 4] : []);
          context.beginPath();
          context.moveTo(first.x, first.y);
          context.lineTo(second.x, second.y);
          context.stroke();
        }
        context.setLineDash([]);
        for (const [i,point] of drawing.points.entries()) {
          const coordinate = this.coordinate(point);
          if (!coordinate) continue;
          context.beginPath();
          context.arc(coordinate.x, coordinate.y, 4, 0, Math.PI * 2);
          context.fillStyle = color || (drawing.type === 'trendline' ? '#f59e0b' : '#22d3ee');
          context.fill();
          context.strokeStyle = '#fff';
          context.lineWidth = 1;
          context.stroke();
          if(expected){context.font='bold 12px sans-serif';context.fillStyle='#bfdbfe';context.fillText?.(i===0?'A':'B',coordinate.x+7,coordinate.y-7);}
        }
      }
      context.restore();
    });
  }
}
