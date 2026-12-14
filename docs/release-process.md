# Release process

## Versioning

AgentMemory uses Semantic Versioning: `MAJOR.MINOR.PATCH`.

- The first public stable release is `1.0.0`.
- A feature release increments MINOR.
- A fix release increments PATCH.
- A breaking change to the MCP tool contract or the database requires a MAJOR.

The version must match in:

- every `package.json` and workspace dependency
- `apps/dashboard/src-tauri/tauri.conf.json`
- `apps/dashboard/src-tauri/Cargo.toml`
- `apps/backend/src/server.ts` and `apps/bridge/src/backend.ts`
- `CHANGELOG.md`
- the Git tag and GitHub Release

Use `node scripts/set-version.mjs <version>` to update all code locations.

## Steps

1. Update `CHANGELOG.md`.
2. Set the version:

   ```bash
   node scripts/set-version.mjs 1.0.0
   ```

3. Run all checks:

   ```bash
   npm ci
   npm run check
   npm run verify:stdio
   ```

4. Build the installer in PowerShell:

   ```powershell
   .\scripts\package-win.ps1
   .\scripts\build-installer.ps1
   .\scripts\verify-win.ps1
   ```

5. Rename the artifact for the release:

   ```powershell
   Copy-Item .\dist\win\AgentMemory-Desktop-Setup.exe .\dist\win\AgentMemory-Setup.exe
   (Get-FileHash .\dist\win\AgentMemory-Setup.exe -Algorithm SHA256).Hash.ToLower() +
     "  AgentMemory-Setup.exe" | Out-File .\dist\win\SHA256SUMS.txt -Encoding ascii
   ```

6. Test the installer on a Windows machine. Ideally use a clean Windows 11 VM.
7. Commit and tag:

   ```bash
   git add -A
   git commit -m "Release v1.0.0"
   git tag v1.0.0
   git push origin main --tags
   ```

8. The GitHub Actions release workflow builds and attaches the artifact. If you
   build locally, upload `AgentMemory-Setup.exe` and `SHA256SUMS.txt` to the release.
9. Publish the release only after the verification jobs pass.

## GitHub Actions

`.github/workflows/release.yml` runs on a `v*.*.*` tag:

1. Install Node from the lockfile.
2. Install Rust and the MSVC target.
3. Run type checks and tests.
4. Build the dashboard and backend.
5. Build the Tauri NSIS installer.
6. Compute SHA-256.
7. Create or update a **draft** release with the installer and checksum.

The workflow uses `GITHUB_TOKEN` only. No secret is stored in the workflow file. A
failed check stops the job, so no release is published.

## Release notes

Include:

- version and date
- what changed
- known limitations
- checksum
- system requirements
- upgrade notes

## Do not

- Do not force-push or rewrite history.
- Do not publish with failed tests.
- Do not upload debug builds, test databases or local logs.
- Do not attach the development workspace.
