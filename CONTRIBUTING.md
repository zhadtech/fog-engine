# Contributing

Thank you for your help. Read this file before you open a pull request.

## Send a pull request

1. Fork the repository and make a branch from `main`.
2. Install and run the checks. You need Node 24 or later and nothing else:

   ```sh
   npm ci --ignore-scripts
   npm run ci
   ```

3. Make your change, with a test for what it changes. Keep one concern in each pull request.
4. Sign off every commit (see below), push your branch and open a pull request against `main`.
5. CI runs three jobs: `checks` (type check, repository checks, planted probes, tests), `permission` (the tests under
   Node's permission model with no network grant) and `sign-off`. All three must pass. The code owner then reviews.
   A change to `.github/`, `scripts/`, `package.json` or `package-lock.json` always needs the code owner's approval.

For a large change, open an issue first, so that we can agree on the approach before you write it.

## Sign off your commits

Every commit in a pull request must end with a line like this one:

```
Signed-off-by: Your Name <your.address@example.com>
```

`git commit -s` adds it for you, from your git name and address. You may use GitHub's no-reply address. The
`sign-off` job refuses a pull request with a commit that has no such line.

With this line you certify the Developer Certificate of Origin, version 1.1
(https://developercertificate.org/). In short, you certify that:

- you wrote the contribution, in whole or in part, and you have the right to submit it under the licence of this
  repository; or
- it is based on earlier work that, as far as you know, is under a suitable open source licence, and you have the
  right to submit it, with your changes, under the same licence; or
- someone who certified one of these three points gave it to you, and you did not change it;
- and you understand that the contribution and your sign-off, with your name and address, are public and are kept
  for as long as the project exists.

A contribution is licensed under the Apache License 2.0, the licence of this repository (section 5 of the licence).

## The rules

- **No dependency.** `dependencies` in `package.json` stays empty. TypeScript is the only development dependency,
  pinned to an exact version. No install script runs.
- **No network.** The code in `src/fog/` imports nothing outside `src/fog/`. It holds no URL, host name or IP address
  and uses no global that reaches the network. `scripts/check.ts` refuses all of these, and in CI the tests run with
  no network grant.
- **Never a real track.** Never put a position where a person really was in code, a test, an issue or a pull
  request. Tests use synthetic positions. The check refuses a coordinate pair in any file except
  `tests/fog/golden-vectors.ts`. If you report a bug that a real track shows, describe it with a made-up track that
  shows the same bug.
- **A format change needs a new format number and a migration.** The mask format is versioned (`docs/spec.md`,
  section 2). Old bytes never get a new meaning.
- **The spec is the contract.** A change to the reveal rule, the grid, the mask format or the store port changes
  `docs/spec.md` in the same pull request. The golden vectors are computed by hand; a pull request that edits a
  golden vector to make the code pass is refused.
- **Plain text in code.** Code is ASCII. No file holds a bidirectional-control or zero-width character.

## What the library does not take

- **A second grid.** There is one grid: zoom 21 cells in zoom 13 tiles, Web Mercator. Another grid, projection or
  cell size is a different library.
- **A renderer.** The library gives masks and levels. Drawing them belongs to the caller.
