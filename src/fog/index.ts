// Owns: cell maths, the reveal disc, masks, the in-memory pyramid, the blob format version.
// May import: nothing outside itself.
// Must not import: react-native, expo, maplibre, SQL, or "fix" as a concept.
// The spec's sections: grid, mask format, reveal rule, swap contract.

export type { Distance, FogRead, FogStore, LatLon, MaskBlob, TileId } from './types.ts';

export type { MaskFault } from './mask.ts';

export { DISTANCE_RADIUS_M, EDGE_BAND_M, greatCircleMetres } from './distance.ts';

export {
  CELL_ZOOM,
  GRID_CELLS,
  GRID_TILES,
  MERCATOR_RADIUS_M,
  TILE_CELLS,
  TILE_ZOOM,
  assertTileOnGrid,
  cellCentre,
  cellXOfLon,
  cellYOfLat,
  isOnGrid,
  latOfCellYCentre,
  latOfCellYEdge,
  lonOfCellXCentre,
  lonOfCellXEdge,
  tileIdOf,
  tileOfCell,
  tileOfId,
} from './grid.ts';

export {
  MASK_BITS,
  MASK_BYTES,
  MASK_FORMAT_VERSION,
  MaskFormatError,
  emptyMask,
  mask,
  maskBitIndex,
  maskBlobOf,
  maskFault,
  maskHasBit,
  readMaskBytes,
} from './mask.ts';

export { InMemoryFogStore } from './store.ts';
export { reveal } from './reveal.ts';
export { downsample, pyramidBytes, pyramidSide } from './pyramid.ts';
