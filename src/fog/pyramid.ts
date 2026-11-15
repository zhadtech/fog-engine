// The pyramid, in memory only. There is no stored pyramid and there will not
// be one: it would be a second source of truth that every mask transaction had to keep in step,
// and the rule that a renderer never writes the fog would then rest on discipline rather than on
// the read-only port.
//
// At map zoom Z the renderer draws the deepest level whose mask pixel measures at
// least one point, cell zoom zc = min(21, Z + 9). So z11 — the minimum zoom — draws z20, and
// every zoom from 12 up draws the mask itself. A parent pixel is the OR of its children: revealed
// wins, which is the only direction that cannot un-reveal a cell (spec: reveal rule).
//
// The level keeps the mask's own layout at a smaller side: bit = y * side + x, LSB-first.

import { CELL_ZOOM, TILE_CELLS, TILE_ZOOM } from './grid.ts';
import { MASK_BYTES, readMaskBytes } from './mask.ts';
import type { FogRead, TileId } from './types.ts';

function assertCellZoom(cellZoom: number): void {
  if (!Number.isInteger(cellZoom) || cellZoom < TILE_ZOOM || cellZoom > CELL_ZOOM) {
    throw new RangeError('cell zoom ' + cellZoom + ' is outside z' + TILE_ZOOM + '…z' + CELL_ZOOM);
  }
}

/** Pixels per axis of a z13 tile's mask at `cellZoom`: 256 at z21, 128 at z20, 1 at z13. */
export function pyramidSide(cellZoom: number): number {
  assertCellZoom(cellZoom);
  return TILE_CELLS >> (CELL_ZOOM - cellZoom);
}

/** Bytes of a level. 8,192 at z21, 2,048 at z20, and never less than one byte. */
export function pyramidBytes(cellZoom: number): number {
  const side = pyramidSide(cellZoom);
  return Math.max(1, Math.ceil((side * side) / 8));
}

/**
 * One tile's mask reduced to `cellZoom`, derived on demand and held by the caller, never stored.
 * A tile with no row reduces to a zeroed level, which is a fully fogged tile (spec: mask format).
 */
export function downsample(read: FogRead, tile: TileId, cellZoom: number): Uint8Array {
  const shift = CELL_ZOOM - cellZoom;
  const side = pyramidSide(cellZoom);
  const out = new Uint8Array(pyramidBytes(cellZoom));
  const bytes = readMaskBytes(read.getMask(tile));
  if (bytes === undefined) return out;
  if (shift === 0) {
    out.set(bytes);
    return out;
  }
  for (let byte = 0; byte < MASK_BYTES; byte += 1) {
    const packed = bytes[byte];
    if (packed === 0) continue;
    for (let offset = 0; offset < 8; offset += 1) {
      if ((packed & (1 << offset)) === 0) continue;
      const bit = byte * 8 + offset;
      const target = ((bit >> 8) >> shift) * side + ((bit & 255) >> shift);
      out[target >> 3] |= 1 << (target & 7);
    }
  }
  return out;
}
