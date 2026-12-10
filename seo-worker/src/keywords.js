/** Researched music-streaming SEO keywords (English, Uzbek, Russian) and route definitions. */

export const BRAND = 'KYUM';
export const DEFAULT_SITE = 'https://kyum.uz';
export const ALLOWED_SITES = new Set([
  'https://kyum.uz',
  'https://www.kyum.uz',
  'https://auralis.vebox.uz',
  'https://kyum.vebox.uz',
]);

export const CORE_KEYWORDS = [
  // English
  'KYUM',
  'kyum.uz',
  'music streaming',
  'listen to music online',
  'free music player',
  'online MP3 player',
  'top music charts',
  'song recognition',
  'identify song online',
  'curated playlists',
  'Uzbek music',
  'new music 2026',
  // Uzbek
  "o'zbek qo'shiqlar",
  'yangi taronalar 2026',
  'musiqalar onlayn tinglash',
  'xit qo‘shiqlar',
  'bepul musiqa pleyer',
  'o‘zbek estradasi',
  // Russian
  'слушать музыку онлайн бесплатно',
  'новинки музыки 2026',
  'чарты музыки 2026',
  'музыкальный плеер онлайн',
];

export const GENRES = [
  { slug: 'uzbek', name: 'Uzbek music', blurb: 'Songs and voices from Uzbekistan, from new releases to familiar favourites.' },
  { slug: 'pop', name: 'Pop', blurb: 'Memorable melodies and songs to sing along to.' },
  { slug: 'lofi', name: 'Lo-Fi', blurb: 'Dusty drums, tape hiss and long study sessions.' },
  { slug: 'house', name: 'House', blurb: 'Four-on-the-floor from Chicago basements to festival mainstages.' },
  { slug: 'techno', name: 'Techno', blurb: 'Machine rhythm, patient tension, and deep low end.' },
  { slug: 'hiphop', name: 'Hip-Hop', blurb: 'Boom-bap, trap, drill and modern rap releases.' },
  { slug: 'electronic', name: 'Electronic', blurb: 'Synths, samplers and modern electronic sound.' },
  { slug: 'ambient', name: 'Ambient', blurb: 'Atmospheric soundscapes and calm focus music.' },
  { slug: 'chill', name: 'Chill', blurb: 'Slow tempos and soft edges for relaxed listening.' },
  { slug: 'jazz', name: 'Jazz', blurb: 'From timeless standards to nu-jazz.' },
  { slug: 'synthwave', name: 'Synthwave', blurb: 'Analog pads, gated drums and retrowave.' },
  { slug: 'rock', name: 'Rock', blurb: 'Guitars, live rooms and classic to indie rock.' },
  { slug: 'rnb', name: 'R&B', blurb: 'Soulful vocals and modern groove.' },
  { slug: 'drum-and-bass', name: 'Drum & Bass', blurb: 'Breakbeats at 174 BPM with deep basslines.' },
];

export const GENRE_MAP = new Map(GENRES.map((g) => [g.slug, g]));

export const PAGE_METADATA = {
  home: {
    path: '/',
    title: 'KYUM — music, everywhere',
    cardTitle: 'Music, everywhere',
    cardArtist: 'Stream songs, live charts & song recognition',
    badge: 'FREE ONLINE MUSIC PLAYER',
    description:
      'Listen to music online on KYUM — stream Uzbek and global hits, explore live charts, identify songs with your microphone and sync playlists across every device.',
    keywords: ['listen to music online', 'free music player', 'music charts', 'song recognition', 'Uzbek music'],
  },
  charts: {
    path: '/charts',
    title: 'Top Charts · KYUM',
    cardTitle: 'Top Charts',
    cardArtist: 'Trending songs right now on KYUM',
    badge: 'LIVE CHARTS',
    description: 'What listeners are playing right now — live music charts and trending tracks updated continuously on KYUM.',
    keywords: ['music charts 2026', 'top songs', 'trending music', 'hit songs', 'xit qo‘shiqlar', 'чарты музыки'],
  },
  genres: {
    path: '/genres',
    title: 'Browse Genres · KYUM',
    cardTitle: 'Browse Genres',
    cardArtist: 'Electronic, Pop, Hip-Hop, Lo-Fi & Uzbek Music',
    badge: 'GENRES',
    description: 'Explore Uzbek music, electronic, pop, hip-hop, ambient, rock, jazz and lo-fi genres on KYUM.',
    keywords: ['music genres', 'browse genres', 'uzbek pop', 'lo-fi beats', 'electronic music'],
  },
  search: {
    path: '/search',
    title: 'Search Music · KYUM',
    cardTitle: 'Search Music',
    cardArtist: 'Songs, artists and playlists instantly',
    badge: 'INSTANT SEARCH',
    description: 'Search every song, artist and playlist instantly on KYUM.',
    keywords: ['search music', 'find songs', 'search artists', 'musiqa qidirish'],
  },
  recognize: {
    path: '/recognize',
    title: 'Identify a Song · KYUM',
    cardTitle: 'Identify a Song',
    cardArtist: 'Audio recognition in seconds on KYUM',
    badge: 'SONG RECOGNITION',
    description: 'Hold your microphone near music playing around you to recognize the track instantly on KYUM.',
    keywords: ['identify song', 'music recognition', 'what song is this', 'qo‘shiqni aniqlash'],
  },
  about: {
    path: '/about',
    title: 'About KYUM',
    cardTitle: 'About KYUM',
    cardArtist: 'Fast, installable music streaming player',
    badge: 'ABOUT KYUM',
    description: 'KYUM is a fast, installable music streaming player with synced libraries, charts and audio recognition.',
    keywords: ['about KYUM', 'PWA music player', 'music web app'],
  },
  status: {
    path: '/status',
    title: 'Service Status · KYUM',
    cardTitle: 'Service Status',
    cardArtist: 'Live platform health & 90-day uptime',
    badge: 'SYSTEM STATUS',
    description: 'Live platform health, response latency and 90-day uptime history for KYUM.',
    keywords: ['KYUM status', 'platform uptime'],
  },
  privacy: {
    path: '/privacy',
    title: 'Privacy Policy · KYUM',
    cardTitle: 'Privacy Policy',
    cardArtist: 'How KYUM protects your privacy',
    badge: 'PRIVACY',
    description: 'How KYUM protects your privacy, session data and account library.',
    keywords: ['KYUM privacy'],
  },
  terms: {
    path: '/terms',
    title: 'Terms of Service · KYUM',
    cardTitle: 'Terms of Service',
    cardArtist: 'Listening terms on KYUM',
    badge: 'TERMS',
    description: 'Terms and conditions for listening and creating an account on KYUM.',
    keywords: ['KYUM terms'],
  },
  dmca: {
    path: '/dmca',
    title: 'Copyright & DMCA · KYUM',
    cardTitle: 'Copyright & DMCA',
    cardArtist: 'Rights-holder reporting policy',
    badge: 'COPYRIGHT',
    description: 'Copyright notice and rights-holder reporting policy for KYUM.',
    keywords: ['KYUM DMCA', 'copyright notice'],
  },
};
