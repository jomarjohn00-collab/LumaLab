// Interface language. English is complete; Filipino (Tagalog) covers navigation, the home screen, Create sheet, the 1.6.9
// music feed / Library / publishing headings and Settings headings — remaining screens fall back to English (stated in Settings).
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
    // 1.6.9: Create button, publishing, music feed, Library
    Record: 'Mag-record', 'New vocal session': 'Bagong session ng boses', 'Audio or video sound': 'Tunog ng audio o video', Splitter: 'Splitter',
    'Vocals / instrumental': 'Boses / instrumental', 'Publish music': 'I-publish ang musika', 'Release a Studio project as a single, EP or album': 'I-release ang Studio project bilang single, EP o album',
    More: 'Iba pa', Music: 'Musika', 'For You': 'Para sa Iyo', Latest: 'Pinakabago', 'New Releases': 'Mga Bagong Release', 'Trending Music': 'Trending na Musika',
    'Latest Albums': 'Mga Bagong Album', 'New Artists': 'Mga Bagong Artist', 'Featured Artists': 'Mga Tampok na Artist', 'Recommended Producers': 'Mga Inirerekomendang Producer',
    'Recently Published': 'Kakapublish Lang', 'Popular Beats': 'Mga Sikat na Beat', 'Community Posts': 'Mga Post ng Komunidad', 'All Music': 'Lahat ng Musika',
    Singles: 'Mga Single', Albums: 'Mga Album', EPs: 'Mga EP', Beats: 'Mga Beat', Vocals: 'Boses', Instrumentals: 'Mga Instrumental', Artists: 'Mga Artist', Producers: 'Mga Producer',
    'My Studio Projects': 'Aking mga Studio Project', 'Published Singles': 'Mga Na-publish na Single', 'My Albums': 'Aking mga Album', 'My EPs': 'Aking mga EP',
    'Draft Releases': 'Mga Draft na Release', Collaborations: 'Mga Collaboration', 'Liked Music': 'Mga Nagustuhang Musika', Invitations: 'Mga Imbitasyon', Recent: 'Kamakailan', Archived: 'Naka-archive',
    'Select a project from your LumaLab Studio.': 'Pumili ng project mula sa iyong LumaLab Studio.', Public: 'Publiko', 'Followers only': 'Mga follower lang', Private: 'Pribado', Unlisted: 'Hindi nakalista', 'Save as draft': 'I-save bilang draft', Publish: 'I-publish',
  },
};
export const LANGS = [['en', 'English'], ['fil', 'Filipino (partial)']];
let lang = 'en';
export const setLang = l => { lang = DICT[l] ? l : 'en'; document.documentElement.lang = lang === 'fil' ? 'fil' : 'en'; };
export const t = s => (lang !== 'en' && DICT[lang]?.[s]) || s;
