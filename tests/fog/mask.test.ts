// The mask format and the port: the 8,192-byte blob, its format version, and the two
// assertions that stand between a coding mistake and a permanent reveal in the wrong tile.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { FogStore, MaskBlob, TileId } from '../../src/fog/index.ts';
import {
  GRID_TILES,
  InMemoryFogStore,
  MASK_BITS,
  MASK_BYTES,
  MASK_FORMAT_VERSION,
  MaskFormatError,
  emptyMask,
  greatCircleMetres,
  mask,
  maskBitIndex,
  maskBlobOf,
  maskHasBit,
  reveal,
  tileIdOf,
} from '../../src/fog/index.ts';
import { MANHATTAN, NULL_ISLAND } from './golden-vectors.ts';

const TILE = { x: 2411, y: 3080 };
// GV-2: the four tiles that meet at the grid origin. A fix there at r = 140 m touches all four,
// which is what makes it the vector for "one tile is unreadable and the other three are not".
const CORNER_NW = { x: 4095, y: 4095 };
const CORNER_NE = { x: 4096, y: 4095 };

test('the mask is 8,192 bytes of 65,536 bits, and an absent tile is a fogged tile', () => {
  const store = new InMemoryFogStore();
  assert.equal(MASK_BYTES, 8192);
  assert.equal(MASK_BITS, 256 * 256);

  const fogged = mask(store, TILE);
  assert.equal(fogged.length, MASK_BYTES);
  assert.equal(
    fogged.every((byte) => byte === 0),
    true,
    'an empty store is a fogged planet',
  );
  assert.equal(store.size, 0, 'reading must not create a row');
});

test('the bit layout is bit = local_y · 256 + local_x, LSB-first', () => {
  assert.equal(maskBitIndex(0, 0), 0);
  assert.equal(maskBitIndex(255, 0), 255);
  assert.equal(maskBitIndex(0, 1), 256);
  assert.equal(maskBitIndex(255, 255), 65535);
  assert.throws(() => maskBitIndex(256, 0), RangeError);
  assert.throws(() => maskBitIndex(0, -1), RangeError);

  const bytes = emptyMask();
  bytes[0] = 0x01;
  assert.equal(maskHasBit(bytes, 0, 0), true);
  assert.equal(maskHasBit(bytes, 1, 0), false);
});

test('every blob this engine writes carries the format version', () => {
  const store = new InMemoryFogStore();
  reveal(store, MANHATTAN, 50, greatCircleMetres);
  const blob = store.getMask(TILE);
  assert.ok(blob !== undefined);
  assert.equal(blob.format, MASK_FORMAT_VERSION);
  assert.equal(blob.bytes.length, MASK_BYTES);
  assert.equal(tileIdOf(TILE), 25233771);
});

test('a blob this build cannot read is a typed error, and nothing is written', () => {
  const store = new InMemoryFogStore();
  reveal(store, MANHATTAN, 50, greatCircleMetres);
  const before = mask(store, TILE);

  // A future format, exactly as the store would hand it over: (format, bytes) from the row.
  const future = {
    getMask: () => ({ format: MASK_FORMAT_VERSION + 1, bytes: emptyMask() }),
    putMask: () => {
      throw new Error('reveal must not write after an unreadable blob');
    },
  };
  assert.throws(() => reveal(future, MANHATTAN, 50, greatCircleMetres), MaskFormatError);
  assert.throws(() => mask(future, TILE), (error: unknown) => {
    assert.ok(error instanceof MaskFormatError);
    // The two faults are told apart, so a caller can branch on which one it met.
    assert.equal(error.fault, 'format');
    assert.equal(error.format, MASK_FORMAT_VERSION + 1);
    assert.equal(error.byteLength, MASK_BYTES);
    return true;
  });

  // A blob of the right version but the wrong length is unreadable too: the length is a CHECK in
  // the store, so bytes that reach here at another length are corruption.
  const short = { getMask: () => ({ format: MASK_FORMAT_VERSION, bytes: new Uint8Array(100) }) };
  assert.throws(() => mask(short, TILE), (error: unknown) => {
    assert.ok(error instanceof MaskFormatError);
    assert.equal(error.fault, 'length');
    assert.equal(error.byteLength, 100);
    return true;
  });
  assert.throws(() => maskBlobOf(new Uint8Array(100)), MaskFormatError);

  assert.deepEqual(mask(store, TILE), before, 'the readable store is untouched');
});

