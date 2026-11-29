// The page codec, page format 1 (spec: the page format). 256 fixed pages hold the fog; a tile's page says nothing about
// where it is. Little-endian: format, cell zoom, tile zoom, tile count (uint16); then per tile in rising `tile_id`:
// `tile_id` (uint32), tile format (1 = raw, 2 = run-length), length (uint16), bytes.
//
// Two directions, two attitudes. Encoding reads the caller's own masks, so a tile that does not belong is a bug and
// throws. Decoding reads bytes from the network, so nothing in them may throw, allocate without a bound or reach the
// store unchecked: a bad tile is counted by reason, never with its address, and the rest are read; a page this version
// cannot read in full (a format it does not know, a tile format among them) is refused whole, so the caller keeps it on
// the server and does not send it. The caps are the caller's, given with each call.

import { CELL_ZOOM, GRID_TILES, TILE_ZOOM, assertTileOnGrid, tileIdOf, tileOfId } from '../grid.ts';
import { MASK_BYTES, MASK_FORMAT_VERSION, MaskFormatError, maskFault } from '../mask.ts';
import type { MaskBlob, TileId } from '../types.ts';

export const PAGE_COUNT = 256;
export const PAGE_FORMAT = 1;
const PAGE_SIDE = 16;
const TILE_RAW = 1;
const TILE_RUNS = 2;
const HEADER_BYTES = 5;
const ENTRY_HEADER_BYTES = 7;
// A run-length token: kind in the top two bits, length in the low fourteen.
const RUN_ZERO = 0;
const RUN_FULL = 1;
const LITERAL = 2;
const LENGTH_BITS = 0x3fff;
// A 00 or FF stretch shorter than this stays inside a literal: a run costs a token, and one more to restart the literal.
const RUN_MIN = 4;

/** The bytes of a page's header: format, cell zoom, tile zoom and the tile count. */
export const PAGE_HEADER_BYTES = HEADER_BYTES;

/** The most tiles a page can hold: its count is 16 bits. A page over it is over the cap, whatever the caller's caps. */
export const PAGE_MAX_TILES = 0xffff;

/** The caller's bounds on one page: its bytes and its tiles. A page over either is never encoded and never decoded. */
export type PageCaps = { readonly maxBytes: number; readonly maxTiles: number };

/** A tile and its mask, as the store hands it and takes it. */
export type PageTile = { readonly tile: TileId; readonly blob: MaskBlob };

/** Why one tile of a page was refused: past the grid, not on this page, a duplicate or out of order, a mask that
 * does not decode to 8,192 bytes, or entries the page's own lengths do not frame. */
export type TileRefusal = 'range' | 'page' | 'order' | 'length' | 'framing';
export type TileRefusals = Readonly<Record<TileRefusal, number>>;

/** Why a whole page was refused: the caller keeps it on the server and does not send it. A tile format this version
 * does not know refuses the page, not the tile: merging the rest would let the next send overwrite that tile. `framing`
 * here is a record shorter than the header, which no encoder writes. */
export type PageRefusal = 'page-format' | 'cell-zoom' | 'tile-zoom' | 'tile-format' | 'over-cap' | 'framing';

export type Encoded =
  | { readonly kind: 'page'; readonly bytes: Uint8Array; readonly tiles: number }
  | { readonly kind: 'over-cap'; readonly bytes: number; readonly tiles: number };

export type Decoded =
  | { readonly kind: 'page'; readonly tiles: PageTile[]; readonly refused: TileRefusals }
  | { readonly kind: 'refused'; readonly reason: PageRefusal };

/** The page of a tile: `(tile_x mod 16) × 16 + (tile_y mod 16)`. */
export function pageOf(tile: TileId): number {
  assertTileOnGrid(tile);
  return (tile.x % PAGE_SIDE) * PAGE_SIDE + (tile.y % PAGE_SIDE);
}

export function assertPage(page: number): void {
  if (!Number.isInteger(page) || page < 0 || page >= PAGE_COUNT) throw new RangeError('page ' + page + ' is not 0 to 255');
}

/**
 * Encodes a page from local tiles, in any order. An empty mask is a fogged tile and gets no entry, so equal fog gives equal
 * bytes. A page over either of the caller's caps is not encoded: it is reported, never cut.
 */
export function encodePage(page: number, tiles: readonly PageTile[], caps: PageCaps): Encoded {
  assertPage(page);
  for (const { tile } of tiles) {
    if (pageOf(tile) !== page) throw new RangeError('a tile of page ' + pageOf(tile) + ' was given for page ' + page);
  }
  const entries = entriesOf(tiles, 'page ' + page);

  const size = entries.reduce((sum, entry) => sum + ENTRY_HEADER_BYTES + entry.payload.length, HEADER_BYTES);
  // A count past 16 bits would wrap: the page would say it holds fewer tiles than it does, and a reader would drop the rest.
  if (size > caps.maxBytes || entries.length > Math.min(caps.maxTiles, PAGE_MAX_TILES)) {
    return { kind: 'over-cap', bytes: size, tiles: entries.length };
  }
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setUint8(0, PAGE_FORMAT);
  view.setUint8(1, CELL_ZOOM);
  view.setUint8(2, TILE_ZOOM);
  view.setUint16(3, entries.length, true);
  writeEntries(view, bytes, HEADER_BYTES, entries);
  return { kind: 'page', bytes, tiles: entries.length };
}

