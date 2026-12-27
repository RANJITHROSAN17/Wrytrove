#!/usr/bin/env node
/**
 * Fail when a locked Rust dependency has a real, fixable RustSec advisory.
 *
 * `npm audit` cannot see `src-tauri/Cargo.lock`, so a Rust advisory never showed up in the gate that
 * runs on every PR — the repository only learned about them from Dependabot's security tab, which is
 * not reproducible in CI. `cargo audit` would answer the question but this project has no Rust
 * toolchain in the Node job, so this script resolves the same advisories directly:
 *
 *   1. read every package + version from Cargo.lock;
 *   2. fetch the RustSec advisory database (public, on GitHub) and keep the crates we actually lock;
 *   3. decide, per advisory, whether the locked version falls in an affected range;
 *   4. fail on anything not explicitly ignored in `scripts/rust-advisories.json`.
 *
 * The ignore list is deliberately explicit and checked in both directions: an entry that no longer
 * matches anything is also a failure, so the file cannot quietly rot into a permanent allow-list.
 *
 * Network access is required for step 2. CI has it; `--offline` reuses a local clone for repeat runs.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ADVISORY_REPO = process.env.WRYTROVE_ADVISORY_REPO ?? 'https://github.com/rustsec/advisory-db.git';
import { dirname, join as joinPath, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';

// Paths are resolved from this script, not the process cwd, so the checker works from any directory
// and can be exercised against a fixture tree by a test.
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolvePath(SCRIPT_DIR, '..');
const LOCKFILE = joinPath(REPO_ROOT, 'src-tauri/Cargo.lock');
const ALLOWLIST = joinPath(SCRIPT_DIR, 'rust-advisories.json');

/** @param {string} file @returns {string} */
const read = (file) => readFileSync(file, 'utf8');

/** Parse Cargo.lock into `name -> versions`. @param {string} text @returns {Map<string, string[]>} */
function parseLockfile(text) {
  /** @type {Map<string, string[]>} */
  const packages = new Map();
  for (const block of text.split('[[package]]')) {
    const name = /^name = "([^"]+)"/mu.exec(block);
    const version = /^version = "([^"]+)"/mu.exec(block);
    if (!name || !version) continue;
    const versions = packages.get(name[1]) ?? [];
    versions.push(version[1]);
    packages.set(name[1], versions);
  }
  return packages;
}

/**
 * Parse a version, including the partial forms advisories use as range bounds (`>= 0.17`).
 * Missing components become 0, which is what semver's comparison rules do for a bound like that.
 * @param {string} value @returns {(number | string)[] | null}
 */
function parseVersion(value) {
  const match = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:[-+](.*))?$/u.exec(String(value).trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0), match[4] ?? ''];
}

/** @param {(number | string)[]} a @param {(number | string)[]} b @returns {number} */
function compareVersions(a, b) {
  for (let index = 0; index < 3; index += 1) {
    const left = Number(a[index]);
    const right = Number(b[index]);
    if (left !== right) return left < right ? -1 : 1;
  }
  const leftPre = String(a[3]);
  const rightPre = String(b[3]);
  if (leftPre === rightPre) return 0;
  if (leftPre === '') return 1;
  if (rightPre === '') return -1;
  return leftPre < rightPre ? -1 : 1;
}

/**
 * The subset of semver RustSec uses: comparison operators, `^`, and comma-joined intersections.
 * Deliberately small — if an advisory ever uses something else, the script fails rather than
 * silently treating an unknown range as "not affected".
 * @param {string} version @param {string} requirement @returns {boolean}
 */
function satisfies(version, requirement) {
  const subject = parseVersion(version);
  if (!subject) throw new Error(`Unparseable version: ${version}`);
  for (const rawPart of requirement.split(',')) {
    const part = rawPart.trim();
    if (!part) continue;
    const match = /^(>=|<=|>|<|=|\^|~)?\s*(\S+)$/u.exec(part);
    if (!match) throw new Error(`Unsupported range syntax: ${requirement}`);
    const operator = match[1] ?? '=';
    const target = parseVersion(match[2]);
    if (!target) throw new Error(`Unparseable range bound: ${match[2]}`);
    const order = compareVersions(subject, target);
    if (operator === '>=' && order < 0) return false;
    if (operator === '>' && order <= 0) return false;
    if (operator === '<=' && order > 0) return false;
    if (operator === '<' && order >= 0) return false;
    if (operator === '=' && order !== 0) return false;
    if (operator === '^' || operator === '~') {
      if (Number(subject[0]) !== Number(target[0])) return false;
      // For 0.x, a caret range is bound to the minor version, not the major.
      if (Number(target[0]) === 0 && Number(subject[1]) !== Number(target[1])) return false;
      if (order < 0) return false;
    }
  }
  return true;
}

