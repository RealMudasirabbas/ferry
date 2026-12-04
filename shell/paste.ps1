# "Paste with Ferry": right-click a folder (or empty space inside one) after Copy or Cut in File Explorer.
# Pastes the files on the clipboard into that folder with Ferry: Copy -> copy, Cut -> move.
# Whenever Ferry can't take the job, the normal Windows copier does it instead (same window and
# questions as Ctrl+V), so a paste never just fails.
# Started without a console window by paste.vbs. ASCII only: Windows PowerShell 5.1 reads this file as ANSI.
param([Parameter(Mandatory = $true)][string]$Dest)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$root = Split-Path $PSScriptRoot
# 127.0.0.1, not localhost: localhost tries IPv6 first, and Windows takes ~2 s to give up on that.
$base = 'http://127.0.0.1:8730'
$headers = @{ 'X-Ferry' = '1' }

function Show-Box($text, $buttons = 'OK', $icon = 'Information') {
  # an always-on-top owner, so the box doesn't open behind Explorer
  $owner = New-Object Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false }
  try { [Windows.Forms.MessageBox]::Show($owner, $text, 'Paste with Ferry', $buttons, $icon) } finally { $owner.Dispose() }
}

# The Windows copier (SHFileOperation): its own progress window, "Replace or Skip" questions and Undo.
function Invoke-WindowsCopy([string[]]$Files, [string]$To, [bool]$Move, [bool]$RenameOnCollision) {
  if (-not ('Ferry.Shell' -as [type])) {
    Add-Type -Namespace Ferry -Name Shell -MemberDefinition @'
[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
public struct SHFILEOPSTRUCT {
  public IntPtr hwnd; public uint wFunc; public string pFrom; public string pTo; public ushort fFlags;
  public bool fAnyOperationsAborted; public IntPtr hNameMappings; public string lpszProgressTitle;
}
[DllImport("shell32.dll", CharSet = CharSet.Unicode)]
public static extern int SHFileOperation(ref SHFILEOPSTRUCT op);
'@
  }
  $op = New-Object Ferry.Shell+SHFILEOPSTRUCT
  $op.wFunc = $(if ($Move) { 1 } else { 2 })            # FO_MOVE / FO_COPY
  $op.pFrom = ($Files -join "`0") + "`0"                 # list ends with two NULs
  $op.pTo = $To + "`0"
  $op.fFlags = 0x40 -bor $(if ($RenameOnCollision) { 0x8 } else { 0 })  # FOF_ALLOWUNDO (+ FOF_RENAMEONCOLLISION)
  [void][Ferry.Shell]::SHFileOperation([ref]$op)
}

function Get-FerryStatus {
  try { Invoke-RestMethod "$base/api/status" -Headers $headers -TimeoutSec 2 } catch { $null }
}

$files = @()
$move = $false
try {
  $Dest = [IO.Path]::GetFullPath($Dest)  # "D:\." -> "D:\"
  $files = @([Windows.Forms.Clipboard]::GetFileDropList())
  if (-not $files.Count) {
    [void](Show-Box 'There are no files on the clipboard. Copy or cut some files first (Ctrl+C or Ctrl+X), then try again.')
    exit
  }
  # Cut puts "Preferred DropEffect" = 2 (move) on the clipboard; Copy puts 5 or 1.
  $effect = [Windows.Forms.Clipboard]::GetData('Preferred DropEffect')
  if ($effect -is [IO.Stream]) {
    $b = New-Object byte[] 4
    [void]$effect.Read($b, 0, 4)
    $move = ([BitConverter]::ToInt32($b, 0) -band 2) -ne 0
  }

  # Pasting into the folder the files came from: a move has nothing to do, and a copy should
  # make "name - Copy", which is what Windows does, so let Windows do it.
  $here = $Dest.TrimEnd('\')
  $sameFolder = @($files | Where-Object { [IO.Path]::GetDirectoryName($_.TrimEnd('\')) -eq $here })
  if ($sameFolder.Count) {
    if (-not $move) { Invoke-WindowsCopy $files $Dest $false $true }
    exit
  }

  # Names that already exist here: ask once, like Windows does, instead of replacing anything silently.
  $conflict = 'skip-identical'
  $clashes = @($files | Where-Object { Test-Path -LiteralPath ([IO.Path]::Combine($Dest, [IO.Path]::GetFileName($_.TrimEnd('\')))) })
  if ($clashes.Count) {
    $names = ($clashes | Select-Object -First 5 | ForEach-Object { '  ' + [IO.Path]::GetFileName($_.TrimEnd('\')) }) -join "`n"
    if ($clashes.Count -gt 5) { $names += "`n  ...and $($clashes.Count - 5) more" }
    $answer = Show-Box ("These already exist in $Dest`:`n$names`n`n" +
      "Yes = replace files that are different (identical ones are skipped)`n" +
      "No = keep both (new copies get a number, like 'photo (2).jpg')`n" +
      "Cancel = don't paste") 'YesNoCancel' 'Question'
    if ($answer -eq 'Cancel') { exit }
    if ($answer -eq 'No') { $conflict = 'rename' }
  }

  # Make sure Ferry is running (start it in a minimised window if not).
  $status = Get-FerryStatus
  if (-not $status -and (Get-Command node -ErrorAction SilentlyContinue)) {
    Start-Process cmd -ArgumentList '/c', 'start "Ferry (close this window to stop)" /min node src\server.ts --no-open' -WorkingDirectory $root -WindowStyle Hidden
    for ($i = 0; $i -lt 40 -and -not $status; $i++) { Start-Sleep -Milliseconds 250; $status = Get-FerryStatus }
  }
  if (-not $status) { throw 'Ferry is not running and could not be started.' }

  $body = @{ sources = $files; dest = $Dest; mode = $(if ($move) { 'move' } else { 'copy' }); conflict = $conflict } | ConvertTo-Json
  [void](Invoke-RestMethod "$base/api/jobs" -Method Post -Headers $headers -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body)))
  if ($move) { [Windows.Forms.Clipboard]::Clear() }  # Windows also empties the clipboard after a cut-and-paste
  if (-not $status.pageOpen) { Start-Process 'http://localhost:8730' }  # show progress, unless a Ferry tab is already open
}
catch {
  # Note why Ferry didn't take the job (for troubleshooting), then fall back to the normal Windows copier.
  "$(Get-Date -Format s)  $($_.Exception.Message)  [line $($_.InvocationInfo.ScriptLineNumber)]" |
    Out-File -Append -Encoding utf8 (Join-Path $env:TEMP 'ferry-paste.log')
  if ($files.Count) {
    try { Invoke-WindowsCopy $files $Dest $move $false }
    catch { [void](Show-Box "Could not paste: $($_.Exception.Message)" 'OK' 'Error') }
  }
}
