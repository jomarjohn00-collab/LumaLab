// 1.6.9 DAW timeline: pinch-to-zoom maths (pure, unit-tested). The studio's left track-header column stays fixed;
// only the time axis (ruler, clips, waveforms, automation) scales, in pixels per second ("zoom").
//
// Gesture rules (the brief): two-finger pinch is the ONLY new gesture — spread = zoom in, pinch = zoom out, zoom
// anchored at the midpoint between the two fingers as it was when the second finger landed, no two-finger panning
// (moving both fingers together does nothing), no zoom buttons, and a pinch never moves or edits a clip.

export const ZOOM_MIN = 8;      // px per second (whole song on a phone)
export const ZOOM_MAX = 400;    // px per second (single transients)
export const PINCH_MIN_DIST = 24; // px — fingers closer than this are treated as this far apart (no division blow-up)
export const PINCH_SLOP = 6;      // px of distance change before a two-finger touch counts as a pinch

export const clampZoom = z => Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Number.isFinite(z) ? z : ZOOM_MIN));

/** distance between two pointers {x, y} (both axes: a diagonal or vertical pinch zooms the time axis too) */
export const pinchDistance = (a, b) => Math.max(PINCH_MIN_DIST, Math.hypot(a.x - b.x, a.y - b.y));

/** midpoint between two pointers (only x matters for the time axis) */
export const pinchMidX = (a, b) => (a.x + b.x) / 2;

/** zoom for the current finger distance: proportional to the spread since the gesture started */
export function zoomFromPinch(startZoom, startDist, dist) {
  const s = Math.max(PINCH_MIN_DIST, startDist), d = Math.max(PINCH_MIN_DIST, dist);
  return clampZoom(startZoom * (d / s));
}

/** has the finger distance changed enough to be a pinch (and not two fingers resting / panning together)? */
export const isPinching = (startDist, dist) => Math.abs(dist - startDist) >= PINCH_SLOP;

/**
 * Timeline second under a screen x. `laneOrigin` is the screen x of time 0 when scrollLeft = 0 (the scroll box's left
 * edge + the fixed header column + the centre padding); scrollLeft is the horizontal scroll of the lanes.
 */
export const timeAtX = (x, { laneOrigin, scrollLeft, zoom }) => (x - laneOrigin + scrollLeft) / zoom;

/**
 * scrollLeft that keeps `anchorTime` under the screen x `anchorX` at the new zoom. Clamped to the scrollable range
 * [0, maxScroll] (pass Infinity when unknown), so zooming near the song start never scrolls into negative time.
 */
export function anchoredScroll({ anchorX, anchorTime, laneOrigin, zoom, maxScroll = Infinity }) {
  const s = anchorTime * zoom - (anchorX - laneOrigin);
  return Math.max(0, Math.min(maxScroll, s));
}

/** one step of a pinch: new zoom + scrollLeft keeping the time that was under the fingers' start midpoint in place */
export function pinchStep({ startZoom, startDist, dist, anchorX, anchorTime, laneOrigin, maxScroll = Infinity }) {
  const zoom = zoomFromPinch(startZoom, startDist, dist);
  return { zoom, scrollLeft: anchoredScroll({ anchorX, anchorTime, laneOrigin, zoom, maxScroll }) };
}

/** ctrl/⌘ + wheel or a trackpad pinch on desktop (wheel deltaY, negative = zoom in) */
export const wheelZoom = (zoom, deltaY) => clampZoom(zoom * Math.exp(-deltaY / 300));

/** x of time t inside the lanes (left offset used by clips, ruler bars, loop region and automation) */
export const xOfTime = (t, zoom) => t * zoom;

/**
 * Track-header layout. Wide: full name + "Fx <preset>" pill (+ mute/solo). Compact: just the input icon and an Fx badge
 * in a narrow fixed column, like the reference screenshots once the song has scrolled away from its start on a phone.
 * Hysteresis (collapse after 24 px, expand back at <= 4 px) avoids flicker while scrubbing near 0:00.
 */
export const HEAD_WIDE_PHONE = 152, HEAD_WIDE = 220, HEAD_COMPACT = 64;
export function headerMode({ viewWidth, scrollLeft, prev = 'wide', pref = 'auto' }) {
  if (pref === 'wide' || pref === 'compact') return pref;
  if (viewWidth >= 700) return 'wide'; // tablets / desktop have room for the full header
  if (prev === 'wide') return scrollLeft > 24 ? 'compact' : 'wide';
  return scrollLeft <= 4 ? 'wide' : 'compact';
}
export const headerWidth = (mode, viewWidth) => (mode === 'compact' ? HEAD_COMPACT : viewWidth < 640 ? HEAD_WIDE_PHONE : HEAD_WIDE);
