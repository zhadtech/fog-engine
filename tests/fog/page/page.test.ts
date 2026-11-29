// The page codec (spec, section 7): page format 1 both ways, one code for one state, each refusal alone with the other
// tiles still read, and the caller's caps.
//
// Crafted pages are written by `pageBytes` in helpers.ts straight from the spec's byte list, never by the codec under
// test. Masks are seeded random where they are random, so a failure is reproducible from its seed.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MASK_FORMAT_VERSION, MaskFormatError, decodePage, decodePageEntries, encodePage, maskOfEntry, pageOf, tileIdOf } from '../../../src/fog/index.ts';
import type { Decoded, PageTile, TileId } from '../../../src/fog/index.ts';
import {
  A,
  C,
  CAPS,
  D,
  OFF_PAGE,
  PAGE,
  blob,
  discBytes,
  emptyBytes,
  fullBytes,
  mulberry32,
  noiseBytes,
  oneCellBytes,
  pageBytes,
  rawEntry,
  sparseBytes,
  token,
} from './helpers.ts';
import type { Entry } from './helpers.ts';

const SEEDS = 200;
const BASE_SEED = 0x5eed_0394;
const HEADER = 5;
const ENTRY_HEADER = 7;
const REASONS = ['framing', 'length', 'order', 'page', 'range'];

function encoded(page: number, tiles: readonly PageTile[]): Uint8Array {
  const result = encodePage(page, tiles, CAPS);
  assert.equal(result.kind, 'page');
  return result.kind === 'page' ? result.bytes : new Uint8Array();
}

function read(page: number, bytes: Uint8Array): Extract<Decoded, { kind: 'page' }> {
  const result = decodePage(page, bytes, CAPS);
  assert.equal(result.kind, 'page', 'the page is read');
  if (result.kind !== 'page') throw new Error('unreachable');
  return result;
}

function asIds(tiles: readonly PageTile[]): Array<[number, number[]]> {
  return tiles.map(({ tile, blob: b }) => {
    assert.equal(b.format, MASK_FORMAT_VERSION);
    return [tileIdOf(tile), Array.from(b.bytes)];
  });
}

function noRefusals(): Record<string, number> {
  return { framing: 0, length: 0, order: 0, page: 0, range: 0 };
}

test('a tile\'s page is (tile_x mod 16) * 16 + (tile_y mod 16), over the whole grid', () => {
  assert.equal(pageOf(A), PAGE);
  assert.equal(pageOf(C), PAGE);
  assert.equal(pageOf(D), PAGE);
  assert.equal(pageOf(OFF_PAGE), 200);
  assert.equal(pageOf({ x: 0, y: 0 }), 0);
  assert.equal(pageOf({ x: 8191, y: 8191 }), 255);
  assert.equal(pageOf({ x: 15, y: 0 }), 240);
  assert.throws(() => pageOf({ x: 8192, y: 0 }), RangeError);
  assert.throws(() => pageOf({ x: 0, y: -1 }), RangeError);
});

test('encode then decode is identity for full, empty, one-cell, disc and noise', () => {
  const rng = mulberry32(BASE_SEED);
  const shapes: Array<[string, Uint8Array]> = [
    ['full', fullBytes()],
    ['one-cell', oneCellBytes(37, 201)],
    ['disc', discBytes(100)],
    ['noise', noiseBytes(rng)],
  ];
  for (const [name, bytes] of shapes) {
    for (const tile of [A, C, D]) {
      const back = read(PAGE, encoded(PAGE, [{ tile, blob: blob(bytes) }]));
      assert.deepEqual(asIds(back.tiles), [[tileIdOf(tile), Array.from(bytes)]], name);
      assert.deepEqual(back.refused, noRefusals(), name);
    }
  }
  // All on one page at once, given out of order.
  const all: PageTile[] = [
    { tile: D, blob: blob(noiseBytes(rng)) },
    { tile: A, blob: blob(discBytes(60)) },
    { tile: C, blob: blob(oneCellBytes(0, 0)) },
  ];
  const back = read(PAGE, encoded(PAGE, all));
  assert.deepEqual(asIds(back.tiles), asIds([all[1], all[2], all[0]] as PageTile[]));
  // An empty mask is a fogged tile: it has no entry, and a page of it alone holds no tile.
  const empty = read(PAGE, encoded(PAGE, [{ tile: A, blob: blob(emptyBytes()) }]));
  assert.deepEqual(empty.tiles, []);
});

