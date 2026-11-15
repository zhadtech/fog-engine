// The one ground-distance function, pinned by the spec (reveal rule) and injected everywhere (swap contract).
//
// Haversine rather than the spherical law of cosines: the latter loses precision at small
// separations, which is every separation this app cares about. No planar approximation may be
// substituted without the swap contract's equivalence test at r_max (measured: a local equirectangular
// approximation is already 1 mm out at 140 m and breaks the ±0.01 m band by r = 400 m).
//
// This sphere is NOT the grid's sphere. Cell edges are Web Mercator on R = 6,378,137 m
// (`grid.ts`); conflating the two is what the spec's grid and reveal rule sections both warn about.

import type { LatLon } from './types.ts';

/** The distance sphere (spec: reveal rule). */
export const DISTANCE_RADIUS_M = 6371008.8;

/**
 * δ, metres: `reveal` sets a cell whose centre lies within r − δ on this sphere without asking the
 * injected distance function, and asks it about every other candidate. The swap contract lets a substitute function differ
 * from this one by 0.01 m, so above 0.01 m every conforming function agrees on those cells; at most 0.05 m the edge
 * band stays at most 7 calls a row. An engine constant, not a tuning number: changing it must never change an output.
 */
export const EDGE_BAND_M = 0.02;

const DEG_TO_RAD = Math.PI / 180;

function requireFinitePosition(p: LatLon, what: string): void {
  if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) {
    throw new RangeError(what + ' must have a finite lat and lon');
  }
}

/**
 * Great-circle distance in metres. The same value feeds cell selection here and a caller's speed
 * and corridor checks, so every inclusive distance boundary is a boundary on this number.
 *
 * It needs no antimeridian case: haversine on Δλ takes the short way by construction (GV-13d —
 * 179.999° to −179.999° at the equator is 222.3902 m, not most of the way round the world).
 */
export function greatCircleMetres(a: LatLon, b: LatLon): number {
  requireFinitePosition(a, 'a');
  requireFinitePosition(b, 'b');
  const lat1 = a.lat * DEG_TO_RAD;
  const lat2 = b.lat * DEG_TO_RAD;
  const halfDLat = (lat2 - lat1) / 2;
  const halfDLon = ((b.lon - a.lon) * DEG_TO_RAD) / 2;
  const sinHalfDLat = Math.sin(halfDLat);
  const sinHalfDLon = Math.sin(halfDLon);
  const h =
    sinHalfDLat * sinHalfDLat + Math.cos(lat1) * Math.cos(lat2) * sinHalfDLon * sinHalfDLon;
  return 2 * DISTANCE_RADIUS_M * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}
