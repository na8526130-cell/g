import dns from 'dns/promises';
import fs from 'fs';
import net from 'net';
import path from 'path';

export interface CoverImageAsset {
  buffer: Buffer;
  mimeType: 'image/jpeg' | 'image/png';
  ext: 'jpg' | 'png';
  sourceUrl: string;
}

export interface AudioTagMetadata {
  title?: string;
  artist?: string;
  album?: string;
  comment?: string;
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_COVER_BYTES = 10 * 1024 * 1024;
const PUBLIC_ROOT = path.resolve(process.cwd(), 'public');

export function isPrivateOrReservedIp(ipRaw: string): boolean {
  const ip = ipRaw.trim().toLowerCase();
  if (!ip) return true;

  if (ip === '::1' || ip === '::') return true;
  if (ip.startsWith('::ffff:')) {
    return isPrivateOrReservedIp(ip.slice(7));
  }
  if (ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd')) {
    return true;
  }

  const ipv4Match = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
  }

  return false;
}

export async function assertSafePublicHttpUrl(rawUrl: string): Promise<URL> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http/https URLs are allowed');
  }
  const host = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error('Private or local hostnames are not allowed');
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('Private IP addresses are not allowed');
    }
    return parsed;
  }

  try {
    const records = await dns.lookup(host, { all: true });
    if (!records || records.length === 0) {
      throw new Error('Host resolution failed');
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        throw new Error('Resolved private IP addresses are not allowed');
      }
    }
  } catch (err: any) {
    if (err?.message?.includes('not allowed') || err?.message?.includes('failed')) {
      throw err;
    }
    throw new Error('Unable to verify target host safety');
  }

  return parsed;
}

export function detectImageBufferType(buf: Buffer): { mimeType: 'image/jpeg' | 'image/png'; ext: 'jpg' | 'png' } | null {
  if (!Buffer.isBuffer(buf) || buf.length < 32 || buf.length > MAX_COVER_BYTES) {
    return null;
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: 'jpg' };
  }
  if (buf.subarray(0, 8).equals(PNG_MAGIC)) {
    return { mimeType: 'image/png', ext: 'png' };
  }
  return null;
}

export async function fetchSafeExternalImage(rawUrl: string, timeoutMs = 4500): Promise<CoverImageAsset | null> {
  let currentUrl = rawUrl;
  for (let hop = 0; hop <= 3; hop++) {
    const safeUrl = await assertSafePublicHttpUrl(currentUrl);
    const resp = await fetch(safeUrl.toString(), {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'image/jpeg,image/png;q=0.95,image/*;q=0.5',
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (resp.status >= 300 && resp.status < 400) {
      const location = resp.headers.get('location');
      if (!location || hop === 3) return null;
      currentUrl = new URL(location, safeUrl).toString();
      continue;
    }

    if (!resp.ok) return null;

    const declaredLen = Number(resp.headers.get('content-length') || 0) || 0;
    if (declaredLen > MAX_COVER_BYTES) return null;

    const buf = Buffer.from(await resp.arrayBuffer());
    const detected = detectImageBufferType(buf);
    if (!detected) return null;

    return {
      buffer: buf,
      mimeType: detected.mimeType,
      ext: detected.ext,
      sourceUrl: safeUrl.toString(),
    };
  }
  return null;
}

export function expandHighResCoverCandidates(rawUrl?: string | null): string[] {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('data:image/') || trimmed.startsWith('/assets/')) {
    return [trimmed];
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return [trimmed];
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return [trimmed];
  }

  const host = parsed.hostname.toLowerCase();
  const candidates: string[] = [];

  // 1. YouTube thumbnails: strictly prioritize maxresdefault (1280x720) -> sddefault (640x480) -> hqdefault (480x360)
  if (/(?:^|\.)ytimg\.com$/i.test(host)) {
    const ytMatch = parsed.pathname.match(
      /\/vi(?:_webp)?\/([A-Za-z0-9_-]{11})\/([a-z0-9_]+)\.(?:jpg|jpeg|webp)/i
    );
    if (ytMatch?.[1]) {
      const vid = ytMatch[1];
      const variant = ytMatch[2].toLowerCase();
      candidates.push(`https://i.ytimg.com/vi/${vid}/maxresdefault.jpg`);
      if (
        variant !== 'maxresdefault' &&
        variant !== 'sddefault' &&
        variant !== 'hqdefault' &&
        variant !== 'mqdefault' &&
        variant !== 'default'
      ) {
        candidates.push(trimmed);
      }
      candidates.push(`https://i.ytimg.com/vi/${vid}/sddefault.jpg`);
      candidates.push(`https://i.ytimg.com/vi/${vid}/hqdefault.jpg`);
      return [...new Set(candidates)];
    }
  }

  // 2. Apple / iTunes artwork: upgrade 60/100px URLs up to 3000x3000 / 1400x1400 / 1000x1000 masters
  if (/mzstatic\.com$/i.test(host)) {
    const itunesPattern = /\/\d+x\d+bb(?:-\d+)?\.(?:jpg|jpeg|png|webp)(\?.*)?$/i;
    if (itunesPattern.test(trimmed)) {
      candidates.push(
        trimmed.replace(itunesPattern, '/3000x3000bb.jpg'),
        trimmed.replace(itunesPattern, '/1400x1400bb.jpg'),
        trimmed.replace(itunesPattern, '/1000x1000bb.jpg'),
        trimmed
      );
      return [...new Set(candidates)];
    }
  }

  // 3. Google / YouTube Music artwork: upgrade =w120-h120 / =s176 sizes up to 1600px
  if (/(?:^|\.)(?:googleusercontent\.com|ggpht\.com)$/i.test(host)) {
    if (/=w\d+-h\d+[^/?&]*/i.test(trimmed)) {
      candidates.push(
        trimmed.replace(/=w\d+-h\d+[^/?&]*/i, '=w1600-h1600-l95-rj'),
        trimmed.replace(/=w\d+-h\d+[^/?&]*/i, '=w1200-h1200-l90-rj')
      );
    }
    if (/=s\d+[^/?&]*/i.test(trimmed)) {
      candidates.push(
        trimmed.replace(/=s\d+([^/?&]*)/i, '=s1600$1'),
        trimmed.replace(/=s\d+[^/?&]*/i, '=s1600')
      );
    }
    candidates.push(trimmed);
    return [...new Set(candidates)];
  }

  // 4. SoundCloud artwork: upgrade small/large thumbnails to -original / -t500x500
  if (/sndcdn\.com$/i.test(host)) {
    const scPattern = /-(?:tiny|small|badge|t67x67|large|t300x300|crop|t500x500)\.(?:jpg|jpeg|png|webp)(\?.*)?$/i;
    if (scPattern.test(trimmed)) {
      candidates.push(
        trimmed.replace(scPattern, '-original.jpg'),
        trimmed.replace(scPattern, '-t500x500.jpg'),
        trimmed
      );
      return [...new Set(candidates)];
    }
  }

  // 5. Bilibili artwork: strip resize suffix (@...w_...h) to fetch original high-res image
  if (/hdslb\.com$/i.test(host)) {
    const biliPattern = /\.(jpg|jpeg|png|webp)@\d+w.*$/i;
    if (biliPattern.test(trimmed)) {
      candidates.push(trimmed.replace(biliPattern, '.$1'), trimmed);
      return [...new Set(candidates)];
    }
  }

  return [trimmed];
}

export async function fetchBestCoverImage(
  candidates: Array<string | undefined | null>,
  timeoutMs = 4500
): Promise<CoverImageAsset | null> {
  const seen = new Set<string>();
  for (const rawCandidate of candidates) {
    const candidate = String(rawCandidate || '').trim();
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);

    try {
      if (candidate.startsWith('data:image/')) {
        const match = candidate.match(/^data:image\/(?:jpeg|jpg|png);base64,([A-Za-z0-9+/=]+)$/i);
        if (match?.[1]) {
          const buf = Buffer.from(match[1], 'base64');
          const detected = detectImageBufferType(buf);
          if (detected) {
            return {
              buffer: buf,
              mimeType: detected.mimeType,
              ext: detected.ext,
              sourceUrl: candidate.slice(0, 64),
            };
          }
        }
        continue;
      }

      if (candidate.startsWith('/assets/')) {
        const rel = candidate.replace(/^\/+/, '');
        const resolvedPath = path.resolve(PUBLIC_ROOT, rel);
        if (resolvedPath.startsWith(PUBLIC_ROOT + path.sep) && fs.existsSync(resolvedPath)) {
          const buf = await fs.promises.readFile(resolvedPath);
          const detected = detectImageBufferType(buf);
          if (detected) {
            return {
              buffer: buf,
              mimeType: detected.mimeType,
              ext: detected.ext,
              sourceUrl: candidate,
            };
          }
        }
        continue;
      }

      if (/^https?:\/\//i.test(candidate)) {
        const fetched = await fetchSafeExternalImage(candidate, timeoutMs);
        if (fetched) return fetched;
      }
    } catch {
      // Try next cover candidate
    }
  }
  return null;
}