test('one unreadable tile in a disc means not one bit of it is written', () => {
  // The failure this rules out: a fix at a tile corner where tile A is readable and tile B
  // is a format this build does not know. An engine that wrote as it went would commit A's bits and
  // then throw — and the reveal rule forbids clearing them, so the partial reveal is permanent.
  const backing = new InMemoryFogStore();
  const seeded = emptyMask();
  seeded[0] = 0x01;
  backing.putMask(CORNER_NW, maskBlobOf(seeded));
  const before = mask(backing, CORNER_NW);

  const reads: number[] = [];
  const writes: TileId[] = [];
  let handedOut: Uint8Array | undefined;
  const store: FogStore = {
    getMask: (tile: TileId): MaskBlob | undefined => {
      reads.push(tileIdOf(tile));
      if (tileIdOf(tile) === tileIdOf(CORNER_NE)) {
        return { format: MASK_FORMAT_VERSION + 1, bytes: emptyMask() };
      }
      const blob = backing.getMask(tile);
      if (tileIdOf(tile) === tileIdOf(CORNER_NW)) handedOut = blob?.bytes;
      return blob;
    },
    putMask: (tile: TileId, blob: MaskBlob): void => {
      writes.push(tile);
      backing.putMask(tile, blob);
    },
  };

  assert.throws(() => reveal(store, NULL_ISLAND, 140, greatCircleMetres), MaskFormatError);

  // The test only means something if the readable tile was read, and OR'd, before the throw.
  assert.ok(
    reads.indexOf(tileIdOf(CORNER_NW)) >= 0 &&
      reads.indexOf(tileIdOf(CORNER_NW)) < reads.indexOf(tileIdOf(CORNER_NE)),
    'the readable tile is reached first: ' + reads.join(', '),
  );
  assert.deepEqual(writes, [], 'no tile may be handed to the store when another cannot be read');
  // The aliasing half, stated on the array the store handed out rather
  // than borrowed from the assertion below. That one sees an in-place OR only because
  // InMemoryFogStore.getMask returns its own array; a store that copies on read, as the SQLite
  // adapter necessarily does, would hide it from that assertion, which is why this one exists.
  assert.deepEqual(handedOut, before, 'the engine never edits an array the store handed it');
  assert.deepEqual(mask(backing, CORNER_NW), before, 'the readable tile is byte-identical');
  assert.equal(backing.size, 1, 'and no new row appeared');
});

test('the store copies the bytes it is given, as the SQLite adapter necessarily will', () => {
  // The two adapters the swap contract calls conformance-equivalent must not differ in aliasing.
  const store = new InMemoryFogStore();
  const bytes = emptyMask();
  bytes[0] = 0x01;
  store.putMask(TILE, maskBlobOf(bytes));
  bytes[1] = 0xff;
  assert.equal(mask(store, TILE)[1], 0, 'a caller reusing its buffer cannot reach into the store');
  assert.equal(mask(store, TILE)[0], 0x01);
});

test('the port asserts the tile range before it encodes tile_id', () => {
  const store = new InMemoryFogStore();
  const blob = maskBlobOf(emptyMask());
  // tile_y·8192 + tile_x is dense, so x = 8192 is a VALID id for tile (0, tile_y+1) — the one
  // case no CHECK on the id alone can see.
  assert.throws(() => store.putMask({ x: GRID_TILES, y: 3080 }, blob), RangeError);
  assert.throws(() => store.getMask({ x: -1, y: 3080 }), RangeError);
  assert.throws(() => store.putMask({ x: 2411, y: GRID_TILES }, blob), RangeError);
  assert.throws(() => store.putMask(TILE, { format: 2, bytes: emptyMask() }), MaskFormatError);
  assert.equal(store.size, 0);
});

test('a read cannot mutate what the store holds', () => {
  const store = new InMemoryFogStore();
  reveal(store, MANHATTAN, 50, greatCircleMetres);
  const copy = mask(store, TILE);
  copy.fill(0xff);
  const again = mask(store, TILE);
  assert.notDeepEqual(again, copy, 'the render path holds a copy, never the stored array');

  let bits = 0;
  for (const byte of again) {
    for (let offset = 0; offset < 8; offset += 1) if ((byte & (1 << offset)) !== 0) bits += 1;
  }
  assert.equal(bits, 37, 'GV-3: the 37 cells are still the only bits set');
});
