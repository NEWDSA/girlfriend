# 大肥鱼媒体监听陪伴：通过 WinRT SMTC 查询系统当前媒体会话，输出单行 JSON。
# 仅读取系统公开的媒体元数据（标题/艺术家/播放状态/时间线），不访问任何 App 私有文件。
# 失败或无会话时统一输出 {"active":false}，由主进程决定降级，不抛错影响 Electron。
param(
  [ValidateSet('status','play-pause','play','pause','next','previous','seek')]
  [string]$Action = 'status',
  [int64]$PositionMs = -1
)
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]

  function Await-Operation($op, $resultType) {
    $task = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($op))
    $task.Wait() | Out-Null
    $task.Result
  }

  function Get-MediaKind($id) {
    if ($null -eq $id) { return 'music' }
    $x = [string]$id
    foreach ($k in @('qqlive','qiyi','youku','danmaku','bilibili','douyin','kuaishou',
                     'hunantv','youtube','netflix','sohuvideo','letv','pptv','fengkong')) {
      if ($x.ToLower().Contains($k)) { return 'video' }
    }
    return 'music'
  }

  function Get-AppName($id) {
    if ($null -eq $id -or [string]$id -eq '') { return '未知应用' }
    $s = [string]$id
    if ($s -match '([^\\/]+)\.exe') { return $Matches[1] }
    if ($s.Contains('!')) { return ($s -split '!')[0] }
    return $s
  }

  [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime] | Out-Null
  [Windows.Media.Control.GlobalSystemMediaTransportControlsSession, Windows.Media.Control, ContentType=WindowsRuntime] | Out-Null
  [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType=WindowsRuntime] | Out-Null

  $mgrType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]
  $mgr = Await-Operation ($mgrType.RequestAsync()) $mgrType
  $session = $mgr.GetCurrentSession()
  if ($null -eq $session) {
    Write-Output '{"active":false}'
    exit
  }

  if ($Action -ne 'status') {
    $changed = $false
    switch ($Action) {
      'play-pause' {
        $info = $session.GetPlaybackInfo()
        if ($null -ne $info -and [string]$info.PlaybackStatus -eq 'Playing') {
          $changed = Await-Operation ($session.TryPauseAsync()) ([bool])
        } else {
          $changed = Await-Operation ($session.TryPlayAsync()) ([bool])
        }
      }
      'play' { $changed = Await-Operation ($session.TryPlayAsync()) ([bool]) }
      'pause' { $changed = Await-Operation ($session.TryPauseAsync()) ([bool]) }
      'next' { $changed = Await-Operation ($session.TrySkipNextAsync()) ([bool]) }
      'previous' { $changed = Await-Operation ($session.TrySkipPreviousAsync()) ([bool]) }
      'seek' {
        if ($PositionMs -lt 0) { throw 'bad-position' }
        # SMTC 的播放位置单位是 100ns ticks，不是毫秒。
        $changed = Await-Operation ($session.TryChangePlaybackPositionAsync([int64]($PositionMs * 10000))) ([bool])
      }
    }
    Start-Sleep -Milliseconds 180
  }

  $props = Await-Operation ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
  $pb = $session.GetPlaybackInfo()
  $tl = $session.GetTimeline()

  $state = 'stopped'
  if ($null -ne $pb) {
    switch ([string]$pb.PlaybackStatus) {
      'Playing' { $state = 'playing' }
      'Paused'  { $state = 'paused' }
      default   { $state = 'stopped' }
    }
  }

  $position = -1
  $duration = -1
  if ($null -ne $tl) {
    if ($null -ne $tl.Position) { $position = [int64]$tl.Position.TotalMilliseconds }
    if ($null -ne $tl.EndTime)  { $duration = [int64]$tl.EndTime.TotalMilliseconds }
  }

  $aumid = [string]$session.SourceAppUserModelId
  $media = [ordered]@{
    appPkg   = $aumid
    appName  = Get-AppName $aumid
    kind     = Get-MediaKind $aumid
    title    = [string]$props.Title
    artist   = [string]$props.Artist
    album    = [string]$props.AlbumTitle
    state    = $state
    position = $position
    duration = $duration
  }
  $out = [ordered]@{ active = $true; media = $media }
  Write-Output ($out | ConvertTo-Json -Compress -Depth 5)
} catch {
  Write-Output '{"active":false}'
}
