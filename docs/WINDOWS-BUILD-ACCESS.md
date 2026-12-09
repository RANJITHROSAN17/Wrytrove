# How to get the Windows `.exe`

Wrytrove ships a Windows x64 installer built by CI, never built by hand. This page says where the
current binary lives and how to verify it.

## The build that produced it

| Field | Value |
| --- | --- |
| Workflow | `Windows x64 preview` (`.github/workflows/windows.yml`) |
| Run | [48285711762](https://github.com/RANJITHROSAN17/Wrytrove/actions/runs/48285711762) |
| Trigger | `push` to `main` |
| Commit | `d8f5ee8a609eb82c9373915680bc30a5a3283f84` (`Merge pull request #149`) |
| Result | success, 2026-12-09 10:53 → 11:01 UTC |
| Artifact | `Wrytrove-windows-x64-release` (id `16273583594`, 4 571 671 bytes) |
| Installer | `Wrytrove_0.5.0_x64-setup.exe` (3 915 209 bytes) |
| Signing | `unsigned-preview` — see `SIGNING-MODE.txt` in the artifact |

The job log confirms every gate passed before packaging: `Cargo.lock is in sync with Cargo.toml`,
`Rust file-safety tests`, `Frontend build and unit tests`, `Browser UI regression tests on Windows`,
`Prepare dependency SBOM and license gate`, `Build unsigned Windows installer`, `Stage installer`,
`Write release checksums and manifests`, then `upload-artifact`. The MSIX step was skipped because
the Store identity variables are not configured, which is expected.

## Download it

Open either link while signed in to GitHub:

- Run page → **Artifacts** → `Wrytrove-windows-x64-release`:
  <https://github.com/RANJITHROSAN17/Wrytrove/actions/runs/48285711762>
- Direct artifact id:
  <https://api.github.com/repos/RANJITHROSAN17/Wrytrove/actions/artifacts/16273583594/zip>

The zip unpacks to the staged release folder: the `*-setup.exe`, `SHA256SUMS.txt`,
`SIGNING-MODE.txt`, `SIGNATURE-VERIFICATION.txt`, `RELEASE-MANIFEST.json`, `npm-sbom.cdx.json`,
`cargo-metadata.json`, `LICENSE-REPORT.json`, `PROVENANCE.md`, both lockfiles.

From a shell with `gh` authenticated:

```
gh run download 48285711762 -n Wrytrove-windows-x64-release -D dist-windows
```

CI artifacts expire on the repo's retention window. Once they do, use the newest successful run of
the same workflow — `gh run list --workflow windows.yml --branch main --limit 1` — or re-run
`workflow_dispatch` on `main`.

## Verify before running it

1. `certutil -hashfile Wrytrove_0.5.0_x64-setup.exe SHA256` and compare against the same file's line
   in `SHA256SUMS.txt`.
2. Read `SIGNING-MODE.txt`. It says `unsigned-preview`, so Windows SmartScreen will warn about an
   unknown publisher. That warning is accurate: this build is not Authenticode-signed. Signing only
   happens on `v*` tags with the SSL.com eSigner secrets available.
3. `docs/RELEASE-VERIFICATION.md` covers checksums, publisher checks and the provenance bundle. On
   this main-branch run no release was published (the `publish` job is tag-only), so there is no
   `.intoto.jsonl` bundle for this artifact — provenance attestation travels with tagged releases.

Install details: NSIS installer, per-user, current user `%LOCALAPPDATA%`; uninstall from Windows
Settings. There is no automatic updater. Keep backups: this is an early preview.

## What this build contains, and what it does not prove

It is the full application at `d8f5ee8`, which includes the HTTP MCP transport with its approved-host
allow-list (PR #149), the 13 keybindings, autosave, and the Rust advisory gate.

Green CI does not prove everything. Still unverified in any shipped build:

- **No live HTTP MCP round trip.** CI has no MCP server to talk to, so the native `reqwest` path and
  the consent gate are covered by unit tests and static rules only.
- **No accessibility, contrast or DPI pass.** That needs a Windows screen reader session.
- The bundled-JS size warning (main chunk ~909 kB) is accepted, not fixed.
