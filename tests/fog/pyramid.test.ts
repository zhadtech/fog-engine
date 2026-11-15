// The in-memory pyramid. There are no published golden vectors for the downsample, so the oracle
// is the rule itself, implemented here from its statement:
// the level keeps the mask's layout at a smaller side, and a parent pixel is the OR of its
// children — revealed wins, which is the only direction the reveal rule allows.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  InMemoryFogStore,
  MASK_FORMAT_VERSION,
  MaskFormatError,
  downsample,
  emptyMask,
  greatCircleMetres,
  maskBlobOf,
  pyramidBytes,
  pyramidSide,
  reveal,
} from '../../src/fog/index.ts';
import { MANHATTAN, OSLO } from './golden-vectors.ts';
import { revealedCells } from './oracle.ts';

const MANHATTAN_TILE = { x: 2411, y: 3080 };
const OSLO_TILE = { x: 4340, y: 2382 };

function setBit(bytes: Uint8Array, localX: number, localY: number): void {
  const bit = localY * 256 + localX;
  bytes[bit >> 3] |= 1 << (bit & 7);
}

function bitsSet(level: Uint8Array): number {
  let count = 0;
  for (const byte of level) {
    for (let offset = 0; offset < 8; offset += 1) if ((byte & (1 << offset)) !== 0) count += 1;
  }
  return count;
}

function hasPixel(level: Uint8Array, side: number, x: number, y: number): boolean {
  const bit = y * side + x;
  return (level[bit >> 3] & (1 << (bit & 7))) !== 0;
}

test('the levels are the sides and byte counts the renderer draws from', () => {
  assert.equal(pyramidSide(21), 256);
  assert.equal(pyramidSide(20), 128);
  assert.equal(pyramidSide(19), 64);
  assert.equal(pyramidSide(13), 1);
  assert.equal(pyramidBytes(21), 8192);
  assert.equal(pyramidBytes(20), 2048);
  assert.equal(pyramidBytes(19), 512);
  assert.equal(pyramidBytes(13), 1);
  assert.throws(() => pyramidSide(22), RangeError);
  assert.throws(() => pyramidSide(12), RangeError);
});

test('a tile with no row reduces to a fully fogged level at every zoom', () => {
  const store = new InMemoryFogStore();
  for (let cellZoom = 13; cellZoom <= 21; cellZoom += 1) {
    const level = downsample(store, MANHATTAN_TILE, cellZoom);
    assert.equal(level.length, pyramidBytes(cellZoom));
    assert.equal(bitsSet(level), 0);
  }
});

test('z21 is the mask itself, and a copy of it', () => {
  const store = new InMemoryFogStore();
  reveal(store, MANHATTAN, 50, greatCircleMetres);
  const level = downsample(store, MANHATTAN_TILE, 21);
  const blob = store.getMask(MANHATTAN_TILE);
  assert.ok(blob !== undefined);
  assert.deepEqual(level, blob.bytes);
  level.fill(0xff);
  assert.notDeepEqual(level, blob.bytes, 'the level is derived, so writing to it changes nothing');
});

test('a parent pixel is the OR of its children, at the four corners of the tile', () => {
  const bytes = emptyMask();
  setBit(bytes, 0, 0);
  setBit(bytes, 1, 0); // the same z20 parent as (0, 0): the OR case
  setBit(bytes, 255, 0);
  setBit(bytes, 0, 255);
  setBit(bytes, 255, 255);
  const store = new InMemoryFogStore();
  store.putMask(MANHATTAN_TILE, maskBlobOf(bytes));

  const z20 = downsample(store, MANHATTAN_TILE, 20);
  assert.equal(bitsSet(z20), 4, 'five cells, four parents');
  assert.equal(hasPixel(z20, 128, 0, 0), true);
  assert.equal(hasPixel(z20, 128, 127, 0), true);
  assert.equal(hasPixel(z20, 128, 0, 127), true);
  assert.equal(hasPixel(z20, 128, 127, 127), true);
  assert.equal(hasPixel(z20, 128, 1, 0), false);
  // Hand-computed from bit = y·128 + x, LSB-first: (127,127) is bit 16383, byte 2047, 0x80.
  assert.equal(z20[2047], 0x80);
  assert.equal(z20[0], 0x01);
  assert.equal(z20[15], 0x80);
  assert.equal(z20[2032], 0x01);

  // At z13 the whole tile is one pixel, and any revealed cell sets it.
  const z13 = downsample(store, MANHATTAN_TILE, 13);
  assert.equal(z13.length, 1);
  assert.equal(z13[0], 0x01);
});

test('every level agrees with the rule applied cell by cell to a real disc', () => {
  const store = new InMemoryFogStore();
  reveal(store, OSLO, 140, greatCircleMetres);
  const cells = revealedCells(store);
  assert.equal(cells.length, 674, 'GV-4: the Oslo disc is one tile of 674 cells');

  for (let cellZoom = 13; cellZoom <= 21; cellZoom += 1) {
    const side = pyramidSide(cellZoom);
    const shift = 21 - cellZoom;
    const expected = new Set<string>();
    for (const cell of cells) {
      expected.add(((cell.cellX & 255) >> shift) + ':' + ((cell.cellY & 255) >> shift));
    }
    const level = downsample(store, OSLO_TILE, cellZoom);
    assert.equal(bitsSet(level), expected.size, 'pixels at z' + cellZoom);
    for (let y = 0; y < side; y += 1) {
      for (let x = 0; x < side; x += 1) {
        assert.equal(hasPixel(level, side, x, y), expected.has(x + ':' + y), 'z' + cellZoom + ' pixel ' + x + ',' + y);
      }
    }
  }
});

test('an unreadable blob stops the downsample too', () => {
  const future = { getMask: () => ({ format: MASK_FORMAT_VERSION + 1, bytes: emptyMask() }) };
  assert.throws(() => downsample(future, MANHATTAN_TILE, 20), MaskFormatError);
});
