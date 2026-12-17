# Stop only processes started by this checkout, guarding against PID reuse.
$ErrorActionPreference = 'Stop'
$logs = Join-Path (Split-Path -Parent $PSScriptRoot) 'ai-backend\.dev-logs'
foreach ($name in 'web', 'api', 'llama') {
    $file = Join-Path $logs "$name.pid"
    if (-not (Test-Path -LiteralPath $file)) { continue }
    $number, $ticks = (Get-Content -LiteralPath $file) -split ' '
    $service = Get-Process -Id ([int]$number) -ErrorAction SilentlyContinue
    if ($service -and $service.StartTime.Ticks -eq [long]$ticks) {
        taskkill.exe /PID $service.Id /T /F
        if ($LASTEXITCODE) { throw "Could not stop $name" }
    }
    Remove-Item -LiteralPath $file
}
