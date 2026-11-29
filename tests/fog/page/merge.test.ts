// The merge (spec, section 8): OR's properties on random masks, and the two calls a sync makes with a page, against the
// store in memory of helpers.ts: a record received, a page built to send.
//
// Every expected value is the spec's, never read back from running this code. Masks are seeded random.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MASK_BYTES, buildSend, decodePage, encodePage, mergeMask, pendingPages, receiveRecord, tileIdOf } from '../../../src/fog/index.ts';
import {
  A,
  C,
  CAPS,
  D,
  MemorySyncStore,
  OFF_PAGE,
  PAGE,
  blob,
  emptyBytes,
  fullBytes,
  mulberry32,
  noiseBytes,
  oneCellBytes,
  pageBytes,
  rawEntry,
  sparseBytes,
} from './helpers.ts';

const SEEDS = 200;
const BASE_SEED = 0x5eed_1394;
const FIELDS = Uint8Array.from([7, 7]);
const NO_REFUSAL = { framing: 0, length: 0, order: 0, page: 0, range: 0 };

function or(a: Uint8Array, b: Uint8Array): Uint8Array {
  return a.map((byte, i) => byte | (b[i] ?? 0));
}

/** True when every bit of `inner` is set in `outer`. */
function within(inner: Uint8Array, outer: Uint8Array): boolean {
  return inner.every((byte, i) => (byte & ~(outer[i] ?? 0)) === 0);
}

test('OR is commutative, associative and idempotent, empty is its identity, and it holds both', () => {
  for (let seed = 0; seed < SEEDS; seed += 1) {
    const rng = mulberry32(BASE_SEED + seed);
    const [a, b, c] = [0, 1, 2].map(() => sparseBytes(rng, Math.floor(rng() * 2000))) as [Uint8Array, Uint8Array, Uint8Array];
    const at = 'seed ' + seed;
    assert.deepEqual(mergeMask(a, b), mergeMask(b, a), at + ': commutative');
    assert.deepEqual(mergeMask(mergeMask(a, b), c), mergeMask(a, mergeMask(b, c)), at + ': associative');
    assert.deepEqual(mergeMask(a, a), a, at + ': idempotent');
    assert.deepEqual(mergeMask(a, emptyBytes()), a, at + ': empty remote');
    assert.deepEqual(mergeMask(emptyBytes(), a), a, at + ': empty local');
    assert.deepEqual(mergeMask(undefined, a), a, at + ': no local row');
    const ab = mergeMask(a, b);
    assert.ok(within(a, ab) && within(b, ab), at + ': holds both');
    assert.deepEqual(ab, or(a, b), at + ': exactly the OR');
    assert.equal(ab.length, MASK_BYTES);
  }
  // The inputs are never changed in place: the store's bytes and the record's bytes stay as they were.
  const local = oneCellBytes(3, 3);
  const remote = oneCellBytes(4, 4);
  mergeMask(local, remote);
  assert.deepEqual(local, oneCellBytes(3, 3));
  assert.deepEqual(remote, oneCellBytes(4, 4));
});

test('a record received ORs into the store, never un-clears, and gives the store its fields', () => {
  for (let seed = 0; seed < 20; seed += 1) {
    const rng = mulberry32(BASE_SEED + 1000 + seed);
    const store = new MemorySyncStore();
    const localA = sparseBytes(rng, 500);
    const localC = sparseBytes(rng, 500);
    store.reveal(A, localA);
    store.reveal(C, localC);
    const remoteA = sparseBytes(rng, 500);
    const remoteD = sparseBytes(rng, 500);
    const record = pageBytes([rawEntry(A, remoteA), rawEntry(D, remoteD)]);
    assert.deepEqual(receiveRecord(store, PAGE, record, FIELDS, CAPS), { kind: 'merged', tiles: 2, refused: NO_REFUSAL, changed: [A, D] });
    assert.deepEqual(store.getMask(A)?.bytes, or(localA, remoteA), 'seed ' + seed);
    assert.deepEqual(store.getMask(C)?.bytes, localC, 'a tile the record lacks is untouched');
    assert.deepEqual(store.getMask(D)?.bytes, remoteD);
    assert.deepEqual(store.serverFieldsOf(PAGE), FIELDS);
    // The same record again changes nothing.
    assert.deepEqual(receiveRecord(store, PAGE, record, FIELDS, CAPS), { kind: 'merged', tiles: 2, refused: NO_REFUSAL, changed: [] });
    assert.deepEqual(store.getMask(A)?.bytes, or(localA, remoteA));
  }
});

