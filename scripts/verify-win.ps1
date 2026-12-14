# Tests a packaged folder. Needs only Windows PowerShell: no Node, npm or Git.
param([string]$Package)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Net.Http -ErrorAction SilentlyContinue
if (-not $Package) {
    if (Test-Path (Join-Path $PSScriptRoot 'runtime')) { $Package = $PSScriptRoot }
    else { $Package = Join-Path (Split-Path -Parent $PSScriptRoot) 'dist\win' }
}
if (-not (Test-Path (Join-Path $Package 'runtime\node.exe'))) { throw "No package at $Package. Run package-win.ps1 first." }

$script:failed = 0
function Result($ok, $name, $detail) {
    if ($ok) { Write-Host "PASS  $name" -ForegroundColor Green }
    else { Write-Host "FAIL  $name  $detail" -ForegroundColor Red; $script:failed++ }
}

# Copy to a path with spaces, and hide any installed Node from child processes.
$work = Join-Path $env:TEMP ('AgentMemory verify ' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$bundle = Join-Path $work 'My App'
$data = Join-Path $work 'My Data'
New-Item -ItemType Directory -Force -Path $bundle | Out-Null
Copy-Item (Join-Path $Package 'runtime'), (Join-Path $Package 'app') $bundle -Recurse
Copy-Item (Join-Path $Package 'agentmemory-bridge.cmd') $bundle
$node = Join-Path $bundle 'runtime\node.exe'
$backend = Join-Path $bundle 'app\backend.cjs'

$oldPath = $env:PATH
$oldNodeVars = $env:NODE_PATH, $env:NODE_OPTIONS
$env:PATH = "$env:SystemRoot\System32;$env:SystemRoot"
$env:NODE_PATH = $null
$env:NODE_OPTIONS = $null
$env:AGENTMEMORY_DATA_DIR = $data
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$listener.Start(); $port = $listener.LocalEndpoint.Port; $listener.Stop()
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$listener.Start(); $mcpPort = $listener.LocalEndpoint.Port; $listener.Stop()
$env:AGENTMEMORY_PORT = "$port"
$env:AGENTMEMORY_MCP_PORT = "$mcpPort"
$url = "http://127.0.0.1:$port/api/v1"
$script:procs = @()

function Start-Backend($tag) {
    $p = Start-Process $node -ArgumentList "`"$backend`"" -PassThru -WindowStyle Hidden `
        -RedirectStandardError (Join-Path $work "$tag.err") -RedirectStandardOutput (Join-Path $work "$tag.out")
    $null = $p.Handle   # needed to read ExitCode in Windows PowerShell 5.1
    $script:procs += $p
    return $p
}
function Wait-Healthy {
    for ($i = 0; $i -lt 100; $i++) {
        try { if ((Invoke-RestMethod "$url/health" -TimeoutSec 2).ok) { return $true } } catch { Start-Sleep -Milliseconds 100 }
    }
    return $false
}
function Api($method, $path, $body) {
    $a = @{ Method = $method; Uri = "$url$path"; Headers = @{ Authorization = "Bearer $script:token" }; TimeoutSec = 10 }
    if ($null -ne $body) { $a.Body = ($body | ConvertTo-Json); $a.ContentType = 'application/json' } elseif ($method -in @('Post', 'Put', 'Patch')) { $a.Body = '{}'; $a.ContentType = 'application/json' }
    $reply = Invoke-RestMethod @a
    $reply   # re-emit so PowerShell 5.1 unrolls JSON arrays
}

try {
    Result (-not (Get-Command node -ErrorAction SilentlyContinue)) 'No global Node is reachable on PATH'

    $json = & $node (Join-Path $bundle 'app\selftest.cjs')
    $self = $json | ConvertFrom-Json
    Result $self.ok 'better-sqlite3 and sqlite-vec load; vector search works' $self.error
    if (-not $self.ok) { throw 'Native modules failed. See the error above.' }
    $expectedExe = '*' + (Split-Path $work -Leaf) + '\My App\runtime\node.exe'   # TEMP may be a short 8.3 path
    Result ($self.execPath -like $expectedExe) 'Runs on the bundled node.exe' $self.execPath
    Write-Host "      node $($self.node), N-API $($self.napi), SQLite $($self.sqliteVersion), sqlite-vec $($self.vecVersion)"

    $first = Start-Backend 'first'
    $up = Wait-Healthy
    Result $up 'Backend starts' (Get-Content (Join-Path $work 'first.err') -Raw)
    if (-not $up) { throw 'Backend did not start' }
    $script:token = (Get-Content (Join-Path $data 'admin-token') -Raw).Trim()

    $code = 0
    try { Invoke-RestMethod "$url/projects" -TimeoutSec 5 | Out-Null } catch { $code = [int]$_.Exception.Response.StatusCode }
    Result ($code -eq 401) 'Request without token is refused' "status $code"

    $addresses = @(Get-NetTCPConnection -LocalPort $port -State Listen | Select-Object -ExpandProperty LocalAddress)
    Result ($addresses.Count -eq 1 -and $addresses[0] -eq '127.0.0.1') 'Listens only on 127.0.0.1' ($addresses -join ',')

    $project = Api Post '/projects' @{ name = 'Verify project' }
    Api Post "/projects/$($project.id)/memories" @{ category = 'discovery'; content = 'Survives a restart' } | Out-Null

    # MCP on its own port: no token is refused, an agent token works.
    $agent = Api Post '/agents' @{ name = 'Verify agent'; permissions = @(@{ projectId = $project.id; permission = 'write' }) }
    $script:agentToken = $agent.token
    $init = '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"verify","version":"1"}}}'
    $mcpUrl = "http://127.0.0.1:$mcpPort/mcp"
    $code = 0
    try {
        Invoke-RestMethod $mcpUrl -Method Post -Body $init -ContentType 'application/json' -TimeoutSec 10 | Out-Null
    } catch { $code = [int]$_.Exception.Response.StatusCode }
    Result ($code -eq 401) 'MCP refuses a request without an agent token' "status $code"
    # Read only the response head: the MCP answer is an event stream that stays open.
    $client = New-Object System.Net.Http.HttpClient
    $client.Timeout = [TimeSpan]::FromSeconds(15)
    $mcpRequest = New-Object System.Net.Http.HttpRequestMessage([System.Net.Http.HttpMethod]::Post, $mcpUrl)
    $mcpRequest.Headers.Add('Authorization', "Bearer $script:agentToken")
    $mcpRequest.Headers.Add('Accept', 'application/json, text/event-stream')
    $mcpRequest.Content = New-Object System.Net.Http.StringContent($init, [System.Text.Encoding]::UTF8, 'application/json')
    $mcpStatus = 0
    $mcpBody = ''
    try {
        $mcpResponse = $client.SendAsync($mcpRequest, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
        $mcpStatus = [int]$mcpResponse.StatusCode
        $mcpStream = $mcpResponse.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
        $buffer = New-Object byte[] 2048
        $read = $mcpStream.ReadAsync($buffer, 0, $buffer.Length).GetAwaiter().GetResult()
        $mcpBody = [System.Text.Encoding]::UTF8.GetString($buffer, 0, $read)
        $mcpResponse.Dispose()
    }
    finally { $client.Dispose() }
    Result ($mcpStatus -eq 200 -and $mcpBody -match 'agentmemory') 'MCP accepts an agent token on the packaged runtime' "status $mcpStatus"
    $code = 0
    try {
        Invoke-RestMethod "$url/projects" -Headers @{ Authorization = "Bearer $script:agentToken" } -TimeoutSec 5 | Out-Null
    } catch { $code = [int]$_.Exception.Response.StatusCode }
    Result ($code -eq 401) 'Agent token does not open the admin API' "status $code"

    # Migration 5: save a checkpoint, then look for it after a restart.
    $checkpoint = Api Post "/projects/$($project.id)/checkpoints" @{
        title = 'Verify checkpoint'
        summary = 'State saved by the verify script before a restart.'
        completedWork = @('Created the project and the memory')
        nextAction = 'Read the checkpoint after the restart'
    }

    # Phase 8: the packaged maintenance tool backs up a live database.
    $backup = Join-Path $work 'packaged-backup'
    $backupText = (& $node (Join-Path $bundle 'app\maintenance.cjs') backup --data-dir $data --out $backup) -join "`n"
    Result ($LASTEXITCODE -eq 0 -and (Test-Path (Join-Path $backup 'agentmemory.db')) `
        -and (Test-Path (Join-Path $backup 'manifest.json'))) 'Packaged backup runs against a live database' $backupText
    $validateText = (& $node (Join-Path $bundle 'app\maintenance.cjs') validate $backup) -join "`n"
    Result ($LASTEXITCODE -eq 0 -and $validateText -match 'Backup is valid') 'Packaged backup validates' $validateText

    $second = Start-Backend 'second'
    $exited = $second.WaitForExit(15000)
    Result ($exited -and $second.ExitCode -eq 3) 'Second copy exits cleanly' "exit $($second.ExitCode)"
    Result (Wait-Healthy) 'First copy is still running'

    Api Post '/admin/shutdown' $null | Out-Null
    Result ($first.WaitForExit(15000) -and $first.ExitCode -eq 0) 'Graceful shutdown' "exit $($first.ExitCode)"
    Result (-not (Test-Path (Join-Path $data 'runtime.json'))) 'runtime.json removed on shutdown'

    $third = Start-Backend 'third'
    Result (Wait-Healthy) 'Restarts (and the database passes its integrity check)'
    $saved = @(Api Get "/projects/$($project.id)/memories" $null)
    Result ($saved.Count -eq 1 -and $saved[0].content -eq 'Survives a restart') 'Project and memory survive restart'
    $latest = Api Get "/projects/$($project.id)/checkpoints/latest" $null
    Result ($latest.id -eq $checkpoint.id -and $latest.nextAction -eq 'Read the checkpoint after the restart') 'Checkpoint survives restart'

    # Phase 6: credentials, generated client configuration and the stdio bridge.
    $credFile = Join-Path $data "credentials\$($agent.agent.id).json"
    Result (Test-Path $credFile) 'Agent credential file is stored per agent'
    Result ((Get-Content $credFile -Raw).Contains($script:agentToken)) 'Credential file holds the agent token'
    $credBroad = @((Get-Acl $credFile).Access | Where-Object {
        $_.IdentityReference.Value -match '(^Everyone$|\\Users$|Authenticated Users$)' })
    Result ($credBroad.Count -eq 0) 'Credential file is not readable by other users' ($credBroad.IdentityReference -join ',')

    $runtimeAcl = @((Get-Acl (Join-Path $data 'runtime.json')).Access | Where-Object {
        $_.IdentityReference.Value -match '(^Everyone$|\\Users$|Authenticated Users$)' })
    Result ($runtimeAcl.Count -eq 0) 'runtime.json is not readable by other users' ($runtimeAcl.IdentityReference -join ',')
    $commandLine = (Get-CimInstance Win32_Process -Filter "ProcessId=$($first.Id)").CommandLine
    Result (-not ($commandLine -match 'am_(admin|agent)_')) 'Backend command line holds no token' $commandLine

    $bridgeEntry = Join-Path $bundle 'app\bridge.cjs'
    $bridgeCmd = Join-Path $bundle 'agentmemory-bridge.cmd'
    $configText = (& $node $bridgeEntry config --agent $agent.agent.id --client claude-desktop) -join "`n"
    $configCode = $LASTEXITCODE
    $config = $configText | ConvertFrom-Json
    $expectedNode = Join-Path $bundle 'runtime\node.exe'
    $expectedEntry = Join-Path $bundle 'app\bridge.cjs'
    Result ($configCode -eq 0 -and $config.mcpServers.agentmemory.command -eq $expectedNode `
        -and $config.mcpServers.agentmemory.args[0] -eq $expectedEntry) 'Client config uses the bundled Node and bridge entrypoint' $configText
    Result (-not $configText.Contains($script:agentToken)) 'Client config contains no agent token'
    $opencodeText = (& $bridgeCmd config --agent $agent.agent.id --client opencode) -join "`n"
    Result ($LASTEXITCODE -eq 0 -and $opencodeText -match '"servers"' -and -not $opencodeText.Contains($script:agentToken)) 'Bridge launcher works from a path with spaces' $opencodeText

    # Keep stdin open until both answers arrive; the bridge exits only after that.
    $bridgeCheck = @'
const { spawn } = require('node:child_process');
const bridge = process.argv[2];
const agentId = process.argv[3];
const child = spawn(process.execPath, [bridge, '--agent', agentId], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
let buffer = '';
let stdout = '';
let stderr = '';
const ids = new Set();
child.stdout.on('data', (chunk) => {
  stdout += chunk;
  buffer += chunk.toString();
  let index;
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    try {
      const message = JSON.parse(line);
      if (message.id !== undefined) ids.add(message.id);
    } catch {}
  }
  if (ids.has(1) && ids.has(2)) child.stdin.end();
});
child.stderr.on('data', (chunk) => (stderr += chunk));
child.on('exit', (code) => {
  const lines = stdout.split(/\r?\n/).filter((line) => line.trim());
  let valid = true;
  let tools = [];
  for (const line of lines) {
    try {
      const message = JSON.parse(line);
      if (message.id === 2 && message.result && Array.isArray(message.result.tools)) {
        tools = message.result.tools.map((tool) => tool.name);
      }
    } catch { valid = false; }
  }
  process.stdout.write(JSON.stringify({ code, valid, tools, stderr }));
});
const timer = setTimeout(() => child.kill(), 30000);
timer.unref();
child.stdin.write([
  JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'verify', version: '1' } } }),
  JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
].join('\n') + '\n');
'@
    $helper = Join-Path $work 'bridge-check.cjs'
    [IO.File]::WriteAllText($helper, $bridgeCheck, [Text.Encoding]::ASCII)
    $runText = (& $node $helper $bridgeEntry $agent.agent.id) -join "`n"
    $runCode = $LASTEXITCODE
    $run = $runText | ConvertFrom-Json
    Result ($runCode -eq 0 -and $run.code -eq 0) 'Bridge exits cleanly when stdin closes' "exit $($run.code)"
    Result ([bool]$run.valid) 'Bridge stdout contains only JSON-RPC messages'
    Result ($run.tools -contains 'create_checkpoint' -and $run.tools -contains 'save_memory') 'Bridge forwards tools/list to the backend' (($run.tools | Select-Object -First 5) -join ',')
    Result (-not $run.stderr.Contains($script:agentToken)) 'Agent token is not in bridge diagnostics'

    Stop-Process -Id $third.Id -Force
    $third.WaitForExit(10000) | Out-Null
    $fourth = Start-Backend 'fourth'
    Result (Wait-Healthy) 'Restarts after being killed (no stale lock)'
    Result (@(Api Get "/projects/$($project.id)/memories" $null).Count -eq 1) 'Data intact after kill'
    Api Post '/admin/shutdown' $null | Out-Null
    $fourth.WaitForExit(15000) | Out-Null

    # Phase 7: static dashboard checks. The native shell is optional in this package.
    $dashboardIndex = Join-Path $Package 'dashboard\index.html'
    Result (Test-Path $dashboardIndex) 'Dashboard web assets are packaged' $dashboardIndex
    $dashboardExe = Join-Path $Package 'AgentMemory.exe'
    if (Test-Path $dashboardExe) {
        Result $true 'Desktop shell is packaged' $dashboardExe
        # Launching the shell must not stop a running backend. The window needs a desktop;
        # this checks the process starts and the backend stays healthy when it exits.
        $fifth = Start-Backend 'fifth'
        Result (Wait-Healthy) 'Backend starts for the dashboard check'
        $shell = Start-Process $dashboardExe -PassThru
        Start-Sleep -Seconds 3
        $shellAlive = -not $shell.HasExited
        if ($shellAlive) { Stop-Process -Id $shell.Id -Force; $shell.WaitForExit(10000) | Out-Null }
        Result $shellAlive 'Dashboard launches' 'the process exited early'
        Result (Wait-Healthy) 'Dashboard exit does not stop the backend'
        Api Post '/admin/shutdown' $null | Out-Null
        $fifth.WaitForExit(15000) | Out-Null
    } else {
        Write-Host 'SKIP  Desktop shell checks: AgentMemory.exe was not built (Rust/MSVC missing).' -ForegroundColor Yellow
    }

    $log = Get-Content (Join-Path $data 'backend.log') -Raw
    Result (-not $log.Contains($script:token)) 'Token is not in the log'
    Result (-not $log.Contains($script:agentToken)) 'Agent token is not in the log'

    $broad = @((Get-Acl (Join-Path $data 'admin-token')).Access | Where-Object {
        $_.IdentityReference.Value -match '(^Everyone$|\\Users$|Authenticated Users$)' })
    Result ($broad.Count -eq 0) 'Token file is not readable by other users' ($broad.IdentityReference -join ',')
}
catch {
    Result $false 'Unexpected error' $_.Exception.Message
}
finally {
    foreach ($p in $script:procs) { if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force; $p.WaitForExit(5000) | Out-Null } }
    $env:PATH = $oldPath
    $env:NODE_PATH, $env:NODE_OPTIONS = $oldNodeVars
    Remove-Item Env:AGENTMEMORY_DATA_DIR, Env:AGENTMEMORY_PORT, Env:AGENTMEMORY_MCP_PORT -ErrorAction SilentlyContinue
    if ($script:failed -eq 0) { Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue }
    else { Write-Host "Logs kept in: $work" }
}
if ($script:failed -gt 0) { Write-Host "`n$script:failed check(s) FAILED" -ForegroundColor Red; exit 1 }
Write-Host "`nAll checks passed" -ForegroundColor Green
