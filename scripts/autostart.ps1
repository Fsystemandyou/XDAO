# X DAO: the panel and the dispatcher as Windows scheduled tasks. They come up with the server,
# nobody has to sign in, and they go on after a sign-out. No window, no stored password.
#   powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1            install and start
#   powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1 -Restart   start anew (after an update)
#   powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1 -Stop      stop until the next start of Windows
#   powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1 -Remove    stop and remove the autostart
# The agent that reads X is not started here on purpose.
param([switch]$Restart, [switch]$Stop, [switch]$Remove)
$ErrorActionPreference = 'Stop'

$root = Split-Path $PSScriptRoot -Parent
$parts = @(
  @{ Name = 'XDAO panel'; Script = 'start'; Log = 'panel-task.log' },
  @{ Name = 'XDAO dispatcher'; Script = 'worker'; Log = 'worker-task.log' }
)

function Stop-Part($name, $log) {
  if (-not (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue)) { return }
  # Stopping a task ends only its first process; the programs under it have to be ended with it.
  $mark = 'logs\' + $log
  Get-CimInstance Win32_Process -Filter "Name = 'cmd.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($mark) } |
    ForEach-Object { & taskkill.exe /PID $_.ProcessId /T /F | Out-Null }
  Stop-ScheduledTask -TaskName $name
  for ($i = 0; $i -lt 20 -and (Get-ScheduledTask -TaskName $name).State -eq 'Running'; $i++) { Start-Sleep -Milliseconds 500 }
}

foreach ($p in $parts) {
  if ($Stop -or $Remove -or $Restart) { Stop-Part $p.Name $p.Log }
  if ($Remove -and (Get-ScheduledTask -TaskName $p.Name -ErrorAction SilentlyContinue)) { Unregister-ScheduledTask -TaskName $p.Name -Confirm:$false }
}
if ($Stop -or $Remove) { return }

if (-not $Restart) {
  New-Item -ItemType Directory -Force (Join-Path $root 'logs') | Out-Null
  foreach ($p in $parts) {
    # The log of the last run only: the dispatcher keeps its own history in worker.log.
    $line = '/d /s /c "npm run {0} > logs\{1} 2>&1"' -f $p.Script, $p.Log
    $action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument $line -WorkingDirectory $root
    $trigger = New-ScheduledTaskTrigger -AtStartup
    # The database service needs a moment.
    $trigger.Delay = 'PT30S'
    $who = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType S4U -RunLevel Limited
    $how = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    $how.Priority = 6
    Register-ScheduledTask -TaskName $p.Name -Action $action -Trigger $trigger -Principal $who -Settings $how -Force | Out-Null
  }
}
foreach ($p in $parts) { Start-ScheduledTask -TaskName $p.Name }
Get-ScheduledTask -TaskName ($parts | ForEach-Object { $_.Name }) | Select-Object TaskName, State
