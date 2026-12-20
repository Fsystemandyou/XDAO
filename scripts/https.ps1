# X DAO: the panel on a domain of its own, over HTTPS. Caddy gets the certificate and renews it itself.
#   powershell -ExecutionPolicy Bypass -File scripts\https.ps1 -Domain panel.example.com   switch on
#   powershell -ExecutionPolicy Bypass -File scripts\https.ps1 -Off                        switch off, close the ports
# Before: caddy.exe in C:\xdao-tools, PANEL_PASSWORD (12 characters or more) in .env,
# and a DNS record of type A that leads from the domain to this server.
# Nothing is opened until the panel really asks for the password.
param([string]$Domain, [switch]$Off)
$ErrorActionPreference = 'Stop'

$root = Split-Path $PSScriptRoot -Parent
$tools = 'C:\xdao-tools'
$caddy = Join-Path $tools 'caddy.exe'
$caddyfile = Join-Path $tools 'Caddyfile'
$envFile = Join-Path $root '.env'
$task = 'XDAO https'
$rule = 'XDAO https'
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Stop-Caddy {
  if (-not (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue)) { return }
  Stop-ScheduledTask -TaskName $task
  Get-CimInstance Win32_Process -Filter "Name = 'caddy.exe'" | Where-Object { $_.ExecutablePath -eq $caddy -and $_.CommandLine -and $_.CommandLine.Contains($caddyfile) } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
}

function Set-Proxy([string]$value) {
  $text = [IO.File]::ReadAllText($envFile)
  if ($text -match '(?m)^TRUST_PROXY=') { $text = $text -replace '(?m)^TRUST_PROXY=[^\r\n]*', "TRUST_PROXY=$value" }
  else { $text = $text.TrimEnd() + "`r`nTRUST_PROXY=$value`r`n" }
  [IO.File]::WriteAllText($envFile, $text, $utf8)
}

if ($Off) {
  Stop-Caddy
  if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName $task -Confirm:$false }
  Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  Set-Proxy '0'
  & (Join-Path $PSScriptRoot 'autostart.ps1') -Restart
  'Off: the panel is reachable only on this server.'
  return
}

if ($Domain -notmatch '^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$') { throw 'Give the domain without https:// and slashes, for example panel.example.com' }
if (-not (Test-Path $caddy)) { throw "No $caddy" }
# A value of .env as the panel will read it: without the quotes around it and without a note after " #".
# When a name is written twice, the panel takes the last line, and so does this.
function Read-Setting([string]$name) {
  $found = [regex]::Matches([IO.File]::ReadAllText($envFile), "(?m)^$name=([^\r\n]*)")
  $raw = if ($found.Count) { $found[$found.Count - 1].Groups[1].Value.Trim() } else { '' }
  if ($raw -match '^"([^"]*)"' -or $raw -match "^'([^']*)'") { return $Matches[1] }
  return ($raw -replace '\s+#.*$', '').Trim()
}
$password = Read-Setting 'PANEL_PASSWORD'
if ($password.Length -lt 12) { throw 'PANEL_PASSWORD in .env is missing or shorter than 12 characters.' }
$password = $null
# Behind Caddy the panel must listen on this server only; with another HOST it refuses to start once TRUST_PROXY is on.
$listens = Read-Setting 'HOST'
if ($listens -and $listens -notin '127.0.0.1', 'localhost', '::1') { throw "HOST in .env is $listens. Remove that line (the panel then listens on this server only) and run this again." }

$mine = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -ne '127.0.0.1' }).IPAddress
$leads = @(Resolve-DnsName $Domain -Type A -DnsOnly -ErrorAction SilentlyContinue | Where-Object { $_.Type -eq 'A' } | ForEach-Object { $_.IPAddress })
if (-not ($leads | Where-Object { $mine -contains $_ })) { throw "$Domain does not lead to this server yet (leads to: $($leads -join ', '); needed: $($mine -join ', ')). A new DNS record may take an hour." }

# As it was before this run, to put back if the run does not get through: on a server where HTTPS already works
# (the script is run again for another name) "back" is not "off".
$proxyWas = Read-Setting 'TRUST_PROXY'
$caddyWas = if (Test-Path $caddyfile) { [IO.File]::ReadAllText($caddyfile) } else { $null }
function Restore-Caddyfile {
  if ($null -ne $caddyWas) { [IO.File]::WriteAllText($caddyfile, $caddyWas, $utf8) }
  else { Remove-Item $caddyfile -Force -ErrorAction SilentlyContinue }
}

# The certificates lie beside Caddy, not in the profile of whoever runs the task.
[IO.File]::WriteAllText($caddyfile, @"
{
	admin off
	storage file_system C:/xdao-tools/caddy-data
}

$Domain {
	encode zstd gzip
	header {
		Strict-Transport-Security "max-age=31536000"
		X-Frame-Options DENY
		X-Content-Type-Options nosniff
		Referrer-Policy same-origin
		X-Robots-Tag noindex
	}
	reverse_proxy 127.0.0.1:8080
}
"@, $utf8)
$ErrorActionPreference = 'Continue'
& cmd.exe /d /c "`"$caddy`" validate --config `"$caddyfile`" --adapter caddyfile > `"$root\logs\https-check.log`" 2>&1"
$valid = $LASTEXITCODE -eq 0
$ErrorActionPreference = 'Stop'
if (-not $valid) {
  Restore-Caddyfile
  throw "Caddy does not accept its settings, see logs\https-check.log. Its settings file is back as it was."
}

$asks = $false
try {
  Set-Proxy '1'
  & (Join-Path $PSScriptRoot 'autostart.ps1') -Restart | Out-Null
  for ($i = 0; $i -lt 30 -and -not $asks; $i++) {
    Start-Sleep -Seconds 1
    try { $asks = (Invoke-RestMethod -UseBasicParsing 'http://127.0.0.1:8080/api/session').required -eq $true } catch { }
  }
} finally {
  # Put back as it was: a panel that worked before this script must not be left unable to start. Also when the
  # restart itself fails or the script is stopped while it waits.
  if (-not $asks) {
    Set-Proxy $(if ($proxyWas) { $proxyWas } else { '0' })
    Restore-Caddyfile
    try { & (Join-Path $PSScriptRoot 'autostart.ps1') -Restart | Out-Null } catch { Write-Warning "The panel was not restarted: $_" }
  }
}
if (-not $asks) { throw 'The panel does not ask for the password, so nothing was opened and the settings are back as they were. See logs\panel-task.prev.log' }

Stop-Caddy
if (-not (Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue)) {
  New-NetFirewallRule -DisplayName $rule -Direction Inbound -Protocol TCP -LocalPort 80, 443 -Action Allow -Program $caddy | Out-Null
}
$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument ('/d /s /c ""{0}" run --config "{1}" --adapter caddyfile > logs\https-task.log 2>&1"' -f $caddy, $caddyfile) -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtStartup
$who = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType S4U -RunLevel Limited
$how = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Principal $who -Settings $how -Force | Out-Null
Start-ScheduledTask -TaskName $task
"Started: https://$Domain (the first certificate takes up to a minute, see logs\https-task.log)"