test('a full tile is 2 bytes, one cell 7 bytes, and noise goes raw at 8,192', () => {
  assert.equal(encoded(PAGE, [{ tile: A, blob: blob(fullBytes()) }]).length, HEADER + ENTRY_HEADER + 2);
  assert.equal(encoded(PAGE, [{ tile: A, blob: blob(oneCellBytes(100, 100)) }]).length, HEADER + ENTRY_HEADER + 7);
  const noise = encoded(PAGE, [{ tile: A, blob: blob(noiseBytes(mulberry32(BASE_SEED + 1))) }]);
  assert.equal(noise.length, HEADER + ENTRY_HEADER + 8192);
  assert.equal(noise[HEADER + 4], 1, 'tile format 1, raw');
  // The header: format 1, cell zoom 21, tile zoom 13, one tile; then the tile id, little-endian.
  const id = tileIdOf(A);
  assert.deepEqual(
    Array.from(noise.subarray(0, HEADER + 4)),
    [1, 21, 13, 1, 0, id & 0xff, (id >> 8) & 0xff, (id >> 16) & 0xff, id >>> 24],
  );
});

test('equal states give equal bytes, whatever the order or the empty tiles given', () => {
  for (let seed = 0; seed < SEEDS; seed += 1) {
    const rng = mulberry32(BASE_SEED + seed);
    const tiles: PageTile[] = [A, C, D].map((tile) => ({ tile, blob: blob(sparseBytes(rng, 1 + Math.floor(rng() * 300))) }));
    const once = encoded(PAGE, tiles);
    assert.deepEqual(encoded(PAGE, [tiles[2], tiles[0], tiles[1]] as PageTile[]), once, 'seed ' + seed);
    assert.deepEqual(encoded(PAGE, read(PAGE, once).tiles), once, 'seed ' + seed + ': decoded and encoded again');
    const withEmpty: PageTile[] = [tiles[0], tiles[1], { tile: D, blob: blob(emptyBytes()) }] as PageTile[];
    assert.deepEqual(encoded(PAGE, withEmpty), encoded(PAGE, [tiles[0], tiles[1]] as PageTile[]), 'seed ' + seed);
  }
});

