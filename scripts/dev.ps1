param([switch]$ApiOnly, [switch]$WebOnly, [switch]$Hosted, [switch]$Local)
if ($Hosted -and $Local) { throw 'Choose -Hosted or -Local.' }
$ErrorActionPreference = 'Stop'
if ($ApiOnly -and $WebOnly) { throw 'Choose one service group.' }
$root = Split-Path -Parent $PSScriptRoot
$backend = Join-Path $root 'ai-backend'
$logs = Join-Path $backend '.dev-logs'
New-Item -ItemType Directory -Force -Path $logs | Out-Null

function Start-VerdictService($name, $directory, $exe, $arguments, $url, $check) {
    $uri = [uri]$url
    $tcp = New-Object Net.Sockets.TcpClient
    try { $tcp.Connect($uri.Host, $uri.Port) } catch { }
    $busy = $tcp.Connected
    $tcp.Dispose()
    $child = $null
    $errLog = Join-Path $logs "$name.err.log"
    if (-not $busy) {
        $child = Start-Process -WindowStyle Hidden -PassThru -WorkingDirectory $directory `
            -FilePath $exe -ArgumentList $arguments -RedirectStandardError $errLog `
            -RedirectStandardOutput (Join-Path $logs "$name.out.log")
        "$($child.Id) $($child.StartTime.Ticks)" | Set-Content (Join-Path $logs "$name.pid")
        Write-Host "Starting $name..."
    }
    $deadline = [datetime]::UtcNow.AddMinutes(3)
    do {
        if ($child -and $child.HasExited) {
            Get-Content $errLog -Tail 12 | Out-Host
            throw "$name exited. See $logs"
        }
        try {
            $response = Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 4
            if (& $check $response.Content) {
                Write-Host "$name ready at $url"
                return
            }
            $reason = 'Unexpected service or model'
        } catch {
            $reason = $_.Exception.Message
            if ($_.Exception.Response.StatusCode -eq 503) { $reason = 'Loading' }
        }
        if ($busy -and $reason -ne 'Loading') { throw "$url already in use. $reason" }
        Start-Sleep -Seconds 1
    } while ([datetime]::UtcNow -lt $deadline)
    throw "$url did not become ready. $reason. See $logs"
}

if (-not $WebOnly) {
    $config = Get-Content (Join-Path $backend '.env')
    $useHosted = $Hosted -or (!$Local -and $config -match '^VERDICT_PROFILE=hosted\s*$')
    $llama = !$useHosted -and $config -match '^\s*OPENAI_BASE_URL\s*=.*(127\.0\.0\.1|localhost):8080/' -and
        $config -match '^\s*LLM_PROVIDER\s*=\s*openai\s*$'
    if ($llama) {
        # Three concurrent review branches with 16k context each.
        $server = Join-Path $backend 'tools\llama.cpp\llama-server.exe'
        $model = 'models/qwen3.5-4b-q4_k_m.gguf'
        Start-VerdictService llama $backend $server `
            "-m $model -c 49152 -np 3 -fa on -ctk q8_0 -ctv q8_0 -ngl all --fit off --reasoning off --spec-type ngram-mod --alias verdict-qwen35 --host 127.0.0.1 --port 8080" `
            'http://127.0.0.1:8080/v1/models' {
                ($args[0] | ConvertFrom-Json).data.id -contains 'verdict-qwen35'
            }
    }
    $saved = @{}
    try {
        foreach ($key in 'OPENAI_API_KEY','OPENAI_BASE_URL','OPENAI_API_BASE','OPENAI_MODEL','LLM_PROVIDER') {
            $saved[$key] = [Environment]::GetEnvironmentVariable($key)
            [Environment]::SetEnvironmentVariable($key, $null)
        }
        $uv = Get-Command uv.exe -ErrorAction SilentlyContinue
        $exe = if ($uv) { $uv.Source } else { 'python.exe' }
        $prefix = if ($uv) { '' } else { '-m uv ' }
        $module = if ($useHosted) { 'scripts.hosted' } else {
            'uvicorn app.main:app --reload --reload-dir app --env-file .env --host 127.0.0.1 --port 8000'
        }
        Start-VerdictService api $backend $exe "${prefix}run --group tts python -m $module" `
            'http://127.0.0.1:8000/api/health' {
                $health = $args[0] | ConvertFrom-Json
                if ($useHosted) {
                    return $health.model_available -and $health.model -eq 'deeprelay/deepseek-v4.1-flash-1214' -and $health.transcription -eq 'ready'
                }
                $health.model_available -and (!$llama -or $health.model -eq 'verdict-qwen35')
            }
    } finally {
        foreach ($key in $saved.Keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key]) }
    }
}
if (-not $ApiOnly) {
    Start-VerdictService web (Join-Path $root 'web') 'cmd.exe' `
        '/d /c npm.cmd run dev -- --port 5173 --strictPort' 'http://127.0.0.1:5173' {
            $args[0] -match '/src/main.tsx'
        }
}
Write-Host "Logs in $logs"