test('a refused page writes nothing and gives no fields; a refused tile leaves the rest merged', () => {
  const store = new MemorySyncStore();
  const local = oneCellBytes(9, 9);
  store.reveal(A, local);
  const unknown = pageBytes([rawEntry(A, fullBytes())], { format: 2 });
  assert.deepEqual(receiveRecord(store, PAGE, unknown, FIELDS, CAPS), { kind: 'held', reason: 'page-format' });
  assert.deepEqual(store.getMask(A)?.bytes, local);
  assert.equal(store.serverFieldsOf(PAGE), undefined, 'kept on the server, not merged: no fields stored');

  const mixed = pageBytes([rawEntry(A, fullBytes()), rawEntry(OFF_PAGE, fullBytes()), rawEntry(D, fullBytes())]);
  const outcome = receiveRecord(store, PAGE, mixed, FIELDS, CAPS);
  assert.deepEqual(outcome, { kind: 'merged', tiles: 2, refused: { ...NO_REFUSAL, page: 1 }, changed: [A, D] });
  assert.deepEqual(store.getMask(A)?.bytes, fullBytes());
  assert.deepEqual(store.getMask(D)?.bytes, fullBytes());
  assert.equal(store.getMask(OFF_PAGE), undefined, 'the tile not on its page is not written');
});

test('a page with a tile format this version does not know is held: no tile merged, and it is not built or sent', () => {
  const store = new MemorySyncStore();
  const local = oneCellBytes(9, 9);
  store.reveal(A, local);
  const newer = { id: tileIdOf(D), format: 3, payload: fullBytes() };
  const record = pageBytes([rawEntry(A, fullBytes()), newer]);
  assert.deepEqual(receiveRecord(store, PAGE, record, FIELDS, CAPS), { kind: 'held', reason: 'tile-format' });
  assert.deepEqual(store.getMask(A)?.bytes, local, 'not even the readable tile is merged');
  assert.equal(store.getMask(D), undefined);
  assert.equal(store.serverFieldsOf(PAGE), undefined, 'kept on the server, not merged: no fields stored');
  assert.deepEqual(store.heldPages(), [PAGE], 'the store is told to hold the page');
  // A new clear on the page waits in the outbox: a held page is neither built nor sent, so a send with no fields
  // never overwrites the page this version cannot read.
  store.reveal(C, fullBytes());
  assert.equal(buildSend(store, PAGE, CAPS), undefined);
  assert.deepEqual(pendingPages(store), []);
  assert.deepEqual(store.syncPending().map(({ tile }) => tileIdOf(tile)), [tileIdOf(A), tileIdOf(C)]);
  // A version that reads the server's page lifts the hold; the page is built again with its fields.
  receiveRecord(store, PAGE, pageBytes([rawEntry(A, fullBytes())]), FIELDS, CAPS);
  assert.deepEqual(store.heldPages(), []);
  const out = buildSend(store, PAGE, CAPS);
  assert.ok(out !== undefined && out.kind === 'send');
  assert.deepEqual(out.builtWith, FIELDS);
});