/** One tile's entry before it is framed: its id, its tile format and its payload. */
export type TileEntry = { readonly id: number; readonly format: number; readonly payload: Uint8Array };

/** The bytes of one entry's header in a page, or in a caller's own framing of entries; its payload follows. */
export const TILE_ENTRY_HEADER_BYTES = ENTRY_HEADER_BYTES;

/**
 * The tiles' entries in rising `tile_id`, each as this codec writes it (run-length when shorter, else raw); an empty mask
 * gets none. The caller's own masks, so a mask this version cannot read or a tile given twice throws (`what` names the
 * page, or what else the caller frames).
 */
export function entriesOf(tiles: readonly PageTile[], what: string): TileEntry[] {
  const entries: TileEntry[] = [];
  for (const { tile, blob } of tiles) {
    const fault = maskFault(blob.format, blob.bytes.length);
    if (fault !== undefined) throw new MaskFormatError(blob.format, blob.bytes.length, fault);
    if (blob.bytes.every((byte) => byte === 0)) continue;
    const runs = runLengthOf(blob.bytes);
    entries.push(runs === undefined
      ? { id: tileIdOf(tile), format: TILE_RAW, payload: blob.bytes }
      : { id: tileIdOf(tile), format: TILE_RUNS, payload: runs });
  }
  entries.sort((a, b) => a.id - b.id);
  for (let i = 1; i < entries.length; i += 1) {
    if (entries[i]?.id === entries[i - 1]?.id) throw new RangeError('a tile was given twice for ' + what);
  }
  return entries;
}

/** The entries written from `at` (the caller made room for them), each a `tile_id`, a tile format, a length and the bytes. */
export function writeEntries(view: DataView, bytes: Uint8Array, at: number, entries: readonly TileEntry[]): void {
  let to = at;
  for (const { id, format, payload } of entries) {
    view.setUint32(to, id, true);
    view.setUint8(to + 4, format);
    view.setUint16(to + 5, payload.length, true);
    bytes.set(payload, to + ENTRY_HEADER_BYTES);
    to += ENTRY_HEADER_BYTES + payload.length;
  }
}

/** Decodes a received page. Never throws on its bytes; `page` is the caller's and must be 0 to 255. */
export function decodePage(page: number, bytes: Uint8Array, caps: PageCaps): Decoded {
  const read = readPage(page, bytes, caps);
  if (read.kind === 'refused') return read;
  return { kind: 'page', tiles: read.entries.map(({ tile, mask }) => ({ tile, blob: { format: MASK_FORMAT_VERSION, bytes: mask } })), refused: read.refused };
}

/** One accepted entry of a page as it was sent: its tile, its tile format and its payload (a caller may keep it so). */
export type PageEntry = { readonly tile: TileId; readonly format: number; readonly payload: Uint8Array };

export type DecodedEntries =
  | { readonly kind: 'page'; readonly entries: PageEntry[]; readonly refused: TileRefusals }
  | { readonly kind: 'refused'; readonly reason: PageRefusal };

/** `decodePage`'s checks and refusals, giving each accepted entry's bytes as sent instead of its mask. */
export function decodePageEntries(page: number, bytes: Uint8Array, caps: PageCaps): DecodedEntries {
  const read = readPage(page, bytes, caps);
  if (read.kind === 'refused') return read;
  return { kind: 'page', entries: read.entries.map(({ tile, format, payload }) => ({ tile, format, payload })), refused: read.refused };
}

/** The mask of one entry kept as sent; undefined for a tile format this version does not know or bytes that do not decode. */
export function maskOfEntry(format: number, payload: Uint8Array): Uint8Array | undefined {
  if (format === TILE_RAW) return payload.length === MASK_BYTES ? payload.slice() : undefined;
  return format === TILE_RUNS ? maskOfRuns(payload) : undefined;
}

export type ReadEntry = PageEntry & { readonly mask: Uint8Array };

function readPage(
  page: number,
  bytes: Uint8Array,
  caps: PageCaps,
): { readonly kind: 'page'; readonly entries: ReadEntry[]; readonly refused: TileRefusals } | { readonly kind: 'refused'; readonly reason: PageRefusal } {
  assertPage(page);
  if (bytes.length > caps.maxBytes) return { kind: 'refused', reason: 'over-cap' };
  if (bytes.length >= 1 && bytes[0] !== PAGE_FORMAT) return { kind: 'refused', reason: 'page-format' };
  if (bytes.length >= 2 && bytes[1] !== CELL_ZOOM) return { kind: 'refused', reason: 'cell-zoom' };
  if (bytes.length >= 3 && bytes[2] !== TILE_ZOOM) return { kind: 'refused', reason: 'tile-zoom' };
  // Damage after a whole header is counted and the rest read: no version can read it, so the next send may replace it. A
  // record shorter than the header is no page of format 1 at all, perhaps a later version's, so it is refused whole.
  if (bytes.length < HEADER_BYTES) return { kind: 'refused', reason: 'framing' };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint16(3, true);
  if (count > caps.maxTiles) return { kind: 'refused', reason: 'over-cap' };
  return readEntries(bytes, HEADER_BYTES, count, (tile) => pageOf(tile) === page);
}

