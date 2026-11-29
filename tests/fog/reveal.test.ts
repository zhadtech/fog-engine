// The reveal disc, against the hand-computed golden vectors GV-2…GV-8. Every expected count,
// extent, tile and byte below is transcribed from those tables, never produced by running this
// engine.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Distance } from '../../src/fog/index.ts';
import {
  EDGE_BAND_M,
  GRID_CELLS,
  InMemoryFogStore,
  MASK_BYTES,
  MERCATOR_RADIUS_M,
  cellCentre,
  cellXOfLon,
  cellYOfLat,
  greatCircleMetres,
  maskHasBit,
  reveal,
  tileIdOf,
} from '../../src/fog/index.ts';
import {
  GV1_CELL_IDENTITY,
  GV5_ORIGIN,
  GV5_TARGETS,
  GV6_LONDON,
  GV6_NEAREST_UNREVEALED,
  GV6_OUTERMOST_REVEALED,
  GV9_ORIGIN,
  GV9_TARGETS,
  MANHATTAN,
  NULL_ISLAND,
  OSLO,
  columnCentreLon,
  destinationEast,
  gv8Track,
  type Point,
} from './golden-vectors.ts';
import {
  bitsMissingFrom,
  cellKeys,
  extent,
  oracleDisc,
  oracleMasks,
  revealedCells,
  shapeKeys,
  storeMasks,
  tileIds,
} from './oracle.ts';

/** The app's walking radius, and the one every golden vector but GV-2 and GV-3 was computed at. */
const R = 140;

function point(name: string): Point {
  const row = GV1_CELL_IDENTITY.find((entry) => entry.name === name);
  if (row === undefined) throw new Error('no GV-1 row named ' + name);
  return row.at;
}

function revealInto(store: InMemoryFogStore, at: Point, r: number): number[] {
  return tileIds(reveal(store, at, r, greatCircleMetres));
}

function snapshot(store: InMemoryFogStore): Map<number, Uint8Array> {
  const taken = new Map<number, Uint8Array>();
  for (const tile of store.tiles()) {
    const blob = store.getMask(tile);
    if (blob !== undefined) taken.set(tileIdOf(tile), blob.bytes.slice());
  }
  return taken;
}

test('GV-2 · r = 30 m at the grid origin sets exactly four bits, one in each of four tiles', () => {
  const store = new InMemoryFogStore();
  const touched = revealInto(store, NULL_ISLAND, 30);

  // tile_id, tile x/y, cell x/y, local x/y, bit, byte, byte value — the test plan's table.
  const expected = [
    { tileId: 33550335, tile: { x: 4095, y: 4095 }, localX: 255, localY: 255, byte: 8191, value: 0x80 },
    { tileId: 33550336, tile: { x: 4096, y: 4095 }, localX: 0, localY: 255, byte: 8160, value: 0x01 },
    { tileId: 33558527, tile: { x: 4095, y: 4096 }, localX: 255, localY: 0, byte: 31, value: 0x80 },
    { tileId: 33558528, tile: { x: 4096, y: 4096 }, localX: 0, localY: 0, byte: 0, value: 0x01 },
  ];

  assert.deepEqual(touched, expected.map((row) => row.tileId));
  assert.equal(revealedCells(store).length, 4);

  for (const row of expected) {
    const blob = store.getMask(row.tile);
    assert.ok(blob !== undefined, 'tile ' + row.tileId + ' has a mask');
    assert.equal(blob.bytes.length, MASK_BYTES);
    assert.equal(blob.bytes[row.byte], row.value, 'tile ' + row.tileId + ' byte ' + row.byte);
    assert.equal(maskHasBit(blob.bytes, row.localX, row.localY), true);
    // "Every other byte of all four masks is 0x00."
    for (let byte = 0; byte < MASK_BYTES; byte += 1) {
      if (byte === row.byte) continue;
      assert.equal(blob.bytes[byte], 0, 'tile ' + row.tileId + ' byte ' + byte + ' must stay 0x00');
    }
  }
});

test('GV-2 · the count is a step function of r: 30.2 m turns the same fix into 12 cells', () => {
  const store = new InMemoryFogStore();
  revealInto(store, NULL_ISLAND, 30.2);
  assert.equal(revealedCells(store).length, 12);
});

