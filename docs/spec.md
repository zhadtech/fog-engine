# fog-engine specification

This file is the contract. The code in `src/fog/` follows it, and the golden vectors in
`tests/fog/golden-vectors.ts` test it. When the code and this file disagree, the code is wrong.

Mask format version: **1**.

## 1. The grid

The grid is Web Mercator (EPSG:3857) on the XYZ tile scheme that common web maps use, so cell edges line up with tile
edges at every zoom.

- A **cell** is a tile of zoom 21. There are 2^21 = 2,097,152 cells on each axis.
- A **tile** is a tile of zoom 13. There are 2^13 = 8,192 tiles on each axis, and each tile holds 256 x 256 cells.
- The grid's sphere has the radius 6,378,137 m. This is not the sphere of the distance function (section 3).

With `n = 2,097,152` and `phi` the latitude in radians:

```
cell_x  = ((floor((lon + 180) / 360 * n) mod n) + n) mod n          x wraps: longitude 180 gives column 0
cell_y  = floor((0.5 - ln((1 + sin phi) / (1 - sin phi)) / (4 pi)) * n)   y does not wrap: valid only in 0 .. n-1
tile_x  = cell_x >> 8           tile_y  = cell_y >> 8
local_x = cell_x & 255          local_y = cell_y & 255
tile_id = tile_y * 8192 + tile_x                                     0 .. 67,108,863
centre  = lon (cell_x + 0.5) / n * 360 - 180,  lat atan(sinh(pi - 2 pi (cell_y + 0.5) / n))
```

**x wraps.** Longitude goes round, so a column is taken modulo n. A disc that crosses longitude 180 is one
continuous disc, and longitude 180 and longitude -180 are the same column.

**y ends.** The projection stops at the latitude atan(sinh(pi)), about 85.05 degrees north and south. A row outside
0 to n-1 is a cell that does not exist. A disc that reaches past the top or the bottom of the grid is cut there; that
is not an error. A caller that refuses a position off the grid tests the computed row, not a decimal latitude,
because no decimal latitude states the limit exactly.

**Check the range before you encode the id.** `tile_id` is a dense map onto 0 to 2^26 - 1. A tile_x of 8,192 would
give the valid id of another tile, thousands of kilometres away, and a reveal there could never be removed. So every
store asserts that x and y are each in 0 to 8,191 before it computes `tile_id`. A persistent store should also keep
`tile_x` beside `tile_id` and check both `tile_x` in 0 to 8,191 and `tile_id mod 8192 = tile_x`, so the database
refuses an aliased write even if the code before it is wrong.

Worked example: latitude 0, longitude 0 is a tile corner. Its cell is x 1,048,576, y 1,048,576; its tile is x 4,096,
y 4,096, id 33,558,528; its local cell is 0, 0, so it is bit 0 of byte 0, value 0x01. The cell is about 19.109 m wide.
The number of cells that a radius covers depends on the latitude, so the library computes it for each position and
never uses a constant.

## 2. The mask format

One mask holds one tile.

- The mask is **8,192 bytes**: 65,536 bits, one for each cell of the tile.
- The cells are in row order, y down: `bit = local_y * 256 + local_x`.
- The bits are least significant first in each byte: `byte = bit >> 3`, and the cell's value in that byte is
  `1 << (bit & 7)`.
- A bit set to 1 is a revealed cell. A tile with no stored mask is a fully fogged tile, so an empty store is a fully
  fogged world.

**The format version travels beside the mask, never inside it.** The port carries a `MaskBlob`, which is
`{ format, bytes }`. The bytes are exactly 8,192, so a store can check the length. The only version today is 1. A
store keeps the version with the bytes.

A blob with a version that this build does not know, or with a length that is not 8,192, raises `MaskFormatError`.
Its `fault` is `format` or `length`. The engine then writes nothing, and the caller must show the error, not hide it.
A new format is a new version number and a migration of the stored masks. A new meaning for old bytes is never
allowed.

## 3. The reveal rule

For a position P and a radius r in metres, **every cell that exists and whose centre satisfies
`distance(P, centre) <= r` is set.**

- The radius is inclusive. The comparison is a direct `<=` on the value that the distance function returns, never a
  bound computed again in another way, so a test at plus or minus 0.01 m of the edge tests what the code does.
- Setting is an OR. The rule is idempotent and does not depend on order. Nothing is ever cleared.
- The distance is the ground distance, so the disc is 2r across at every latitude. The distance function is a
  parameter of `reveal`, and one function serves all callers. The pinned function is `greatCircleMetres`: the
  haversine formula on a sphere of radius 6,371,008.8 m.
