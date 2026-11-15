// The reveal rule, as the spec states it:
//
//   For a position P and a radius r, every z21 cell **that exists** and whose **centre** satisfies
//   distance(P, centre) <= r is set. r is inclusive. Setting is an OR, so it is idempotent and
//   order-free, and nothing is ever cleared.
//
// Three properties that are not decoration:
//
//   1. Near the edge the comparison is a direct `<=` on the value the injected distance function
//      returns, never a recomputed bound — so the ±0.01 m assertions in the golden vectors test what
//      the code does. That holds for every candidate except the cells whose centres lie
//      within r − δ (`EDGE_BAND_M`) on the pinned sphere: those are set in whole runs with no call,
//      which every function inside the swap contract's 0.01 m band agrees on. The calls grow with r, not r².
//   2. Columns wrap and rows clip (`grid.ts`). A disc across ±180° is continuous; a
//      disc past the top of the grid simply ends, because those cells do not exist, and that is
//      not an error.
//   3. Nothing is written until every touched tile has been read and OR'd. A blob this build
//      cannot read raises out of here with no `putMask` made at all, because a partial reveal could
//      never be cleared (spec: mask format).
//
// The disc is ~164 cells at the equator and ~674 at 60° N for r = 140 m, across 1-4 z13 tiles
// (spec: grid); at 4,800 m it is up to ~390,000 cells across up to 16.

import { DISTANCE_RADIUS_M, EDGE_BAND_M } from './distance.ts';
import {
  GRID_CELLS,
  GRID_TILES,
  cellXOfLon,
  cellYOfLat,
  latOfCellYCentre,
  lonOfCellXCentre,
} from './grid.ts';
import { emptyMask, maskBitIndex, maskBlobOf, readMaskBytes, setMaskRun } from './mask.ts';
import type { Distance, FogRead, FogStore, LatLon, TileId } from './types.ts';

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

type Touched = { readonly tile: TileId; readonly bytes: Uint8Array; changed: boolean };

function loadTile(read: FogRead, tile: TileId): Touched {
  const stored = readMaskBytes(read.getMask(tile));
  // A copy: the engine never edits bytes a store is holding, so a delivery that throws part way
  // through leaves the store exactly as it was.
  return { tile, bytes: stored === undefined ? emptyMask() : stored.slice(), changed: false };
}

/** The tile a wrapped column of a row lies in, loaded once per call. */
function touchedTile(read: FogRead, touched: Map<number, Touched>, tileY: number, column: number): Touched {
  // A grouping key for this call only. The authoritative encoding is `tileIdOf`, which the
  // store uses and which asserts the range first; nothing computed here reaches storage.
  const tileId = tileY * GRID_TILES + (column >> 8);
  let entry = touched.get(tileId);
  if (entry === undefined) {
    entry = loadTile(read, { x: column >> 8, y: tileY });
    touched.set(tileId, entry);
  }
  return entry;
}

/** Sets the raw columns `first` to `last` of `row` with no distance call, one tile at a time. */
function setRun(read: FogRead, touched: Map<number, Touched>, row: number, first: number, last: number): void {
  const tileY = row >> 8;
  const localY = row & 255;
  for (let raw = first; raw <= last; ) {
    // Columns wrap; a run across ±180° continues in tile 0 (`grid.ts`).
    const column = ((raw % GRID_CELLS) + GRID_CELLS) % GRID_CELLS;
    const fromX = column & 255;
    const toX = Math.min(255, fromX + (last - raw));
    const entry = touchedTile(read, touched, tileY, column);
    if (setMaskRun(entry.bytes, localY, fromX, toX)) entry.changed = true;
    raw += toX - fromX + 1;
  }
}

/**
 * Half-width in degrees of longitude of the part of row `rowLat` that lies within `r` of `atLat`,
 * solved from the haversine relation. Returns `null` when the row is out of reach.
 *
 * At r it is a window, not the rule: every candidate it produces is still tested with the injected
 * distance function. It is solved on the pinned sphere, and callers widen it by a whole cell,
 * which is metres against the 0.01 m band any substitute distance function has to stay inside
 * (spec: swap contract). At r − δ it is the rule's inside: every centre within it is set.
 */
function lonHalfWidthDeg(atLat: number, rowLat: number, r: number): number | null {
  const halfChord = Math.sin(r / (2 * DISTANCE_RADIUS_M));
  const halfDLat = ((rowLat - atLat) * DEG_TO_RAD) / 2;
  const sinHalfDLat = Math.sin(halfDLat);
  const remainder = halfChord * halfChord - sinHalfDLat * sinHalfDLat;
  if (remainder < 0) return null;
  const den = Math.cos(atLat * DEG_TO_RAD) * Math.cos(rowLat * DEG_TO_RAD);
  if (den <= 0) return 180;
  const sinHalfDLon = Math.sqrt(remainder / den);
  if (sinHalfDLon >= 1) return 180;
  return 2 * Math.asin(sinHalfDLon) * RAD_TO_DEG;
}

