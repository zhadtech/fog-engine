// GV-1 and GV-12: the cell maths, against the hand-computed golden-vector tables. Expected values
// are transcribed from those tables; none of them was produced by running this engine.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  GRID_CELLS,
  MERCATOR_RADIUS_M,
  cellCentre,
  cellXOfLon,
  cellYOfLat,
  isOnGrid,
  maskBitIndex,
  tileIdOf,
  tileOfCell,
  tileOfId,
} from '../../src/fog/index.ts';
import {
  FAR_OFF_GRID_LAT,
  GRID_LIMIT_IN_GRID_LAT,
  GRID_LIMIT_OFF_GRID_LAT,
  GV1_CELL_IDENTITY,
  SEAM_AT_180,
  SEAM_AT_MINUS_180,
  SEAM_CELL_CENTRE_LON,
  SEAM_CELL_X,
  columnCentreLon,
} from './golden-vectors.ts';

// The spec's grid: a z21 cell is 19.109 m at the equator and narrows with cos(lat). Written
// here from the formula so the widths in GV-1 are checked against arithmetic, not against code.
function cellWidthM(lat: number): number {
  return (2 * Math.PI * MERCATOR_RADIUS_M * Math.cos((lat * Math.PI) / 180)) / GRID_CELLS;
}

test('GV-1 · every point lands in the cell, tile, bit and byte the test plan states', () => {
  for (const row of GV1_CELL_IDENTITY) {
    const cellX = cellXOfLon(row.at.lon);
    const cellY = cellYOfLat(row.at.lat);
    assert.equal(cellX, row.cellX, row.name + ' cell_x');
    assert.equal(cellY, row.cellY, row.name + ' cell_y');

    const tile = tileOfCell(cellX, cellY);
    assert.equal(tileIdOf(tile), row.tileId, row.name + ' tile_id');
    assert.deepEqual(tileOfId(row.tileId), tile, row.name + ' tile_id decodes back');

    const localX = cellX & 255;
    const localY = cellY & 255;
    assert.equal(localX, row.localX, row.name + ' local_x');
    assert.equal(localY, row.localY, row.name + ' local_y');

    const bit = maskBitIndex(localX, localY);
    assert.equal(bit, row.bit, row.name + ' bit');
    assert.equal(bit >> 3, row.byte, row.name + ' byte');
    assert.equal(1 << (bit & 7), row.value, row.name + ' byte value');
  }
});

test('GV-1 · every cell centre round-trips to the same cell, and the cell width matches', () => {
  for (const row of GV1_CELL_IDENTITY) {
    const centre = cellCentre(row.cellX, row.cellY);
    assert.equal(cellXOfLon(centre.lon), row.cellX, row.name + ' centre round-trips in x');
    assert.equal(cellYOfLat(centre.lat), row.cellY, row.name + ' centre round-trips in y');
    // The table prints four decimals, so agreement to the printed digit is the assertion.
    assert.ok(
      Math.abs(cellWidthM(row.at.lat) - row.cellWidthM) < 5e-5,
      row.name + ' cell width: ' + cellWidthM(row.at.lat) + ' against ' + row.cellWidthM,
    );
  }
});

test('GV-12 · longitude wraps: 180 and −180 are the same column, and it is column 0', () => {
  assert.equal(cellXOfLon(SEAM_AT_180.lon), 0);
  assert.equal(cellXOfLon(SEAM_AT_MINUS_180.lon), 0);
  // Unwrapped this was 2 097 152, giving tile_x = 8192 — a valid id for a different tile.
  assert.ok(cellXOfLon(SEAM_AT_180.lon) < GRID_CELLS);
  // GV-13 prints the centre of column 2 097 146 to twelve decimals; the double carries more.
  assert.ok(Math.abs(columnCentreLon(SEAM_CELL_X) - SEAM_CELL_CENTRE_LON) < 1e-9);
  assert.equal(cellXOfLon(SEAM_CELL_CENTRE_LON), SEAM_CELL_X);
  assert.equal(cellXOfLon(columnCentreLon(SEAM_CELL_X)), SEAM_CELL_X);
});

test('GV-12 · latitude ends: the grid limit is the computed cell, never a decimal', () => {
  assert.equal(cellYOfLat(GRID_LIMIT_IN_GRID_LAT), 0);
  assert.equal(isOnGrid(cellYOfLat(GRID_LIMIT_IN_GRID_LAT)), true);
  assert.equal(cellYOfLat(GRID_LIMIT_OFF_GRID_LAT), -1);
  assert.equal(isOnGrid(cellYOfLat(GRID_LIMIT_OFF_GRID_LAT)), false);
  assert.equal(cellYOfLat(FAR_OFF_GRID_LAT), -71121);
  assert.equal(isOnGrid(cellYOfLat(FAR_OFF_GRID_LAT)), false);
});

test('an off-grid row can never be encoded into a tile id', () => {
  // The first line of defence the swap contract puts before the id: tile_y·8192 + tile_x is dense, so
  // an out-of-range value aliases onto a valid id for another tile rather than onto an error.
  assert.throws(() => tileOfCell(0, -1), RangeError);
  assert.throws(() => tileOfCell(0, GRID_CELLS), RangeError);
  assert.throws(() => tileIdOf({ x: 8192, y: 3080 }), RangeError);
  assert.throws(() => tileIdOf({ x: 0, y: 8192 }), RangeError);
  assert.equal(tileIdOf({ x: 8191, y: 8191 }), 67108863);
});
