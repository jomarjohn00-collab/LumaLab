// Shared value formatting + slider mapping for effect parameters (effects panel and Custom FX builder).
export const fmt = (p, v) => {
  if (p.type === 'choice') return '';
  if (p.pct) return Math.round(v * 100) + '%';
  if (p.unit === 'Hz') return v >= 1000 ? (v / 1000).toFixed(v >= 10000 ? 1 : 2) + ' kHz' : Math.round(v) + ' Hz';
  if (p.unit === 's') return v < 1 ? Math.round(v * 1000) + ' ms' : v.toFixed(2) + ' s';
  const d = p.step >= 1 ? 0 : p.step >= 0.1 ? 1 : 2;
  return (+v).toFixed(d) + (p.unit ? ' ' + p.unit : '');
};
// log-scaled sliders for frequencies
export const toSlider = (p, v) => (p.log ? Math.log(v / p.min) / Math.log(p.max / p.min) : v);
export const fromSlider = (p, s) => { if (!p.log) return +s; const v = p.min * Math.pow(p.max / p.min, +s); return p.step >= 1 ? Math.round(v / p.step) * p.step : v; };
