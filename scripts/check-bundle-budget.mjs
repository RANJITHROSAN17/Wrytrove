// Bundle budget gate (Phase 3, Batch 2).
//
// The production entry chunk is the code a cold start must parse before the editor is
// interactive, so its growth is treated as a regression, not a warning. Budgets are set
// from the measured post-#176 baseline (entry 811,238 bytes raw / 246,810 bytes gzip-9,
// total JS 2,261,143 bytes) with roughly 6% headroom for toolchain jitter. Raising a
// budget requires a note in docs/PRODUCT-PLAN-2026-12-27.md explaining the trade-off.
//
// Run after `npm run build -- --manifest` (CI does both). Exit code 1 on any failure.
import { existsSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const BUNDLE_BUDGET = {
  entryRawBytes: 860_000,
  entryGzipBytes: 262_000,
  totalJsRawBytes: 2_400_000,
};

const EXPORT_MODULE_KEY = 'src/export-document.ts';

/**
 * @typedef {{ file: string, rawBytes: number, gzipBytes: number, isEntry: boolean, isDynamicEntry: boolean, manifestKey: string }} BundleAsset
 * @param {BundleAsset[]} assets
 * @returns {{ ok: boolean, failures: string[], entry: BundleAsset | undefined, totalRawBytes: number }}
 */
export function evaluateBundleBudget(assets, budget = BUNDLE_BUDGET) {
  const failures = [];
  const entry = assets.find((asset) => asset.isEntry);
  const totalRawBytes = assets.reduce((sum, asset) => sum + asset.rawBytes, 0);
  if (!entry) {
    failures.push('No entry asset found in the build manifest (key "index.html").');
  } else {
    if (entry.rawBytes > budget.entryRawBytes) {
      failures.push(`Entry JS is ${entry.rawBytes} bytes raw, over the ${budget.entryRawBytes} budget. Defer the new code behind a dynamic import or raise the budget with a documented reason.`);
    }
    if (entry.gzipBytes > budget.entryGzipBytes) {
      failures.push(`Entry JS is ${entry.gzipBytes} bytes gzip, over the ${budget.entryGzipBytes} budget.`);
    }
  }
  if (totalRawBytes > budget.totalJsRawBytes) {
    failures.push(`Total JS is ${totalRawBytes} bytes raw, over the ${budget.totalJsRawBytes} budget.`);
  }
  const exportModules = assets.filter((asset) => asset.manifestKey === EXPORT_MODULE_KEY);
  if (!exportModules.length) {
    failures.push(`Manifest has no "${EXPORT_MODULE_KEY}" asset; Print / Export must stay a separate chunk.`);
  } else if (!exportModules.some((asset) => asset.isDynamicEntry)) {
    failures.push(`"${EXPORT_MODULE_KEY}" is not a dynamic entry; it must load on demand (see PR #176), not at startup.`);
  }
  return { ok: failures.length === 0, failures, entry, totalRawBytes };
}

/**
 * @param {string} distDir
 * @returns {BundleAsset[]}
 */
export function loadAssets(distDir) {
  const manifestPath = join(distDir, '.vite', 'manifest.json');
  if (!existsSync(manifestPath)) {
    throw new Error(`No build manifest at ${manifestPath}. Run \`npm run build -- --manifest\` first.`);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const byFile = new Map();
  for (const [manifestKey, asset] of Object.entries(manifest)) {
    if (!asset.file || !asset.file.endsWith('.js')) continue;
    const filePath = join(distDir, asset.file);
    if (!existsSync(filePath)) continue;
    const buffer = readFileSync(filePath);
    const record = {
      file: asset.file,
      rawBytes: buffer.length,
      gzipBytes: gzipSync(buffer, { level: 9 }).length,
      isEntry: Boolean(asset.isEntry),
      isDynamicEntry: Boolean(asset.isDynamicEntry),
      manifestKey,
    };
    const existing = byFile.get(asset.file);
    if (existing) {
      existing.isEntry ||= record.isEntry;
      existing.isDynamicEntry ||= record.isDynamicEntry;
      if (manifestKey === EXPORT_MODULE_KEY) existing.manifestKey = manifestKey;
    } else {
      byFile.set(asset.file, record);
    }
  }
  return [...byFile.values()];
}

function main() {
  const distDir = process.argv[2] ?? 'dist';
  let assets;
  try {
    assets = loadAssets(distDir);
  } catch (error) {
    console.error(`Bundle budget: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  const result = evaluateBundleBudget(assets);
  const kb = (bytes) => `${(bytes / 1000).toFixed(1)} kB`;
  if (result.entry) {
    console.log(`Entry JS (${result.entry.file}): ${kb(result.entry.rawBytes)} raw / ${kb(result.entry.gzipBytes)} gzip (budgets ${kb(BUNDLE_BUDGET.entryRawBytes)} / ${kb(BUNDLE_BUDGET.entryGzipBytes)})`);
  }
  console.log(`Total JS: ${kb(result.totalRawBytes)} raw across ${assets.length} chunks (budget ${kb(BUNDLE_BUDGET.totalJsRawBytes)})`);
  for (const failure of result.failures) console.error(`Bundle budget FAIL: ${failure}`);
  if (!result.ok) process.exit(1);
  console.log('Bundle budget: OK');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
