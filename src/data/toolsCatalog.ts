export type ToolCategoryId = 'all' | 'media' | 'games' | 'manga';

export type ToolId =
  | 'soundcloak'
  | 'nikoniko'
  | 'kaitotube'
  | 'choco-abema'
  | 'cloudmoon-web'
  | 'cloudmoon-io'
  | 'garticphone'
  | 'kankin'
  | 'aaaao'
  | 'kinokonun'
  | 'kawaiihakowaseru'
  | 'aaaa'
  | 'mangarw'
  | 'momonga';

export interface ToolPreset {
  label: string;
  path: string;
}

export interface ToolCatalogItem {
  id: ToolId;
  name: string;
  shortName: string;
  category: Exclude<ToolCategoryId, 'all'>;
  subtitle: string;
  mode: 'native' | 'iframe';
  mountPath?: string;
  presets?: ToolPreset[];
  repoSlug: string;
}

export const TOOL_CATEGORIES: Array<{ id: ToolCategoryId; label: string }> = [
  { id: 'all', label: 'すべて' },
  { id: 'media', label: '音楽・動画' },
  { id: 'games', label: 'ゲーム' },
  { id: 'manga', label: 'マンガ' },
];

export const TOOLS_CATALOG: ToolCatalogItem[] = [
  {
    id: 'soundcloak',
    name: 'SoundCloak',
    shortName: 'SoundCloak',
    category: 'media',
    subtitle: 'SoundCloud 検索・再生・音声ダウンロード',
    mode: 'native',
    repoSlug: 'na8526130-cell/soundcloak',
  },
  {
    id: 'nikoniko',
    name: 'ニコニコ動画・生放送',
    shortName: 'ニコニコ',
    category: 'media',
    subtitle: '動画・生放送ライブ・弾幕コメント付きHLS再生',
    mode: 'native',
    repoSlug: 'h4534470-cell/nikoniko',
  },
  {
    id: 'kaitotube',
    name: '海斗tube',
    shortName: '海斗tube',
    category: 'media',
    subtitle: 'YouTube 検索・高画質/音声再生・チャンネル・プレイリスト対応プレイヤー',
    mode: 'native',
    repoSlug: 'kaito-music/kaitotube',
  },
  {
    id: 'choco-abema',
    name: 'Choco-Abema',
    shortName: 'Abema',
    category: 'media',
    subtitle: 'ABEMA TV ビューア（サーバー選択・日本中継対応）',
    mode: 'iframe',
    mountPath: '/api/tools-app/choco-abema/',
    presets: [
      { label: 'ABEMA', path: '/api/tools-app/choco-abema/' },
      { label: 'サーバー選択', path: '/api/tools-app/choco-abema/__servers' },
    ],
    repoSlug: 'kuru-bana/Choco-Abema',
  },
  {
    id: 'cloudmoon-web',
    name: 'CloudMoon Web',
    shortName: 'CloudMoon Web',
    category: 'games',
    subtitle: 'CloudMoon All-in-One クラウドゲームポータル',
    mode: 'iframe',
    mountPath: '/api/tools-app/cloudmoon-web/',
    presets: [
      { label: 'ホーム', path: '/api/tools-app/cloudmoon-web/' },
      { label: 'Play', path: '/api/tools-app/cloudmoon-web/play' },
      { label: 'Portal', path: '/api/tools-app/cloudmoon-web/portal' },
    ],
    repoSlug: 'myproxy0108-prog/cloudmoon',
  },
  {
    id: 'cloudmoon-io',
    name: 'CloudMoon.io',
    shortName: 'CloudMoon.io',
    category: 'games',
    subtitle: 'CloudMoon SvelteKit クラウドゲームポータル',
    mode: 'iframe',
    mountPath: '/api/tools-app/cloudmoon-io/',
    presets: [
      { label: '日本語版', path: '/api/tools-app/cloudmoon-io/ja' },
      { label: 'English', path: '/api/tools-app/cloudmoon-io/en' },
    ],
    repoSlug: 'na8526130-cell/cloudmoonapp.github.io',
  },
  {
    id: 'garticphone',
    name: 'Gartic Phone',
    shortName: 'Gartic Phone',
    category: 'games',
    subtitle: 'お絵描き伝言ゲーム マルチミラー内蔵',
    mode: 'iframe',
    mountPath: '/api/tools-app/garticphone/',
    presets: [
      { label: 'ミラー 1', path: '/api/tools-app/garticphone/?mirror=0' },
      { label: 'ミラー 2', path: '/api/tools-app/garticphone/?mirror=1' },
      { label: '本家', path: '/api/tools-app/garticphone/?mirror=2' },
    ],
    repoSlug: 'na8526130-cell/Garticphone',
  },
  {
    id: 'kankin',
    name: '監禁',
    shortName: '監禁',
    category: 'games',
    subtitle: 'ホラー脱出 RPG（ブラウザ直接プレイ）',
    mode: 'iframe',
    mountPath: '/api/tools-app/kankin/',
    repoSlug: 'na8526130-cell/kankin',
  },
  {
    id: 'aaaao',
    name: 'メンヘラちゃん家からの脱出',
    shortName: 'メンヘラ脱出',
    category: 'games',
    subtitle: '脱出アドベンチャー RPG（ブラウザ直接プレイ）',
    mode: 'iframe',
    mountPath: '/api/tools-app/aaaao/',
    repoSlug: 'na8526130-cell/Aaaao',
  },
  {
    id: 'kinokonun',
    name: 'きのこぬん',
    shortName: 'きのこぬん',
    category: 'games',
    subtitle: 'RPG Maker ブラウザゲーム',
    mode: 'iframe',
    mountPath: '/api/tools-app/kinokonun/',
    repoSlug: 'na8526130-cell/kinokonun',
  },
  {
    id: 'kawaiihakowaseru',
    name: 'かわいいは壊せる',
    shortName: 'かわいいは壊せる',
    category: 'games',
    subtitle: 'フリーゲーム（ブラウザ直接プレイ）',
    mode: 'iframe',
    mountPath: '/api/tools-app/kawaiihakowaseru/',
    repoSlug: 'renrender0209/kawaiihakowaseru',
  },
  {
    id: 'aaaa',
    name: 'aaaa (RMMZ)',
    shortName: 'aaaa',
    category: 'games',
    subtitle: 'RPG Maker MZ ゲーム枠（renrender0209/aaaa）',
    mode: 'iframe',
    mountPath: '/api/tools-app/aaaa/',
    repoSlug: 'renrender0209/aaaa',
  },
  {
    id: 'mangarw',
    name: 'MangaRW v2',
    shortName: 'MangaRW',
    category: 'manga',
    subtitle: '軽量WebP画像圧縮・広告除去マンガリーダー',
    mode: 'iframe',
    mountPath: '/api/tools-app/mangarw/',
    repoSlug: 'na8526130-cell/mangarw-v2',
  },
  {
    id: 'momonga',
    name: 'Momon-ga',
    shortName: 'Momon-ga',
    category: 'manga',
    subtitle: '高速マンガリーダー（momonga-km.com 取得）',
    mode: 'iframe',
    mountPath: '/api/tools-app/momonga/',
    repoSlug: 'na8526130-cell/Momon-ga',
  },
];