- Columns wrap and rows are cut (section 1).
- `reveal` reads and ORs every tile that the disc touches before it writes any of them. If one stored blob cannot be
  read, it raises the error with no write at all, because a part of a reveal could never be undone.
- `reveal` returns the tiles whose bits changed, by ascending `tile_id`. An empty list means that nothing changed and
  the caller need not write.
- The engine keeps no state about r. The caller passes r on each call. The largest radius ever used is the caller's
  record, not the engine's.
- The engine does not judge a position. It takes a position and a radius; the filters that decide whether a position
  can be trusted belong to the caller.

**Calls near the edge only.** For each row, `reveal` solves the haversine relation on the pinned sphere at r - d,
where d is the engine constant `EDGE_BAND_M`, 0.02 m. Every cell whose centre lies inside that inner window is at most
r - d from P, so it is set with no call to the distance function. Every other candidate cell is asked. d must be more
than 0.01 m and at most 0.05 m: above 0.01 m every distance function inside the swap contract agrees on those cells,
and at 0.05 m or less the edge needs at most 7 calls in a row. Where the window cannot be solved, every candidate is
asked. Changing d must never change an output.

**No flat shortcut.** A distance function other than the pinned one is allowed only with an equivalence test against
the pinned one at the largest radius in use, passing with at least ten times margin inside plus or minus 0.01 m. A
local flat (equirectangular) distance is 0.000999 m out at 140 m; the error grows about as the cube of the distance,
to about 3 mm at 200 m and about 23 mm at 400 m, where it breaks the band.

At r = 140 m, the position at latitude 0, longitude 0 reveals 164 cells across 4 tiles. A disc of 140 m touches 1 to
4 tiles; a disc of 4,800 m touches up to 16.

## 4. The levels

A renderer needs the mask at coarser zooms. Those levels are computed in memory from the masks, held by the caller,
and never stored: a stored copy would be a second record that every write had to keep in step.

- `downsample(read, tile, cellZoom)` gives one tile's mask at a cell zoom from 13 to 21.
- A level's side is `256 >> (21 - cellZoom)` pixels: 256 at zoom 21, 128 at zoom 20, 1 at zoom 13. Its size is the
  larger of 1 and `ceil(side * side / 8)` bytes: 8,192 at zoom 21, 2,048 at zoom 20.
- A level keeps the mask's layout at its own side: `bit = y * side + x`, least significant first.
- A parent pixel is the OR of its children. Revealed wins, the only direction that cannot hide a revealed cell.
- A tile with no stored mask gives a level of zeros, a fogged tile.
- A renderer that shows map zoom Z draws the cell zoom min(21, Z + 9), the deepest level whose pixel still measures at
  least one screen point.

## 5. The store port

The engine reads and writes masks only through this port:

```ts
type TileId = { readonly x: number; readonly y: number };          // a zoom 13 tile
type MaskBlob = { readonly format: number; readonly bytes: Uint8Array };

interface FogRead { getMask(tile: TileId): MaskBlob | undefined }
interface FogStore extends FogRead { putMask(tile: TileId, blob: MaskBlob): void }
```

- `getMask` gives `undefined` for a tile with no mask. That is a fogged tile, not an error.
- `putMask` is synchronous. A persistent store adds the write to the transaction that it already opened; the engine
  never waits and never decides when to commit.
- Every store asserts the tile range before it encodes `tile_id` (section 1), checks the version and the length of
  each blob it takes (section 2), and copies the bytes rather than keeping the caller's array.
- A renderer receives only `FogRead`, so its type cannot write the fog.
- `mask(read, tile)` gives the tile's 8,192 bytes, zeros for a tile with no mask, and always a copy, so a reader
  cannot change what the store holds. The engine never edits stored bytes in place.
- `InMemoryFogStore` is the reference store. A persistent store must behave the same on the golden vectors.

## 6. The swap contract

Another engine, or a new version of this one, may replace it only if it passes the golden vectors in
`tests/fog/golden-vectors.ts` and keeps these properties:

- `reveal` is a pure function of the positions and the radius;
- results are ORed;
- nothing is cleared;
- the mask format version is respected: an unknown version is an error with no write, and a new format comes with a
  new number and a migration.

The golden vectors were computed by hand, not taken from this code. A change that edits a golden vector to make the
code pass is refused.
