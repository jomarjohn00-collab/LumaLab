// 1.6.6 offline rhyme helper (no network, no AI): rhymes come from spelling-based sound keys over a built-in word
// list (English + Filipino/Tagalog) plus the words already in your lyrics. Approximate by design — English spelling is
// irregular — and labelled that way in the UI. Pure; unit-tested.
const EN = `day way say play stay away today okay pray gray stray sway hey they weigh obey replay
night light right fight sight bright tight flight might delight tonight alright ignite write bite white kite polite quite
love above of glove dove enough tough rough stuff
heart apart start part art smart dark spark mark
fire desire higher wire tire liar inspire entire flyer choir
time rhyme climb mine line shine fine sign design divine wine nine pine shrine
me free see be tree sea we key three degree agree believe breathe leave grieve
you true blue through do new knew too two who view crew few blew grew drew
go know show slow glow flow low below snow grow though so ago throw row
heart soul whole hole control roll goal role gold cold hold old told bold fold
dream seem team scream stream beam gleam supreme extreme cream redeem
rain pain again main chain brain plain train vain remain insane explain
feel real deal heal steal reveal kneel wheel seal appeal
fall all call wall small tall ball crawl stall recall
away stay
eyes skies lies rise cries surprise disguise wise prize size goodbyes
mind find kind blind behind remind unwind signed lined designed
home alone stone phone bone zone known shown grown own tone
fly sky high why try cry lie die goodbye bye deny reply
cold hold told bold gold old fold sold
end friend send bend lend pretend mend trend depend spend defend
run sun fun one done gun begun none someone won
best rest test chest west quest blessed pressed
lost cost frost crossed tossed
gone on song strong long wrong along belong
soul goal whole roll control
heartbeat street beat meet sweet complete feet seat
dance chance glance romance advance
face place grace space race embrace chase base trace
door more floor before shore core pour roar war score explore
hand stand land understand plan band demand command
hope rope cope scope slope
fear near here clear dear year tear appear disappear sincere
need feed bleed seed speed indeed read lead freed
star far are car scar guitar bizarre
moon soon tune june noon too
crazy lazy hazy amazy maybe baby
money honey funny sunny
forever never ever whatever together weather
heaven seven
lonely only
yesterday
believe receive achieve
higher fire
`;
const TL = `ikaw araw sayaw ilaw tanaw galaw sigaw bitaw kalaw lumitaw
puso tuso suyo layo sino
mahal dasal bawal tagal sakal kintal
ulan buwan lisan daan dahan laban ngalan pangalan pangarap
mata tama sama ganda saya pala kita sana tala lata
gabi labi tabi sabi tali kami
langit pilit bakit sakit init lapit kapit awit
liwanag tanglaw ilaw
pag-ibig himig tinig dibdib lamig bibig
luha mukha dukha
buhay kamay bahay hiwalay tunay lumbay sabay alay
tayo bayo layo
dilim lihim lalim tanim
ngiti sandali bati
saya ganda
lungkot takot sagot pagod kumot
puso
sinta kita mata
pangarap hanap yakap sarap ulap
kailan ngayon dati kahapon bukas
paalam alam ramdam
`;

export const WORDS = [...new Set((EN + ' ' + TL).split(/\s+/).filter(Boolean))];