test('each tile refusal alone is counted, carries no address, and the other tiles are still read', () => {
  const a = oneCellBytes(1, 1);
  const d = discBytes(40);
  const good = [rawEntry(A, a), rawEntry(D, d)];
  const goodIds = [[tileIdOf(A), Array.from(a)], [tileIdOf(D), Array.from(d)]];
  const runs = (bytes: number[]): Entry => ({ id: tileIdOf(C), format: 2, payload: Uint8Array.from(bytes) });
  const cases: Array<[string, string, Entry]> = [
    ['a tile_id past the grid', 'range', { id: 8192 * 8192, format: 1, payload: fullBytes() }],
    ['a tile not on this page', 'page', rawEntry(OFF_PAGE, fullBytes())],
    ['a duplicate', 'order', rawEntry(A, fullBytes())],
    ['raw, 8,191 bytes', 'length', { id: tileIdOf(C), format: 1, payload: new Uint8Array(8191) }],
    ['raw, 8,193 bytes', 'length', { id: tileIdOf(C), format: 1, payload: new Uint8Array(8193) }],
    ['runs short of 8,192', 'length', runs(token(1, 8191))],
    ['runs past 8,192', 'length', runs([...token(1, 8192), ...token(0, 1)])],
    ['a literal past its entry', 'length', runs([...token(0, 8190), ...token(2, 5), 1, 2])],
    ['a zero-length token', 'length', runs([...token(0, 0), ...token(1, 8192)])],
    ['a token of kind 3', 'length', runs([...token(3, 8192)])],
    ['half a token', 'length', runs([...token(1, 8192), 0])],
  ];
  for (const [why, reason, bad] of cases) {
    const back = read(PAGE, pageBytes([good[0] as Entry, bad, good[1] as Entry]));
    assert.deepEqual(asIds(back.tiles), goodIds, why);
    assert.deepEqual(back.refused, { ...noRefusals(), [reason]: 1 }, why);
    assert.deepEqual(Object.keys(back.refused).sort(), REASONS, why + ': reasons and counts only');
  }

  // Out of order: C before A. C is read, A is refused, D is read.
  const c = fullBytes();
  const outOfOrder = read(PAGE, pageBytes([rawEntry(C, c), rawEntry(A, a), rawEntry(D, d)]));
  assert.deepEqual(asIds(outOfOrder.tiles), [[tileIdOf(C), Array.from(c)], [tileIdOf(D), Array.from(d)]]);
  assert.deepEqual(outOfOrder.refused, { ...noRefusals(), order: 1 });

  // Framing: a count past the entries, an entry cut short, bytes after the last entry. What came before is still read.
  const short = read(PAGE, pageBytes(good, { count: 3 }));
  assert.deepEqual(asIds(short.tiles), goodIds);
  assert.deepEqual(short.refused, { ...noRefusals(), framing: 1 });
  const whole = pageBytes(good);
  const cut = read(PAGE, whole.subarray(0, whole.length - 1));
  assert.deepEqual(asIds(cut.tiles), [goodIds[0]]);
  assert.deepEqual(cut.refused, { ...noRefusals(), framing: 1 });
  const trailing = read(PAGE, Uint8Array.from([...whole, 0]));
  assert.deepEqual(asIds(trailing.tiles), goodIds);
  assert.deepEqual(trailing.refused, { ...noRefusals(), framing: 1 });
});

test('a record shorter than the 5-byte header, which no encoder writes, is refused whole as framing', () => {
  // A page with no tile is still 5 bytes (format, cell zoom, tile zoom, count 0); anything shorter is no page of format 1,
  // and may be a later version's record that keeps its bytes elsewhere, so it is refused like a format not known.
  for (const bytes of [[], [1], [1, 21], [1, 21, 13], [1, 21, 13, 0]]) {
    assert.deepEqual(decodePage(PAGE, Uint8Array.from(bytes), CAPS), { kind: 'refused', reason: 'framing' }, JSON.stringify(bytes));
  }
  assert.deepEqual(
    decodePage(PAGE, Uint8Array.from([2, 21]), CAPS),
    { kind: 'refused', reason: 'page-format' },
    'a format it does not know comes first',
  );
  assert.deepEqual(decodePage(PAGE, Uint8Array.from([1, 21, 13, 0, 0]), CAPS), { kind: 'page', tiles: [], refused: noRefusals() });
});

test('a page format, cell zoom, tile zoom or tile format this version does not know refuses the whole page', () => {
  const good = [rawEntry(A, fullBytes())];
  // A tile format is a version signal, not damage: the page is refused whole, so its tile is never overwritten.
  const newer = (format: number): Entry => ({ id: tileIdOf(C), format, payload: fullBytes() });
  const cases: Array<[string, Uint8Array]> = [
    ['page-format', pageBytes(good, { format: 2 })],
    ['cell-zoom', pageBytes(good, { cellZoom: 20 })],
    ['tile-zoom', pageBytes(good, { tileZoom: 14 })],
    ['page-format', Uint8Array.from([0])],
    ['tile-format', pageBytes([good[0] as Entry, newer(3), rawEntry(D, fullBytes())])],
    ['tile-format', pageBytes([newer(0)])],
    ['tile-format', pageBytes([good[0] as Entry, newer(255)])],
  ];
  for (const [reason, bytes] of cases) assert.deepEqual(decodePage(PAGE, bytes, CAPS), { kind: 'refused', reason });
});

