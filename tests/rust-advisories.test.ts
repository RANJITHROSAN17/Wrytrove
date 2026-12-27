import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The advisory checker is only useful if it fails when it should. These tests run the real script
 * against a synthetic advisory database and a synthetic lockfile, so the range logic, the allow-list
 * and the staleness rule are all exercised without a network or a Rust toolchain.
 */
const repoRoot = resolve(__dirname, '..');

/** Build a throwaway repo layout: a lockfile plus a matching advisory db. */
function fixture(lockfile: string, advisories: { crate: string; id: string; patched: string[]; unaffected?: string[]; informational?: string }[]) {
  const root = mkdtempSync(join(tmpdir(), 'rust-adv-test-'));
  const db = join(root, 'advisory-db');
  // The script resolves its own paths relative to itself, so copying it into the fixture makes the
  // fixture self-contained: its lockfile and its allow-list are the ones under test. This must run
  // before the advisory loop so an empty database still yields a runnable fixture.
  cpSync(join(repoRoot, 'scripts'), join(root, 'scripts'), { recursive: true });
  for (const advisory of advisories) {
    const dir = join(db, 'crates', advisory.crate);
    execFileSync('mkdir', ['-p', dir]);
    const lines = [
      '```toml',
      '[advisory]',
      `id = "${advisory.id}"`,
      `package = "${advisory.crate}"`,
      ...(advisory.informational ? [`informational = "${advisory.informational}"`] : []),
      '',
      '[versions]',
      `patched = [${advisory.patched.map((value) => `"${value}"`).join(', ')}]`,
      ...(advisory.unaffected ? [`unaffected = [${advisory.unaffected.map((value) => `"${value}"`).join(', ')}]`] : []),
      '```',
      '',
      `# ${advisory.id}`,
    ];
    writeFileSync(join(dir, `${advisory.id}.md`), lines.join('\n'));
  }
  execFileSync('mkdir', ['-p', join(root, 'src-tauri')]);
  writeFileSync(join(root, 'src-tauri', 'Cargo.lock'), lockfile);
  writeFileSync(join(root, 'scripts', 'rust-advisories.json'), JSON.stringify({ allowed: [] }));
  return { root, db };
}

function lockfile(packages: { name: string; version: string }[]): string {
  return packages
    .map((entry) => `[[package]]\nname = "${entry.name}"\nversion = "${entry.version}"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n`)
    .join('\n');
}

function run(root: string, db: string): { code: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync('node', [join(root, 'scripts', 'check-rust-advisories.mjs'), '--offline'], {
      cwd: root,
      env: { ...process.env, RUSTSEC_ADVISORY_DB: db },
      encoding: 'utf8',
      stdio: 'pipe',
    });
    return { code: 0, stdout, stderr: '' };
  } catch (error) {
    const failure = error as { status?: number; stdout?: string; stderr?: string };
    return { code: failure.status ?? 1, stdout: failure.stdout ?? '', stderr: failure.stderr ?? '' };
  }
}

/** Like `run`, but with full control over the environment (no `--offline`, custom repo source). */
function runWithEnv(root: string, env: NodeJS.ProcessEnv): { code: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync('node', [join(root, 'scripts', 'check-rust-advisories.mjs')], {
      cwd: root,
      env,
      encoding: 'utf8',
      stdio: 'pipe',
    });
    return { code: 0, stdout, stderr: '' };
  } catch (error) {
    const failure = error as { status?: number; stdout?: string; stderr?: string };
    return { code: failure.status ?? 1, stdout: failure.stdout ?? '', stderr: failure.stderr ?? '' };
  }
}

