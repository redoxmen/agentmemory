# Installs the MSVC C++ build tools and Rust (MSVC host) for the Tauri dashboard.
# Run elevated. Progress is written to dist\build-tools-install.log.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$root = Split-Path -Parent $PSScriptRoot
$log = Join-Path $root 'dist\build-tools-install.log'
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $log) | Out-Null
Start-Transcript -Path $log -Force | Out-Null

function Mark($text) { Write-Host "MILESTONE $text"; Write-Host (Get-Date -Format o) }

try {
    Mark 'start'

    $vs = Join-Path $env:TEMP 'vs_BuildTools.exe'
    if (-not (Test-Path $vs)) {
        Invoke-WebRequest -UseBasicParsing 'https://aka.ms/vs/17/release/vs_BuildTools.exe' -OutFile $vs
    }
    Mark 'vs-bootstrapper-ready'

    # Minimal C++ toolchain: MSVC v143 x64/x86 compiler and a Windows 11 SDK.
    $vsArgs = @(
        '--quiet', '--wait', '--norestart', '--nocache',
        '--add', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
        '--add', 'Microsoft.VisualStudio.Component.Windows11SDK.22621',
        '--add', 'Microsoft.VisualStudio.Component.VC.Redist.14.Latest'
    )
    $p = Start-Process $vs -ArgumentList $vsArgs -Wait -PassThru
    Mark "vs-exit $($p.ExitCode)"
    if ($p.ExitCode -ne 0 -and $p.ExitCode -ne 3010) { throw "Visual Studio Build Tools failed with exit $($p.ExitCode)" }

    $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    if (-not (Test-Path $vswhere)) { throw 'vswhere.exe was not installed' }
    $install = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
    if (-not $install) { throw 'The MSVC x64/x86 build tools are not installed' }
    Mark "vs-installed $install"

    $rustup = Join-Path $env:TEMP 'rustup-init.exe'
    Invoke-WebRequest -UseBasicParsing 'https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe' -OutFile $rustup
    Mark 'rustup-downloaded'
    $r = Start-Process $rustup -ArgumentList @(
        '-y', '--default-host', 'x86_64-pc-windows-msvc', '--profile', 'minimal', '--default-toolchain', 'stable'
    ) -Wait -PassThru
    Mark "rustup-exit $($r.ExitCode)"
    if ($r.ExitCode -ne 0) { throw "rustup failed with exit $($r.ExitCode)" }

    $cargo = Join-Path $env:USERPROFILE '.cargo\bin\cargo.exe'
    if (-not (Test-Path $cargo)) { throw "cargo.exe not found at $cargo" }
    $version = & $cargo --version
    Mark "cargo $version"
    Mark 'done'
}
catch {
    Mark "failed $($_.Exception.Message)"
    Write-Host $_.ScriptStackTrace
    exit 1
}
finally {
    Stop-Transcript | Out-Null
}
