// The engine's public shapes (spec: swap contract). The properties are the contract; the names are not.
//
// Nothing here knows what a "fix" is: the engine takes a position and a radius. The filters that
// decide whether a position is trustworthy belong to the caller, so the engine stays one rule.

export type LatLon = { readonly lat: number; readonly lon: number };

/** A z13 tile. Both axes are in [0, 8191] — see `grid.ts` for the encoding and why x is stored. */
export type TileId = { readonly x: number; readonly y: number };

/**
 * Ground distance in metres between two positions. Injected (spec: swap contract) so the engine can
 * be tested against the golden vectors' oracle; the pinned one is `distance.ts`.
 */
export type Distance = (a: LatLon, b: LatLon) => number;

/**
 * A stored mask: the format version (spec: mask format) carried beside the payload, never inside
 * it, so the payload stays exactly `MASK_BYTES` and a store can check the length.
 */
export type MaskBlob = { readonly format: number; readonly bytes: Uint8Array };

/** The read half of the port. A renderer receives only this, so by type it cannot write the fog. */
export interface FogRead {
  getMask(tile: TileId): MaskBlob | undefined;
}

/**
 * The write half. `putMask` is synchronous: the store adapter accumulates into the transaction it
 * already opened, so the engine never awaits and never decides when to commit (spec: swap contract).
 */
export interface FogStore extends FogRead {
  putMask(tile: TileId, blob: MaskBlob): void;
}