// ---------- Pure-Node ID3v2.3 Tag + APIC Embedder (for .mp3) ----------

function encodeSynchsafeInt(value: number): Buffer {
  const b = Buffer.alloc(4);
  b[0] = (value >> 21) & 0x7f;
  b[1] = (value >> 14) & 0x7f;
  b[2] = (value >> 7) & 0x7f;
  b[3] = value & 0x7f;
  return b;
}

function decodeSynchsafeInt(buf: Buffer, offset: number): number {
  return (
    ((buf[offset] & 0x7f) << 21) |
    ((buf[offset + 1] & 0x7f) << 14) |
    ((buf[offset + 2] & 0x7f) << 7) |
    (buf[offset + 3] & 0x7f)
  );
}

function makeId3v23Frame(frameId: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(10);
  header.write(frameId.slice(0, 4), 0, 4, 'ascii');
  header.writeUInt32BE(payload.length, 4);
  header.writeUInt16BE(0, 8);
  return Buffer.concat([header, payload]);
}

function makeId3TextFrame(frameId: string, text: string): Buffer {
  const bom = Buffer.from([0x01, 0xff, 0xfe]); // UTF-16 LE with BOM (ID3v2.3 compatible everywhere including iOS/macOS)
  const encoded = Buffer.from(text, 'utf16le');
  return makeId3v23Frame(frameId, Buffer.concat([bom, encoded]));
}

function makeId3ApicFrame(cover: CoverImageAsset): Buffer {
  const encoding = Buffer.from([0x00]); // ISO-8859-1 MIME + description
  const mime = Buffer.from(`${cover.mimeType}\0`, 'ascii');
  const picTypeAndDesc = Buffer.from([0x03, 0x00]); // Front Cover (0x03) + empty description NUL
  return makeId3v23Frame('APIC', Buffer.concat([encoding, mime, picTypeAndDesc, cover.buffer]));
}

export function embedCoverIntoMp3Buffer(
  mp3Buffer: Buffer,
  meta: AudioTagMetadata,
  cover: CoverImageAsset | null
): Buffer {
  if (!Buffer.isBuffer(mp3Buffer) || mp3Buffer.length < 16) return mp3Buffer;

  let audioStart = 0;
  if (
    mp3Buffer.length >= 10 &&
    mp3Buffer[0] === 0x49 && // 'I'
    mp3Buffer[1] === 0x44 && // 'D'
    mp3Buffer[2] === 0x33 && // '3'
    mp3Buffer[6] < 0x80 &&
    mp3Buffer[7] < 0x80 &&
    mp3Buffer[8] < 0x80 &&
    mp3Buffer[9] < 0x80
  ) {
    const tagSize = decodeSynchsafeInt(mp3Buffer, 6);
    const hasFooter = (mp3Buffer[5] & 0x10) !== 0;
    const endOffset = 10 + tagSize + (hasFooter ? 10 : 0);
    if (endOffset > 10 && endOffset < mp3Buffer.length) {
      audioStart = endOffset;
    }
  }

  const frames: Buffer[] = [];
  if (meta.title?.trim()) frames.push(makeId3TextFrame('TIT2', meta.title.trim()));
  if (meta.artist?.trim()) frames.push(makeId3TextFrame('TPE1', meta.artist.trim()));
  if (meta.album?.trim()) frames.push(makeId3TextFrame('TALB', meta.album.trim()));
  if (cover) frames.push(makeId3ApicFrame(cover));

  if (frames.length === 0) return mp3Buffer;

  const body = Buffer.concat(frames);
  const tagHeader = Buffer.concat([
    Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00]), // ID3v2.3.0
    encodeSynchsafeInt(body.length),
  ]);

  return Buffer.concat([tagHeader, body, mp3Buffer.subarray(audioStart)]);
}