/**
 * `count` entries from `start` to the end of `bytes`, each checked as a page's are; `belongs` refuses a tile of
 * another page (a caller's own framing may take any). Never throws on the bytes; an unknown tile format refuses the whole.
 */
export function readEntries(
  bytes: Uint8Array,
  start: number,
  count: number,
  belongs: (tile: TileId) => boolean,
): { readonly kind: 'page'; readonly entries: ReadEntry[]; readonly refused: TileRefusals } | { readonly kind: 'refused'; readonly reason: 'tile-format' } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const refused: Record<TileRefusal, number> = { framing: 0, length: 0, order: 0, page: 0, range: 0 };
  const entries: ReadEntry[] = [];
  let at = start;
  let last = -1;
  for (let n = 0; n < count; n += 1) {
    if (at + ENTRY_HEADER_BYTES > bytes.length) {
      refused.framing += 1;
      return { kind: 'page', entries, refused };
    }
    const id = view.getUint32(at, true);
    const format = view.getUint8(at + 4);
    const length = view.getUint16(at + 5, true);
    if (format !== TILE_RAW && format !== TILE_RUNS) return { kind: 'refused', reason: 'tile-format' };
    const from = at + ENTRY_HEADER_BYTES;
    if (from + length > bytes.length) {
      refused.framing += 1;
      return { kind: 'page', entries, refused };
    }
    at = from + length;
    if (id >= GRID_TILES * GRID_TILES) {
      refused.range += 1;
      continue;
    }
    const tile = tileOfId(id);
    if (!belongs(tile)) {
      refused.page += 1;
      continue;
    }
    if (id <= last) {
      refused.order += 1;
      continue;
    }
    last = id;
    const payload = bytes.slice(from, from + length);
    const mask = maskOfEntry(format, payload);
    if (mask === undefined) {
      refused.length += 1;
      continue;
    }
    entries.push({ tile, format, payload, mask });
  }
  if (at !== bytes.length) refused.framing += 1;
  return { kind: 'page', entries, refused };
}

/** The run-length code of a mask, or undefined when it is longer than the raw 8,192 bytes. One mask, one code. */
function runLengthOf(mask: Uint8Array): Uint8Array | undefined {
  const out = new Uint8Array(MASK_BYTES);
  let size = 0;
  let literalFrom = -1;
  const put = (kind: number, length: number): boolean => {
    if (size + 2 > MASK_BYTES) return false;
    const word = (kind << 14) | length;
    out[size] = word & 0xff;
    out[size + 1] = word >> 8;
    size += 2;
    return true;
  };
  const flush = (to: number): boolean => {
    if (literalFrom < 0) return true;
    if (!put(LITERAL, to - literalFrom) || size + (to - literalFrom) > MASK_BYTES) return false;
    out.set(mask.subarray(literalFrom, to), size);
    size += to - literalFrom;
    literalFrom = -1;
    return true;
  };
  let i = 0;
  while (i < MASK_BYTES) {
    const byte = mask[i];
    let run = 1;
    if (byte === 0x00 || byte === 0xff) while (i + run < MASK_BYTES && mask[i + run] === byte) run += 1;
    if (run >= RUN_MIN) {
      if (!flush(i) || !put(byte === 0 ? RUN_ZERO : RUN_FULL, run)) return undefined;
    } else if (literalFrom < 0) {
      literalFrom = i;
    }
    i += run;
  }
  if (!flush(MASK_BYTES)) return undefined;
  return out.slice(0, size);
}

/** Decodes a run-length payload, never past 8,192 bytes; undefined unless it gives exactly 8,192. */
function maskOfRuns(payload: Uint8Array): Uint8Array | undefined {
  const mask = new Uint8Array(MASK_BYTES);
  let size = 0;
  let at = 0;
  while (at < payload.length) {
    if (at + 2 > payload.length) return undefined;
    const word = (payload[at] ?? 0) | ((payload[at + 1] ?? 0) << 8);
    at += 2;
    const kind = word >> 14;
    const length = word & LENGTH_BITS;
    if (length === 0 || size + length > MASK_BYTES) return undefined;
    if (kind === RUN_FULL) mask.fill(0xff, size, size + length);
    else if (kind === LITERAL) {
      if (at + length > payload.length) return undefined;
      mask.set(payload.subarray(at, at + length), size);
      at += length;
    } else if (kind !== RUN_ZERO) return undefined;
    size += length;
  }
  return size === MASK_BYTES ? mask : undefined;
}
