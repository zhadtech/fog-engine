# Open problems

Problems that are open for contributors. Each one says what is known, with its figures, and what a solution must
keep. Open an issue to discuss an approach before you send a large pull request.

## 1. Storage growth

Every tile that a person touches keeps a mask of 8,192 bytes, even when only a few of its 65,536 cells are revealed.
Storage grows with every new place.

The figures:

- A zoom 21 mask PNG is 8,530 bytes, full or empty (a stored, uncompressed PNG).
- A stored mask is 8,192 bytes, and the data model allows up to 12 KB per touched tile.
- Whole world: 67,108,864 tiles x 8,530 B = 572 GB. It is a ceiling nobody reaches. A 1,000 km trip is about 3 MB.
  Land only is roughly 100 GB (a rough estimate).
- Most touched tiles are nearly empty, so a sparse format is the likely win (not measured).

What is known beyond those figures:

- The renderer that drew masks as PNG images is gone, so the 8,192-byte stored mask is the figure that stays. For the
  whole world that is 550 GB. Measured inside a SQLite store, a tile takes 8,847 B.
- The page format (spec, section 7; `src/fog/page/page.ts`) already allows a run-length tile, tile format 2, and one
  user of the library plans its transfers with 1.7 KB a tile. The store on the phone still keeps the raw mask, so the
  page codec is the place to start: a stored format can reuse its run-length code and its tests.
- One mask re-encoded with compression measured 3,541 B, so raw is an upper bound.

**A solution must keep:**

- every bit: a lossless round trip;
- merge by OR, with no dependence on order, and nothing cleared;
- a new format number with a migration, never a new meaning for old bytes;
- a worst case no larger than raw plus a small header;
- a decode cost that a phone can pay for each tile;
- tests on synthetic tracks only.
