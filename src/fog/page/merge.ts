// The merge (spec: the merge): OR, both ways, and the two calls a sync makes with a page.
//
// Why the server never loses a bit: a page is built from every local row of the page, with the server's fields of the
// last record of that page this store ORed in or had accepted, and the server saves it only while those fields are its
// current ones. So the content sent holds the server's. Received pages only OR, so nothing remote un-clears a cell.
// The store does each half in one transaction; this file decides what goes in it.

import type { FogRead, MaskBlob, TileId } from '../types.ts';
import { decodePage, encodePage, pageOf } from './page.ts';
import type { PageCaps, PageRefusal, PageTile, TileRefusals } from './page.ts';

/** One outbox row: a tile that may hold bits the server lacks, and its `rev` when read. */
export type PendingTile = { readonly tile: TileId; readonly rev: number };

/** The store's half of a sync (spec: the merge). A persistent store keeps it in its own transactions. */
export interface SyncStore extends FogRead {
  tiles(): TileId[];
  syncPending(): PendingTile[];
  serverFieldsOf(page: number): Uint8Array | undefined;
  /** Returns the tiles whose stored mask changed. */
  receivePage(page: number, tiles: readonly PageTile[], serverFields: Uint8Array): readonly TileId[];
  /** Keeps a page this version cannot read from being sent, across restarts, until a readable receive of it. */
  holdPage(page: number): void;
  heldPages(): number[];
}

export type ReceiveOutcome =
  | { readonly kind: 'merged'; readonly tiles: number; readonly refused: TileRefusals; readonly changed: readonly TileId[] }
  | { readonly kind: 'held'; readonly reason: PageRefusal };

/**
 * A page to send, or one too big to. `sent` and `builtWith` go back to the store once the server saves it, so a tile
 * changed since stays pending and an acknowledgement that lands after the page moved on changes nothing.
 */
export type Outgoing =
  | {
      readonly kind: 'send';
      readonly page: number;
      readonly bytes: Uint8Array;
      readonly sent: readonly PendingTile[];
      readonly builtWith: Uint8Array | undefined;
    }
  | { readonly kind: 'over-cap'; readonly page: number; readonly bytes: number; readonly tiles: number };

/** `local OR remote`, as a new mask; neither input changes. An absent local row is a fogged tile. */
export function mergeMask(local: Uint8Array | undefined, remote: Uint8Array): Uint8Array {
  const merged = new Uint8Array(remote);
  if (local === undefined) return merged;
  for (let byte = 0; byte < merged.length; byte += 1) merged[byte] = (merged[byte] ?? 0) | (local[byte] ?? 0);
  return merged;
}

/**
 * A record from the server. A page this version cannot read is held: no tile is written and its fields are not stored,
 * so it stays on the server, and the hold is stored so this store does not send that page, now or after a restart.
 * Otherwise every readable tile ORs in, with the fields, in one transaction, which lifts a hold; the refusals come back
 * as counts only.
 */
export function receiveRecord(store: SyncStore, page: number, bytes: Uint8Array, serverFields: Uint8Array, caps: PageCaps): ReceiveOutcome {
  const decoded = decodePage(page, bytes, caps);
  if (decoded.kind === 'refused') {
    store.holdPage(page);
    return { kind: 'held', reason: decoded.reason };
  }
  const changed = store.receivePage(page, decoded.tiles, serverFields);
  return { kind: 'merged', tiles: decoded.tiles.length, refused: decoded.refused, changed };
}

/** The pages holding a pending tile, ascending, less the held ones. */
export function pendingPages(store: SyncStore): number[] {
  const held = new Set(store.heldPages());
  return [...new Set(store.syncPending().map(({ tile }) => pageOf(tile)))].filter((page) => !held.has(page)).sort((a, b) => a - b);
}

/** Builds `page` from every local row on it, or undefined when none of its tiles is pending or the page is held. */
export function buildSend(store: SyncStore, page: number, caps: PageCaps): Outgoing | undefined {
  if (store.heldPages().includes(page)) return undefined;
  const sent = store.syncPending().filter(({ tile }) => pageOf(tile) === page);
  if (sent.length === 0) return undefined;
  const tiles: PageTile[] = [];
  for (const tile of store.tiles()) {
    if (pageOf(tile) !== page) continue;
    const blob: MaskBlob | undefined = store.getMask(tile);
    if (blob !== undefined) tiles.push({ tile, blob });
  }
  const encoded = encodePage(page, tiles, caps);
  if (encoded.kind === 'over-cap') return { kind: 'over-cap', page, bytes: encoded.bytes, tiles: encoded.tiles };
  return { kind: 'send', page, bytes: encoded.bytes, sent, builtWith: store.serverFieldsOf(page) };
}
