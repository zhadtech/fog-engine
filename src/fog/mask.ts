// The mask format, pinned by the spec's mask format section and carried across the port.
//
//   8,192 bytes per z13 tile, row-major, y down, bit = local_y * 256 + local_x, LSB-first in each
//   byte (byte = bit >> 3, value = 1 << (bit & 7)). An absent tile is a fully fogged tile, so an
//   empty store is a fogged planet.
//
// The format version travels BESIDE the payload, not inside it, so the payload stays exactly 8,192
// bytes and the store's length CHECK can exist. A version this build does not understand is a
// typed error and NOTHING is written: an engine swap is a new engine plus a migration,
// never a silent reinterpretation of old bytes.

import { TILE_CELLS } from './grid.ts';
import type { FogRead, MaskBlob, TileId } from './types.ts';

export const MASK_BYTES = 8192;
export const MASK_BITS = MASK_BYTES * 8;

/** The only format this build can read or write. */
export const MASK_FORMAT_VERSION = 1;

/** Which half of the format a blob failed on. `format` is a version this build does not know. */
export type MaskFault = 'format' | 'length';

/** Raised on a blob this build cannot read. The caller must write nothing and surface it. */
export class MaskFormatError extends Error {
  readonly format: number;
  readonly byteLength: number;
  /**
   * `format` alone is ambiguous — a wrong-length blob of the version we write reports the
   * version we write, so a caller branching on it reads "1" for a fault that is not about 1.
   */
  readonly fault: MaskFault;

  constructor(format: number, byteLength: number, fault: MaskFault) {
    super(
      'unreadable fog mask: ' +
        fault +
        ' fault — format ' +
        format +
        ', ' +
        byteLength +
        ' bytes; this build reads format ' +
        MASK_FORMAT_VERSION +
        ' at ' +
        MASK_BYTES +
        ' bytes',
    );
    this.name = 'MaskFormatError';
    this.format = format;
    this.byteLength = byteLength;
    this.fault = fault;
  }
}

/** The one place the two halves of "can this build read these bytes" are decided. */
export function maskFault(format: number, byteLength: number): MaskFault | undefined {
  if (format !== MASK_FORMAT_VERSION) return 'format';
  if (byteLength !== MASK_BYTES) return 'length';
  return undefined;
}

export function emptyMask(): Uint8Array {
  return new Uint8Array(MASK_BYTES);
}

/** The bit layout, in one place. Both coordinates are local to the tile, so both are 0…255. */
export function maskBitIndex(localX: number, localY: number): number {
  if (localX < 0 || localX >= TILE_CELLS || localY < 0 || localY >= TILE_CELLS) {
    throw new RangeError('local cell ' + localX + ',' + localY + ' is outside the tile');
  }
  return localY * TILE_CELLS + localX;
}

/**
 * Sets the cells `fromX` to `toX` of row `localY` in `bytes`, in whole bytes where the run covers them, and
 * skips a byte already at 0xFF. The row's cells are consecutive bits because the layout is
 * row-major. Returns true when a bit was newly set: the tile changed, and a store write is needed only then.
 */
export function setMaskRun(bytes: Uint8Array, localY: number, fromX: number, toX: number): boolean {
  const first = maskBitIndex(fromX, localY);
  const last = maskBitIndex(toX, localY);
  if (last < first) throw new RangeError('a run of cells ends before it starts');
  let changed = false;
  for (let byte = first >> 3; byte <= last >> 3; byte += 1) {
    const before = bytes[byte];
    if (before === 0xff) continue;
    let bits = 0xff;
    if (byte === first >> 3) bits &= (0xff << (first & 7)) & 0xff;
    if (byte === last >> 3) bits &= 0xff >> (7 - (last & 7));
    const after = before | bits;
    if (after === before) continue;
    bytes[byte] = after;
    changed = true;
  }
  return changed;
}

export function maskHasBit(bytes: Uint8Array, localX: number, localY: number): boolean {
  const bit = maskBitIndex(localX, localY);
  return (bytes[bit >> 3] & (1 << (bit & 7))) !== 0;
}

/** Wraps bytes for the port. Every blob this engine hands out carries the version it wrote. */
export function maskBlobOf(bytes: Uint8Array): MaskBlob {
  const fault = maskFault(MASK_FORMAT_VERSION, bytes.length);
  if (fault !== undefined) throw new MaskFormatError(MASK_FORMAT_VERSION, bytes.length, fault);
  return { format: MASK_FORMAT_VERSION, bytes };
}

/**
 * Validates a blob on the way in. `undefined` means "no row", which is a fogged tile and not an
 * error; a wrong version or a wrong length is a `MaskFormatError` and the caller writes nothing.
 */
export function readMaskBytes(blob: MaskBlob | undefined): Uint8Array | undefined {
  if (blob === undefined) return undefined;
  const fault = maskFault(blob.format, blob.bytes.length);
  if (fault !== undefined) throw new MaskFormatError(blob.format, blob.bytes.length, fault);
  return blob.bytes;
}

/**
 * The render path's read. Always 8,192 bytes — zeroed for a tile with no row — and
 * always a copy, so a reader cannot mutate what the store holds. The bytes inside a store are
 * never edited in place by this engine; a change is always a new array.
 */
export function mask(read: FogRead, tile: TileId): Uint8Array {
  const bytes = readMaskBytes(read.getMask(tile));
  return bytes === undefined ? emptyMask() : bytes.slice();
}
