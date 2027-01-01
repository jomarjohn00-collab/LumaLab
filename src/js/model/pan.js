// 1.8.4 pan knob maths for the Track mixer panel (pure, unit-tested)
/** pan -1..1 → "C", "35% L", "100% R" */
export const panLabel = v => { const p = Math.round(Math.abs(+v || 0) * 100); return p === 0 ? 'C' : `${p}% ${v < 0 ? 'L' : 'R'}`; };
/** knob pointer angle for a pan value: -135° (hard left) … 0° (centre) … +135° (hard right) */
export const panAngle = v => Math.max(-1, Math.min(1, +v || 0)) * 135;
/** vertical or horizontal drag distance (px) → new pan, 150 px = full sweep; snaps to centre within ±3 % */
export function panFromDrag(start, dx, dy) { let v = Math.max(-1, Math.min(1, start + (dx - dy) / 150)); if (Math.abs(v) < 0.03) v = 0; return Math.round(v * 100) / 100; }

