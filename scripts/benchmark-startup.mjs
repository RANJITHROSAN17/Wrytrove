// Startup and asset-size baseline (Phase 3, Batch 2).
//
// Measures what can be measured without a browser: production asset sizes from the build
// manifest, dev-server cold start to first HTTP 200, and preview-server start against
// `dist/`. Browser cold-open-to-first-keystroke and WebView2 numbers still need a real
// browser/probe run (see benchmarks/product/run.mjs); this script is the repeatable
// floor that catches server/asset regressions in any environment, including CI.
//
// Usage:
//   npm run build -- --manifest   (once, or pass --with-build)
//   node scripts/benchmark-startup.mjs [--with-build] [--json [file]]
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { loadAssets } from './check-bundle-budget.mjs';

const viteBin = join('node_modules', 'vite', 'bin', 'vite.js');

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Could not determine a free port.')));
        return;
      }
      server.close(() => resolve(address.port));
    });
  });
}

async function waitForOk(url, timeoutMs, child) {
  const started = performance.now();
  let lastError = '';
  while (performance.now() - started < timeoutMs) {
    if (child.exitCode !== null) throw new Error(`Server exited early with code ${child.exitCode}.`);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (response.ok) return performance.now() - started;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${url} (${lastError}).`);
}

async function measureServer(args, label) {
  const port = await freePort();
  const child = spawn(process.execPath, [viteBin, ...args, '--port', String(port), '--strictPort', '--host', '127.0.0.1'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  child.stdout.on('data', (chunk) => { serverLog += chunk; });
  child.stderr.on('data', (chunk) => { serverLog += chunk; });
  const started = performance.now();
  try {
    const readyMs = await waitForOk(`http://127.0.0.1:${port}/`, 60_000, child);
    const firstStarted = performance.now();
    await fetch(`http://127.0.0.1:${port}/`);
    const firstResponseMs = performance.now() - firstStarted;
    return { label, readyMs: Math.round(readyMs), firstResponseMs: Math.round(firstResponseMs), totalMs: Math.round(performance.now() - started) };
  } catch (error) {
    throw new Error(`${label} failed: ${error instanceof Error ? error.message : String(error)}\n${serverLog.slice(-2000)}`);
  } finally {
    child.kill('SIGTERM');
    await Promise.race([
      new Promise((resolve) => child.once('exit', resolve)),
      new Promise((resolve) => setTimeout(resolve, 3_000)).then(() => child.kill('SIGKILL')),
    ]);
  }
}

function assetSummary(distDir) {
  const assets = loadAssets(distDir);
  const entry = assets.find((asset) => asset.isEntry);
  const dynamic = assets.filter((asset) => asset.isDynamicEntry);
  const workers = assets.filter((asset) => asset.file.includes('.worker-'));
  const totalRaw = assets.reduce((sum, asset) => sum + asset.rawBytes, 0);
  const totalGzip = assets.reduce((sum, asset) => sum + asset.gzipBytes, 0);
  return {
    entry: entry ? { file: entry.file, rawBytes: entry.rawBytes, gzipBytes: entry.gzipBytes } : null,
    dynamicChunks: dynamic.length,
    workerChunks: workers.map((asset) => asset.file),
    totalJsRawBytes: totalRaw,
    totalJsGzipBytes: totalGzip,
    chunkCount: assets.length,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const withBuild = args.includes('--with-build');
  const jsonIndex = args.indexOf('--json');
  const jsonPath = jsonIndex >= 0 ? (args[jsonIndex + 1]?.startsWith('--') || !args[jsonIndex + 1] ? null : args[jsonIndex + 1]) : null;
  const results = {
    environment: {
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      cpus: 0,
    },
    assets: null,
    buildMs: null,
    devServer: null,
    previewServer: null,
  };
  const { availableParallelism } = await import('node:os');
  results.environment.cpus = availableParallelism();

  if (withBuild) {
    const started = performance.now();
    await new Promise((resolve, reject) => {
      const child = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build', '--', '--manifest'], { stdio: 'inherit', shell: process.platform === 'win32' });
      child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`Build exited with code ${code}.`))));
    });
    results.buildMs = Math.round(performance.now() - started);
  }
  results.assets = assetSummary('dist');
  results.devServer = await measureServer([], 'dev server');
  results.previewServer = await measureServer(['preview'], 'preview server');

  const kb = (bytes) => `${(bytes / 1000).toFixed(1)} kB`;
  console.log('Startup baseline (no browser; see plan §3 for browser measurement)');
  if (results.buildMs !== null) console.log(`  production build: ${results.buildMs} ms`);
  console.log(`  dev server ready: ${results.devServer.readyMs} ms (first response ${results.devServer.firstResponseMs} ms)`);
  console.log(`  preview server ready: ${results.previewServer.readyMs} ms (first response ${results.previewServer.firstResponseMs} ms)`);
  if (results.assets.entry) {
    console.log(`  entry JS: ${kb(results.assets.entry.rawBytes)} raw / ${kb(results.assets.entry.gzipBytes)} gzip`);
  }
  console.log(`  total JS: ${kb(results.assets.totalJsRawBytes)} raw / ${kb(results.assets.totalJsGzipBytes)} gzip across ${results.assets.chunkCount} chunks (${results.assets.dynamicChunks} dynamic)`);
  if (jsonIndex >= 0) {
    const text = JSON.stringify(results, null, 2);
    if (jsonPath) {
      writeFileSync(jsonPath, `${text}\n`);
      console.log(`  wrote ${jsonPath}`);
    } else {
      console.log(text);
    }
  }
}

main().catch((error) => {
  console.error(`Startup benchmark failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
