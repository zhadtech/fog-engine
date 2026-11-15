# fog-engine

A small TypeScript library that keeps a "fog of war" map of the places a person has been. The world is cut into a
fixed grid of small cells. Each cell is fogged or revealed. When a position arrives with a radius, the library
reveals every cell near it. A revealed cell never goes back to fog.

The library has no dependency, makes no network connection and draws nothing. It reads and writes masks through a
small store port, so the caller chooses where the masks live: in memory, in SQLite, or anywhere else.

## The reveal rule

For a position P and a radius r in metres, every grid cell that exists and whose centre is at a ground distance of
at most r from P is revealed. The radius is inclusive. Revealing is an OR, so the same position twice changes
nothing, the order of positions does not matter, and nothing is ever cleared. The cells are those of zoom 21 in Web
Mercator, about 19 m wide at the equator, kept in masks of 8,192 bytes, one for each zoom 13 tile.

The full rules, with the mask format and its version, are in [docs/spec.md](docs/spec.md).

## Example

```ts
import { InMemoryFogStore, greatCircleMetres, mask, maskHasBit, reveal } from './src/fog/index.ts';

const store = new InMemoryFogStore();

// A disc of 140 m around latitude 0, longitude 0. The point is a tile corner, so the disc covers four tiles.
const changed = reveal(store, { lat: 0, lon: 0 }, 140, greatCircleMetres);
console.log(changed.length); // 4: the tiles whose masks changed

// The same position again sets no new cell, so no tile changes and the caller writes nothing.
console.log(reveal(store, { lat: 0, lon: 0 }, 140, greatCircleMetres).length); // 0

// The mask of one tile: 8,192 bytes, one bit for each of its 256 x 256 cells.
const bytes = mask(store, { x: 4096, y: 4096 });
console.log(maskHasBit(bytes, 0, 0)); // true: the cell at the tile's north-west corner is revealed
```

The distance function is a parameter. `greatCircleMetres` is the one the spec pins; a substitute must pass the
equivalence test that the spec describes.

## Run the tests

You need Node 24 or later and nothing else.

```sh
npm ci --ignore-scripts
npm run ci
```

`npm run ci` runs the type check, the repository checks in `scripts/check.ts`, the same checks against planted
samples that each must be refused (`npm run check -- --probe`), and the tests in `tests/fog/`. The tests in
`tests/permission/` run only in CI, under Node's permission model with no network grant, where a connection must be
refused.

## Open problems

Storage grows with every tile a person touches. A better mask format is the first open problem, with its figures
and its rules: [docs/open-problems.md](docs/open-problems.md).

## Contributing and security

Read [CONTRIBUTING.md](CONTRIBUTING.md) before you open a pull request. Report a security problem as
[SECURITY.md](SECURITY.md) says, not in a public issue.

## Licence

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
