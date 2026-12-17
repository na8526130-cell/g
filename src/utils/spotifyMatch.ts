export interface MatchableCandidate {
  id?: string;
  title?: string;
  artist?: string;
  duration?: string;
  durationSeconds?: number;
  album?: string;
  thumbnail?: string;
  year?: string;
}

const ARTIST_ALIAS_GROUPS: string[][] = [
  ['米津玄師', 'kenshi yonezu', 'kenshiyonezu', 'ハチ', 'hachi'],
  ['official髭男dism', 'official hige dandism', 'officialhigedandism', 'higedan'],
  ['宇多田ヒカル', 'hikaru utada', 'hikaruutada'],
  ['あいみょん', 'aimyon'],
  ['藤井風', 'fujii kaze', 'fujiikaze'],
  ['yoasobi', 'よあそび', '夜遊び'],
  ['ずっと真夜中でいいのに', 'zutomayo'],
  ['ヨルシカ', 'yorushika'],
  ['椎名林檎', 'sheena ringo', 'shiina ringo'],
  ['星野源', 'gen hoshino'],
  ['優里', 'yuuri', 'yuri'],
  ['緑黄色社会', 'ryokuoushoku shakai'],
  ['マカロニえんぴつ', 'macaroni empitsu', 'macaroni enpitsu'],
  ['mrs green apple', 'mrs. green apple', 'ミセスグリーンアップル'],
  ['back number', 'バックナンバー'],
  ['radwimps', 'ラッドウィンプス'],
  ['king gnu', 'キングヌー'],
  ['vaundy', 'バウンディ'],
  ['ado', 'アド'],
  ['creepy nuts', 'クリーピーナッツ'],
  ['=love', '＝love', 'イコラブ', 'イコールラブ', 'equal love'],
  ['≠me', 'ノイミー', 'ノットイコールミー', 'not equal me'],
  ['≒joy', 'ニアジョイ'],
  ['きゅるりんってしてみて', 'kyururin te shitemite'],
  ['キタニタツヤ', 'tatsuya kitani'],
  ['なとり', 'natori'],
  ['平井大', 'dai hirai'],
  ['嵐', 'arashi'],
  ['サザンオールスターズ', 'southern all stars'],
  ['久石譲', 'joe hisaishi'],
  ['澤野弘之', 'hiroyuki sawano', 'sawano hiroyuki'],
  ['坂本龍一', 'ryuichi sakamoto'],
];

const ARTIST_ALIAS_LOOKUP = new Map<string, string[]>();
for (const group of ARTIST_ALIAS_GROUPS) {
  const normGroup = group.map((g) => normalizeMatchText(g)).filter(Boolean);
  for (const name of normGroup) {
    ARTIST_ALIAS_LOOKUP.set(name, normGroup);
    ARTIST_ALIAS_LOOKUP.set(compactMatchText(name), normGroup);
  }
}