// ---------- Pure-Node MP4 / M4A `moov/udta/meta/ilst` Tag + `covr` Embedder ----------

interface Mp4Box {
  type: string;
  start: number;
  headerSize: number;
  size: number;
}

function parseMp4Boxes(buf: Buffer, start: number, end: number): Mp4Box[] | null {
  const boxes: Mp4Box[] = [];
  let pos = start;
  while (pos + 8 <= end) {
    const rawSize = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    let headerSize = 8;
    let size = rawSize;

    if (rawSize === 1) {
      if (pos + 16 > end) return null;
      const bigSize = Number(buf.readBigUInt64BE(pos + 8));
      if (!Number.isFinite(bigSize) || bigSize < 16) return null;
      size = bigSize;
      headerSize = 16;
    } else if (rawSize === 0) {
      size = end - pos;
    } else if (rawSize < 8) {
      return null;
    }

    if (pos + size > end) return null;
    boxes.push({ type, start: pos, headerSize, size });
    pos += size;
  }
  return pos === end ? boxes : null;
}

function makeMp4Box(typeBytes: string | Buffer, payload: Buffer): Buffer {
  const typeBuf =
    typeof typeBytes === 'string' ? Buffer.from(typeBytes, 'latin1').subarray(0, 4) : typeBytes.subarray(0, 4);
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + payload.length, 0);
  typeBuf.copy(header, 4);
  return Buffer.concat([header, payload]);
}

function makeMp4FullBox(type: string, versionFlags: number, payload: Buffer): Buffer {
  const vf = Buffer.alloc(4);
  vf.writeUInt32BE(versionFlags, 0);
  return makeMp4Box(type, Buffer.concat([vf, payload]));
}

function makeIlstTextAtom(atomType: Buffer, text: string): Buffer {
  const dataHeader = Buffer.alloc(8);
  dataHeader.writeUInt32BE(1, 0); // Well-known type 1 = UTF-8 text
  dataHeader.writeUInt32BE(0, 4);
  const dataBox = makeMp4Box('data', Buffer.concat([dataHeader, Buffer.from(text, 'utf8')]));
  return makeMp4Box(atomType, dataBox);
}

function makeIlstCoverAtom(cover: CoverImageAsset): Buffer {
  const dataHeader = Buffer.alloc(8);
  dataHeader.writeUInt32BE(cover.mimeType === 'image/png' ? 14 : 13, 0); // 13 = JPEG, 14 = PNG
  dataHeader.writeUInt32BE(0, 4);
  const dataBox = makeMp4Box('data', Buffer.concat([dataHeader, cover.buffer]));
  return makeMp4Box('covr', dataBox);
}

const MP4_CONTAINER_TYPES = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl']);

function shiftChunkOffsetsInContainer(buf: Buffer, start: number, end: number, delta: number): boolean {
  const boxes = parseMp4Boxes(buf, start, end);
  if (!boxes) return false;
  for (const box of boxes) {
    const contentStart = box.start + box.headerSize;
    const contentEnd = box.start + box.size;
    if (MP4_CONTAINER_TYPES.has(box.type)) {
      if (!shiftChunkOffsetsInContainer(buf, contentStart, contentEnd, delta)) {
        return false;
      }
    } else if (box.type === 'stco') {
      if (contentEnd - contentStart < 8) return false;
      const entryCount = buf.readUInt32BE(contentStart + 4);
      if (contentStart + 8 + entryCount * 4 > contentEnd) return false;
      for (let i = 0; i < entryCount; i++) {
        const off = contentStart + 8 + i * 4;
        const val = buf.readUInt32BE(off);
        const nextVal = val + delta;
        if (nextVal < 0 || nextVal > 0xffffffff) return false;
        buf.writeUInt32BE(nextVal, off);
      }
    } else if (box.type === 'co64') {
      if (contentEnd - contentStart < 8) return false;
      const entryCount = buf.readUInt32BE(contentStart + 4);
      if (contentStart + 8 + entryCount * 8 > contentEnd) return false;
      const bigDelta = BigInt(delta);
      for (let i = 0; i < entryCount; i++) {
        const off = contentStart + 8 + i * 8;
        const val = buf.readBigUInt64BE(off);
        const nextVal = val + bigDelta;
        if (nextVal < 0n) return false;
        buf.writeBigUInt64BE(nextVal, off);
      }
    }
  }
  return true;
}

