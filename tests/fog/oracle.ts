// A second implementation of the grid and the disc, written from the spec's grid section and the
// golden vectors rather than from `src/fog`. It exists so the engine's column logic and its
// clipping have something to disagree with, and so the count the golden vectors state for cells
// that do NOT exist (GV-13's 450 clipped candidates) can be asserted at all.
//
// **How independent it is, exactly** (the honest version of what this header used to claim). `oracleDisc` is not window-free: it uses a deliberately loose column window — 20 % margin
// plus two cells — and its *row* bound is the same |Δφ| ≤ r/R derivation `reveal.ts` uses. So it
// cross-checks the column logic and the clipping, not the row bound; if that derivation were
// wrong, both would be wrong the same way. It is not wrong — it is exact, and the code-reviewer
// re-derived 450 and cell_y = −9 independently with a provable bound.
//
// It is not the oracle for any published number. Where the test plan states a value, that value
// is the expectation and this file is only a cross-check: an expected value never comes from
// running the code under test.

import assert from 'node:assert/strict';

import type { InMemoryFogStore, TileId } from '../../src/fog/index.ts';

const N = 2097152;
const TILE = 256;

export type Cell = { readonly cellX: number; readonly cellY: number };

export function oracleCellX(lon: number): number {
  const raw = Math.floor(((lon + 180) / 360) * N);
  return ((raw % N) + N) % N;
}

export function oracleCellY(lat: number): number {
  const s = Math.sin((lat * Math.PI) / 180);
  return Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * N);
}

export function oracleCentreLon(cellX: number): number {
  return ((cellX + 0.5) / N) * 360 - 180;
}

export function oracleCentreLat(cellY: number): number {
  return (Math.atan(Math.sinh(Math.PI - (2 * Math.PI * (cellY + 0.5)) / N)) * 180) / Math.PI;
}

