// The antimeridian and the grid's northern edge (the engine's half), against GV-13. This is the
// defect class the whole design is shaped around — a fix at longitude 180 used to write a
// permanent reveal into a different tile thousands of kilometres away, silently — so the expected
// values come from the golden vectors, not from this code.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  GRID_CELLS,
  InMemoryFogStore,
  cellCentre,
  cellYOfLat,
  greatCircleMetres,
  reveal,
} from '../../src/fog/index.ts';
import {
  NEAR_POLE_CLIPPED,
  NEAR_POLE_CONTROL,
  SEAM_AT_180,
  SEAM_AT_MINUS_180,
  SEAM_CELL_CENTRE_LON,
  SEAM_CELL_X,
  SEAM_EQUATOR_WEST,
  columnCentreLon,
  type Point,
} from './golden-vectors.ts';
import { cellKeys, extent, oracleDisc, revealedCells, shapeKeys, tileIds } from './oracle.ts';

const R = 140;
const SEAM_TILES = [33546240, 33554431, 33554432, 33562623];

function revealInto(store: InMemoryFogStore, at: Point, r: number): number[] {
  return tileIds(reveal(store, at, r, greatCircleMetres));
}

test('GV-13a · a fix just west of ±180 reveals one continuous disc across the seam', () => {
  const store = new InMemoryFogStore();
  const touched = revealInto(store, SEAM_EQUATOR_WEST, R);
  const cells = revealedCells(store);

  assert.equal(cells.length, 168);
  assert.deepEqual(touched, SEAM_TILES);
  // tile_x ∈ {8191, 0} and tile_y ∈ {4095, 4096}: both sides of the seam, and no third column.
  assert.deepEqual([...new Set(store.tiles().map((tile) => tile.x))].sort((a, b) => a - b), [0, 8191]);
  assert.deepEqual([...new Set(store.tiles().map((tile) => tile.y))].sort((a, b) => a - b), [4095, 4096]);

  // The seam disc, stated as the negative it is: no bit anywhere is outside the disc.
  for (const cell of cells) {
    const metres = greatCircleMetres(SEAM_EQUATOR_WEST, cellCentre(cell.cellX, cell.cellY));
    assert.ok(metres <= R, 'cell ' + cell.cellX + ',' + cell.cellY + ' is ' + metres + ' m away');
  }
  // And the disc is contiguous in x the short way round: columns run from near n-1 through 0.
  const columns = new Set(cells.map((cell) => cell.cellX));
  assert.equal(columns.has(0), true);
  assert.equal(columns.has(GRID_CELLS - 1), true);
});

test('GV-13b · longitude 180 and longitude −180 reveal the identical set', () => {
  const east = new InMemoryFogStore();
  const west = new InMemoryFogStore();
  const touchedEast = revealInto(east, SEAM_AT_180, R);
  const touchedWest = revealInto(west, SEAM_AT_MINUS_180, R);

  assert.equal(revealedCells(east).length, 164);
  assert.deepEqual(cellKeys(revealedCells(east)), cellKeys(revealedCells(west)));
  assert.deepEqual(touchedEast, SEAM_TILES);
  assert.deepEqual(touchedWest, SEAM_TILES);
});

test('GV-13c · the same fix translated west by one whole tile keeps its shape at the seam', () => {
  const here = new InMemoryFogStore();
  const touchedHere = revealInto(here, { lat: 0, lon: SEAM_CELL_CENTRE_LON }, R);
  const cellsHere = revealedCells(here);
  assert.equal(cellsHere.length, 166);
  assert.equal(touchedHere.length, 4);

  const movedColumn = SEAM_CELL_X - 256;
  const moved = new InMemoryFogStore();
  revealInto(moved, { lat: 0, lon: columnCentreLon(movedColumn) }, R);
  const cellsMoved = revealedCells(moved);
  assert.equal(cellsMoved.length, 166);
  assert.deepEqual(shapeKeys(cellsMoved, movedColumn), shapeKeys(cellsHere, SEAM_CELL_X));
});

test('GV-13d · the distance function needs no seam case', () => {
  const metres = greatCircleMetres({ lat: 0, lon: 179.999 }, { lat: 0, lon: -179.999 });
  assert.ok(Math.abs(metres - 222.3902) < 1e-3, 'across the seam the short way: ' + metres);
});

test('GV-13 · a disc at the top of the grid is clipped, not an error', () => {
  const store = new InMemoryFogStore();
  revealInto(store, NEAR_POLE_CLIPPED, R);
  const cells = revealedCells(store);
  const rows = extent(cells.map((cell) => cell.cellY));

  assert.equal(cellYOfLat(NEAR_POLE_CLIPPED.lat), 76, 'the fix itself is on row 76');
  assert.equal(cells.length, 22252);
  assert.equal(rows.min, 0, 'every revealed cell has cell_y >= 0');
  assert.equal(rows.max, 160);

  // The 450 cells the test plan says do not exist: candidates down to cell_y = -9 that the
  // unclipped disc would have contained. Counted with the independent oracle, which does not clip.
  const unclipped = oracleDisc(NEAR_POLE_CLIPPED, R);
  const offGrid = unclipped.filter((cell) => cell.cellY < 0);
  assert.equal(offGrid.length, 450);
  assert.equal(extent(offGrid.map((cell) => cell.cellY)).min, -9);
  assert.equal(unclipped.length - offGrid.length, 22252);
});

test('GV-13 control · the same r one row of latitude lower clips nothing', () => {
  const store = new InMemoryFogStore();
  revealInto(store, NEAR_POLE_CONTROL, R);
  const cells = revealedCells(store);
  const rows = extent(cells.map((cell) => cell.cellY));

  assert.equal(cells.length, 22244);
  assert.equal(rows.min, 3351);
  assert.equal(rows.max, 3518);
});
