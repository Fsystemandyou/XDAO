# X DAO: a new password for the panel. Run by xdao-password.cmd; the password is typed by a person,
# goes only into .env on this machine, and is never shown or logged. Then the panel is started anew.
$ErrorActionPreference = 'Stop'

function Test-PanelPassword([string]$value) {
  if ($value.Length -lt 12) { return 'Пароль короче 12 знаков.' }
  # Spaces, quotes and # mean something of their own in .env.
  if ($value -notmatch '^[A-Za-z0-9._@!%+=-]+$') { return 'Можно только английские буквы, цифры и знаки . _ @ ! % + = -' }
  return $null
}

# Every old line goes, one new stays: with two of them it is not clear which one counts.
function Set-PanelPassword([string]$path, [string]$value) {
  $text = [IO.File]::ReadAllText($path)
  $end = if ($text.Contains("`r`n")) { "`r`n" } else { "`n" }
  $new = New-Object Collections.Generic.List[string]
  $done = $false
  foreach ($line in ($text -split "`r?`n")) {
    if ($line -match '^\s*(export\s+)?PANEL_PASSWORD\s*=') {
      if (-not $done) { $new.Add("PANEL_PASSWORD=$value"); $done = $true }
    } else { $new.Add($line) }
  }
  if (-not $done) { $new.Insert(0, "PANEL_PASSWORD=$value") }
  [IO.File]::WriteAllText($path, ($new -join $end), (New-Object Text.UTF8Encoding $false))
}

function Read-Hidden([string]$ask) {
  $secure = Read-Host $ask -AsSecureString
  return (New-Object Net.NetworkCredential('', $secure)).Password
}

if ($MyInvocation.InvocationName -eq '.') { return }

Write-Host ''
Write-Host 'Новый пароль для панели. Не короче 12 знаков: английские буквы и цифры.'
Write-Host 'Вместо букв будут видны звёздочки, это нормально.'
Write-Host ''
while ($true) {
  $first = Read-Hidden 'Новый пароль'
  $problem = Test-PanelPassword $first
  if ($problem) { Write-Host $problem -ForegroundColor Yellow; continue }
  if ((Read-Hidden 'Ещё раз тот же пароль') -cne $first) { Write-Host 'Пароли не совпали, начните сначала.' -ForegroundColor Yellow; continue }
  break
}
Set-PanelPassword (Join-Path (Split-Path $PSScriptRoot -Parent) '.env') $first
Write-Host 'Пароль записан. Перезапускаю панель...'
& (Join-Path $PSScriptRoot 'autostart.ps1') -Restart -PanelOnly | Out-Null
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Seconds 1
  try { Invoke-WebRequest 'http://127.0.0.1:8080/' -UseBasicParsing -TimeoutSec 3 | Out-Null; Write-Host 'Готово. Заходите с новым паролем.' -ForegroundColor Green; exit 0 } catch { }
}
Write-Host 'Пароль записан, но панель пока не ответила. Подождите минуту и попробуйте зайти.' -ForegroundColor Yellow