export function oracleDistance(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
): number {
  const radius = 6371008.8;
  const rad = Math.PI / 180;
  const lat1 = a.lat * rad;
  const lat2 = b.lat * rad;
  const sinHalfDLat = Math.sin((lat2 - lat1) / 2);
  const sinHalfDLon = Math.sin(((b.lon - a.lon) * rad) / 2);
  const h =
    sinHalfDLat * sinHalfDLat + Math.cos(lat1) * Math.cos(lat2) * sinHalfDLon * sinHalfDLon;
  return 2 * radius * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/**
 * Every cell centre within `r` of `at`, **without clipping in y** — so rows off the top or bottom
 * of the grid come back too, which is how the "these cells do not exist" count is measured.
 * Columns still wrap, because there is no off-grid x.
 */
export function oracleDisc(at: { lat: number; lon: number }, r: number): Cell[] {
  const reachDeg = ((r / 6371008.8) * 180) / Math.PI;
  const firstRow = oracleCellY(Math.min(90, at.lat + reachDeg)) - 2;
  const lastRow = oracleCellY(Math.max(-90, at.lat - reachDeg)) + 2;
  const cells: Cell[] = [];
  for (let cellY = firstRow; cellY <= lastRow; cellY += 1) {
    const rowLat = oracleCentreLat(cellY);
    const cosRow = Math.cos((rowLat * Math.PI) / 180);
    const spanDeg = cosRow <= 0 ? 180 : (reachDeg / cosRow) * 1.2;
    const columns = Math.ceil((spanDeg / 360) * N) + 2;
    const centreColumn = Math.floor(((at.lon + 180) / 360) * N);
    for (let raw = centreColumn - columns; raw <= centreColumn + columns; raw += 1) {
      const cellX = ((raw % N) + N) % N;
      const centre = { lat: rowLat, lon: oracleCentreLon(cellX) };
      if (oracleDistance(at, centre) <= r) cells.push({ cellX, cellY });
    }
  }
  return cells;
}

/**
 * `oracleDisc` as masks, by tile id, clipped to the grid: what a store holding exactly that disc holds. At
 * 4,800 m a disc is about 390,000 cells, too many to compare as sorted keys, so the comparison is per byte.
 */
export function oracleMasks(at: { lat: number; lon: number }, r: number): Map<number, Uint8Array> {
  const masks = new Map<number, Uint8Array>();
  for (const { cellX, cellY } of oracleDisc(at, r)) {
    if (cellY < 0 || cellY >= N) continue;
    const id = oracleTileId(Math.floor(cellX / TILE), Math.floor(cellY / TILE));
    let bytes = masks.get(id);
    if (bytes === undefined) {
      bytes = new Uint8Array((TILE * TILE) / 8);
      masks.set(id, bytes);
    }
    const bit = (cellY % TILE) * TILE + (cellX % TILE);
    bytes[bit >> 3] = (bytes[bit >> 3] ?? 0) | (1 << (bit & 7));
  }
  return masks;
}

/** A store's masks by tile id, read through the store's own read port. */
export function storeMasks(store: InMemoryFogStore): Map<number, Uint8Array> {
  const masks = new Map<number, Uint8Array>();
  for (const tile of store.tiles()) {
    const blob = store.getMask(tile);
    if (blob !== undefined) masks.set(oracleTileId(tile.x, tile.y), blob.bytes);
  }
  return masks;
}

/** The number of bits set in `a` and not in `b`, over every tile of `a`. 0 both ways is the same set. */
export function bitsMissingFrom(a: ReadonlyMap<number, Uint8Array>, b: ReadonlyMap<number, Uint8Array>): number {
  let missing = 0;
  for (const [id, bytes] of a) {
    const other = b.get(id);
    for (let i = 0; i < bytes.length; i += 1) {
      let only = (bytes[i] ?? 0) & ~(other?.[i] ?? 0);
      while (only !== 0) {
        missing += only & 1;
        only >>>= 1;
      }
    }
  }
  return missing;
}

/** Exactly `expected`: 0 cells missing and 0 extra. */
export function assertMasksAre(actual: ReadonlyMap<number, Uint8Array>, expected: ReadonlyMap<number, Uint8Array>, label: string): void {
  assert.equal(bitsMissingFrom(expected, actual), 0, label + ': cells left fogged');
  assert.equal(bitsMissingFrom(actual, expected), 0, label + ': cells revealed that no row reveals at its radius');
}

/** Every revealed cell in a store, decoded from the bit layout independently of `src/fog`. */
export function revealedCells(store: InMemoryFogStore): Cell[] {
  const cells: Cell[] = [];
  for (const tile of store.tiles()) {
    const blob = store.getMask(tile);
    if (blob === undefined) continue;
    for (let byte = 0; byte < blob.bytes.length; byte += 1) {
      const packed = blob.bytes[byte];
      if (packed === 0) continue;
      for (let offset = 0; offset < 8; offset += 1) {
        if ((packed & (1 << offset)) === 0) continue;
        const bit = byte * 8 + offset;
        cells.push({ cellX: tile.x * TILE + (bit & 255), cellY: tile.y * TILE + (bit >> 8) });
      }
    }
  }
  return cells;
}

export function cellKeys(cells: readonly Cell[]): string[] {
  return cells.map((cell) => cell.cellX + ':' + cell.cellY).sort();
}

/** Signed column offset the short way round, so a disc across the seam is still contiguous. */
export function columnDelta(cellX: number, anchorX: number): number {
  return (((cellX - anchorX) % N) + N + N / 2) % N - N / 2;
}

/**
 * The shape of a set of cells relative to `anchorX` and its own topmost row, so it survives a
 * translation east or west — the oracle for a disc's shape, and the seam's (GV-13c).
 */
export function shapeKeys(cells: readonly Cell[], anchorX: number): string[] {
  if (cells.length === 0) return [];
  const offsets = cells.map((cell) => ({
    dx: columnDelta(cell.cellX, anchorX),
    dy: cell.cellY,
  }));
  let minX = offsets[0]?.dx ?? 0;
  let minY = offsets[0]?.dy ?? 0;
  for (const offset of offsets) {
    if (offset.dx < minX) minX = offset.dx;
    if (offset.dy < minY) minY = offset.dy;
  }
  return offsets.map((offset) => offset.dx - minX + ':' + (offset.dy - minY)).sort();
}

export function extent(values: readonly number[]): { min: number; max: number } {
  let min = values[0] ?? 0;
  let max = values[0] ?? 0;
  for (const value of values) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return { min, max };
}

/**
 * `tile_id = tile_y * 8192 + tile_x` (spec: grid), oracle-side. One copy, because the encoding
 * is dense: every wrong id is a valid id, so a transcription slip relocates a tile silently (it
 * had once been re-inlined in three more places).
 */
export function oracleTileId(tileX: number, tileY: number): number {
  return tileY * 8192 + tileX;
}

export function tileIds(tiles: readonly TileId[]): number[] {
  return tiles.map((tile) => oracleTileId(tile.x, tile.y)).sort((a, b) => a - b);
}
