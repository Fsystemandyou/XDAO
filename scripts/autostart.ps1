# X DAO: the panel and the dispatcher as Windows scheduled tasks. They come up with the server,
# nobody has to sign in, and they go on after a sign-out. No window, no stored password.
#   powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1            install and start
#   powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1 -Restart   start anew (after an update)
#   powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1 -Restart -PanelOnly   the same, the dispatcher goes on working
#   powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1 -Stop      stop until the next start of Windows
#   powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1 -Remove    stop and remove the autostart
# The agent that reads X is not started here on purpose.
param([switch]$Restart, [switch]$Stop, [switch]$Remove, [switch]$PanelOnly)
$ErrorActionPreference = 'Stop'

$root = Split-Path $PSScriptRoot -Parent
$parts = @(
  @{ Name = 'XDAO panel'; Script = 'start'; Log = 'panel-task.log' },
  @{ Name = 'XDAO dispatcher'; Script = 'worker'; Log = 'worker-task.log' }
)
if ($PanelOnly) { $parts = @($parts[0]) }

function Stop-Part($name, $log) {
  if (-not (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue)) { return }
  # Stopping a task ends only its first process; the programs under it have to be ended with it. Their ids
  # are taken first and the task is stopped before them: a task whose programs were ended from outside
  # looks failed to Windows, and a failed task is started again five minutes later.
  $mark = 'logs\' + $log
  $shells = @(Get-CimInstance Win32_Process -Filter "Name = 'cmd.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($mark) })
  $under = @($shells | ForEach-Object { $id = $_.ProcessId; Get-CimInstance Win32_Process -Filter "ParentProcessId = $id" })
  Stop-ScheduledTask -TaskName $name
  # Through cmd: some of them are gone already, and what taskkill says about that would stop this script.
  foreach ($p in ($shells + $under)) { & cmd.exe /c "taskkill /PID $($p.ProcessId) /T /F >nul 2>&1" }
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
    # The log of this run and of the one before it: what a program said when it fell must outlive the restart.
    # The dispatcher keeps its own history in worker.log.
    $line = '/d /s /c "copy /y logs\{1} logs\{2} >nul 2>&1 & npm run {0} > logs\{1} 2>&1"' -f $p.Script, $p.Log, ($p.Log -replace '\.log$', '.prev.log')
    $action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument $line -WorkingDirectory $root
    $trigger = New-ScheduledTaskTrigger -AtStartup
    # The database service needs a moment.
    $trigger.Delay = 'PT30S'
    $who = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType S4U -RunLevel Limited
    # Should the task itself end with an error, Windows starts it again.
    $how = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 10 -RestartInterval (New-TimeSpan -Minutes 5)
    $how.Priority = 6
    Register-ScheduledTask -TaskName $p.Name -Action $action -Trigger $trigger -Principal $who -Settings $how -Force | Out-Null
  }
}
foreach ($p in $parts) { Start-ScheduledTask -TaskName $p.Name }
Get-ScheduledTask -TaskName ($parts | ForEach-Object { $_.Name }) | Select-Object TaskName, State