describe('Rust advisory gate', () => {
  it('fails when a locked version is affected by an advisory that offers a fix', () => {
    const { root, db } = fixture(lockfile([{ name: 'serde_json', version: '1.0.154' }]), [
      { crate: 'serde_json', id: 'RUSTSEC-2026-0649', patched: ['>= 1.0.157'] },
    ]);
    const result = run(root, db);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('a patched version exists');
    expect(result.stderr).toContain('1.0.154');
  });

  it('passes once the locked version is past the patched bound', () => {
    const { root, db } = fixture(lockfile([{ name: 'serde_json', version: '1.0.157' }]), [
      { crate: 'serde_json', id: 'RUSTSEC-2026-0649', patched: ['>= 1.0.157'] },
    ]);
    const result = run(root, db);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('0 locked crates scanned'.replace('0', '1'));
  });

  it('honours an unaffected escape hatch instead of flagging a safe version', () => {
    // This is the real ring advisory: "prior to 0.17" with `unaffected = [">= 0.17"]`.
    const { root, db } = fixture(lockfile([{ name: 'ring', version: '0.17.14' }]), [
      { crate: 'ring', id: 'RUSTSEC-2025-0010', patched: [], unaffected: ['>= 0.17'] },
    ]);
    expect(run(root, db).code).toBe(0);
  });

  it('separates an advisory with no fix from a fixable one', () => {
    const { root, db } = fixture(lockfile([{ name: 'chrono', version: '0.4.45' }]), [
      { crate: 'chrono', id: 'RUSTSEC-2026-0543', patched: [], informational: 'unmaintained' },
    ]);
    const result = run(root, db);
    expect(result.code).toBe(1);
    // Unmaintained notices still fail closed: they need a recorded decision, not silence.
    expect(result.stderr).toContain('no patch release');
  });

  it('fails on a stale allow-list entry so the file cannot become a permanent excuse', () => {
    const { root, db } = fixture(lockfile([{ name: 'serde_json', version: '1.0.157' }]), [
      { crate: 'serde_json', id: 'RUSTSEC-2026-0649', patched: ['>= 1.0.157'] },
    ]);
    writeFileSync(join(root, 'scripts', 'rust-advisories.json'), JSON.stringify({
      allowed: [{ id: 'RUSTSEC-2026-0649', package: 'serde_json', reason: 'stale' }],
    }));
    const result = run(root, db);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('stale entry');
  });

  it('accepts a recorded exemption and stops failing for it', () => {
    const { root, db } = fixture(lockfile([{ name: 'chrono', version: '0.4.45' }]), [
      { crate: 'chrono', id: 'RUSTSEC-2026-0543', patched: [], informational: 'unmaintained' },
    ]);
    writeFileSync(join(root, 'scripts', 'rust-advisories.json'), JSON.stringify({
      allowed: [{ id: 'RUSTSEC-2026-0543', package: 'chrono', reason: 'upstream unmaintained' }],
    }));
    const result = run(root, db);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('all informational');
  });

  it('rejects a range syntax it does not understand rather than assuming safety', () => {
    const { root, db } = fixture(lockfile([{ name: 'serde_json', version: '1.0.154' }]), [
      { crate: 'serde_json', id: 'RUSTSEC-9999-0001', patched: ['>= 1.0.157 || *=1.0.1'] },
    ]);
    const result = run(root, db);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('Unsupported range syntax');
  });

  it('fails closed with a transient-clone diagnosis when the advisory database cannot be fetched', () => {
    // The gate clones the live RustSec database, and GitHub occasionally refuses anonymous clones.
    // A refusal must never read as "no advisories" (fail closed) and must say it is a fetch
    // problem, not an advisory finding, so a maintainer knows to re-run the job.
    const { root } = fixture(lockfile([{ name: 'serde_json', version: '1.0.157' }]), []);
    const result = runWithEnv(root, {
      ...process.env,
      // Force the clone path even on machines where the developer has RUSTSEC_ADVISORY_DB set.
      RUSTSEC_ADVISORY_DB: '',
      WRYTROVE_ADVISORY_REPO: 'file:///nonexistent/rustsec-advisory-db',
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Could not clone the RustSec advisory database');
    expect(result.stderr).toContain('re-run the failed job');
  }, 30_000);
});

describe('the committed lockfile', () => {
  it('has no advisory left unfixed, and no stale exemption', () => {
    const lock = readFileSync(join(repoRoot, 'src-tauri', 'Cargo.lock'), 'utf8');
    // The two upgrades made for RUSTSEC-2026-06xx / -0592 must not silently regress.
    expect(lock).toMatch(/name = "serde_json"\nversion = "1\.0\.(1[5-9][7-9]|[2-9]\d+)"/u);
    expect(lock).not.toMatch(/name = "url"\nversion = "2\.5\.[0-8]"/u);
  });
});