test('a page over the byte cap or the tile cap is refused whole on receive, before any tile is decoded', () => {
  const big = new Uint8Array(CAPS.maxBytes + 1);
  big.set([1, 21, 13, 0, 0]);
  assert.deepEqual(decodePage(PAGE, big, CAPS), { kind: 'refused', reason: 'over-cap' });
  const many = pageBytes([rawEntry(A, fullBytes())], { count: CAPS.maxTiles + 1 });
  assert.deepEqual(decodePage(PAGE, many, CAPS), { kind: 'refused', reason: 'over-cap' });
  assert.throws(() => decodePage(256, pageBytes([]), CAPS), RangeError, 'a page number past 255 is the caller\'s bug');
});

test('a page over the byte cap or the tile cap is not encoded: never a cut tile', () => {
  const rng = mulberry32(BASE_SEED + 2);
  const onPage = (n: number): TileId => ({ x: 11 + 16 * (n % 512), y: 8 + 16 * Math.floor(n / 512) });
  const raw = Math.ceil(CAPS.maxBytes / (ENTRY_HEADER + 8192)) + 1;
  const noisy = Array.from({ length: raw }, (_, n) => ({ tile: onPage(n), blob: blob(noiseBytes(rng)) }));
  const overBytes = encodePage(PAGE, noisy, CAPS);
  assert.equal(overBytes.kind, 'over-cap');
  assert.ok(overBytes.kind === 'over-cap' && overBytes.bytes > CAPS.maxBytes);
  const full = fullBytes();
  const crowd = Array.from({ length: CAPS.maxTiles + 1 }, (_, n) => ({ tile: onPage(n), blob: blob(full) }));
  const overTiles = encodePage(PAGE, crowd, CAPS);
  assert.equal(overTiles.kind, 'over-cap');
  assert.ok(overTiles.kind === 'over-cap' && overTiles.tiles === CAPS.maxTiles + 1);
  assert.equal(encodePage(PAGE, crowd.slice(0, CAPS.maxTiles), CAPS).kind, 'page', 'at the cap it is sent');
});

test('the caps are the caller\'s: the same page is a page under one pair of caps and over another, both ways', () => {
  const tiles: PageTile[] = [A, C, D].map((tile) => ({ tile, blob: blob(fullBytes()) }));
  const bytes = encoded(PAGE, tiles);
  // Three full tiles: a 5-byte header and three entries of 7 + 2 bytes, 32 bytes in all.
  assert.equal(bytes.length, 32);
  const twoTiles = { maxBytes: 32, maxTiles: 2 };
  const fewBytes = { maxBytes: 31, maxTiles: 3 };
  const exact = { maxBytes: 32, maxTiles: 3 };
  assert.deepEqual(encodePage(PAGE, tiles, twoTiles), { kind: 'over-cap', bytes: 32, tiles: 3 });
  assert.deepEqual(encodePage(PAGE, tiles, fewBytes), { kind: 'over-cap', bytes: 32, tiles: 3 });
  assert.equal(encodePage(PAGE, tiles, exact).kind, 'page');
  assert.deepEqual(decodePage(PAGE, bytes, twoTiles), { kind: 'refused', reason: 'over-cap' });
  assert.deepEqual(decodePage(PAGE, bytes, fewBytes), { kind: 'refused', reason: 'over-cap' });
  assert.deepEqual(decodePageEntries(PAGE, bytes, twoTiles), { kind: 'refused', reason: 'over-cap' });
  assert.equal(decodePage(PAGE, bytes, exact).kind, 'page');
});