test('a page to send is built from local rows of that page only, with its pending revs and stored fields', () => {
  const store = new MemorySyncStore();
  assert.equal(buildSend(store, PAGE, CAPS), undefined, 'nothing pending, nothing to send');
  const rng = mulberry32(BASE_SEED + 2000);
  const a = sparseBytes(rng, 100);
  const d = sparseBytes(rng, 100);
  store.reveal(A, a);
  store.reveal(D, d);
  store.reveal(OFF_PAGE, fullBytes());
  store.reveal(A, oneCellBytes(0, 0));
  assert.deepEqual(pendingPages(store), [PAGE, 200]);

  const out = buildSend(store, PAGE, CAPS);
  assert.ok(out !== undefined && out.kind === 'send');
  assert.equal(out.page, PAGE);
  assert.equal(out.builtWith, undefined, 'a page never received is sent with no fields');
  const expected = encodePage(PAGE, [{ tile: D, blob: blob(d) }, { tile: A, blob: blob(or(a, oneCellBytes(0, 0))) }], CAPS);
  assert.ok(expected.kind === 'page');
  assert.deepEqual(out.bytes, expected.bytes);
  assert.deepEqual(out.sent.map(({ tile, rev }) => [tileIdOf(tile), rev]), [[tileIdOf(A), 4], [tileIdOf(D), 2]]);

  // After a receive, the page is built with the fields it stored, and a tile the server holds whole is not pending.
  receiveRecord(store, PAGE, pageBytes([rawEntry(D, d)]), FIELDS, CAPS);
  const again = buildSend(store, PAGE, CAPS);
  assert.ok(again !== undefined && again.kind === 'send');
  assert.deepEqual(again.builtWith, FIELDS);
  assert.deepEqual(again.sent.map(({ tile }) => tileIdOf(tile)), [tileIdOf(A)]);
  const decoded = decodePage(PAGE, again.bytes, CAPS);
  assert.ok(decoded.kind === 'page');
  assert.deepEqual(
    decoded.tiles.map(({ tile }) => tileIdOf(tile)),
    [tileIdOf(A), tileIdOf(D)],
    'every local tile of the page, pending or not; none of page 200',
  );
});

test('a page over the caller\'s cap is reported, not cut', () => {
  const store = new MemorySyncStore();
  const rng = mulberry32(BASE_SEED + 3000);
  for (let n = 0; n < 111; n += 1) store.reveal({ x: 11 + 16 * n, y: 3080 }, noiseBytes(rng));
  const out = buildSend(store, PAGE, CAPS);
  assert.ok(out !== undefined && out.kind === 'over-cap');
  assert.equal(out.tiles, 111);
  assert.equal(out.page, PAGE);
  // The same tiles under a larger cap are sent.
  const sent = buildSend(store, PAGE, { maxBytes: 1_000_000, maxTiles: CAPS.maxTiles });
  assert.ok(sent !== undefined && sent.kind === 'send');
});

test('damage inside a page of a known format is merged and counted; a record under the header is held', () => {
  const store = new MemorySyncStore();
  // A page cut inside its second entry: the first tile merges and the fields are stored, so the next send rewrites the
  // page from local rows. The cut bytes are damage no version can read, so holding the page would stop it for good.
  const whole = pageBytes([rawEntry(A, oneCellBytes(1, 1)), rawEntry(C, fullBytes())]);
  const outcome = receiveRecord(store, PAGE, whole.subarray(0, whole.length - 10), FIELDS, CAPS);
  assert.deepEqual(outcome, { kind: 'merged', tiles: 1, refused: { ...NO_REFUSAL, framing: 1 }, changed: [A] });
  assert.deepEqual(store.serverFieldsOf(PAGE), FIELDS);
  assert.deepEqual(store.heldPages(), []);
  // Under 5 bytes no encoder wrote it: held whole, nothing written, nothing sent over it.
  store.reveal(D, fullBytes());
  assert.deepEqual(receiveRecord(store, PAGE, Uint8Array.from([1, 21]), Uint8Array.from([8]), CAPS), { kind: 'held', reason: 'framing' });
  assert.deepEqual(store.heldPages(), [PAGE]);
  assert.equal(buildSend(store, PAGE, CAPS), undefined);
});
