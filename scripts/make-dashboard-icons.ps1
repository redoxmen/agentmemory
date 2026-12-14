# One-off: resizes the source artwork into the Tauri icon sizes. Run from anywhere.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$root = Split-Path -Parent $PSScriptRoot
$source = Join-Path $env:TEMP 'agentmemory-icon.jpg'
$out = Join-Path $root 'apps\dashboard\src-tauri\icons'
New-Item -ItemType Directory -Force -Path $out | Out-Null
if (-not (Test-Path $source)) { throw "Missing source image: $source" }
$image = [System.Drawing.Image]::FromFile($source)
try {
    foreach ($size in 32, 128, 256) {
        $bitmap = New-Object System.Drawing.Bitmap($size, $size)
        try {
            $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
            try {
                $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
                $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
                $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
                $graphics.DrawImage($image, 0, 0, $size, $size)
            } finally { $graphics.Dispose() }
            $name = if ($size -eq 256) { '128x128@2x.png' } else { "${size}x${size}.png" }
            $bitmap.Save((Join-Path $out $name), [System.Drawing.Imaging.ImageFormat]::Png)
        } finally { $bitmap.Dispose() }
    }
} finally { $image.Dispose() }
Write-Host "Icons written to $out"