test('a page of more than 65,535 tiles is over the cap whatever the caller\'s caps, so its 16-bit count never wraps', () => {
  // 65,536 full tiles on page 0. With caps far above them, a wrapped count would write a page of 0 tiles whose bytes
  // still hold every entry: decoded, it would merge nothing, and the tiles acknowledged as sent would be lost.
  const wide = { maxBytes: 10_000_000, maxTiles: 1_000_000 };
  const full = blob(fullBytes());
  const tiles = Array.from({ length: 65_536 }, (_, n) => ({ tile: { x: 16 * (n % 512), y: 16 * Math.floor(n / 512) }, blob: full }));
  const over = encodePage(0, tiles, wide);
  // The kind first: a failed deep compare of a 589,829-byte page would build a diff too large to print.
  assert.equal(over.kind, 'over-cap');
  assert.deepEqual(over, { kind: 'over-cap', bytes: HEADER + 65_536 * (ENTRY_HEADER + 2), tiles: 65_536 });
  const most = encodePage(0, tiles.slice(0, 65_535), wide);
  assert.equal(most.kind, 'page', '65,535 tiles fit the count');
  if (most.kind !== 'page') return;
  assert.deepEqual(Array.from(most.bytes.subarray(3, 5)), [0xff, 0xff], 'the count is 65,535, every entry written');
  assert.equal(most.bytes.length, HEADER + 65_535 * (ENTRY_HEADER + 2));
});

test('a local tile not on the page, given twice, or unreadable is a bug: encode throws', () => {
  assert.throws(() => encodePage(PAGE, [{ tile: OFF_PAGE, blob: blob(fullBytes()) }], CAPS), RangeError);
  assert.throws(() => encodePage(PAGE, [{ tile: A, blob: blob(fullBytes()) }, { tile: A, blob: blob(fullBytes()) }], CAPS), RangeError);
  assert.throws(() => encodePage(PAGE, [{ tile: A, blob: { format: 2, bytes: fullBytes() } }], CAPS), MaskFormatError);
  assert.throws(() => encodePage(PAGE, [{ tile: A, blob: blob(new Uint8Array(10)) }], CAPS), MaskFormatError);
});

test('a page read as sent: each accepted entry keeps its tile format and payload, and decodes to the same mask', () => {
  const tiles: PageTile[] = [
    { tile: { x: 0, y: 0 }, blob: { format: MASK_FORMAT_VERSION, bytes: new Uint8Array(8192).fill(0xff) } },
    { tile: { x: 16, y: 0 }, blob: { format: MASK_FORMAT_VERSION, bytes: new Uint8Array(8192).map((_, i) => (i * 7) & 0xff) } },
  ];
  const page = encodePage(0, tiles, CAPS);
  assert.equal(page.kind, 'page');
  if (page.kind !== 'page') return;
  const entries = decodePageEntries(0, page.bytes, CAPS);
  const masks = decodePage(0, page.bytes, CAPS);
  assert.equal(entries.kind, 'page');
  assert.equal(masks.kind, 'page');
  if (entries.kind !== 'page' || masks.kind !== 'page') return;
  assert.deepEqual(entries.refused, masks.refused);
  assert.deepEqual(entries.entries.map((e) => e.format), [2, 1], 'the full tile as runs, the noisy one raw');
  for (const [i, entry] of entries.entries.entries()) {
    assert.deepEqual(entry.tile, masks.tiles[i]?.tile);
    assert.deepEqual(maskOfEntry(entry.format, entry.payload), masks.tiles[i]?.blob.bytes);
  }
  assert.equal(maskOfEntry(3, new Uint8Array(4)), undefined, 'a tile format this version does not know');
  const later = page.bytes.slice();
  later[0] = 2;
  assert.deepEqual(decodePageEntries(0, later, CAPS), { kind: 'refused', reason: 'page-format' });
});
