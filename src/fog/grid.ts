// The grid, exactly as the spec's grid section pins it. Nothing here is re-derived: z21 cells inside
// 256 x 256 z13 tiles, Web Mercator (EPSG:3857) on the XYZ scheme MapLibre and the bundled basemap
// already use, so cell edges align with tile edges at every zoom.
//
// The one rule that is not symmetric, and the one that was a real defect:
//
//   x WRAPS. Longitude is cyclic, so `cellXOfLon` takes the column modulo n and a disc crossing
//   ±180° is one continuous disc. Unwrapped, a fix at longitude 180 produced tile_x = 8192, and
//   tile_y * 8192 + tile_x is a dense bijection onto [0, 2^26-1] — so that aliases onto a VALID
//   id for tile (0, tile_y + 1) and writes a permanent reveal thousands of kilometres away with
//   no error at all (nothing is ever cleared, so it is unrepairable).
//
//   y ENDS. The projection stops at atan(sinh π), so a row outside [0, n-1] is a cell that does
//   not exist. Callers clip; they never wrap. `cellYOfLat` therefore returns the computed row even
//   when it is off the grid, because a caller's off-grid test reads that computed value — not a
//   decimal latitude, which cannot state an irrational limit.

import type { LatLon, TileId } from './types.ts';

/** Cells per axis at z21: 2^21. */
export const GRID_CELLS = 2097152;
/** Tiles per axis at z13: 2^13. */
export const GRID_TILES = 8192;
/** Cells per axis inside one z13 tile. */
export const TILE_CELLS = 256;
export const CELL_ZOOM = 21;
export const TILE_ZOOM = 13;

/** The grid's sphere. Not `DISTANCE_RADIUS_M` — see `distance.ts`. */
export const MERCATOR_RADIUS_M = 6378137;

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

function requireFinite(value: number, what: string): void {
  if (!Number.isFinite(value)) throw new RangeError(what + ' must be a finite number');
}

/**
 * Column of a longitude, wrapped modulo the grid. Longitude 180 and longitude −180 give the same
 * column 0, which is what makes the two halves of a seam-crossing disc the same disc.
 */
export function cellXOfLon(lon: number): number {
  requireFinite(lon, 'lon');
  const raw = Math.floor(((lon + 180) / 360) * GRID_CELLS);
  return ((raw % GRID_CELLS) + GRID_CELLS) % GRID_CELLS;
}

/**
 * Row of a latitude. **May be outside [0, GRID_CELLS − 1]**, and that is the point: the caller
 * decides. A caller may reject a *fix* whose row is off the grid; `reveal` clips a *disc* that
 * reaches past the edge (spec: reveal rule), because those cells do not exist.
 */
export function cellYOfLat(lat: number): number {
  requireFinite(lat, 'lat');
  if (lat > 90 || lat < -90) throw new RangeError('lat must be within ±90 degrees');
  const s = Math.sin(lat * DEG_TO_RAD);
  return Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * GRID_CELLS);
}

/** True when a row exists on the grid. This is the off-grid predicate, and it is on y only. */
export function isOnGrid(cellY: number): boolean {
  return Number.isInteger(cellY) && cellY >= 0 && cellY < GRID_CELLS;
}

export function lonOfCellXCentre(cellX: number): number {
  return ((cellX + 0.5) / GRID_CELLS) * 360 - 180;
}

export function latOfCellYCentre(cellY: number): number {
  return Math.atan(Math.sinh(Math.PI - (2 * Math.PI * (cellY + 0.5)) / GRID_CELLS)) * RAD_TO_DEG;
}

/**
 * The **corner** of a cell — its north-west one, the lattice point `cellX` cells east of the
 * antimeridian and `cellY` cells south of the top of the projection. `cellX = GRID_CELLS` is the
 * antimeridian again and `cellY = GRID_CELLS` the bottom edge, so a tile's east and south edges
 * are expressible: a polygon ring runs along cell boundaries, never through cell centres.
 */
export function lonOfCellXEdge(cellX: number): number {
  return (cellX / GRID_CELLS) * 360 - 180;
}

export function latOfCellYEdge(cellY: number): number {
  return Math.atan(Math.sinh(Math.PI - (2 * Math.PI * cellY) / GRID_CELLS)) * RAD_TO_DEG;
}

/** The centre of a cell. A cell is revealed when *this* point is within r (spec: reveal rule). */
export function cellCentre(cellX: number, cellY: number): LatLon {
  return { lat: latOfCellYCentre(cellY), lon: lonOfCellXCentre(cellX) };
}

/**
 * The tile a cell belongs to. `cellX` must already be wrapped; `cellY` must be on the grid, which
 * is the assertion the swap contract puts *before* the id is encoded — the database cannot make it for
 * us, because every aliased id is a valid id.
 */
export function tileOfCell(cellX: number, cellY: number): TileId {
  if (!isOnGrid(cellX) || !isOnGrid(cellY)) {
    throw new RangeError('cell ' + cellX + ',' + cellY + ' is not on the z21 grid');
  }
  return { x: cellX >> 8, y: cellY >> 8 };
}

export function assertTileOnGrid(tile: TileId): void {
  const ok = (v: number): boolean => Number.isInteger(v) && v >= 0 && v < GRID_TILES;
  if (!ok(tile.x) || !ok(tile.y)) {
    throw new RangeError('tile ' + tile.x + ',' + tile.y + ' is not on the z13 grid');
  }
}

/**
 * `tile_id = tile_y * 8192 + tile_x` (spec: grid). Asserts first: the encoding is dense,
 * so an out-of-range x silently becomes another tile's id rather than an invalid one.
 */
export function tileIdOf(tile: TileId): number {
  assertTileOnGrid(tile);
  return tile.y * GRID_TILES + tile.x;
}

export function tileOfId(tileId: number): TileId {
  if (!Number.isInteger(tileId) || tileId < 0 || tileId >= GRID_TILES * GRID_TILES) {
    throw new RangeError('tile id ' + tileId + ' is outside the z13 grid');
  }
  return { x: tileId % GRID_TILES, y: Math.floor(tileId / GRID_TILES) };
}
