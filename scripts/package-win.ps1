# Builds dist\win: official node.exe + backend + native modules. Run from anywhere.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$NodeVersion = '24.24.0'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Check($what) { if ($LASTEXITCODE -ne 0) { throw "$what failed (exit $LASTEXITCODE)" } }

$out = Join-Path $root 'dist\win'
$cache = Join-Path $root 'dist\cache'
New-Item -ItemType Directory -Force -Path $out, $cache, (Join-Path $out 'runtime') | Out-Null

& npm run build; Check 'Build'
& npm run build -w @agentmemory/dashboard; Check 'Dashboard build'
& node scripts\assemble.mjs $out win32 x64; Check 'Assemble'
$dashboardOut = Join-Path $out 'dashboard'
if (Test-Path $dashboardOut) { Remove-Item $dashboardOut -Recurse -Force }
Copy-Item (Join-Path $root 'apps\dashboard\dist') $dashboardOut -Recurse

# The native shell is optional at package time: it needs Rust and the MSVC build tools.
$dashboardExe = Join-Path $root 'apps\dashboard\src-tauri\target\release\agentmemory-dashboard.exe'
if (Test-Path $dashboardExe) {
    Copy-Item $dashboardExe (Join-Path $out 'AgentMemory.exe') -Force
    Write-Host 'Desktop shell copied: AgentMemory.exe'
} else {
    Write-Warning 'Desktop shell not built (Rust/MSVC missing). The web dashboard is in dist\win\dashboard.'
}

$base = "https://nodejs.org/dist/v$NodeVersion"
$exe = Join-Path $cache "node-$NodeVersion.exe"
$sums = Join-Path $cache "SHASUMS256-$NodeVersion.txt"
if (-not (Test-Path $exe)) { Invoke-WebRequest -UseBasicParsing "$base/win-x64/node.exe" -OutFile $exe }
Invoke-WebRequest -UseBasicParsing "$base/SHASUMS256.txt" -OutFile $sums
$line = Get-Content $sums | Where-Object { $_ -match '\s+win-x64/node\.exe$' }
if (-not $line) { throw 'Checksum entry for win-x64/node.exe not found' }
$expected = ($line -split '\s+')[0]
$actual = (Get-FileHash $exe -Algorithm SHA256).Hash
if ($actual -ne $expected) { Remove-Item $exe; throw 'node.exe checksum mismatch. File deleted.' }
Copy-Item $exe (Join-Path $out 'runtime\node.exe') -Force
Copy-Item (Join-Path $PSScriptRoot 'verify-win.ps1') $out -Force

# One command for client configuration. %* forwards --agent and the agent id.
$shim = "@echo off`r`n`"%~dp0runtime\node.exe`" `"%~dp0app\bridge.cjs`" %*`r`n"
[IO.File]::WriteAllText((Join-Path $out 'agentmemory-bridge.cmd'), $shim, [Text.Encoding]::ASCII)
$bridgeDoc = Join-Path $root 'docs\AgentMemory-Phase-6.md'
if (Test-Path $bridgeDoc) { Copy-Item $bridgeDoc $out -Force }
$dashboardDoc = Join-Path $root 'docs\AgentMemory-Phase-7.md'
if (Test-Path $dashboardDoc) { Copy-Item $dashboardDoc $out -Force }
$releaseDoc = Join-Path $root 'docs\AgentMemory-Phase-8.md'
if (Test-Path $releaseDoc) { Copy-Item $releaseDoc $out -Force }
$readme = Join-Path $root 'README.md'
if (Test-Path $readme) { Copy-Item $readme $out -Force }

Write-Host "`nPackage ready: $out (Node $NodeVersion, checksum verified)"
