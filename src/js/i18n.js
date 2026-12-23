// Interface language. English is complete; Filipino (Tagalog) covers navigation, the home screen, Create sheet and
// Settings headings — remaining screens fall back to English (stated in Settings).
const DICT = {
  fil: {
    Home: 'Home', Library: 'Library', Create: 'Gumawa', Studio: 'Studio', Effects: 'Effects', Mastering: 'Mastering', Account: 'Account', Settings: 'Settings',
    'Record vocals': 'Mag-record ng boses', 'New session, ready to record': 'Bagong session, handa nang mag-record',
    'Make a beat': 'Gumawa ng beat', 'Drum machine + bass': 'Drum machine + bass', 'Import audio': 'Mag-import ng audio', 'Start from a file': 'Magsimula sa isang file',
    'Master a song': 'I-master ang kanta', 'Import & master a track': 'Mag-import at i-master', 'Recent projects': 'Mga kamakailang proyekto', 'See all': 'Tingnan lahat',
    'Your voice deserves a studio.': 'Karapat-dapat sa studio ang boses mo.', Appearance: 'Itsura', Recording: 'Pagre-record', 'Audio engine': 'Audio engine',
    'Projects & export': 'Mga proyekto at export', Theme: 'Tema', 'Font size': 'Laki ng font', Language: 'Wika', 'Reduced motion': 'Bawasan ang galaw',
    'Studio layout': 'Layout ng studio', 'Accent color': 'Kulay ng accent', Background: 'Background', 'Performance mode': 'Performance mode',
    'Nothing yet — your sessions will appear here.': 'Wala pa — lalabas dito ang mga session mo.',
  },
};
export const LANGS = [['en', 'English'], ['fil', 'Filipino (partial)']];
let lang = 'en';
export const setLang = l => { lang = DICT[l] ? l : 'en'; document.documentElement.lang = lang === 'fil' ? 'fil' : 'en'; };
export const t = s => (lang !== 'en' && DICT[lang]?.[s]) || s;