/**
 * ORs the disc of radius `r` around `at` into `store` and returns the z13 tiles whose bits
 * actually changed, by ascending `tile_id`.
 *
 * An empty result means the delivery set no new bit, so the caller can skip the store write. The
 * engine is stateless with respect to r: it is passed in per call, and r_max is the caller's
 * state, never engine state.
 */
export function reveal(store: FogStore, at: LatLon, r: number, distance: Distance): TileId[] {
  if (!Number.isFinite(r) || r < 0) {
    throw new RangeError('r must be a finite, non-negative number of metres');
  }
  const atLat = at.lat;
  const atLon = at.lon;
  const centreColumn = cellXOfLon(atLon);

  // |Δφ| <= r / R for any bearing, so this bounds the rows before any row work happens. One row
  // of margin, then clipped to the grid: rows outside it are cells that do not exist.
  const reachDeg = (r / DISTANCE_RADIUS_M) * RAD_TO_DEG;
  const northLat = Math.min(90, atLat + reachDeg);
  const southLat = Math.max(-90, atLat - reachDeg);
  const firstRow = Math.max(0, cellYOfLat(northLat) - 1);
  const lastRow = Math.min(GRID_CELLS - 1, cellYOfLat(southLat) + 1);

  const touched = new Map<number, Touched>();

  for (let row = firstRow; row <= lastRow; row += 1) {
    const rowLat = latOfCellYCentre(row);
    const halfWidthDeg = lonHalfWidthDeg(atLat, rowLat, r);

    let firstColumn: number;
    let lastColumn: number;
    // The inner run: raw columns whose centres are within r − δ, set with no call. Empty
    // unless solved below, and then strictly inside the outer window, so the loop below skips it whole.
    // NaN equals no column, so with no run the loop below tests every candidate as before.
    let innerFirst = Number.NaN;
    let innerLast = Number.NaN;
    if (halfWidthDeg === null) {
      // Out of reach by the window, but the window is not the rule — test the nearest cells in
      // the row anyway and let the distance predicate decide.
      firstColumn = centreColumn - 1;
      lastColumn = centreColumn + 1;
    } else {
      firstColumn = Math.floor(((atLon - halfWidthDeg + 180) / 360) * GRID_CELLS) - 1;
      lastColumn = Math.floor(((atLon + halfWidthDeg + 180) / 360) * GRID_CELLS) + 1;
      if (lastColumn - firstColumn + 1 >= GRID_CELLS) {
        // Where the window spans the world (the cases that also return 180°), every candidate is tested.
        firstColumn = 0;
        lastColumn = GRID_CELLS - 1;
      } else if (r > EDGE_BAND_M) {
        const innerHalfDeg = lonHalfWidthDeg(atLat, rowLat, r - EDGE_BAND_M);
        if (innerHalfDeg !== null) {
          // A centre is (raw + 0.5) cells from the west edge, so it lies within the half-width when raw
          // is between these two. The distance grows with |Δλ| up to 180°, so every one is within r − δ.
          const first = Math.ceil(((atLon - innerHalfDeg + 180) / 360) * GRID_CELLS - 0.5);
          const last = Math.floor(((atLon + innerHalfDeg + 180) / 360) * GRID_CELLS - 0.5);
          if (first <= last) {
            innerFirst = first;
            innerLast = last;
            setRun(store, touched, row, first, last);
          }
        }
      }
    }

    const tileY = row >> 8;
    const localY = row & 255;

    for (let raw = firstColumn; raw <= lastColumn; raw += 1) {
      if (raw === innerFirst) {
        raw = innerLast;
        continue;
      }
      const column = ((raw % GRID_CELLS) + GRID_CELLS) % GRID_CELLS;
      if (distance(at, { lat: rowLat, lon: lonOfCellXCentre(column) }) > r) continue;

      const entry = touchedTile(store, touched, tileY, column);
      const bit = maskBitIndex(column & 255, localY);
      const byte = bit >> 3;
      const value = 1 << (bit & 7);
      if ((entry.bytes[byte] & value) !== 0) continue;
      entry.bytes[byte] |= value;
      entry.changed = true;
    }
  }

  const changed = [...touched.entries()]
    .filter(([, entry]) => entry.changed)
    .sort(([a], [b]) => a - b)
    .map(([, entry]) => entry);

  for (const entry of changed) store.putMask(entry.tile, maskBlobOf(entry.bytes));
  return changed.map((entry) => entry.tile);
}
