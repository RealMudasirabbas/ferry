# Adds a "Ferry" shortcut to the Desktop and Start menu, and "Send to -> Ferry" in File Explorer.
#   powershell -ExecutionPolicy Bypass -File scripts\install-shortcuts.ps1
$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..')
$shell = New-Object -ComObject WScript.Shell
$icon = "$env:SystemRoot\System32\shell32.dll,146" # a "transfer" icon that ships with Windows

function Make($lnkPath, $target, $description) {
  $s = $shell.CreateShortcut($lnkPath)
  $s.TargetPath = $target
  $s.WorkingDirectory = "$root"
  $s.IconLocation = $icon
  $s.Description = $description
  $s.WindowStyle = 7 # minimised
  $s.Save()
  "created $lnkPath"
}

Make (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Ferry.lnk') (Join-Path $root 'Ferry.cmd') 'Fast file copy and phone transfer'
Make (Join-Path ([Environment]::GetFolderPath('Programs')) 'Ferry.lnk') (Join-Path $root 'Ferry.cmd') 'Fast file copy and phone transfer'
Make (Join-Path ([Environment]::GetFolderPath('SendTo')) 'Ferry (fast copy).lnk') (Join-Path $root 'ferry-send.cmd') 'Copy or move with Ferry'
