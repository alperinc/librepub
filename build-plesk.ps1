# Build the static IIS site. Run from Windows PowerShell or PowerShell 7.
$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
$oldStatic = $env:PUBLIC_LIBREPUB_STATIC
$oldSite = $env:SITE_URL
try {
    $env:PUBLIC_LIBREPUB_STATIC = '1'
    if (!$env:SITE_URL) { $env:SITE_URL = 'https://librepub.peekdock.com' }
    npm.cmd run build -w @librepub/core
    if ($LASTEXITCODE) { throw 'Core build failed' }
    npm.cmd run build -w @librepub/web
    if ($LASTEXITCODE) { throw 'Web build failed' }
    node scripts/plesk-startup.mjs
    if ($LASTEXITCODE) { throw 'Static startup script generation failed' }
    Copy-Item -LiteralPath deploy/iis/web.config -Destination apps/web/dist/
    foreach ($file in 'index.html','web.config','ocr/worker.min.js','ocr/tesseract-core-lstm.wasm.js','ocr/tesseract-core-simd-lstm.wasm.js','ocr/tur.traineddata.gz','ocr/eng.traineddata.gz') {
        if (!(Test-Path -LiteralPath "apps/web/dist/$file" -PathType Leaf)) { throw "Missing $file" }
    }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $out = Join-Path $PSScriptRoot ('LibrePub-Plesk-OCR-' + (Get-Date -Format yyyyMMdd-HHmmss) + '.zip')
    [IO.Compression.ZipFile]::CreateFromDirectory((Resolve-Path apps/web/dist).Path, $out)
    Write-Output $out
} finally {
    $env:PUBLIC_LIBREPUB_STATIC = $oldStatic
    $env:SITE_URL = $oldSite
    Pop-Location
}
