# Builds the per-user NSIS installer from dist\win. Run package-win.ps1 first.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$cargoBin = Join-Path $env:USERPROFILE '.cargo\bin'
if (Test-Path (Join-Path $cargoBin 'cargo.exe')) { $env:PATH = "$cargoBin;$env:PATH" }

function Check($what) { if ($LASTEXITCODE -ne 0) { throw "$what failed (exit $LASTEXITCODE)" } }

if (-not (Test-Path 'dist\win\runtime\node.exe') -or -not (Test-Path 'dist\win\app\bridge.cjs')) {
    throw 'dist\win is not assembled. Run .\scripts\package-win.ps1 first.'
}

& npm run tauri -w @agentmemory/dashboard -- build; Check 'Tauri installer build'

$bundle = 'apps\dashboard\src-tauri\target\release\bundle\nsis'
$setup = Get-ChildItem $bundle -Filter '*.exe' -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $setup) { throw "No NSIS installer in $bundle" }

$target = 'dist\win\AgentMemory-Desktop-Setup.exe'
Copy-Item $setup.FullName $target -Force
Write-Host "Installer ready: $target ($([math]::Round($setup.Length / 1MB, 1)) MB)"
