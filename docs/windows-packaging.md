# Windows packaging experiment

## Layout produced by scripts/package-win.ps1
    dist/win/
      runtime/node.exe     official Node 24.24.0, SHA-256 checked against nodejs.org
      app/backend.cjs      bundled backend
      app/selftest.cjs     native module check
      app/node_modules/    better-sqlite3, sqlite-vec, sqlite-vec-windows-x64
      verify-win.ps1

## Native modules
- better-sqlite3 13.2.0 ships a prebuilt win32-x64.node and is built on Node-API
  (NAPI_VERSION=10), so it is not tied to one Node ABI number. No compiler should be needed.
- sqlite-vec loads vec0.dll as a SQLite extension.

## Results (fill in after running)
| Check | Your PC | Clean Windows |
|---|---|---|
| package-win.ps1 | pass (Node 24.24.0, checksum verified) | n/a |
| verify-win.ps1 | pass, 16 of 16 checks | not run |

The run on the development PC used Windows 11 with Node 24.16.0 installed. The script
hides Node from PATH, copies the package to a temp folder with spaces in the path, and
runs only the bundled node.exe. See the README for the clean-machine steps.

## DLL / ABI issues
None seen. The package shows node v24.24.0, N-API 10, SQLite 3.54.1 and sqlite-vec
v0.1.9. better-sqlite3 and vec0.dll both load, and the vector search in selftest.cjs
works. No Visual C++ Redistributable install was needed on this PC.