test('GV-3 · r = 50 m in Manhattan reveals 37 cells in one tile, row extent by row extent', () => {
  const store = new InMemoryFogStore();
  const touched = revealInto(store, MANHATTAN, 50);
  assert.deepEqual(touched, [25233771]);

  const cells = revealedCells(store);
  assert.equal(cells.length, 37);

  const expectedRows = [
    { cellY: 788485, from: 617459, to: 617460 },
    { cellY: 788486, from: 617457, to: 617461 },
    { cellY: 788487, from: 617457, to: 617462 },
    { cellY: 788488, from: 617456, to: 617462 },
    { cellY: 788489, from: 617456, to: 617462 },
    { cellY: 788490, from: 617457, to: 617462 },
    { cellY: 788491, from: 617458, to: 617461 },
  ];
  const byRow = new Map<number, number[]>();
  for (const cell of cells) {
    const row = byRow.get(cell.cellY) ?? [];
    row.push(cell.cellX);
    byRow.set(cell.cellY, row);
  }
  assert.deepEqual([...byRow.keys()].sort((a, b) => a - b), expectedRows.map((row) => row.cellY));
  for (const row of expectedRows) {
    const columns = (byRow.get(row.cellY) ?? []).sort((a, b) => a - b);
    const expectedColumns: number[] = [];
    for (let cellX = row.from; cellX <= row.to; cellX += 1) expectedColumns.push(cellX);
    assert.deepEqual(columns, expectedColumns, 'row ' + row.cellY);
  }
});

test('GV-4 · r = 140 m: the cell count, the tiles touched and the span, at four latitudes', () => {
  const expected = [
    { name: 'Null Island', cells: 164, tiles: 4, spanX: 14, spanY: 14 },
    { name: 'Manhattan', cells: 294, tiles: 2, spanX: 19, spanY: 20 },
    { name: 'Oslo', cells: 674, tiles: 1, spanX: 30, spanY: 30 },
    { name: 'Sydney Opera House', cells: 243, tiles: 2, spanX: 18, spanY: 17 },
  ];
  for (const row of expected) {
    const store = new InMemoryFogStore();
    const touched = revealInto(store, point(row.name), R);
    const cells = revealedCells(store);
    assert.equal(cells.length, row.cells, row.name + ' cell count');
    assert.equal(touched.length, row.tiles, row.name + ' tiles touched');
    assert.equal(store.size, row.tiles, row.name + ' tiles written');

    const x = extent(cells.map((cell) => cell.cellX));
    const y = extent(cells.map((cell) => cell.cellY));
    assert.equal(x.max - x.min + 1, row.spanX, row.name + ' span in x');
    assert.equal(y.max - y.min + 1, row.spanY, row.name + ' span in y');
  }
});

test('GV-4 · the same r at the equator and at 60° N: 2r across, and different cell counts', () => {
  // r is ground distance at every latitude. The revealed cells are whole cells, so the disc is measured edge to edge and the
  // remainder is bounded by one cell — which is the same statement as "r is ground distance".
  const measured = [NULL_ISLAND, OSLO].map((at) => {
    const store = new InMemoryFogStore();
    revealInto(store, at, R);
    const cells = revealedCells(store);
    const x = extent(cells.map((cell) => cell.cellX));
    const width =
      (2 * Math.PI * MERCATOR_RADIUS_M * Math.cos((at.lat * Math.PI) / 180)) / GRID_CELLS;
    return { count: cells.length, across: (x.max - x.min + 1) * width, cell: width };
  });

  for (const row of measured) {
    assert.ok(
      Math.abs(row.across - 2 * R) <= row.cell,
      'disc measures ' + row.across + ' m across, against 2r = ' + 2 * R,
    );
  }
  assert.equal(measured[0]?.count, 164);
  assert.equal(measured[1]?.count, 674);
  assert.notEqual(measured[0]?.count, measured[1]?.count);
});

test('GV-5 · the predicate is a direct <= on the distance value, at ±0.01 m', () => {
  for (const target of GV5_TARGETS) {
    const metres = greatCircleMetres(GV5_ORIGIN, target.at);
    assert.ok(
      Math.abs(metres - target.metres) < 1e-6,
      'recomputed ' + metres + ' against the published ' + target.metres,
    );
    assert.equal(metres <= R, target.metres <= R, 'the predicate at ' + target.metres + ' m');
  }
  // Stated separately because it is the boundary the requirement turns on: r is inclusive.
  const atR = GV5_TARGETS[1];
  assert.ok(atR !== undefined);
  assert.equal(greatCircleMetres(GV5_ORIGIN, atR.at) <= R, true);
});

