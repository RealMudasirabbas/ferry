# Speed comparison on the same drive: Ferry vs PowerShell Copy-Item (one file at a time, like Explorer)
# vs robocopy /MT (Windows' own multi-threaded copier). Usage: powershell -File scripts\bench.ps1 [count] [sizeKB]
param([int]$Count = 3000, [int]$SizeKB = 16)
$ErrorActionPreference = 'Stop'
$root = Join-Path $PSScriptRoot '..\bench-tmp'
Remove-Item $root -Recurse -Force -ErrorAction SilentlyContinue
$src = Join-Path $root 'src'
New-Item -ItemType Directory -Force $src | Out-Null
$buf = New-Object byte[] ($SizeKB * 1024)
(New-Object Random 1).NextBytes($buf)
for ($i = 0; $i -lt $Count; $i++) {
  $sub = Join-Path $src ("d{0}" -f ($i % 30))
  if (-not (Test-Path $sub)) { New-Item -ItemType Directory $sub | Out-Null }
  [IO.File]::WriteAllBytes((Join-Path $sub "f$i.bin"), $buf)
}
"{0} files x {1} KB = {2:N0} MB in 30 folders" -f $Count, $SizeKB, ($Count * $SizeKB / 1024)

function Time($name, [scriptblock]$block) {
  $sw = [Diagnostics.Stopwatch]::StartNew(); & $block | Out-Null; $sw.Stop()
  "{0,-34} {1,7:N2} s" -f $name, $sw.Elapsed.TotalSeconds
}
Time 'Copy-Item (one at a time)' { Copy-Item $src (Join-Path $root 'd1') -Recurse }
Time 'robocopy /MT:8' { robocopy $src (Join-Path $root 'd2') /E /MT:8 /NFL /NDL /NJH /NJS /NP }
Time 'Ferry (8 parallel)' { node (Join-Path $PSScriptRoot '..\src\cli.ts') $src (Join-Path $root 'd3') --quiet }
Remove-Item $root -Recurse -Force
