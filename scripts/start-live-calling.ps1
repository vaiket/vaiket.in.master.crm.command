param(
  [ValidateSet('Auto', 'Quick', 'Named')][string]$TunnelMode = 'Auto'
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $root
$runtime = Join-Path $root '.runtime'
$envFile = Join-Path $root '.env.local'
$stateFile = Join-Path $runtime 'live-calling-services.json'
$cloudflared = Join-Path $runtime 'cloudflared.exe'
$node = if (Test-Path 'C:\Program Files\nodejs\node.exe') { 'C:\Program Files\nodejs\node.exe' } else { (Get-Command node -ErrorAction Stop).Source }
New-Item -ItemType Directory -Path $runtime -Force | Out-Null

function Set-EnvValue([string]$name, [string]$value) {
  $lines = [System.Collections.Generic.List[string]]::new()
  $found = $false
  foreach ($line in [System.IO.File]::ReadAllLines($envFile)) {
    if ($line -match "^$([regex]::Escape($name))=") {
      if (-not $found) { $lines.Add("$name=$value"); $found = $true }
    } else { $lines.Add($line) }
  }
  if (-not $found) { $lines.Add("$name=$value") }
  [System.IO.File]::WriteAllLines($envFile, $lines, [System.Text.UTF8Encoding]::new($false))
}

function Test-PortFree([int]$port) {
  if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
    throw "Port $port is already in use by a process outside this startup script."
  }
}

function Stop-ManagedServices {
  if (-not (Test-Path $stateFile)) { return }
  try { $state = Get-Content $stateFile -Raw | ConvertFrom-Json } catch { return }
  foreach ($entry in @($state.crm, $state.edge, $state.tunnel)) {
    if (-not $entry) { continue }
    $running = Get-Process -Id $entry.pid -ErrorAction SilentlyContinue
    if ($running -and $running.StartTime.ToUniversalTime().ToString('o') -eq ([datetime]$entry.startedUtc).ToUniversalTime().ToString('o')) {
      Stop-Process -Id $entry.pid -Force -ErrorAction SilentlyContinue
    }
  }
  Start-Sleep -Seconds 1
}

function Stop-WorkspaceDevServers {
  $processes = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction Stop
  $workspace = [regex]::Escape($root)
  $dev = $processes | Where-Object {
    $_.CommandLine -match $workspace -and
    ($_.CommandLine -match 'next.*"?\s+dev(?:\s|$)' -or $_.CommandLine -match 'next\\dist\\server\\lib\\start-server\.js')
  }
  foreach ($process in $dev) { Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue }
  if ($dev) { Start-Sleep -Seconds 1; Write-Output 'Stopped conflicting Vaiket Next.js development processes.' }
}

$services = @{ crm = $null; edge = $null; tunnel = $null }
function Save-Services {
  $services | ConvertTo-Json -Depth 4 | Set-Content -Path $stateFile -Encoding utf8
}
function Start-Managed([string]$name, [string]$file, [string[]]$arguments) {
  $process = Start-Process -FilePath $file -ArgumentList $arguments -WorkingDirectory $root -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput (Join-Path $runtime "$name.stdout.log") -RedirectStandardError (Join-Path $runtime "$name.stderr.log")
  $services[$name] = @{ pid = $process.Id; startedUtc = $process.StartTime.ToUniversalTime().ToString('o') }
  Save-Services
  Write-Output "$name started (PID $($process.Id))."
}
function Stop-Managed([string]$name) {
  $entry = $services[$name]
  if ($entry) { Stop-Process -Id $entry.pid -Force -ErrorAction SilentlyContinue; $services[$name] = $null; Save-Services; Start-Sleep -Seconds 1 }
}
function Wait-Status([string]$url, [int]$expected, [int]$seconds = 30) {
  $deadline = (Get-Date).AddSeconds($seconds)
  do {
    $status = 0
    try {
      if ($url -match '/api/health$') {
        $response = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 5
      } else {
        $response = Invoke-WebRequest -Uri $url -Method Post -Body 'CallUUID=readiness-probe' -ContentType 'application/x-www-form-urlencoded' -UseBasicParsing -TimeoutSec 5
      }
      $status = [int]$response.StatusCode
    } catch {
      if ($_.Exception.Response) { $status = [int]$_.Exception.Response.StatusCode }
    }
    if ($status -eq $expected) { return }
    Start-Sleep -Milliseconds 600
  } while ((Get-Date) -lt $deadline)
  throw "Readiness check failed: $url did not return HTTP $expected."
}