test('at the edge a centre exactly at r is revealed, r + 0.01 m is not, and the injected distance decides there', () => {
  // The swap contract: the direct `<=` on the injected value holds for every cell
  // the window does not place more than δ inside r. No golden vector puts a cell centre *exactly* on the boundary,
  // so r is made the distance to one: the fix is a cell centre and r reaches the centre three cells east of it.
  // The centre three cells west is the same distance away, so δ places neither inside and both must be asked.
  const own = { cellX: 617459, cellY: 788488 }; // GV-1: Manhattan's own cell
  const at = cellCentre(own.cellX, own.cellY);
  const onTheBoundary = cellCentre(own.cellX + 3, own.cellY);
  const justOutside = cellCentre(own.cellX - 3, own.cellY);
  const r = greatCircleMetres(at, onTheBoundary);

  const asked: string[] = [];
  const nominated: Distance = (from, to) => {
    assert.deepEqual(from, at, 'the fix is passed as given');
    if (to.lat === onTheBoundary.lat && to.lon === onTheBoundary.lon) {
      asked.push('at r');
      return r;
    }
    if (to.lat === justOutside.lat && to.lon === justOutside.lon) {
      asked.push('at r + 0.01 m');
      return r + 0.01;
    }
    return 1e9;
  };

  const store = new InMemoryFogStore();
  reveal(store, at, r, nominated);

  assert.deepEqual(asked.sort(), ['at r', 'at r + 0.01 m'], 'both edge cells are tested with the injected function');
  // Every other cell the function was asked about it called a kilometre away, so what is revealed is the inside
  // (every centre within r − δ, which no conforming function disagrees on) and the one cell it put at r.
  const expected = cellKeys(oracleDisc(at, r - EDGE_BAND_M));
  expected.push(own.cellX + 3 + ':' + own.cellY);
  assert.deepEqual(cellKeys(revealedCells(store)), expected.sort(), 'the inside, and the cell at r');
  assert.equal(cellKeys(revealedCells(store)).includes(own.cellX - 3 + ':' + own.cellY), false, 'r is inclusive, and no more');
});

test('δ lies in (0.01, 0.05] m', () => {
  // Above 0.01 m every function inside the swap contract's band agrees on the cells set with no call; at most
  // 0.05 m the edge band stays at most 7 calls a row (a measured scan).
  assert.ok(EDGE_BAND_M > 0.01, 'δ = ' + EDGE_BAND_M);
  assert.ok(EDGE_BAND_M <= 0.05, 'δ = ' + EDGE_BAND_M);
});

test('GV-6 · the outermost revealed cell and the nearest unrevealed one, in London', () => {
  const store = new InMemoryFogStore();
  revealInto(store, GV6_LONDON, R);

  for (const row of [GV6_OUTERMOST_REVEALED, GV6_NEAREST_UNREVEALED]) {
    const centre = cellCentre(row.cellX, row.cellY);
    assert.ok(Math.abs(centre.lat - row.centre.lat) < 1e-10, 'centre lat of ' + row.cellX);
    assert.ok(Math.abs(centre.lon - row.centre.lon) < 1e-10, 'centre lon of ' + row.cellX);
    assert.ok(
      Math.abs(greatCircleMetres(GV6_LONDON, centre) - row.metres) < 1e-3,
      'distance to ' + row.cellX + ',' + row.cellY,
    );
  }

  const revealed = new Set(cellKeys(revealedCells(store)));
  assert.equal(
    revealed.has(GV6_OUTERMOST_REVEALED.cellX + ':' + GV6_OUTERMOST_REVEALED.cellY),
    true,
    'the cell at 139.8 m is revealed',
  );
  assert.equal(
    revealed.has(GV6_NEAREST_UNREVEALED.cellX + ':' + GV6_NEAREST_UNREVEALED.cellY),
    false,
    'the cell at 141.8 m is not',
  );
});

