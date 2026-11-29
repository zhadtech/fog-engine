// Shared by the page tests: a seeded generator, masks of known shapes, a page writer that does not use the codec, so a
// crafted page states the bytes of the spec's section 7 directly, and a store in memory that keeps the merge's port.

import { MASK_BYTES, MASK_FORMAT_VERSION, maskBitIndex, tileIdOf, tileOfId } from '../../../src/fog/index.ts';
import type { MaskBlob, PageCaps, PageTile, PendingTile, SyncStore, TileId } from '../../../src/fog/index.ts';

// Three tiles on page 184: `(tile_x mod 16) * 16 + (tile_y mod 16)` = 11 * 16 + 8, in rising `tile_id`.
export const PAGE = 184;
export const A: TileId = { x: 2411, y: 3080 };
export const C: TileId = { x: 2427, y: 3080 };
export const D: TileId = { x: 2411, y: 3096 };
/** On page 200 (12 * 16 + 8), next to A on the ground. */
export const OFF_PAGE: TileId = { x: 2412, y: 3080 };

/** The caps the tests pass: a page of at most 900,000 bytes and 4,096 tiles. A caller chooses its own. */
export const CAPS: PageCaps = { maxBytes: 900_000, maxTiles: 4_096 };

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function blob(bytes: Uint8Array): MaskBlob {
  return { format: MASK_FORMAT_VERSION, bytes };
}

export function emptyBytes(): Uint8Array {
  return new Uint8Array(MASK_BYTES);
}

export function fullBytes(): Uint8Array {
  return new Uint8Array(MASK_BYTES).fill(0xff);
}

export function oneCellBytes(localX: number, localY: number): Uint8Array {
  const bytes = emptyBytes();
  const bit = maskBitIndex(localX, localY);
  bytes[bit >> 3] = 1 << (bit & 7);
  return bytes;
}

/** A disc of `radius` cells about the tile's centre, in local cells (no coordinates). */
export function discBytes(radius: number): Uint8Array {
  const bytes = emptyBytes();
  for (let y = 128 - radius; y <= 128 + radius; y += 1) {
    const half = Math.floor(Math.sqrt(radius * radius - (y - 128) * (y - 128)));
    for (let x = 128 - half; x <= 128 + half; x += 1) {
      const bit = maskBitIndex(x, y);
      bytes[bit >> 3] |= 1 << (bit & 7);
    }
  }
  return bytes;
}

export function noiseBytes(rng: () => number): Uint8Array {
  const bytes = emptyBytes();
  for (let i = 0; i < MASK_BYTES; i += 1) bytes[i] = Math.floor(rng() * 256);
  return bytes;
}

/** About `count` random non-zero bytes: a sparse random clearing. */
export function sparseBytes(rng: () => number, count: number): Uint8Array {
  const bytes = emptyBytes();
  for (let n = 0; n < count; n += 1) bytes[Math.floor(rng() * MASK_BYTES)] = 1 + Math.floor(rng() * 255);
  return bytes;
}

export type Entry = { readonly id: number; readonly format: number; readonly payload: Uint8Array };

export function rawEntry(tile: TileId, bytes: Uint8Array): Entry {
  return { id: tileIdOf(tile), format: 1, payload: bytes };
}

/** One run-length token: kind 0 (00-run), 1 (FF-run) or 2 (literal), and its length. */
export function token(kind: number, length: number): number[] {
  const word = (kind << 14) | length;
  return [word & 0xff, word >> 8];
}

/** A page in format 1, written byte by byte from the spec: header, then each entry as given (order and all). */
export function pageBytes(
  entries: readonly Entry[],
  header: { format?: number; cellZoom?: number; tileZoom?: number; count?: number } = {},
): Uint8Array {
  const out: number[] = [header.format ?? 1, header.cellZoom ?? 21, header.tileZoom ?? 13];
  const count = header.count ?? entries.length;
  out.push(count & 0xff, count >> 8);
  for (const { id, format, payload } of entries) {
    out.push(id & 0xff, (id >>> 8) & 0xff, (id >>> 16) & 0xff, id >>> 24, format, payload.length & 0xff, payload.length >> 8);
    out.push(...payload);
  }
  return Uint8Array.from(out);
}

/**
 * A store in memory that keeps the merge's port as the spec's section 8 states it: a local reveal ORs in and puts the
 * tile in the outbox with a new rev; a received page ORs every tile in, stores the server's fields and lifts a hold, and
 * a tile the received mask covers leaves the outbox.
 */
export class MemorySyncStore implements SyncStore {
  readonly #masks = new Map<number, Uint8Array>();
  readonly #pending = new Map<number, number>();
  readonly #fields = new Map<number, Uint8Array>();
  readonly #held = new Set<number>();
  #rev = 0;

  /** A local reveal: ORs `bytes` into the tile and puts it in the outbox. */
  reveal(tile: TileId, bytes: Uint8Array): void {
    const id = tileIdOf(tile);
    const merged = (this.#masks.get(id) ?? emptyBytes()).map((byte, i) => byte | (bytes[i] ?? 0));
    this.#masks.set(id, merged);
    this.#rev += 1;
    this.#pending.set(id, this.#rev);
  }

  getMask(tile: TileId): MaskBlob | undefined {
    const bytes = this.#masks.get(tileIdOf(tile));
    return bytes === undefined ? undefined : blob(bytes.slice());
  }

  tiles(): TileId[] {
    return [...this.#masks.keys()].sort((a, b) => a - b).map(tileOfId);
  }

  syncPending(): PendingTile[] {
    return [...this.#pending].sort(([a], [b]) => a - b).map(([id, rev]) => ({ tile: tileOfId(id), rev }));
  }

  serverFieldsOf(page: number): Uint8Array | undefined {
    return this.#held.has(page) ? undefined : this.#fields.get(page);
  }

  receivePage(page: number, tiles: readonly PageTile[], serverFields: Uint8Array): readonly TileId[] {
    const changed: TileId[] = [];
    for (const { tile, blob: remote } of tiles) {
      const id = tileIdOf(tile);
      const stored = this.#masks.get(id);
      if (stored === undefined && remote.bytes.every((byte) => byte === 0)) continue;
      const merged = remote.bytes.map((byte, i) => byte | (stored?.[i] ?? 0));
      if (stored === undefined || merged.some((byte, i) => byte !== stored[i])) changed.push(tile);
      this.#masks.set(id, merged);
      if (merged.every((byte, i) => byte === remote.bytes[i])) this.#pending.delete(id);
      else if (!this.#pending.has(id)) this.#pending.set(id, 1);
    }
    this.#fields.set(page, serverFields.slice());
    this.#held.delete(page);
    return changed;
  }

  holdPage(page: number): void {
    this.#held.add(page);
  }

  heldPages(): number[] {
    return [...this.#held].sort((a, b) => a - b);
  }
}