export function embedCoverIntoMp4Buffer(
  mp4Buffer: Buffer,
  meta: AudioTagMetadata,
  cover: CoverImageAsset | null
): Buffer {
  try {
    if (!Buffer.isBuffer(mp4Buffer) || mp4Buffer.length < 32) return mp4Buffer;

    const topBoxes = parseMp4Boxes(mp4Buffer, 0, mp4Buffer.length);
    if (!topBoxes) return mp4Buffer;

    const moovBox = topBoxes.find((b) => b.type === 'moov');
    const mdatBox = topBoxes.find((b) => b.type === 'mdat');
    if (!moovBox || !mdatBox) return mp4Buffer;

    const ilstItems: Buffer[] = [];
    if (meta.title?.trim()) {
      ilstItems.push(makeIlstTextAtom(Buffer.from([0xa9, 0x6e, 0x61, 0x6d]), meta.title.trim())); // ©nam
    }
    if (meta.artist?.trim()) {
      ilstItems.push(makeIlstTextAtom(Buffer.from([0xa9, 0x41, 0x52, 0x54]), meta.artist.trim())); // ©ART
    }
    if (meta.album?.trim()) {
      ilstItems.push(makeIlstTextAtom(Buffer.from([0xa9, 0x61, 0x6c, 0x62]), meta.album.trim())); // ©alb
    }
    if (cover) {
      ilstItems.push(makeIlstCoverAtom(cover));
    }

    if (ilstItems.length === 0) return mp4Buffer;

    const hdlrPayload = Buffer.concat([
      Buffer.alloc(4), // pre_defined
      Buffer.from('mdir', 'ascii'),
      Buffer.from('appl', 'ascii'),
      Buffer.alloc(12), // reserved
      Buffer.from([0x00]),
    ]);
    const hdlrBox = makeMp4FullBox('hdlr', 0, hdlrPayload);
    const ilstBox = makeMp4Box('ilst', Buffer.concat(ilstItems));
    const metaBox = makeMp4FullBox('meta', 0, Buffer.concat([hdlrBox, ilstBox]));

    const moovInnerStart = moovBox.start + moovBox.headerSize;
    const moovInnerEnd = moovBox.start + moovBox.size;
    const moovChildren = parseMp4Boxes(mp4Buffer, moovInnerStart, moovInnerEnd);
    if (!moovChildren) return mp4Buffer;

    const keptMoovChildren: Buffer[] = [];
    let udtaNonMetaChildren: Buffer[] = [];

    for (const child of moovChildren) {
      if (child.type === 'udta') {
        const udtaChildren = parseMp4Boxes(
          mp4Buffer,
          child.start + child.headerSize,
          child.start + child.size
        );
        if (udtaChildren) {
          udtaNonMetaChildren = udtaChildren
            .filter((uc) => uc.type !== 'meta')
            .map((uc) => mp4Buffer.subarray(uc.start, uc.start + uc.size));
        }
      } else {
        keptMoovChildren.push(mp4Buffer.subarray(child.start, child.start + child.size));
      }
    }

    const newUdtaBox = makeMp4Box('udta', Buffer.concat([...udtaNonMetaChildren, metaBox]));
    const newMoovBox = makeMp4Box('moov', Buffer.concat([...keptMoovChildren, newUdtaBox]));
    const delta = newMoovBox.length - moovBox.size;

    const outParts: Buffer[] = [];
    for (const top of topBoxes) {
      if (top === moovBox) {
        outParts.push(newMoovBox);
      } else {
        outParts.push(mp4Buffer.subarray(top.start, top.start + top.size));
      }
    }

    const rebuilt = Buffer.concat(outParts);

    // If moov appeared before mdat, mdat and chunk offsets shifted by delta
    if (moovBox.start < mdatBox.start && delta !== 0) {
      let newMoovStart = 0;
      for (const top of topBoxes) {
        if (top === moovBox) break;
        newMoovStart += top.size;
      }
      const ok = shiftChunkOffsetsInContainer(
        rebuilt,
        newMoovStart + 8,
        newMoovStart + newMoovBox.length,
        delta
      );
      if (!ok) return mp4Buffer;
    }

    return rebuilt;
  } catch {
    return mp4Buffer;
  }
}

export async function embedMetadataAndCoverFile(
  filePath: string,
  ext: string,
  meta: AudioTagMetadata,
  cover: CoverImageAsset | null
): Promise<boolean> {
  const lower = ext.toLowerCase();
  if (lower !== 'mp3' && lower !== 'm4a' && lower !== 'mp4') {
    return false;
  }

  try {
    const raw = await fs.promises.readFile(filePath);
    let updated: Buffer | null = null;
    if (lower === 'mp3') {
      updated = embedCoverIntoMp3Buffer(raw, meta, cover);
    } else if (lower === 'm4a' || lower === 'mp4') {
      updated = embedCoverIntoMp4Buffer(raw, meta, cover);
    }

    if (updated && updated !== raw && updated.length > 0) {
      await fs.promises.writeFile(filePath, updated);
      return true;
    }
  } catch {
    // Keep original file untouched if tagging fails
  }
  return false;
}

// ---------- Pure-Node Media Probing & Embedded Metadata/Cover Reader (No FFmpeg/FFprobe) ----------

export interface Mp4BasicInfo {
  isMp4: boolean;
  durationSec: number;
  hasVideo: boolean;
  hasAudio: boolean;
  videoCodec: string | null;
  videoHeight: number;
}

export interface BasicProbedMediaInfo {
  durationSec: number;
  hasVideo: boolean;
  videoCodec: string | null;
  videoHeight: number;
  hasAudio: boolean;
}

export interface EmbeddedTagsAndCover {
  title?: string;
  artist?: string;
  album?: string;
  cover?: CoverImageAsset;
}

function parseMp4BoxesForgiving(buf: Buffer, start: number, end: number): Mp4Box[] {
  const boxes: Mp4Box[] = [];
  let pos = start;
  while (pos + 8 <= end) {
    const rawSize = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    let headerSize = 8;
    let size = rawSize;

    if (rawSize === 1) {
      if (pos + 16 > end) break;
      const bigSize = Number(buf.readBigUInt64BE(pos + 8));
      if (!Number.isFinite(bigSize) || bigSize < 16) break;
      size = bigSize;
      headerSize = 16;
    } else if (rawSize === 0) {
      size = end - pos;
    } else if (rawSize < 8) {
      break;
    }

    if (pos + size > end) break;
    boxes.push({ type, start: pos, headerSize, size });
    pos += size;
  }
  return boxes;
}