test('GV-7 · translating a fix east by one whole z13 tile preserves the shape and the count', () => {
  const lat = MANHATTAN.lat;
  const expected = [
    { fixColumn: 617216, cells: 296, tiles: 4, tilesAfter: 4 },
    { fixColumn: 617219, cells: 296, tiles: 3, tilesAfter: 3 },
    { fixColumn: 617224, cells: 296, tiles: 3, tilesAfter: 3 },
  ];

  for (const row of expected) {
    const here = new InMemoryFogStore();
    const touchedHere = revealInto(here, { lat, lon: columnCentreLon(row.fixColumn) }, R);
    const cellsHere = revealedCells(here);
    assert.equal(cellsHere.length, row.cells, 'cells at column ' + row.fixColumn);
    assert.equal(touchedHere.length, row.tiles, 'tiles at column ' + row.fixColumn);

    const movedColumn = row.fixColumn + 256;
    const moved = new InMemoryFogStore();
    const touchedMoved = revealInto(moved, { lat, lon: columnCentreLon(movedColumn) }, R);
    const cellsMoved = revealedCells(moved);
    assert.equal(cellsMoved.length, row.cells, 'cells 256 columns east of ' + row.fixColumn);
    assert.equal(touchedMoved.length, row.tilesAfter, 'tiles 256 columns east of ' + row.fixColumn);
    assert.deepEqual(
      shapeKeys(cellsMoved, movedColumn),
      shapeKeys(cellsHere, row.fixColumn),
      'the same shape 256 columns east of ' + row.fixColumn,
    );
  }
});

test('destinationEast reproduces GV-9\'s published points, so GV-8\'s track is placeable', () => {
  for (const target of GV9_TARGETS) {
    const computed = destinationEast(GV9_ORIGIN, target.metres);
    assert.ok(Math.abs(computed.lat - target.at.lat) < 1e-11, 'lat at ' + target.metres + ' m');
    assert.ok(Math.abs(computed.lon - target.at.lon) < 1e-11, 'lon at ' + target.metres + ' m');
    assert.ok(Math.abs(greatCircleMetres(GV9_ORIGIN, computed) - target.metres) < 1e-6);
  }
});

test('GV-8 · five fixes 25 m apart: the cumulative counts, and nothing is ever cleared', () => {
  const track = gv8Track();
  assert.equal(track.length, 5);
  for (let i = 1; i < track.length; i += 1) {
    const from = track[i - 1];
    const to = track[i];
    assert.ok(from !== undefined && to !== undefined);
    assert.ok(Math.abs(greatCircleMetres(from, to) - 25) < 1e-6, 'step ' + i + ' is 25 m');
  }

  const expectedCumulative = [294, 331, 366, 399, 434];
  const store = new InMemoryFogStore();
  track.forEach((at, index) => {
    const before = snapshot(store);
    revealInto(store, at, R);
    const after = snapshot(store);
    // The reveal rule's "again" half: no bit anywhere goes 1 -> 0.
    for (const [tileId, bytes] of before) {
      const now = after.get(tileId);
      assert.ok(now !== undefined, 'tile ' + tileId + ' still exists');
      for (let byte = 0; byte < bytes.length; byte += 1) {
        assert.equal(bytes[byte] & ~now[byte], 0, 'tile ' + tileId + ' byte ' + byte + ' lost a bit');
      }
    }
    assert.equal(revealedCells(store).length, expectedCumulative[index], 'after fix ' + (index + 1));
  });

  const finalPopcount = [
    { tileId: 25225579, cells: 12 },
    { tileId: 25233771, cells: 372 },
    { tileId: 25233772, cells: 50 },
  ];
  const perTile = new Map<number, number>();
  for (const cell of revealedCells(store)) {
    const tileId = (cell.cellY >> 8) * 8192 + (cell.cellX >> 8);
    perTile.set(tileId, (perTile.get(tileId) ?? 0) + 1);
  }
  assert.deepEqual(
    [...perTile.entries()].sort(([a], [b]) => a - b).map(([tileId, cells]) => ({ tileId, cells })),
    finalPopcount,
  );

  // Order-free: the same five fixes in reverse give the identical bit set.
  const reversed = new InMemoryFogStore();
  for (const at of [...track].reverse()) revealInto(reversed, at, R);
  assert.deepEqual(cellKeys(revealedCells(reversed)), cellKeys(revealedCells(store)));

  // Idempotent: re-applying any fix sets no new bit, so no tile is even handed to the store.
  for (const at of track) {
    assert.deepEqual(revealInto(store, at, R), [], 're-applying a fix must change nothing');
  }
  assert.equal(revealedCells(store).length, 434);
});

