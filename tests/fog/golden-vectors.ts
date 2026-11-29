// The golden vectors' coordinates, transcribed from the hand-computed golden-vector tables.
//
// PROVENANCE (the review duty this folder's README states). Every coordinate below is copied by
// hand from the GV tables, where they were computed on 2026-09-20 in two
// independent implementations in two languages — **except GV-8's four derived fixes, which are not
// published and are generated at test time from Manhattan by `destinationEast` below, validated
// against GV-9's three published points**. They are public landmarks and grid constructions —
// Null Island, Manhattan, Times Square, Oslo, the Sydney Opera House, Hallgrímskirkja, the Royal
// Observatory at Greenwich, Marina Bay, central London, the antimeridian at the equator and the
// northern edge of the Mercator grid (anchors A1-A8: these places, which no other public file
// numbers). None is the author's city,
// none came from a device, a recording or a `location_log`, and nothing here was produced by
// running `src/fog`: an expected value never comes from the code under test.
//
// This is the one file the app's coordinate check skips, because a coordinate pair here is the
// point. Expectations that are not coordinates — counts, cell ids, extents — stay next to the
// assertions that use them, in the other files of `tests/fog/`.

export type Point = { readonly lat: number; readonly lon: number };

export type CellIdentity = {
  readonly name: string;
  readonly at: Point;
  readonly cellX: number;
  readonly cellY: number;
  readonly tileId: number;
  readonly localX: number;
  readonly localY: number;
  readonly bit: number;
  readonly byte: number;
  readonly value: number;
  readonly cellWidthM: number;
};

/** GV-1 · cell identity. Seven points, each with the cell it falls in. */
export const GV1_CELL_IDENTITY: readonly CellIdentity[] = [
  {
    name: 'Null Island',
    at: { lat: 0.0, lon: 0.0 },
    cellX: 1048576, cellY: 1048576, tileId: 33558528,
    localX: 0, localY: 0, bit: 0, byte: 0, value: 0x01, cellWidthM: 19.1093,
  },
  {
    name: 'Manhattan',
    at: { lat: 40.7128, lon: -74.006 },
    cellX: 617459, cellY: 788488, tileId: 25233771,
    localX: 243, localY: 8, bit: 2291, byte: 286, value: 0x08, cellWidthM: 14.4846,
  },
  {
    name: 'Oslo',
    at: { lat: 59.9139, lon: 10.7522 },
    cellX: 1111212, cellY: 610014, tileId: 19517684,
    localX: 172, localY: 222, bit: 57004, byte: 7125, value: 0x10, cellWidthM: 9.5795,
  },
  {
    name: 'Sydney Opera House',
    at: { lat: -33.8568, lon: 151.2153 },
    cellX: 1929468, cellY: 1258400, tileId: 40271216,
    localX: 252, localY: 160, bit: 41212, byte: 5151, value: 0x10, cellWidthM: 15.8689,
  },
  {
    name: 'Reykjavík',
    at: { lat: 64.1426, lon: -21.9266 },
    cellX: 920844, cellY: 557396, tileId: 17837581,
    localX: 12, localY: 84, bit: 21516, byte: 2689, value: 0x10, cellWidthM: 8.3342,
  },
  {
    name: 'Greenwich RO',
    at: { lat: 51.4779, lon: 0.0 },
    cellX: 1048576, cellY: 697632, tileId: 22327296,
    localX: 0, localY: 32, bit: 8192, byte: 1024, value: 0x01, cellWidthM: 11.9016,
  },
  {
    name: 'Marina Bay',
    at: { lat: 1.2834, lon: 103.8607 },
    cellX: 1653608, cellY: 1041099, tileId: 33315131,
    localX: 104, localY: 203, bit: 52072, byte: 6509, value: 0x01, cellWidthM: 19.1045,
  },
];

function byName(name: string): CellIdentity {
  const row = GV1_CELL_IDENTITY.find((entry) => entry.name === name);
  if (row === undefined) throw new Error('no GV-1 row named ' + name);
  return row;
}

export const NULL_ISLAND = byName('Null Island').at;
export const MANHATTAN = byName('Manhattan').at;
export const OSLO = byName('Oslo').at;
export const SYDNEY = byName('Sydney Opera House').at;

/** GV-5 · the r-inclusive predicate at ±0.01 m. Bearing 45° from Times Square. */
export const GV5_ORIGIN: Point = { lat: 40.758, lon: -73.9855 };
export const GV5_TARGETS: readonly { readonly metres: number; readonly at: Point }[] = [
  { metres: 139.99, at: { lat: 40.758890212186, lon: -73.984324738191 } },
  { metres: 140.0, at: { lat: 40.758890275777, lon: -73.984324654237 } },
  { metres: 140.01, at: { lat: 40.758890339368, lon: -73.984324570283 } },
];