async function readMp4MoovBufferFromFile(filePath: string): Promise<{ isMp4: boolean; moov: Buffer | null }> {
  let fh: fs.promises.FileHandle | null = null;
  try {
    const stat = await fs.promises.stat(filePath);
    if (stat.size < 16) return { isMp4: false, moov: null };

    fh = await fs.promises.open(filePath, 'r');
    const hdr = Buffer.alloc(16);
    const { bytesRead } = await fh.read(hdr, 0, 16, 0);
    if (bytesRead < 12 || hdr.toString('ascii', 4, 8) !== 'ftyp') {
      return { isMp4: false, moov: null };
    }

    let pos = 0;
    let steps = 0;
    while (pos + 8 <= stat.size && steps < 64) {
      steps++;
      const { bytesRead: br } = await fh.read(hdr, 0, 16, pos);
      if (br < 8) break;
      const rawSize = hdr.readUInt32BE(0);
      const type = hdr.toString('latin1', 4, 8);
      let boxSize = rawSize;
      if (rawSize === 1) {
        if (br < 16) break;
        const big = Number(hdr.readBigUInt64BE(8));
        if (!Number.isFinite(big) || big < 16) break;
        boxSize = big;
      } else if (rawSize === 0) {
        boxSize = stat.size - pos;
      } else if (rawSize < 8) {
        break;
      }

      if (type === 'moov') {
        if (boxSize > 24 * 1024 * 1024 || pos + boxSize > stat.size) {
          return { isMp4: true, moov: null };
        }
        const moovBuf = Buffer.alloc(boxSize);
        let offset = 0;
        while (offset < boxSize) {
          const res = await fh.read(moovBuf, offset, boxSize - offset, pos + offset);
          if (res.bytesRead <= 0) break;
          offset += res.bytesRead;
        }
        return { isMp4: true, moov: offset >= 16 ? moovBuf.subarray(0, offset) : null };
      }

      pos += boxSize;
    }

    return { isMp4: true, moov: null };
  } catch {
    return { isMp4: false, moov: null };
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

function inspectMp4MoovBuffer(moovBuf: Buffer): Omit<Mp4BasicInfo, 'isMp4'> {
  const result = {
    durationSec: 0,
    hasVideo: false,
    hasAudio: false,
    videoCodec: null as string | null,
    videoHeight: 0,
  };

  if (moovBuf.length < 16) return result;
  const headerSize = moovBuf.readUInt32BE(0) === 1 ? 16 : 8;
  const moovChildren = parseMp4BoxesForgiving(moovBuf, headerSize, moovBuf.length);

  for (const child of moovChildren) {
    const cStart = child.start + child.headerSize;
    const cEnd = child.start + child.size;

    if (child.type === 'mvhd' && cEnd - cStart >= 20) {
      const version = moovBuf[cStart];
      if (version === 1 && cEnd - cStart >= 32) {
        const timescale = moovBuf.readUInt32BE(cStart + 20);
        const duration = Number(moovBuf.readBigUInt64BE(cStart + 24));
        if (timescale > 0 && duration > 0) {
          result.durationSec = Math.round(duration / timescale);
        }
      } else {
        const timescale = moovBuf.readUInt32BE(cStart + 12);
        const duration = moovBuf.readUInt32BE(cStart + 16);
        if (timescale > 0 && duration > 0) {
          result.durationSec = Math.round(duration / timescale);
        }
      }
    } else if (child.type === 'trak') {
      const trakChildren = parseMp4BoxesForgiving(moovBuf, cStart, cEnd);
      let trackHandler = '';
      let trackHeight = 0;
      let trackCodec: string | null = null;

      for (const tc of trakChildren) {
        const tcStart = tc.start + tc.headerSize;
        const tcEnd = tc.start + tc.size;
        if (tc.type === 'tkhd' && tcEnd - tcStart >= 84) {
          const version = moovBuf[tcStart];
          const hOff = version === 1 ? tcStart + 92 : tcStart + 80;
          if (hOff + 4 <= tcEnd) {
            const hFixed = moovBuf.readUInt32BE(hOff);
            const hPx = Math.round(hFixed / 65536);
            if (hPx > 0 && hPx <= 8192) trackHeight = hPx;
          }
        } else if (tc.type === 'mdia') {
          const mdiaChildren = parseMp4BoxesForgiving(moovBuf, tcStart, tcEnd);
          for (const mc of mdiaChildren) {
            const mcStart = mc.start + mc.headerSize;
            const mcEnd = mc.start + mc.size;
            if (mc.type === 'hdlr' && mcEnd - mcStart >= 12) {
              trackHandler = moovBuf.toString('latin1', mcStart + 8, mcStart + 12);
            } else if (mc.type === 'minf') {
              const minfChildren = parseMp4BoxesForgiving(moovBuf, mcStart, mcEnd);
              const stbl = minfChildren.find((b) => b.type === 'stbl');
              if (stbl) {
                const stblChildren = parseMp4BoxesForgiving(
                  moovBuf,
                  stbl.start + stbl.headerSize,
                  stbl.start + stbl.size
                );
                const stsd = stblChildren.find((b) => b.type === 'stsd');
                if (stsd && stsd.size >= 24) {
                  const stsdDataStart = stsd.start + stsd.headerSize + 8;
                  if (stsdDataStart + 8 <= stsd.start + stsd.size) {
                    const entryFourcc = moovBuf
                      .toString('latin1', stsdDataStart + 4, stsdDataStart + 8)
                      .toLowerCase();
                    if (entryFourcc) trackCodec = entryFourcc;
                  }
                }
              }
            }
          }
        }
      }

      if (trackHandler === 'vide') {
        result.hasVideo = true;
        if (trackHeight > result.videoHeight) result.videoHeight = trackHeight;
        if (!result.videoCodec && trackCodec) {
          if (trackCodec.startsWith('avc') || trackCodec === 'h264') result.videoCodec = 'h264';
          else if (trackCodec.startsWith('hev') || trackCodec.startsWith('hvc')) result.videoCodec = 'hevc';
          else if (trackCodec.startsWith('vp09')) result.videoCodec = 'vp9';
          else if (trackCodec.startsWith('av01')) result.videoCodec = 'av1';
          else result.videoCodec = trackCodec;
        }
      } else if (trackHandler === 'soun') {
        result.hasAudio = true;
      }
    }
  }

  return result;
}

export async function inspectMp4File(filePath: string): Promise<Mp4BasicInfo> {
  const { isMp4, moov } = await readMp4MoovBufferFromFile(filePath);
  if (!isMp4) {
    return { isMp4: false, durationSec: 0, hasVideo: false, hasAudio: false, videoCodec: null, videoHeight: 0 };
  }
  if (!moov) {
    return { isMp4: true, durationSec: 0, hasVideo: false, hasAudio: true, videoCodec: null, videoHeight: 0 };
  }
  return { isMp4: true, ...inspectMp4MoovBuffer(moov) };
}

function getId3v2EndOffset(buf: Buffer): number {
  if (
    buf.length >= 10 &&
    buf[0] === 0x49 &&
    buf[1] === 0x44 &&
    buf[2] === 0x33 &&
    buf[6] < 0x80 &&
    buf[7] < 0x80 &&
    buf[8] < 0x80 &&
    buf[9] < 0x80
  ) {
    const tagSize = decodeSynchsafeInt(buf, 6);
    const hasFooter = (buf[5] & 0x10) !== 0;
    return Math.min(buf.length, 10 + tagSize + (hasFooter ? 10 : 0));
  }
  return 0;
}

function parseMpegAudioDurationFromFile(buf: Buffer, fileSize: number, audioStart: number): number {
  const MPEG1_L3_BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
  const MPEG2_L3_BITRATES = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
  const MPEG1_SR = [44100, 48000, 32000, 0];
  const MPEG2_SR = [22050, 24000, 16000, 0];
  const MPEG25_SR = [11025, 12000, 8000, 0];

  const scanLimit = Math.min(buf.length - 4, audioStart + 32768);
  for (let i = Math.max(0, audioStart); i <= scanLimit; i++) {
    if (buf[i] !== 0xff || (buf[i + 1] & 0xe0) !== 0xe0) continue;
    const versionBits = (buf[i + 1] >> 3) & 0x03;
    const layerBits = (buf[i + 1] >> 1) & 0x03;
    if (versionBits === 1 || layerBits === 0) continue; // reserved
    const bitrateIdx = (buf[i + 2] >> 4) & 0x0f;
    const srIdx = (buf[i + 2] >> 2) & 0x03;
    if (bitrateIdx === 0 || bitrateIdx === 15 || srIdx === 3) continue;

    const isMpeg1 = versionBits === 3;
    const srTable = isMpeg1 ? MPEG1_SR : versionBits === 2 ? MPEG2_SR : MPEG25_SR;
    const sampleRate = srTable[srIdx];
    const bitrateKbps =
      layerBits === 1
        ? (isMpeg1 ? MPEG1_L3_BITRATES[bitrateIdx] : MPEG2_L3_BITRATES[bitrateIdx])
        : isMpeg1
        ? MPEG1_L3_BITRATES[bitrateIdx]
        : MPEG2_L3_BITRATES[bitrateIdx];
    if (!sampleRate || !bitrateKbps) continue;

    // Check Xing / Info VBR header for exact frame count
    const channelMode = (buf[i + 3] >> 6) & 0x03;
    const sideInfoSize = isMpeg1 ? (channelMode === 3 ? 17 : 32) : channelMode === 3 ? 9 : 17;
    const xingOff = i + 4 + sideInfoSize;
    if (xingOff + 12 <= buf.length) {
      const xingTag = buf.toString('ascii', xingOff, xingOff + 4);
      if (xingTag === 'Xing' || xingTag === 'Info') {
        const flags = buf.readUInt32BE(xingOff + 4);
        if ((flags & 0x01) !== 0 && xingOff + 12 <= buf.length) {
          const totalFrames = buf.readUInt32BE(xingOff + 8);
          const samplesPerFrame = layerBits === 3 ? 384 : isMpeg1 ? 1152 : 576;
          if (totalFrames > 0) {
            return Math.round((totalFrames * samplesPerFrame) / sampleRate);
          }
        }
      }
    }

    const audioBytes = Math.max(0, fileSize - i);
    return Math.round((audioBytes * 8) / (bitrateKbps * 1000));
  }
  return 0;
}

export async function probeMediaBasicFromFile(filePath: string): Promise<BasicProbedMediaInfo> {
  const fallback: BasicProbedMediaInfo = {
    durationSec: 0,
    hasVideo: false,
    videoCodec: null,
    videoHeight: 0,
    hasAudio: true,
  };

  let fh: fs.promises.FileHandle | null = null;
  try {
    const stat = await fs.promises.stat(filePath);
    if (stat.size < 12) return fallback;

    fh = await fs.promises.open(filePath, 'r');
    const headLen = Math.min(stat.size, 256 * 1024);
    const head = Buffer.alloc(headLen);
    const { bytesRead } = await fh.read(head, 0, headLen, 0);
    const buf = head.subarray(0, bytesRead);

    // 1. MP4 / M4A (`ftyp`)
    if (bytesRead >= 12 && buf.toString('ascii', 4, 8) === 'ftyp') {
      await fh.close();
      fh = null;
      const mp4 = await inspectMp4File(filePath);
      return {
        durationSec: mp4.durationSec,
        hasVideo: mp4.hasVideo,
        videoCodec: mp4.videoCodec,
        videoHeight: mp4.videoHeight,
        hasAudio: mp4.hasAudio || !mp4.hasVideo,
      };
    }

    // 2. FLAC (`fLaC`)
    if (bytesRead >= 42 && buf.toString('ascii', 0, 4) === 'fLaC') {
      const blockType = buf[4] & 0x7f;
      if (blockType === 0) {
        const sr = (buf[18] << 12) | (buf[19] << 4) | (buf[20] >> 4);
        const totalSamplesHi = buf[21] & 0x0f;
        const totalSamplesLo = buf.readUInt32BE(22);
        const totalSamples = totalSamplesHi * 0x100000000 + totalSamplesLo;
        const durationSec = sr > 0 && totalSamples > 0 ? Math.round(totalSamples / sr) : 0;
        return { durationSec, hasVideo: false, videoCodec: null, videoHeight: 0, hasAudio: true };
      }
    }

    // 3. WAV (`RIFF`..`WAVE`)
    if (bytesRead >= 44 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE') {
      let pos = 12;
      let byteRate = 0;
      let dataSize = 0;
      while (pos + 8 <= bytesRead) {
        const cid = buf.toString('ascii', pos, pos + 4);
        const cSize = buf.readUInt32LE(pos + 4);
        if (cid === 'fmt ' && pos + 20 <= bytesRead) {
          byteRate = buf.readUInt32LE(pos + 16);
        } else if (cid === 'data') {
          dataSize = cSize;
          break;
        }
        pos += 8 + cSize + (cSize % 2);
      }
      const durationSec = byteRate > 0 && dataSize > 0 ? Math.round(dataSize / byteRate) : 0;
      return { durationSec, hasVideo: false, videoCodec: null, videoHeight: 0, hasAudio: true };
    }

    // 4. Ogg Opus / Vorbis (`OggS`)
    if (bytesRead >= 32 && buf.toString('ascii', 0, 4) === 'OggS') {
      let sampleRate = 48000;
      const vorbisIdx = buf.indexOf('vorbis');
      if (vorbisIdx !== -1 && vorbisIdx + 12 <= bytesRead) {
        const sr = buf.readUInt32LE(vorbisIdx + 7);
        if (sr > 0 && sr <= 192000) sampleRate = sr;
      }
      const tailStart = Math.max(0, stat.size - 65536);
      const tailLen = stat.size - tailStart;
      const tail = Buffer.alloc(tailLen);
      const tr = await fh.read(tail, 0, tailLen, tailStart);
      const tBuf = tail.subarray(0, tr.bytesRead);
      let durationSec = 0;
      for (let idx = tBuf.length - 14; idx >= 0; idx--) {
        if (tBuf[idx] === 0x4f && tBuf[idx + 1] === 0x67 && tBuf[idx + 2] === 0x67 && tBuf[idx + 3] === 0x53) {
          const granule = Number(tBuf.readBigUInt64LE(idx + 6));
          if (Number.isFinite(granule) && granule > 0 && sampleRate > 0) {
            durationSec = Math.round(granule / sampleRate);
            break;
          }
        }
      }
      return { durationSec, hasVideo: false, videoCodec: null, videoHeight: 0, hasAudio: true };
    }

    // 5. ADTS AAC vs MP3
    const id3End = getId3v2EndOffset(buf);
    if (id3End > 0 || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) {
      let probeSlice = buf;
      let startOff = id3End;
      if (id3End >= bytesRead && id3End < stat.size) {
        const extraLen = Math.min(32768, stat.size - id3End);
        probeSlice = Buffer.alloc(extraLen);
        const er = await fh.read(probeSlice, 0, extraLen, id3End);
        probeSlice = probeSlice.subarray(0, er.bytesRead);
        startOff = 0;
      }
      if (probeSlice.length >= 4 && probeSlice[startOff] === 0xff && (probeSlice[startOff + 1] & 0xf6) === 0xf0) {
        // ADTS AAC stream: estimate bitrate from first ~20 frames
        let pos = startOff;
        let frames = 0;
        let frameBytes = 0;
        let sampleRate = 44100;
        const ADTS_SR = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
        while (pos + 7 <= probeSlice.length && frames < 40) {
          if (probeSlice[pos] !== 0xff || (probeSlice[pos + 1] & 0xf6) !== 0xf0) break;
          const srIdx = (probeSlice[pos + 2] >> 2) & 0x0f;
          if (ADTS_SR[srIdx]) sampleRate = ADTS_SR[srIdx];
          const fLen = ((probeSlice[pos + 3] & 0x03) << 11) | (probeSlice[pos + 4] << 3) | ((probeSlice[pos + 5] >> 5) & 0x07);
          if (fLen < 7) break;
          frameBytes += fLen;
          frames++;
          pos += fLen;
        }
        let durationSec = 0;
        if (frames >= 4 && frameBytes > 0 && sampleRate > 0) {
          const avgFrameBytes = frameBytes / frames;
          const totalFramesEst = Math.max(0, stat.size - id3End) / avgFrameBytes;
          durationSec = Math.round((totalFramesEst * 1024) / sampleRate);
        }
        return { durationSec, hasVideo: false, videoCodec: null, videoHeight: 0, hasAudio: true };
      }

      const durationSec = parseMpegAudioDurationFromFile(probeSlice, stat.size, startOff);
      return { durationSec, hasVideo: false, videoCodec: null, videoHeight: 0, hasAudio: true };
    }

    // 6. WebM / MKV (`1A 45 DF A3`)
    if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
      const scanStr = buf.subarray(0, Math.min(bytesRead, 4096)).toString('latin1');
      const hasVideoCodec = /V_VP8|V_VP9|V_AV1|V_MPEG4\/ISO\/AVC|V_MPEGH\/ISO\/HEVC/.test(scanStr);
      const hasAudioCodec = /A_OPUS|A_VORBIS|A_AAC|A_MPEG|A_FLAC/.test(scanStr);
      return {
        durationSec: 0,
        hasVideo: hasVideoCodec,
        videoCodec: hasVideoCodec ? (scanStr.includes('V_VP9') ? 'vp9' : 'vp8') : null,
        videoHeight: 0,
        hasAudio: hasAudioCodec || !hasVideoCodec,
      };
    }

    return fallback;
  } catch {
    return fallback;
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

function decodeId3TextPayload(payload: Buffer): string {
  if (!payload || payload.length < 2) return '';
  const enc = payload[0];
  const raw = payload.subarray(1);
  if (enc === 0) {
    return raw.toString('latin1').replace(/\0+$/g, '').trim();
  }
  if (enc === 1 || enc === 2) {
    let textBuf = raw;
    if (enc === 1 && textBuf.length >= 2) {
      if (textBuf[0] === 0xff && textBuf[1] === 0xfe) {
        return textBuf.subarray(2).toString('utf16le').replace(/\0+$/g, '').trim();
      }
      if (textBuf[0] === 0xfe && textBuf[1] === 0xff) {
        const swapped = Buffer.from(textBuf.subarray(2));
        for (let i = 0; i + 1 < swapped.length; i += 2) {
          const tmp = swapped[i];
          swapped[i] = swapped[i + 1];
          swapped[i + 1] = tmp;
        }
        return swapped.toString('utf16le').replace(/\0+$/g, '').trim();
      }
    }
    if (enc === 2) {
      const swapped = Buffer.from(textBuf);
      for (let i = 0; i + 1 < swapped.length; i += 2) {
        const tmp = swapped[i];
        swapped[i] = swapped[i + 1];
        swapped[i + 1] = tmp;
      }
      return swapped.toString('utf16le').replace(/\0+$/g, '').trim();
    }
    return textBuf.toString('utf16le').replace(/\0+$/g, '').trim();
  }
  if (enc === 3) {
    return raw.toString('utf8').replace(/\0+$/g, '').trim();
  }
  return raw.toString('utf8').replace(/\0+$/g, '').trim();
}

function extractId3v2MetadataAndCover(buf: Buffer): EmbeddedTagsAndCover {
  const out: EmbeddedTagsAndCover = {};
  if (
    buf.length < 20 ||
    buf[0] !== 0x49 ||
    buf[1] !== 0x44 ||
    buf[2] !== 0x33 ||
    buf[6] >= 0x80 ||
    buf[7] >= 0x80 ||
    buf[8] >= 0x80 ||
    buf[9] >= 0x80
  ) {
    return out;
  }

  const version = buf[3];
  const flags = buf[5];
  const tagSize = decodeSynchsafeInt(buf, 6);
  const tagEnd = Math.min(buf.length, 10 + tagSize);
  let pos = 10;

  if ((flags & 0x40) !== 0 && pos + 4 <= tagEnd) {
    const extSize = version === 4 ? decodeSynchsafeInt(buf, pos) : buf.readUInt32BE(pos);
    pos += Math.max(4, extSize);
  }

  while (pos + 10 <= tagEnd) {
    const frameId = buf.toString('ascii', pos, pos + 4);
    if (!/^[A-Z0-9]{4}$/.test(frameId)) break;
    const frameSize = version === 4 ? decodeSynchsafeInt(buf, pos + 4) : buf.readUInt32BE(pos + 4);
    if (frameSize <= 0 || pos + 10 + frameSize > tagEnd) break;
    const payload = buf.subarray(pos + 10, pos + 10 + frameSize);

    if (frameId === 'TIT2' && !out.title) {
      out.title = decodeId3TextPayload(payload) || undefined;
    } else if (frameId === 'TPE1' && !out.artist) {
      out.artist = decodeId3TextPayload(payload) || undefined;
    } else if (frameId === 'TALB' && !out.album) {
      out.album = decodeId3TextPayload(payload) || undefined;
    } else if (frameId === 'APIC' && !out.cover && payload.length > 16) {
      const enc = payload[0];
      const mimeEnd = payload.indexOf(0x00, 1);
      if (mimeEnd > 1 && mimeEnd + 2 < payload.length) {
        let idx = mimeEnd + 2; // skip NUL + picture type byte
        if (enc === 1 || enc === 2) {
          while (idx + 1 < payload.length && !(payload[idx] === 0 && payload[idx + 1] === 0)) {
            idx += 2;
          }
          idx += 2;
        } else {
          const descEnd = payload.indexOf(0x00, idx);
          idx = descEnd !== -1 ? descEnd + 1 : idx;
        }
        if (idx < payload.length) {
          const imgBuf = Buffer.from(payload.subarray(idx));
          const imgType = detectImageBufferType(imgBuf);
          if (imgType) {
            out.cover = {
              buffer: imgBuf,
              mimeType: imgType.mimeType,
              ext: imgType.ext,
              sourceUrl: 'embedded:id3',
            };
          }
        }
      }
    }

    pos += 10 + frameSize;
  }

  return out;
}

function extractMp4IlstFromMoov(moovBuf: Buffer): EmbeddedTagsAndCover {
  const out: EmbeddedTagsAndCover = {};
  if (moovBuf.length < 16) return out;
  const headerSize = moovBuf.readUInt32BE(0) === 1 ? 16 : 8;
  const moovChildren = parseMp4BoxesForgiving(moovBuf, headerSize, moovBuf.length);

  const findIlstBoxes = (containerStart: number, containerEnd: number, depth = 0): Mp4Box[] | null => {
    if (depth > 4) return null;
    const boxes = parseMp4BoxesForgiving(moovBuf, containerStart, containerEnd);
    for (const b of boxes) {
      const bStart = b.start + b.headerSize;
      const bEnd = b.start + b.size;
      if (b.type === 'ilst') {
        return parseMp4BoxesForgiving(moovBuf, bStart, bEnd);
      }
      if (b.type === 'udta') {
        const res = findIlstBoxes(bStart, bEnd, depth + 1);
        if (res) return res;
      } else if (b.type === 'meta' && bEnd - bStart >= 4) {
        const res = findIlstBoxes(bStart + 4, bEnd, depth + 1);
        if (res) return res;
      }
    }
    return null;
  };

  for (const child of moovChildren) {
    if (child.type !== 'udta' && child.type !== 'meta') continue;
    const startOff = child.start + child.headerSize + (child.type === 'meta' ? 4 : 0);
    const ilstItems = findIlstBoxes(startOff, child.start + child.size, 0);
    if (!ilstItems) continue;

    for (const item of ilstItems) {
      const itemBoxes = parseMp4BoxesForgiving(moovBuf, item.start + item.headerSize, item.start + item.size);
      const dataBox = itemBoxes.find((b) => b.type === 'data');
      if (!dataBox || dataBox.size < 16) continue;
      const payload = moovBuf.subarray(dataBox.start + dataBox.headerSize + 8, dataBox.start + dataBox.size);
      const t = item.type;
      if (t === '\xa9nam' && !out.title) {
        out.title = payload.toString('utf8').trim() || undefined;
      } else if (t === '\xa9ART' && !out.artist) {
        out.artist = payload.toString('utf8').trim() || undefined;
      } else if (t === '\xa9alb' && !out.album) {
        out.album = payload.toString('utf8').trim() || undefined;
      } else if (t === 'covr' && !out.cover) {
        const imgBuf = Buffer.from(payload);
        const imgType = detectImageBufferType(imgBuf);
        if (imgType) {
          out.cover = {
            buffer: imgBuf,
            mimeType: imgType.mimeType,
            ext: imgType.ext,
            sourceUrl: 'embedded:mp4',
          };
        }
      }
    }
  }

  return out;
}

export async function readEmbeddedTagsAndCoverFromFile(
  filePath: string,
  extHint?: string
): Promise<EmbeddedTagsAndCover> {
  const lowerExt = String(extHint || path.extname(filePath) || '').toLowerCase();
  let fh: fs.promises.FileHandle | null = null;
  try {
    const stat = await fs.promises.stat(filePath);
    if (stat.size < 16) return {};

    fh = await fs.promises.open(filePath, 'r');
    const hdr = Buffer.alloc(Math.min(16, stat.size));
    const { bytesRead } = await fh.read(hdr, 0, hdr.length, 0);

    if (bytesRead >= 10 && hdr[0] === 0x49 && hdr[1] === 0x44 && hdr[2] === 0x33) {
      const tagSize = decodeSynchsafeInt(hdr, 6);
      const readLen = Math.min(stat.size, 12 * 1024 * 1024, 20 + tagSize);
      const id3Buf = Buffer.alloc(readLen);
      let offset = 0;
      while (offset < readLen) {
        const r = await fh.read(id3Buf, offset, readLen - offset, offset);
        if (r.bytesRead <= 0) break;
        offset += r.bytesRead;
      }
      return extractId3v2MetadataAndCover(id3Buf.subarray(0, offset));
    }

    if (
      (bytesRead >= 12 && hdr.toString('ascii', 4, 8) === 'ftyp') ||
      lowerExt === '.m4a' ||
      lowerExt === '.mp4' ||
      lowerExt === '.m4b' ||
      lowerExt === 'm4a' ||
      lowerExt === 'mp4'
    ) {
      await fh.close();
      fh = null;
      const { isMp4, moov } = await readMp4MoovBufferFromFile(filePath);
      if (isMp4 && moov) {
        return extractMp4IlstFromMoov(moov);
      }
    }
  } catch {
    return {};
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
  return {};
}
