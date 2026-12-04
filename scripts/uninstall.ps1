# Removes everything scripts\install.ps1 added to Windows, and stops Ferry if it is running:
#   shortcuts (Desktop, Start menu, Send to) and the "Paste with Ferry" right-click entries.
# It does not delete the Ferry folder itself or any files you copied or received from the phone.
# Safe to run more than once.
#   powershell -ExecutionPolicy Bypass -File scripts\uninstall.ps1
$ErrorActionPreference = 'Stop'
$removed = 0

# 1. Stop a running Ferry: the node process listening on Ferry's port 8730 that is running server.ts.
$pids = @(Get-NetTCPConnection -LocalPort 8730 -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
foreach ($id in $pids) {
  $p = Get-CimInstance Win32_Process -Filter "ProcessId = $id"
  if ($p -and $p.Name -eq 'node.exe' -and $p.CommandLine -like '*server.ts*') {
    Stop-Process -Id $id -Force -ErrorAction SilentlyContinue
    "stopped    Ferry (process $id)"
    $removed++
  }
}

# 2. Shortcuts.
$links = @(
  (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Ferry.lnk'),
  (Join-Path ([Environment]::GetFolderPath('Programs')) 'Ferry.lnk'),
  (Join-Path ([Environment]::GetFolderPath('SendTo')) 'Ferry (fast copy).lnk')
)
foreach ($l in $links) {
  if (Test-Path -LiteralPath $l) { Remove-Item -LiteralPath $l -Force; "removed    $l"; $removed++ }
}

# 3. "Paste with Ferry" right-click entries.
$keys = @(
  'HKCU:\Software\Classes\Directory\Background\shell\FerryPaste',
  'HKCU:\Software\Classes\Directory\shell\FerryPaste',
  'HKCU:\Software\Classes\Drive\shell\FerryPaste'
)
foreach ($k in $keys) {
  if (Test-Path -LiteralPath $k) { Remove-Item -LiteralPath $k -Recurse -Force; "removed    $k"; $removed++ }
}

''
if ($removed) { 'Ferry is uninstalled from Windows. Normal copy and paste were never changed.' }
else { 'Nothing to remove: Ferry was not installed.' }
'To remove Ferry completely, you can now delete its folder: ' + (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