export function normalizeMatchText(raw: string): string {
  const s = String(raw || '');
  const nfkc = typeof s.normalize === 'function' ? s.normalize('NFKC') : s;
  return nfkc
    .toLowerCase()
    .replace(/[‐‑‒–—―−－]/g, '-')
    .replace(/[’‘`´]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[（［【]/g, '(')
    .replace(/[）］】]/g, ')')
    .replace(/\s+/g, ' ')
    .trim();
}

export function compactMatchText(raw: string): string {
  return normalizeMatchText(raw).replace(
    /[\s!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~「」『』【】（）［］・、。〜～！？：；／＆×♪★☆♥♡]+/g,
    ''
  );
}

export function extractPrimaryArtist(rawArtist: string): string {
  const cleaned = String(rawArtist || '')
    .split(/\s*(?:,|&|×|\/|、|;|\bfeat\.?|\bft\.?|\bwith\b)\s*/i)[0]
    ?.trim();
  return cleaned || String(rawArtist || '').trim();
}

export function extractArtistVariants(rawArtist: string): string[] {
  const base = normalizeMatchText(rawArtist).replace(/\s*-\s*topic\s*$/i, '').trim();
  if (!base) return [];
  const parts = base
    .split(/\s*(?:,|&|×|\/|、|;|\bfeat\.?|\bft\.?|\bwith\b)\s*/i)
    .map((p) => p.trim())
    .filter(Boolean);
  const out = new Set<string>([base, ...parts]);
  for (const p of [base, ...parts]) {
    const aliases = ARTIST_ALIAS_LOOKUP.get(p) || ARTIST_ALIAS_LOOKUP.get(compactMatchText(p));
    if (aliases) {
      for (const a of aliases) out.add(a);
    }
  }
  return Array.from(out);
}

export function extractCoreTrackTitle(rawTitle: string): string {
  let t = normalizeMatchText(rawTitle)
    .replace(/\s*-\s*(?:single|ep|from\s+["'「『]?.*?["'」』]?|tv\s*size|anime\s*size|movie\s*ver\.?)\s*$/i, '')
    .replace(/\s*\((?:feat\.?|ft\.?|with)\s+[^)]*\)/gi, ' ')
    .replace(
      /\s*\([^)]*(?:official|music video|mv|lyric|audio|ver\.|version|live|remaster|single|ep|from\s|主題歌|エンディング|オープニング|tv\s*size)[^)]*\)\s*/gi,
      ' '
    )
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!t) t = normalizeMatchText(rawTitle);
  return t;
}

function extractTitleSegments(rawTitle: string): string[] {
  const norm = normalizeMatchText(rawTitle);
  const segs = new Set<string>();
  const cleanWhole = norm
    .replace(/\((?:official|mv|music video|lyric video|audio|full|ver\.?|live)[^)]*\)/gi, ' ')
    .replace(/\[(?:official|mv|music video|lyric video|audio|full|4k|hd)[^\]]*\]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleanWhole) segs.add(cleanWhole);

  const bracketMatches = norm.matchAll(/[「『"']([^「『」』"']{2,100})[」』"']/g);
  for (const m of bracketMatches) {
    const inner = m[1].trim();
    if (inner) {
      segs.add(inner);
      for (const sub of inner.split(/\s*[\/|｜]\s*/)) {
        if (sub.trim()) segs.add(sub.trim());
      }
    }
  }

  for (const dashPart of cleanWhole.split(/\s+(?:-|\/|｜|\|)\s+|(?<=[a-z0-9\u3040-\u30ff\u4e00-\u9faf])-(?=[a-z0-9\u3040-\u30ff\u4e00-\u9faf])/i)) {
    const trimmed = dashPart
      .replace(/^\s*(?:official|mv|pv)\s+/i, '')
      .replace(/\s*(?:cover\s+by\s+.*|covered\s+by\s+.*|lyrics?|official\s+music\s+video|music\s+video|mv)\s*$/i, '')
      .trim();
    if (trimmed) segs.add(trimmed);
  }

  return Array.from(segs);
}

function parseDurationFallback(durationText?: string): number {
  if (!durationText) return 0;
  const parts = String(durationText)
    .split(':')
    .map((p) => parseInt(p, 10));
  if (parts.length === 2) return (parts[0] || 0) * 60 + (parts[1] || 0);
  if (parts.length === 3) return (parts[0] || 0) * 3600 + (parts[1] || 0) * 60 + (parts[2] || 0);
  return 0;
}

export function scoreSpotifyMatchCandidate(
  cand: MatchableCandidate,
  targetTitle: string,
  targetArtist: string,
  targetDurSec = 0,
  isSongResult = true
): number {
  if (!cand?.id || !cand?.title) return -1000;

  const tNorm = normalizeMatchText(targetTitle);
  const tCore = extractCoreTrackTitle(targetTitle);
  const tCompact = compactMatchText(tCore);
  if (!tCore || !tCompact) return -1000;

  const cNorm = normalizeMatchText(cand.title);
  const cCore = extractCoreTrackTitle(cand.title);
  const cCompact = compactMatchText(cCore);
  const cFullCompact = compactMatchText(cNorm);
  const cSegments = extractTitleSegments(cand.title);

  // 1. Mandatory Title Similarity Check
  let titleScore = 0;
  if (cNorm === tNorm) {
    titleScore = 112;
  } else if (cNorm === tCore || cCore === tCore || cCompact === tCompact || cFullCompact === tCompact) {
    titleScore = 100;
  } else if (cSegments.some((seg) => seg === tCore || compactMatchText(seg) === tCompact)) {
    titleScore = 92;
  } else if (tCompact.length >= 2 && cCompact.includes(tCompact)) {
    const ratio = tCompact.length / Math.max(1, cCompact.length);
    if (ratio >= 0.45) titleScore = 75;
  } else if (cCompact.length >= 2 && tCompact.includes(cCompact)) {
    const ratio = cCompact.length / Math.max(1, tCompact.length);
    if (ratio >= 0.45) titleScore = 70;
  }

  if (titleScore === 0) {
    const tTokens = tCore.split(/\s+/).filter((w) => w.length >= 2);
    const cTokens = new Set(cCore.replace(/[()[\]「」『』/]/g, ' ').split(/\s+/).filter(Boolean));
    if (tTokens.length > 0) {
      const overlap = tTokens.filter((w) => cTokens.has(w)).length;
      if (overlap / tTokens.length >= 0.65) {
        titleScore = 60;
      }
    }
  }

  if (titleScore === 0) return -999;

  // 2. Artist Verification
  let artistScore = 0;
  let artistMatchedCleanly = false;
  const targetArtists = extractArtistVariants(targetArtist);
  const candArtists = extractArtistVariants(cand.artist || '');
  const candArtistNorm = normalizeMatchText(cand.artist || '').replace(/\s*-\s*topic\s*$/i, '').trim();
  const candArtistCompact = compactMatchText(candArtistNorm);

  if (targetArtists.length > 0) {
    const exactArtistMatch = targetArtists.some((ta) => {
      const taC = compactMatchText(ta);
      return candArtists.some((ca) => ca === ta || (taC.length >= 2 && compactMatchText(ca) === taC));
    });

    if (exactArtistMatch) {
      artistScore = 85;
      artistMatchedCleanly = true;
    } else if (
      candArtistCompact.length >= 2 &&
      targetArtists.some((ta) => {
        const taC = compactMatchText(ta);
        return taC.length >= 2 && (candArtistCompact.includes(taC) || taC.includes(candArtistCompact));
      })
    ) {
      artistScore = 55;
      artistMatchedCleanly = true;
    } else if (
      targetArtists.some((ta) => {
        const taC = compactMatchText(ta);
        return (ta.length >= 2 && cNorm.includes(ta)) || (taC.length >= 2 && cFullCompact.includes(taC));
      })
    ) {
      // Target artist appears in the video title (e.g. official MV or reupload channel)
      artistScore = 30;
    } else {
      artistScore = -120;
    }
  }

  // 3. Penalties for karaoke / off-vocal / covers / variant mismatches
  let penalty = 0;
  const tAll = `${tNorm} ${normalizeMatchText(targetArtist)}`;
  const cAll = `${cNorm} ${candArtistNorm}`;

  const isKaraokeWanted = /(karaoke|カラオケ|off\s*vocal|オフボーカル|instrumental|インスト|オルゴール|music box)/i.test(tAll);
  const isKaraokeCand = /(karaoke|カラオケ|off\s*vocal|オフボーカル|ガイド無し|ガイドなし|歌っちゃ王|オルゴール|music box|ミュージックボックス|bass boosted|重低音)/i.test(cAll);
  if (isKaraokeCand && !isKaraokeWanted) penalty += 110;

  const isCoverOrLiveWanted = /(cover|カバー|歌ってみた|live|ライブ|piano|ピアノ|acoustic|アコースティック|remix|リミックス)/i.test(tAll);
  const isCoverOrLiveCand = /(歌ってみた|踊ってみた|dance\s*cover|covered\s+by|cover\s+by|\bcover\b|カバー|弾いてみた|叩いてみた|piano\s*cover|drum\s*cover|guitar\s*cover|bass\s*tab|振り付け|choreography|nightcore|slowed|reverb|8d\s*audio|reaction|mashup|マイクラ|アレンジ|\bmad\b|\bamv\b|切り抜き)/i.test(cNorm);
  if (isCoverOrLiveCand && !isCoverOrLiveWanted) {
    // Allow official artist-matched self-covers like "Cover by yurisa" by channel "yurisa" with smaller penalty
    penalty += artistMatchedCleanly ? 35 : 85;
  }

  const isFirstTakeWanted = /first take/i.test(tNorm);
  const isFirstTakeCand = /first take/i.test(cNorm);
  if (isFirstTakeWanted && !isFirstTakeCand) penalty += 25;
  if (!isFirstTakeWanted && isFirstTakeCand) penalty += 25;

  const isConcertVerWanted = /(opening version|concert|tour|live|anniversary)/i.test(tNorm);
  const isConcertVerCand = /(opening version|concert|arena tour|anniversary)/i.test(cNorm);
  if (!isConcertVerWanted && isConcertVerCand) penalty += 25;

  // 4. Duration closeness bonus/penalty
  let durScore = 0;
  const cDur = Number(cand.durationSeconds || 0) || parseDurationFallback(cand.duration);
  if (targetDurSec > 0 && cDur > 0) {
    const diff = Math.abs(targetDurSec - cDur);
    if (diff <= 4) durScore = 45;
    else if (diff <= 10) durScore = 25;
    else if (diff <= 20) durScore = 5;
    else if (diff > 40) durScore = -35;
  }

  const typeBonus = isSongResult ? 15 : 0;
  return titleScore + artistScore + durScore + typeBonus - penalty;
}

export async function resolveSpotifyTrackMatch<T extends MatchableCandidate>(
  targetTitle: string,
  targetArtist: string,
  targetDurSec: number,
  searchFn: (query: string, type: 'song' | 'video') => Promise<T[]>
): Promise<{ item: T; score: number } | null> {
  const coreTitle = extractCoreTrackTitle(targetTitle) || targetTitle.trim();
  const primaryArtist = extractPrimaryArtist(targetArtist);
  if (!coreTitle) return null;

  let best: { item: T; score: number } | null = null;
  const consider = (items: T[], isSong: boolean) => {
    for (const item of items) {
      const score = scoreSpotifyMatchCandidate(item, targetTitle, targetArtist, targetDurSec, isSong);
      if (!best || score > best.score) {
        best = { item, score };
      }
    }
  };

  const baseQ = `${coreTitle} ${primaryArtist}`.trim();
  const songHits = await searchFn(baseQ, 'song').catch(() => []);
  consider(songHits, true);
  if (best && (best as { item: T; score: number }).score >= 235) {
    return best;
  }

  const officialHits = await searchFn(`${baseQ} official`.trim(), 'song').catch(() => []);
  consider(officialHits, true);
  if (best && (best as { item: T; score: number }).score >= 235) {
    return best;
  }

  const videoHits = await searchFn(baseQ, 'video').catch(() => []);
  consider(videoHits, false);

  if (best && (best as { item: T; score: number }).score >= 65) {
    return best;
  }
  return null;
}
