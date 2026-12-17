# Windows equivalent of `make test`: backend lint + tests, then the web typecheck.
param([switch]$LocalModel, [switch]$E2E)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

function Invoke-VerdictPython {
    if (Get-Command uv.exe -ErrorAction SilentlyContinue) {
        uv.exe run --group tts python -m @args
    } else {
        python.exe -m uv run --group tts python -m @args
    }
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

Push-Location "$root\ai-backend"
try {
    Invoke-VerdictPython ruff check app tests scripts/local_smoke.py
    Invoke-VerdictPython pytest
    if ($LocalModel) { Invoke-VerdictPython scripts.local_smoke }
} finally {
    Pop-Location
}

Push-Location "$root\web"
try {
    .\node_modules\.bin\tsc.cmd -b
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    if ($E2E) {
        npm.cmd run test:e2e
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
} finally {
    Pop-Location
}
