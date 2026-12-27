// 1.7.2 LumaLab logo mark: a crescent ("luma" = light) holding three level bars. Original artwork, drawn in SVG so it
// stays sharp at every size and follows the lavender accent.
let n = 0;
export function logoMark(size = 22) {
  const id = `llg${n++}`;
  return `<svg class="ll-mark" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#d6d0ff"/><stop offset="1" stop-color="#8a7ff4"/></linearGradient></defs>
    <path d="M16.6 3.3A9.4 9.4 0 1 0 20.7 16" fill="none" stroke="url(#${id})" stroke-width="2.7" stroke-linecap="round"/>
    <rect x="8.2" y="10.2" width="2.5" height="6.2" rx="1.25" fill="url(#${id})"/><rect x="12" y="7.4" width="2.5" height="9" rx="1.25" fill="url(#${id})"/><rect x="15.8" y="9.6" width="2.5" height="6.8" rx="1.25" fill="url(#${id})"/></svg>`;
}
export const wordmark = (size = 22) => `<span class="ll-word">${logoMark(size)}<b>LumaLab</b></span>`;
