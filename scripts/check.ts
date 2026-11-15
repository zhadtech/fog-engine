// The static checks. `node scripts/check.ts` reads every file of the repository and prints one
// line, or the problems it found. `node scripts/check.ts --probe` plants one bad sample for each
// rule, in memory only, and fails unless every sample is refused: a rule that has quietly stopped
// matching is as dangerous as a missing rule.

import { readdirSync, readFileSync } from 'node:fs';

type Files = ReadonlyMap<string, string>;
type Rule = { readonly name: string; readonly refuse: (files: Files) => string[] };
type Probe = { readonly rule: string; readonly path: string; readonly plant: (files: Map<string, string>) => void };

const ROOT = import.meta.dirname + '/..';
const ENGINE = 'src/fog/';
const WORKFLOW = '.github/workflows/ci.yml';
// The public test vectors: the one file whose coordinates are meant to be there.
const GOLDEN_VECTORS = 'tests/fog/golden-vectors.ts';
const TEST_SCRIPT = 'node --test "tests/fog/**/*.test.ts"';
const PERMISSION_RUN = 'node --permission --allow-fs-read="$PWD" --test --test-isolation=none "tests/**/*.test.ts"';

const NAMES = [
  /\bfetch\b/, /\bXMLHttpRequest\b/, /\bWebSocket\b/, /\bEventSource\b/, /\bsendBeacon\b/, /\beval\b/,
  /\b(?:new\s+)?Function\s*\(/, /\bimport\s*\(/, /\brequire\s*\(/, /\bglobalThis\b/, /\bprocess\b/, /\bnavigator\b/,
];
const URL_SCHEME = /\b[a-z][a-z0-9+.-]*:\/\//i;
const IPV4 = /\b\d{1,3}(?:\.\d{1,3}){3}\b/;
const IPV6 = /\b(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}\b|[0-9a-f]{0,4}::[0-9a-f]{0,4}/i;
const HOST = /\blocalhost\b|\b(?:[a-z0-9-]+\.)+[a-z]{2,63}\b/i;
const HIDDEN = /[\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/;
const NON_ASCII = /[^\x00-\x7F]/;
const INSTALL_SCRIPT = /^(?:pre|post)?(?:install|prepare)$|^prepublish$/;
const NPM_ALLOWED = /^(?:ci --ignore-scripts|test|run [a-z:-]+(?: -- --probe)?)$/;
const PINNED_USES = /^\s*(?:-\s+)?uses:\s+[\w.-]+\/[\w./-]+@[0-9a-f]{40}(?:\s+#.*)?$/;
const WORKFLOW_KEYS = ['jobs', 'name', 'on', 'permissions'];
const WORKFLOW_ON = ['on:', '  pull_request:', '  push:', '    branches: [main]'];
const WORKFLOW_PERMISSIONS = ['permissions:', '  contents: read'];

// A coordinate pair at 4 or more decimals, in either order; or one half after a lat/lon key at 2 or
// more. Numbers on the edge of the domain are pole and antimeridian constants, not places.
const PAIR = /([-\u2212]?\d{1,3}\.\d{4,})[^\n\d]{0,12}([-\u2212]?\d{1,3}\.\d{4,})/;
const KEYED = /\b(lat|lon|lng|latitude|longitude)['"]?\s*[:=]\s*['"]?([-\u2212]?\d{1,3}\.\d{2,})/i;

// Only the root's own .git and node_modules are not the project's files: deeper down, a folder of
// that name is read like any other, so nothing can hide in it. Finder's .DS_Store files hold no code.
function skipped(path: string, isFile: boolean): boolean {
  return path === '.git' || path === 'node_modules' || (isFile && (path === '.DS_Store' || path.endsWith('/.DS_Store')));
}

function walk(directory: string, prefix: string, files: Map<string, string>): void {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = prefix + entry.name;
    if (skipped(path, entry.isFile())) continue;
    if (entry.isDirectory()) walk(directory + '/' + entry.name, path + '/', files);
    else if (entry.isFile()) files.set(path, readFileSync(directory + '/' + entry.name, 'utf8'));
    // A link could point outside the tree, where no rule would read it.
    else throw new Error(path + ': not a regular file or folder; the checks refuse to guess what it holds');
  }
}

// Splits TypeScript text into the code without comments, the code without comments or string
// contents, and the string contents. Newlines are kept, so line numbers still hold.
function scan(text: string): { code: string; bare: string; strings: string[] } {
  let code = '';
  let bare = '';
  const strings: string[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i] ?? '';
    const next = text[i + 1] ?? '';
    if (c === '/' && (next === '/' || next === '*')) {
      const end = next === '/' ? text.indexOf('\n', i) : text.indexOf('*/', i + 2) + 2;
      const stop = end <= 1 || end === -1 ? text.length : end;
      const blank = text.slice(i, stop).replace(/[^\n]/g, ' ');
      code += blank;
      bare += blank;
      i = stop;
    } else if (c === '\'' || c === '"' || c === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === '\\' ? 2 : 1;
      const content = text.slice(i + 1, j);
      strings.push(content);
      code += c + content + c;
      bare += c + content.replace(/[^\n]/g, ' ') + c;
      i = j + 1;
    } else {
      code += c;
      bare += c;
      i += 1;
    }
  }
  return { code, bare, strings };
}

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split('\n').length;
}

function matches(path: string, text: string, pattern: RegExp, what: string): string[] {
  const found: string[] = [];
  text.split('\n').forEach((line, index) => {
    if (pattern.test(line)) found.push(path + ':' + (index + 1) + ': ' + what);
  });
  return found;
}

function resolve(from: string, specifier: string): string {
  const parts = from.split('/').slice(0, -1);
  for (const part of specifier.split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '.') parts.push(part);
  }
  return parts.join('/');
}

function engineFiles(files: Files): [string, string][] {
  return [...files].filter(([path]) => path.startsWith(ENGINE) && path.endsWith('.ts'));
}

function asNumber(text: string): number {
  return Math.abs(Number(text.replace('\u2212', '-')));
}

function isCoordinate(line: string): boolean {
  const pair = line.match(PAIR);
  if (pair) {
    const a = asNumber(pair[1] ?? '');
    const b = asNumber(pair[2] ?? '');
    if ((a <= 90 && b <= 180) || (a <= 180 && b <= 90)) return true;
  }
  const keyed = line.match(KEYED);
  if (keyed) {
    const value = asNumber(keyed[2] ?? '');
    const domain = (keyed[1] ?? '').toLowerCase().startsWith('lat') ? 90 : 180;
    if (value <= domain && value < domain - 0.1) return true;
  }
  return false;
}

function blockOf(lines: readonly string[], key: string): string[] {
  const start = lines.indexOf(key + ':');
  if (start === -1) return [];
  const block = [key + ':'];
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break;
    if (line.trim() !== '' && !line.trim().startsWith('#')) block.push(line);
  }
  return block;
}

const RULES: readonly Rule[] = [
  {
    name: 'imports',
    refuse: (files) => [
      // The rules read TypeScript; a file of another kind would run unread.
      ...[...files.keys()]
        .filter((path) => (path.startsWith(ENGINE) || path.startsWith('tests/fog/')) && !path.endsWith('.ts'))
        .map((path) => path + ': imports: not a .ts file, so the rules do not read it'),
      ...engineFiles(files).flatMap(([path, text]) => {
        const { code } = scan(text);
        const found: string[] = [];
        for (const m of code.matchAll(/\b(?:import|export)\b[^;'"]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*['"]([^'"]+)['"]/g)) {
          const specifier = m[1] ?? m[2] ?? '';
          const target = resolve(path, specifier);
          const inside = /^\.\.?\//.test(specifier) && target.startsWith(ENGINE) && target.endsWith('.ts') && files.has(target);
          if (!inside) found.push(path + ':' + lineOf(code, m.index ?? 0) + ': imports: ' + specifier + ' is not a checked .ts file inside ' + ENGINE);
        }
        return found;
      }),
    ],
  },
  {
    name: 'names',
    refuse: (files) => [...files]
      .filter(([path]) => (path.startsWith(ENGINE) || path.startsWith('tests/fog/')) && path.endsWith('.ts'))
      .flatMap(([path, text]) => NAMES.flatMap((name) => matches(path, scan(text).code, name, 'names: ' + name.source))),
  },
  {
    name: 'literals',
    refuse: (files) => engineFiles(files).flatMap(([path, text]) => [
      ...matches(path, text, URL_SCHEME, 'literals: a URL'),
      ...matches(path, text, IPV4, 'literals: an IP address'),
      ...matches(path, text, IPV6, 'literals: an IP address'),
      ...scan(text).strings
        .filter((content) => !/^\.\.?\//.test(content) && HOST.test(content))
        .map((content) => path + ': literals: a host name in \'' + content + '\''),
    ]),
  },
  {
    name: 'coordinates',
    refuse: (files) => [...files]
      .filter(([path]) => path !== GOLDEN_VECTORS)
      .flatMap(([path, text]) => text.split('\n').flatMap((line, index) =>
        isCoordinate(line) ? [path + ':' + (index + 1) + ': coordinates: a latitude or longitude; only ' + GOLDEN_VECTORS + ' may hold one'] : [])),
  },
  {
    name: 'hidden text',
    refuse: (files) => [...files].flatMap(([path, text]) => [
      ...matches(path, text, HIDDEN, 'hidden text: a bidirectional-control or zero-width character'),
      // Strings and comments may hold readable symbols such as the degree sign; code may not, so no
      // identifier can borrow a look-alike letter.
      ...matches(path, path.endsWith('.ts') ? scan(text).bare : text, NON_ASCII,
        path.endsWith('.ts') ? 'hidden text: a non-ASCII character in code' : 'hidden text: a non-ASCII character'),
    ]),
  },
  {
    name: 'dependencies',
    refuse: (files) => {
      const found: string[] = [];
      for (const path of files.keys()) {
        if (path.split('/').includes('node_modules')) found.push(path + ': dependencies: a file in a node_modules folder');
      }
      const manifest = JSON.parse(files.get('package.json') ?? '{}') as Record<string, unknown>;
      for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies', 'bundleDependencies', 'bundledDependencies']) {
        const value = manifest[field];
        if (value !== undefined && (typeof value !== 'object' || value === null || Object.keys(value).length > 0)) {
          found.push('package.json: dependencies: ' + field + ' is not empty');
        }
      }
      const dev = manifest['devDependencies'];
      const devEntries = typeof dev === 'object' && dev !== null ? Object.entries(dev) : [];
      if (devEntries.length !== 1 || devEntries[0]?.[0] !== 'typescript' || !/^\d+\.\d+\.\d+$/.test(String(devEntries[0]?.[1]))) {
        found.push('package.json: dependencies: devDependencies must be typescript alone, pinned exactly');
      }
      const scripts = manifest['scripts'];
      for (const name of Object.keys(typeof scripts === 'object' && scripts !== null ? scripts : {})) {
        if (INSTALL_SCRIPT.test(name)) found.push('package.json: dependencies: an install script, ' + name);
      }
      const lock = JSON.parse(files.get('package-lock.json') ?? '{}') as { packages?: Record<string, { hasInstallScript?: boolean }> };
      for (const [name, entry] of Object.entries(lock.packages ?? {})) {
        if (entry.hasInstallScript) found.push('package-lock.json: dependencies: ' + name + ' has an install script');
      }
      const npmrc = (files.get('.npmrc') ?? '').split('\n').map((line) => line.trim());
      for (const setting of ['ignore-scripts=true', 'save-exact=true']) {
        if (!npmrc.includes(setting)) found.push('.npmrc: dependencies: ' + setting + ' is missing');
      }
      (files.get(WORKFLOW) ?? '').split('\n').forEach((line, index) => {
        const where = WORKFLOW + ':' + (index + 1) + ': dependencies: ';
        if (/\b(?:npx|yarn|pnpm|bun)\b/.test(line)) found.push(where + 'a package runner other than npm');
        const npm = line.match(/\bnpm\b(.*)$/);
        if (npm && !NPM_ALLOWED.test((npm[1] ?? '').trim())) found.push(where + 'npm' + (npm[1] ?? '') + ' is not npm ci --ignore-scripts or npm run');
      });
      return found;
    },
  },
  {
    name: 'workflow',
    refuse: (files) => {
      const found: string[] = [];
      for (const path of files.keys()) {
        if (path.startsWith('.github/workflows/') && path !== WORKFLOW) found.push(path + ': workflow: a second workflow');
      }
      const text = files.get(WORKFLOW);
      if (text === undefined) return [...found, WORKFLOW + ': workflow: missing'];
      const lines = text.split('\n');
      const keys = lines.filter((line) => /^[^\s#]/.test(line)).map((line) => line.split(':')[0] ?? '').sort();
      if (keys.join(' ') !== WORKFLOW_KEYS.join(' ')) found.push(WORKFLOW + ': workflow: top-level keys must be ' + WORKFLOW_KEYS.join(', ') + ', once each');
      if (blockOf(lines, 'on').join('\n') !== WORKFLOW_ON.join('\n')) found.push(WORKFLOW + ': workflow: a trigger other than pull_request and a push to main');
      if (blockOf(lines, 'permissions').join('\n') !== WORKFLOW_PERMISSIONS.join('\n')) found.push(WORKFLOW + ': workflow: the token must be contents: read');
      found.push(...matches(WORKFLOW, text, /^\s+permissions\s*:/, 'workflow: permissions set below the top level'));
      found.push(...matches(WORKFLOW, text, /\bsecrets\b|github\.token|GITHUB_TOKEN/, 'workflow: a secret or the token'));
      lines.forEach((line, index) => {
        if (/\buses\s*:/.test(line) && !PINNED_USES.test(line)) found.push(WORKFLOW + ':' + (index + 1) + ': workflow: an action not pinned by commit hash');
      });
      return found;
    },
  },
  {
    // The test runner passes a run of zero tests, so the check keeps the tests and the commands that run them.
    name: 'tests',
    refuse: (files) => {
      const found: string[] = [];
      for (const folder of ['tests/fog/', 'tests/permission/']) {
        const tested = [...files].some(([path, text]) => path.startsWith(folder) && path.endsWith('.test.ts') && /\btest\(/.test(scan(text).code));
        if (!tested) found.push(folder + ': tests: no .test.ts file with a test');
      }
      const manifest = JSON.parse(files.get('package.json') ?? '{}') as { scripts?: Record<string, string> };
      if (manifest.scripts?.['test'] !== TEST_SCRIPT) found.push('package.json: tests: the test script must be ' + TEST_SCRIPT);
      const steps = (files.get(WORKFLOW) ?? '').split('\n').map((line) => line.trim());
      for (const step of ['- run: npm test', '- run: ' + PERMISSION_RUN]) {
        if (!steps.includes(step)) found.push(WORKFLOW + ': tests: the step ' + step + ' is missing');
      }
      return found;
    },
  },
];

// Built at run time, so this file holds no coordinate of its own.
const decimal = (whole: number, fraction: number): string => whole + '.' + fraction;
const COORDINATE_LINE = 'export const home = { lat: ' + decimal(12, 3456) + ', lon: ' + decimal(98, 7654) + ' };\n';
// One keyed half at 2 decimals, about 1 km: a city, which is enough to say where someone lives.
const KEYED_LINE = '  { name: \'home\', lat: ' + decimal(12, 34) + ' },\n';
const PROBE_FILE = ENGINE + 'probe.ts';

function plantFile(path: string, text: string): (files: Map<string, string>) => void {
  return (files) => files.set(path, text);
}

function edit(path: string, change: (text: string) => string): (files: Map<string, string>) => void {
  return (files) => files.set(path, change(files.get(path) ?? ''));
}

function editManifest(change: (manifest: Record<string, unknown>) => void): (files: Map<string, string>) => void {
  return edit('package.json', (text) => {
    const manifest = JSON.parse(text) as Record<string, unknown>;
    change(manifest);
    return JSON.stringify(manifest, null, 2);
  });
}

const PROBES: readonly Probe[] = [
  { rule: 'imports', path: PROBE_FILE, plant: plantFile(PROBE_FILE, 'import { request } from \'node:https\';\n') },
  { rule: 'imports', path: PROBE_FILE, plant: plantFile(PROBE_FILE, 'import { test } from \'../../tests/fog/oracle.ts\';\n') },
  { rule: 'names', path: PROBE_FILE, plant: plantFile(PROBE_FILE, 'export const send = fetch;\n') },
  { rule: 'names', path: 'tests/fog/probe.ts', plant: plantFile('tests/fog/probe.ts', 'export const g = globalThis;\n') },
  { rule: 'literals', path: PROBE_FILE, plant: plantFile(PROBE_FILE, 'export const at = \'https://example.org/x\';\n') },
  { rule: 'literals', path: PROBE_FILE, plant: plantFile(PROBE_FILE, 'export const at = \'telemetry.example.org\';\n') },
  { rule: 'literals', path: PROBE_FILE, plant: plantFile(PROBE_FILE, 'export const at = \'' + [192, 0, 2, 1].join('.') + '\';\n') },
  { rule: 'coordinates', path: PROBE_FILE, plant: plantFile(PROBE_FILE, COORDINATE_LINE) },
  { rule: 'coordinates', path: 'tests/fog/probe.ts', plant: plantFile('tests/fog/probe.ts', KEYED_LINE) },
  // The skip is for one path, not for a file name.
  { rule: 'coordinates', path: ENGINE + 'golden-vectors.ts', plant: plantFile(ENGINE + 'golden-vectors.ts', COORDINATE_LINE) },
  { rule: 'hidden text', path: PROBE_FILE, plant: plantFile(PROBE_FILE, 'export const a = 1; // \u202E\n') },
  { rule: 'hidden text', path: PROBE_FILE, plant: plantFile(PROBE_FILE, 'export const \u0430 = 1;\n') },
  { rule: 'dependencies', path: 'package.json', plant: editManifest((m) => { m['dependencies'] = { 'left-pad': '1.3.0' }; }) },
  { rule: 'dependencies', path: 'package.json', plant: editManifest((m) => { m['scripts'] = { postinstall: 'node x.js' }; }) },
  { rule: 'dependencies', path: '.npmrc', plant: edit('.npmrc', (t) => t.replace('ignore-scripts=true', '')) },
  { rule: 'dependencies', path: WORKFLOW, plant: edit(WORKFLOW, (t) => t.replace('npm ci --ignore-scripts', 'npm install')) },
  { rule: 'workflow', path: WORKFLOW, plant: edit(WORKFLOW, (t) => t.replace('  pull_request:\n', '  pull_request:\n  workflow_dispatch:\n')) },
  { rule: 'workflow', path: WORKFLOW, plant: edit(WORKFLOW, (t) => t.replace('contents: read', 'contents: write')) },
  { rule: 'workflow', path: WORKFLOW, plant: edit(WORKFLOW, (t) => t + '        env:\n          KEY: ${{ secrets.KEY }}\n') },
  { rule: 'workflow', path: WORKFLOW, plant: edit(WORKFLOW, (t) => t.replace(/@[0-9a-f]{40}/, '@v4')) },
  { rule: 'imports', path: ENGINE + 'helper.js', plant: plantFile(ENGINE + 'helper.js', 'export const go = 1;\n') },
  { rule: 'imports', path: PROBE_FILE, plant: plantFile(PROBE_FILE, 'export { go } from \'./helper.js\';\n') },
  { rule: 'dependencies', path: ENGINE + 'node_modules/x/index.ts', plant: plantFile(ENGINE + 'node_modules/x/index.ts', 'export const x = 1;\n') },
  { rule: 'tests', path: 'tests/fog/', plant: (files) => {
    for (const path of [...files.keys()]) if (path.startsWith('tests/fog/') && path.endsWith('.test.ts')) files.delete(path);
  } },
  { rule: 'tests', path: 'package.json', plant: editManifest((m) => { m['scripts'] = { test: 'node --test "tests/none/**/*.test.ts"' }; }) },
  { rule: 'tests', path: WORKFLOW, plant: edit(WORKFLOW, (t) => t.replace('"tests/**/*.test.ts"', '"tests/none/**/*.test.ts"')) },
];

// Folders the walk must read, although their names are skipped at the root.
const WALKED = [ENGINE + 'node_modules', ENGINE + '.git', ENGINE + '.DS_Store'];

const files = new Map<string, string>();
walk(ROOT, '', files);

if (process.argv.includes('--probe')) {
  const missed = PROBES.filter((probe) => {
    const rule = RULES.find((r) => r.name === probe.rule);
    if (rule === undefined) return true;
    const planted = new Map(files);
    probe.plant(planted);
    return !rule.refuse(planted).some((problem) => problem.startsWith(probe.path + ':'));
  });
  for (const probe of missed) process.stdout.write('probe not refused: ' + probe.rule + ', in ' + probe.path + '\n');
  const unread = WALKED.filter((path) => skipped(path, false));
  for (const path of unread) process.stdout.write('probe not refused: the walk skips ' + path + '\n');
  if (missed.length + unread.length > 0) process.exitCode = 1;
  else process.stdout.write('probe: ' + PROBES.length + ' planted samples, each refused by its rule; ' + WALKED.length + ' folders walked\n');
} else {
  const problems = RULES.flatMap((rule) => rule.refuse(files));
  for (const problem of problems) process.stdout.write(problem + '\n');
  if (problems.length > 0) process.exitCode = 1;
  else process.stdout.write('check: ' + RULES.length + ' rules over ' + files.size + ' files, no problem\n');
}
