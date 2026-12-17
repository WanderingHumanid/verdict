# Build a Cloudflare Pages ZIP locally. Does not upload or change any service.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$previous = @{}
Push-Location (Join-Path $root 'web')
try {
    foreach ($key in 'CF_PAGES','VITE_API_BASE_URL') {
        $previous[$key] = [Environment]::GetEnvironmentVariable($key)
    }
    $env:CF_PAGES = '1'
    $env:VITE_API_BASE_URL = 'https://verdict-api-m3yf.onrender.com'
    npm.cmd run build
    if ($LASTEXITCODE) { throw 'Pages build failed.' }
    if (-not (Test-Path 'dist/_headers')) { throw 'Missing Pages headers.' }
    $out = Join-Path $root 'dist'
    New-Item -ItemType Directory -Path $out -Force | Out-Null
    $zip = Join-Path $out 'verdict-teams-pages.zip'
    Compress-Archive -Path 'dist/*' -DestinationPath $zip -Force
    Write-Host "Local archive created at $zip"
} finally {
    foreach ($key in $previous.Keys) {
        [Environment]::SetEnvironmentVariable($key, $previous[$key])
    }
    Pop-Location
}