const VOWELS = /[aeiouY]+/g; // Y = the long i of night / sky / time
const EXCEPT = { rhyme: 'rYm', climb: 'klYm', why: 'wY', my: 'mY', high: 'hY', die: 'dY', lie: 'lY', tie: 'tY', cry: 'krY', try: 'trY', fly: 'flY', sky: 'skY', you: 'yuu', do: 'duu', to: 'tuu', two: 'tuu', who: 'huu', through: 'thruu', true: 'truu', blue: 'bluu', heart: 'hart', apart: 'apart', are: 'ar', love: 'luv', above: 'abuv', of: 'uv', glove: 'gluv', dove: 'duv', one: 'wun', done: 'dun', none: 'nun', someone: 'somwun', won: 'wun', gone: 'gon', eye: 'Y', eyes: 'Yz', lies: 'lYz', cries: 'krYz', skies: 'skYz', goodbyes: 'gudbYz', though: 'thou', said: 'sed', again: 'agen', been: 'bin', bye: 'bY', goodbye: 'gudbY', buy: 'bY', guy: 'gY', enough: 'enuf', tough: 'tuf', rough: 'ruf', weigh: 'wei', they: 'thei', obey: 'obei', hey: 'hei', heaven: 'hevn', seven: 'sevn', only: 'ounlii', lonely: 'lounlii', money: 'munii', honey: 'hunii', funny: 'funii', sunny: 'sunii', maybe: 'meibii', baby: 'beibii', crazy: 'kreizii', lazy: 'leizii', hazy: 'heizii', whole: 'houl', hole: 'houl', soul: 'soul', control: 'kontroul', roll: 'roul', goal: 'goul', role: 'roul' };
/** normalise common English spellings to a rough sound alphabet (Tagalog spelling is already phonetic) */
function sound(w) {
  w = w.toLowerCase().replace(/[^a-zñ]/g, '');
  if (EXCEPT[w]) return EXCEPT[w];
  return w
    .replace(/igh/g, 'Y').replace(/^([^aeiou]+)y$/, '$1Y')                 // night, fly, sky
    .replace(/([^aeiou])y$/, '$1ii')                                         // happy, crazy
    .replace(/i([^aeiou])e$/, 'Y$1').replace(/ire$/, 'Yr').replace(/a([^aeiou])e$/, 'ei$1').replace(/o([^aeiou])e$/, 'ou$1').replace(/u([^aeiou])e$/, 'uu$1') // magic e
    .replace(/ee|ea|ie(?=[^s]|$)/g, 'ii').replace(/oo|ew$|ue$/g, 'uu').replace(/ay$|ey$|ai/g, 'ei').replace(/ow$|oa/g, 'ou')
    .replace(/ou(?=[^aeiou])/g, 'au').replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/([^aeiou])e$/, '$1');
}
/** rhyme key = the last vowel group + everything after it (on the normalised sound) */
export function rhymeKey(word) {
  const s = sound(word); if (!s) return '';
  const m = [...s.matchAll(VOWELS)]; if (!m.length) return s;
  const last = m[m.length - 1]; return s.slice(last.index);
}
/** near-rhyme key = just the last vowel group (assonance) */
export function vowelKey(word) { const s = sound(word), m = [...s.matchAll(VOWELS)]; return m.length ? m[m.length - 1][0] : ''; }

/** last word of a line or selection */
export const lastWord = text => (String(text || '').toLowerCase().match(/[a-zñ'-]+(?=[^a-zñ'-]*$)/)?.[0] || '').replace(/^['-]+|['-]+$/g, '');

/**
 * @param {string} word
 * @param {string[]} [extra] words from the user's own lyrics (they rank first)
 * @returns {{word, perfect: string[], near: string[]}}
 */
export function rhymesFor(word, extra = [], limit = 24) {
  const w = lastWord(word); if (!w) return { word: '', perfect: [], near: [] };
  const k = rhymeKey(w), v = vowelKey(w), seen = new Set([w]), perfect = [], near = [];
  const pool = [...new Set([...extra.map(x => x.toLowerCase()).filter(x => /^[a-zñ'-]{2,}$/.test(x)), ...WORDS])];
  for (const x of pool) {
    if (seen.has(x)) continue; seen.add(x);
    if (rhymeKey(x) === k) perfect.push(x); else if (v && vowelKey(x) === v && x.slice(-1) === w.slice(-1)) near.push(x);
  }
  return { word: w, perfect: perfect.slice(0, limit), near: near.slice(0, limit) };
}
