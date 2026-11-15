// The in-memory adapter for the `FogStore` port.
//
// This is the adapter the unit tests and the app's pipeline suite run against, under Node, with no
// Xcode and no SQLite. The app's persistent adapter is SQLite and is a different file; what they
// share is this port and the golden vectors that define conformance (spec: swap contract).
//
// It asserts the tile range before it encodes `tile_id`, exactly as the SQLite adapter must: the
// encoding is dense, so an out-of-range x aliases onto a valid id for another tile and no check on
// the id alone can ever see it.

import { assertTileOnGrid, tileIdOf, tileOfId } from './grid.ts';
import { MaskFormatError, maskFault } from './mask.ts';
import type { FogStore, MaskBlob, TileId } from './types.ts';

export class InMemoryFogStore implements FogStore {
  readonly #masks = new Map<number, MaskBlob>();

  getMask(tile: TileId): MaskBlob | undefined {
    assertTileOnGrid(tile);
    return this.#masks.get(tileIdOf(tile));
  }

  putMask(tile: TileId, blob: MaskBlob): void {
    assertTileOnGrid(tile);
    const fault = maskFault(blob.format, blob.bytes.length);
    if (fault !== undefined) throw new MaskFormatError(blob.format, blob.bytes.length, fault);
    // Copied, not kept by reference. The SQLite adapter necessarily copies the bytes into
    // the database, so an adapter that aliased the caller's array would behave differently from the
    // one the swap contract requires it to be conformance-equivalent to — and only one of the two suites
    // could ever see the difference.
    this.#masks.set(tileIdOf(tile), { format: blob.format, bytes: blob.bytes.slice() });
  }

  /** Every tile holding at least one revealed cell, by ascending `tile_id`. */
  tiles(): TileId[] {
    return [...this.#masks.keys()].sort((a, b) => a - b).map(tileOfId);
  }

  get size(): number {
    return this.#masks.size;
  }
}
