param(
  [Parameter(Mandatory=$true)][string]$InputPath,
  [Parameter(Mandatory=$true)][string]$OutputPath
)
$ErrorActionPreference = 'Stop'
$ppt = $null
$pres = $null
$hadPowerPoint = $false
try {
  $hadPowerPoint = @(Get-Process POWERPNT -ErrorAction SilentlyContinue).Count -gt 0
  if (-not (Test-Path -LiteralPath $InputPath -PathType Leaf)) { throw 'input-not-found' }
  $outDir = Split-Path -Parent $OutputPath
  if (-not (Test-Path -LiteralPath $outDir -PathType Container)) {
    New-Item -ItemType Directory -Force -Path $outDir | Out-Null
  }
  $ppt = New-Object -ComObject PowerPoint.Application
  try { $ppt.Visible = 0 } catch {}
  # ReadOnly=msoTrue, Untitled=msoFalse, WithWindow=msoFalse
  $pres = $ppt.Presentations.Open($InputPath, -1, 0, 0)
  if (Test-Path -LiteralPath $OutputPath) { Remove-Item -LiteralPath $OutputPath -Force }
  # 32 = ppSaveAsPDF
  $pres.SaveAs($OutputPath, 32)
  $pres.Close()
  $pres = $null
  Write-Output (@{ ok = $true; pdf = $OutputPath } | ConvertTo-Json -Compress)
} catch {
  Write-Output (@{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress)
  exit 1
} finally {
  if ($null -ne $pres) {
    try { $pres.Close() } catch {}
    try { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($pres) | Out-Null } catch {}
  }
  if ($null -ne $ppt) {
    # PowerPoint 可能复用用户已打开的实例；此时绝不能 Quit。
    # 即使是本次启动的实例，若用户期间又打开了其他文稿，也不能整体退出。
    if (-not $hadPowerPoint) {
      try { if ($ppt.Presentations.Count -eq 0) { $ppt.Quit() } } catch {}
    }
    try { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($ppt) | Out-Null } catch {}
  }
  [GC]::Collect()
  [GC]::WaitForPendingFinalizers()
}