// ── The distance function asked only near the edge ──────────────────────────────────────────────

test('a walking fix at 4,800 m asks the distance function at most 8 times a row, and sets the oracle\'s disc', (t) => {
  // Two GV-1 landmarks at different latitudes, so a reveal spans a different number of rows at each.
  // Rows: reveal asks cellYOfLat(lat − ρ) − cellYOfLat(lat + ρ) + 3 rows, ρ = 4,800 m / the pinned
  // radius = 0.0431674°. On the Mercator rows that difference is 503.06 at Marina Bay and 807.52 at
  // Greenwich, so 506-507 and 810-811 rows. Calls: the r and r − δ half-widths differ by at most
  // √(2rδ) = 13.9 m, under 1.2 cells at either latitude, so a side of a row tests fewer than 1.2 + 2.5
  // cells, and a row with no inner run fewer than 8. So at most 8 a row and 4,056 and 6,488 calls, against
  // about 199,000 and 512,000 for a reveal that asks every cell. Time is not asserted: it depends on the machine.
  const places = [
    { name: 'Marina Bay', rows: 507, calls: 4_056 },
    { name: 'Greenwich RO', rows: 811, calls: 6_488 },
  ];
  for (const place of places) {
    const at = point(place.name);
    const store = new InMemoryFogStore();
    reveal(store, at, 4_800, greatCircleMetres);
    const walking = destinationEast(at, 25);
    const perRow = new Map<number, number>();
    const counting: Distance = (from, to) => {
      perRow.set(to.lat, (perRow.get(to.lat) ?? 0) + 1);
      return greatCircleMetres(from, to);
    };
    reveal(store, walking, 4_800, counting);

    let calls = 0;
    let most = 0;
    for (const n of perRow.values()) {
      calls += n;
      most = Math.max(most, n);
    }
    t.diagnostic(place.name + ': ' + calls + ' calls over ' + perRow.size + ' rows, at most ' + most + ' in a row');
    assert.ok(most <= 8, place.name + ': ' + most + ' calls in one row, above 8');
    assert.ok(perRow.size <= place.rows, place.name + ': ' + perRow.size + ' rows asked, above ' + place.rows);
    assert.ok(calls <= place.calls, place.name + ': ' + calls + ' calls, above ' + place.calls);

    // The same cells as a reveal that asks every one: the union of the two discs, 0 missing and 0 extra.
    const expected = oracleMasks(at, 4_800);
    for (const [id, bytes] of oracleMasks(walking, 4_800)) {
      const into = expected.get(id);
      if (into === undefined) expected.set(id, bytes);
      else for (let i = 0; i < bytes.length; i += 1) into[i] = (into[i] ?? 0) | (bytes[i] ?? 0);
    }
    const stored = storeMasks(store);
    assert.equal(bitsMissingFrom(expected, stored), 0, place.name + ': cells within 4,800 m left fogged');
    assert.equal(bitsMissingFrom(stored, expected), 0, place.name + ': cells beyond 4,800 m revealed');
  }
});

test('a fix whose disc is entirely off the grid reveals nothing and writes nothing', () => {
  const store = new InMemoryFogStore();
  // A caller rejects such a fix before it gets here; the engine must be safe anyway, because the cost
  // of an off-grid cell reaching the store is a permanent reveal in the wrong place.
  assert.deepEqual(revealInto(store, { lat: 86, lon: 0 }, R), []);
  assert.equal(store.size, 0);
  assert.equal(cellYOfLat(86) < 0, true);
});

test('reveal refuses a radius that is not a finite, non-negative number of metres', () => {
  const store = new InMemoryFogStore();
  assert.throws(() => reveal(store, MANHATTAN, -1, greatCircleMetres), RangeError);
  assert.throws(() => reveal(store, MANHATTAN, Number.NaN, greatCircleMetres), RangeError);
  assert.throws(() => reveal(store, { lat: 0, lon: Number.NaN }, R, greatCircleMetres), RangeError);
  assert.equal(store.size, 0);
  assert.equal(cellXOfLon(0), GRID_CELLS / 2);
});
