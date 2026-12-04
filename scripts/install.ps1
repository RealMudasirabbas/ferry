# Installs Ferry into Windows for the current user only (no admin rights needed):
#   - "Ferry" shortcuts on the Desktop and in the Start menu
#   - File Explorer: right-click -> Send to -> "Ferry (fast copy)"
#   - File Explorer: right-click a folder, or empty space in one -> "Paste with Ferry"
# Normal Ctrl+V is left alone, so the Windows copier is always still there.
# Run again at any time (for example after moving the Ferry folder). Undo everything with scripts\uninstall.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\install.ps1
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$shell = New-Object -ComObject WScript.Shell
$icon = "$env:SystemRoot\System32\shell32.dll,146" # a "transfer" icon that ships with Windows

function New-FerryShortcut($lnkPath, $target, $description) {
  $s = $shell.CreateShortcut($lnkPath)
  $s.TargetPath = $target
  $s.WorkingDirectory = $root
  $s.IconLocation = $icon
  $s.Description = $description
  $s.WindowStyle = 7 # minimised
  $s.Save()
  "shortcut   $lnkPath"
}

New-FerryShortcut (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Ferry.lnk') (Join-Path $root 'Ferry.cmd') 'Fast file copy and phone transfer'
New-FerryShortcut (Join-Path ([Environment]::GetFolderPath('Programs')) 'Ferry.lnk') (Join-Path $root 'Ferry.cmd') 'Fast file copy and phone transfer'
New-FerryShortcut (Join-Path ([Environment]::GetFolderPath('SendTo')) 'Ferry (fast copy).lnk') (Join-Path $root 'ferry-send.cmd') 'Copy or move with Ferry'

# "Paste with Ferry" in the right-click menu.
# %V = the folder whose empty space was right-clicked; %1 = the folder or drive that was right-clicked.
$vbs = Join-Path $root 'shell\paste.vbs'
$menus = [ordered]@{
  'HKCU:\Software\Classes\Directory\Background\shell\FerryPaste' = '%V'
  'HKCU:\Software\Classes\Directory\shell\FerryPaste'            = '%1'
  'HKCU:\Software\Classes\Drive\shell\FerryPaste'                = '%1'
}
foreach ($key in $menus.Keys) {
  New-Item -Path "$key\command" -Force | Out-Null
  Set-ItemProperty -LiteralPath $key -Name '(default)' -Value 'Paste with Ferry'
  Set-ItemProperty -LiteralPath $key -Name 'Icon' -Value $icon
  Set-ItemProperty -LiteralPath "$key\command" -Name '(default)' -Value "wscript.exe `"$vbs`" `"$($menus[$key])`""
  "menu       $key"
}
''
'Done. In Windows 11, "Paste with Ferry" is under "Show more options" (or hold Shift while right-clicking).'