/** GV-6 · the real boundary cell. London, r = 140 m. */
export const GV6_LONDON: Point = { lat: 51.5074, lon: -0.1278 };
export const GV6_OUTERMOST_REVEALED = {
  cellX: 1047827,
  cellY: 697345,
  centre: { lat: 51.508582196692, lon: -0.128488540649 } as Point,
  metres: 139.8251,
};
export const GV6_NEAREST_UNREVEALED = {
  cellX: 1047831,
  cellY: 697368,
  centre: { lat: 51.506124773726, lon: -0.127801895142 } as Point,
  metres: 141.7989,
};

/**
 * GV-9's published points, 299.9 / 300.0 / 300.1 m: the implied-speed boundary while the cut-off was
 * 30 m/s. Since the cut-off became 150 km/h they only verify `destinationEast`; the app's speed
 * tests place their points with it from the build's constant at test time, never typed.
 */
export const GV9_ORIGIN: Point = { lat: 40.758, lon: -73.9855 };
export const GV9_TARGETS: readonly { readonly metres: number; readonly at: Point }[] = [
  { metres: 299.9, at: { lat: 40.757999945288, lon: -73.981939399427 } },
  { metres: 300.0, at: { lat: 40.757999945251, lon: -73.981938212164 } },
  { metres: 300.1, at: { lat: 40.757999945215, lon: -73.981937024902 } },
];

/**
 * GV-10 · the flight regression's two airports, anchor A8. The published great-circle distance and the implied speed over the 3 h
 * gap are the oracle; they are asserted at the precision the test plan prints them to.
 *
 * GV-10's four other scenarios — 1 km in 10 s, 20 km in 30 s, 20 m over 5 s, 50 km in 1,800 s —
 * need no coordinates of their own: they are placed with `destinationEast` from an anchor already
 * here, so the distance is an input rather than a measurement.
 */
export const LHR: Point = { lat: 51.47, lon: -0.4543 };
export const MUC: Point = { lat: 48.3538, lon: 11.7861 };
export const GV10_LHR_MUC_KM = 941.056;
export const GV10_LHR_MUC_MPS_OVER_3H = 87.135;

/** GV-12 / GV-13 · the grid limits and the seam. */
export const SEAM_EQUATOR_WEST: Point = { lat: 0.0, lon: 179.999 };
export const SEAM_AT_180: Point = { lat: 0.0, lon: 180.0 };
export const SEAM_AT_MINUS_180: Point = { lat: 0.0, lon: -180.0 };
/** The centre of cell_x 2 097 146, stated by GV-13 so the translation case has a named input. */
export const SEAM_CELL_CENTRE_LON = 179.999055862427;
export const SEAM_CELL_X = 2097146;

export const NEAR_POLE_CLIPPED: Point = { lat: 85.05, lon: 0.0 };
export const NEAR_POLE_CONTROL: Point = { lat: 85.0, lon: 0.0 };
/** The largest latitude whose computed `cell_y` is still 0, and the two ULPs above it. */
export const GRID_LIMIT_IN_GRID_LAT = 85.05112877980658;
export const GRID_LIMIT_OFF_GRID_LAT = 85.0511287798066;
export const FAR_OFF_GRID_LAT = 86.0;

/**
 * Great-circle destination due east (initial bearing 90°) on the pinned sphere, R = 6,371,008.8 m
 * (spec: reveal rule). Written from the formula, not from `src/fog`, and checked against GV-9's three
 * published points before it is used to place GV-8's five fixes.
 */
export function destinationEast(from: Point, metres: number): Point {
  const radius = 6371008.8;
  const delta = metres / radius;
  const lat1 = (from.lat * Math.PI) / 180;
  const sinLat2 = Math.sin(lat1) * Math.cos(delta);
  const lat2 = Math.asin(sinLat2);
  const deltaLon = Math.atan2(
    Math.sin(delta) * Math.cos(lat1),
    Math.cos(delta) - Math.sin(lat1) * sinLat2,
  );
  return { lat: (lat2 * 180) / Math.PI, lon: from.lon + (deltaLon * 180) / Math.PI };
}

/** GV-8 · five fixes 25 m apart due east from Manhattan. */
export function gv8Track(): Point[] {
  const track: Point[] = [MANHATTAN];
  for (let i = 1; i < 5; i += 1) {
    const previous = track[i - 1];
    if (previous === undefined) throw new Error('unreachable');
    track.push(destinationEast(previous, 25));
  }
  return track;
}

/** The centre longitude of a z21 column, from the spec's grid — the oracle, not the code. */
export function columnCentreLon(cellX: number): number {
  return ((cellX + 0.5) / 2097152) * 360 - 180;
}