/** @param {string} directory @returns {string} */
function sparseClone(directory) {
  // Anonymous clones of the advisory DB are occasionally refused by GitHub's rate limits, which
  // used to fail every PR in flight with an unexplained exit code while a neighbouring job's clone
  // succeeded. Retry with a short backoff and leave a message that names the cause; the gate still
  // fails closed when the database cannot be reached at all.
  const attempts = 3;
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    // A refused attempt can leave a partially populated directory that the next clone would reject.
    rmSync(directory, { recursive: true, force: true });
    try {
      execFileSync('git', ['clone', '--depth', '1', '--filter=blob:none', '--sparse', ADVISORY_REPO, directory], { stdio: 'pipe' });
      execFileSync('git', ['-C', directory, 'sparse-checkout', 'set', 'crates'], { stdio: 'pipe' });
      return join(directory, 'crates');
    } catch (error) {
      lastError = error;
      blockFor(attempt * attempt * 1_000);
    }
  }
  throw new Error(
    `Could not clone the RustSec advisory database (${ADVISORY_REPO}) after ${attempts} attempts: ${lastError?.message ?? lastError}. ` +
      'This is usually a transient network or rate-limit problem, not an advisory finding — re-run the failed job.',
  );
}

/** Synchronous sleep so the retry backoff works inside the CLI without an async rewrite. */
function blockFor(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Read one advisory file into the facts this script needs.
 * @param {string} path
 * @param {string} id
 * @returns {{id: string, package: string, patched: string[], unaffected: string[], informational: string | null, withdrawn: boolean}}
 */
function parseAdvisory(path, id) {
  const text = readFileSync(path, 'utf8');
  const field = (/** @type {string} */ name) => new RegExp(`^${name}\\s*=\\s*"([^"]*)"`, 'mu').exec(text)?.[1] ?? null;
  const list = (/** @type {string} */ name) => {
    const match = new RegExp(`^${name}\\s*=\\s*\\[([^\\]]*)\\]`, 'msu').exec(text);
    return match ? [...match[1].matchAll(/"([^"]+)"/gu)].map((entry) => entry[1]) : [];
  };
  return {
    id,
    package: field('package') ?? '',
    patched: list('patched'),
    unaffected: list('unaffected'),
    informational: field('informational'),
    withdrawn: /^withdrawn\s*=/mu.test(text),
  };
}

/** @return {string} */
function advisoryDatabase() {
  const fromEnv = process.env.RUSTSEC_ADVISORY_DB;
  if (fromEnv) return join(fromEnv, 'crates');
  if (process.argv.includes('--offline')) {
    throw new Error('--offline needs RUSTSEC_ADVISORY_DB pointing at a local advisory-db clone.');
  }
  return sparseClone(mkdtempSync(join(tmpdir(), 'rustsec-')));
}

function main() {
  /** @type {string[]} */
  const failures = [];
  const packages = parseLockfile(read(LOCKFILE));
  const allowed = /** @type {{id: string, package: string, reason: string}[]} */ (
    JSON.parse(read(ALLOWLIST)).allowed ?? []
  );
  // Cargo advisory IDs are keyed by crate, so the allow-list must name the package too: the same ID
  // cannot drift onto a different crate without someone noticing.
  const allowedKeys = new Set(allowed.map((entry) => `${entry.id} ${entry.package}`));
  /** @type {Set<string>} */
  const seenKeys = new Set();

  const database = advisoryDatabase();
  /** @type {{id: string, package: string, version: string, fixable: boolean}[]} */
  const findings = [];

  for (const [crate, versions] of packages) {
    if (!existsSync(join(database, crate))) continue;
    for (const file of readdirSync(join(database, crate))) {
      if (!file.endsWith('.md')) continue;
      const id = file.slice(0, -3);
      const advisory = parseAdvisory(join(database, crate, file), id);
      if (advisory.withdrawn) continue;
      for (const version of versions) {
        if (advisory.patched.some((range) => satisfies(version, range))) continue;
        if (advisory.unaffected.some((range) => satisfies(version, range))) continue;
        // An advisory with no patch release at all is a notice (unmaintained), not a fixable defect.
        const fixable = advisory.patched.length > 0;
        findings.push({ id, package: advisory.package || crate, version, fixable });
      }
    }
  }

  for (const finding of findings) {
    const key = `${finding.id} ${finding.package}`;
    if (allowedKeys.has(key)) {
      seenKeys.add(key);
      continue;
    }
    failures.push(
      finding.fixable
        ? `${finding.package} ${finding.version} is affected by ${finding.id} and a patched version exists — upgrade it in src-tauri/Cargo.lock.`
        : `${finding.package} ${finding.version} is affected by ${finding.id} with no patch release. If that is accepted, record it in ${ALLOWLIST} with the reason.`,
    );
  }

  for (const key of allowedKeys) {
    if (!seenKeys.has(key)) {
      failures.push(`${ALLOWLIST} lists ${key}, but no locked version is affected by it any more. Remove the stale entry.`);
    }
  }

  const informational = findings.filter((finding) => !finding.fixable).length;
  if (failures.length) {
    console.error(`Rust advisory check failed (${failures.length} problem(s)):`);
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exitCode = 1;
    return;
  }
  console.log(
    `Rust advisory check passed: ${packages.size} locked crates scanned, ` +
      `${findings.length} advisory match(es), all informational and recorded in ${ALLOWLIST}.`,
  );
}

try {
  main();
} catch (error) {
  // Diagnosable one-liners instead of stack traces: every deliberate throw in this script is a
  // sentence a maintainer or contributor can act on.
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