if (-not (Test-Path $envFile)) { throw '.env.local is missing.' }
if (-not (Test-Path $cloudflared)) {
  Write-Output 'Downloading the official Cloudflare Tunnel binary.'
  Invoke-WebRequest -Uri 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe' -OutFile $cloudflared -UseBasicParsing -TimeoutSec 120
}
if ((Get-AuthenticodeSignature $cloudflared).Status -ne 'Valid') { throw 'cloudflared.exe does not have a valid Windows signature.' }
& $node 'scripts/check-vobiz-active-calls.mjs'
if ($LASTEXITCODE -ne 0) { throw 'Could not confirm that a service restart is safe.' }
Set-EnvValue 'TELEPHONY_DIALING_ENABLED' 'false'
Set-EnvValue 'DIALING_ENABLED' 'false'
Stop-ManagedServices
Stop-WorkspaceDevServers
Test-PortFree 3100
Test-PortFree 8787
if (-not (Test-Path '.next/BUILD_ID')) { & $node 'node_modules/next/dist/bin/next' build; if ($LASTEXITCODE -ne 0) { throw 'Production build failed.' } }

try {
  $config = Join-Path $env:USERPROFILE '.cloudflared\config.yml'
  $mode = if ($TunnelMode -eq 'Auto') { if (Test-Path $config) { 'Named' } else { 'Quick' } } else { $TunnelMode }
  if ($mode -eq 'Named') {
    if (-not (Test-Path $config)) { throw 'Named Cloudflare Tunnel configuration is missing.' }
    Start-Managed 'tunnel' $cloudflared @('tunnel', '--config', $config, 'run')
    $hostname = 'voice.vaiket.in'
  } else {
    Start-Managed 'tunnel' $cloudflared @('tunnel', '--no-autoupdate', '--url', 'http://127.0.0.1:8787')
    $hostname = $null
    $deadline = (Get-Date).AddSeconds(60)
    do {
      Start-Sleep -Milliseconds 700
      $log = Get-Content (Join-Path $runtime 'tunnel.stderr.log') -Raw -ErrorAction SilentlyContinue
      if ($log -match 'https://([a-z0-9-]+\.trycloudflare\.com)') { $hostname = $Matches[1]; break }
      if (-not (Get-Process -Id $services.tunnel.pid -ErrorAction SilentlyContinue)) { throw 'cloudflared exited; check .runtime/tunnel.stderr.log.' }
    } while ((Get-Date) -lt $deadline)
    if (-not $hostname) { throw 'cloudflared did not provide a Quick Tunnel hostname.' }
  }

  Set-EnvValue 'VOBIZ_ANSWER_URL' "https://$hostname/api/telephony/vobiz/answer"
  Set-EnvValue 'VOBIZ_STATUS_CALLBACK_URL' "https://$hostname/api/telephony/vobiz/events"
  Set-EnvValue 'VOBIZ_MEDIA_WS_URL' "wss://$hostname/ws"
  Set-EnvValue 'VOBIZ_CRM_INTERNAL_ORIGIN' 'http://127.0.0.1:3100'
  Set-EnvValue 'VOBIZ_CALL_CREATE_TIMEOUT_MS' '20000'
  Start-Managed 'crm' $node @('node_modules/next/dist/bin/next', 'start', '-p', '3100', '-H', '127.0.0.1')
  Start-Managed 'edge' $node @('--import', 'tsx', 'backend/vobiz-edge/server.ts')
  Wait-Status 'http://127.0.0.1:3100/api/health' 200
  Wait-Status 'http://127.0.0.1:8787/api/telephony/vobiz/answer' 401
  Write-Output 'Local CRM and signed Vobiz edge are ready.'
  & $node 'scripts/check-live-calling-readiness.mjs'
  if ($LASTEXITCODE -ne 0) { throw 'Provider, database, or public endpoint readiness failed.' }
  & $node 'scripts/test-vobiz-public.mjs'
  if ($LASTEXITCODE -ne 0) { throw 'Signed public HTTPS/WSS simulation failed.' }
  & $node 'node_modules/tsx/dist/cli.mjs' 'scripts/test-vobiz-call-start.ts'
  if ($LASTEXITCODE -ne 0) { throw 'Mocked call creation test failed.' }

  Set-EnvValue 'TELEPHONY_DIALING_ENABLED' 'true'
  $manualEnabled = $true
  Stop-Managed 'crm'
  Start-Managed 'crm' $node @('node_modules/next/dist/bin/next', 'start', '-p', '3100', '-H', '127.0.0.1')
  Wait-Status 'http://127.0.0.1:3100/api/health' 200
  Wait-Status "https://$hostname/api/telephony/vobiz/answer" 401
  Write-Output "Manual dialing enabled. Public edge: https://$hostname"
  Write-Output 'Automatic and bulk dialing remain disabled. No call was initiated.'
} catch {
  Set-EnvValue 'TELEPHONY_DIALING_ENABLED' 'false'
  if ($manualEnabled) {
    Stop-Managed 'crm'
    Start-Managed 'crm' $node @('node_modules/next/dist/bin/next', 'start', '-p', '3100', '-H', '127.0.0.1')
  }
  Write-Error "Startup stopped with manual dialing disabled: $($_.Exception.Message)"
  throw
}
