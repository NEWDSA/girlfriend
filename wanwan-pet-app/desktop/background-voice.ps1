# Wanwan desktop background voice companion: local Windows dictation (System.Speech / SAPI).
# No network, no extra model. Prints one line per event on stdout:
#   READY <culture>            recognizer started, continuous listening
#   TEXT {"text":"...","confidence":0.8}   one final recognized phrase
#   PAUSED / RESUMED           control-file ack
#   ERR <code>                 fatal error, process exits
# The host process writes 'pause' / 'resume' / 'stop' into the control file so that
# TTS playback can mute recognition without killing / restarting PowerShell.
param(
  [string]$Culture = 'zh-CN',
  [Parameter(Mandatory = $true)][string]$ControlFile
)

$ErrorActionPreference = 'Stop'

function Out-Line([string]$line) {
  [Console]::Out.WriteLine($line)
  [Console]::Out.Flush()
}

function Read-Control {
  try { return ([System.IO.File]::ReadAllText($ControlFile) -replace '\s', '').ToLowerInvariant() }
  catch { return '' }
}

# Windows PowerShell 5.1 writes redirected stdout in the system ANSI/OEM code page.
# Emit pure ASCII JSON by escaping every non-ASCII char as \uXXXX; Node's JSON.parse
# restores the Chinese text, so no encoding conversion is needed on the host side.
function Escape-JsonString([string]$s) {
  $j = ($s | ConvertTo-Json -Compress)
  $sb = New-Object System.Text.StringBuilder
  foreach ($c in $j.ToCharArray()) {
    if ([int][char]$c -gt 127) { [void]$sb.Append('\u' + ([int][char]$c).ToString('x4')) }
    else { [void]$sb.Append($c) }
  }
  return $sb.ToString()
}

$engine = $null
try {
  Add-Type -AssemblyName System.Speech

  $recs = @([System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers())
  $info = $recs | Where-Object { $_.Culture.Name -ieq $Culture } | Select-Object -First 1
  if ($null -eq $info) {
    $info = $recs | Where-Object { $_.Culture.Name -ilike 'zh-*' } | Select-Object -First 1
  }
  if ($null -eq $info) {
    $have = ($recs | ForEach-Object { $_.Culture.Name }) -join ','
    Out-Line ("ERR no-zh-recognizer:" + $have)
    exit 2
  }

  $engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine($info)
  try { $engine.SetInputToDefaultAudioDevice() }
  catch { Out-Line 'ERR no-microphone'; exit 3 }
  $engine.EndSilenceTimeout = [TimeSpan]::FromMilliseconds(700)
  $engine.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))

  Register-ObjectEvent -InputObject $engine -EventName SpeechRecognized -SourceIdentifier 'WwBgVoice' | Out-Null
  Register-ObjectEvent -InputObject $engine -EventName RecognizeCompleted -SourceIdentifier 'WwBgVoiceDone' | Out-Null

  $engine.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)
  Out-Line ("READY " + $info.Culture.Name)

  $paused = $false
  while ($true) {
    $cmd = Read-Control
    if ($cmd -eq 'stop') { break }
    if ($cmd -eq 'pause' -and -not $paused) {
      $paused = $true
      try { $engine.RecognizeAsyncCancel() } catch {}
      Out-Line 'PAUSED'
    }
    if ($cmd -ne 'pause' -and $paused) {
      $paused = $false
      try { $engine.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple) } catch {}
      Out-Line 'RESUMED'
    }

    $ev = Wait-Event -SourceIdentifier 'WwBgVoice' -Timeout 1
    if ($null -ne $ev) {
      Remove-Event -SourceIdentifier 'WwBgVoice' -ErrorAction SilentlyContinue
      try {
        $r = $ev.SourceEventArgs.Result
        if ($null -ne $r -and -not [string]::IsNullOrWhiteSpace([string]$r.Text)) {
          $conf = [math]::Round([double]$r.Confidence, 2).ToString('0.00', [System.Globalization.CultureInfo]::InvariantCulture)
          Out-Line ("TEXT " + '{"text":' + (Escape-JsonString ([string]$r.Text)) + ',"confidence":' + $conf + '}')
        }
      } catch {}
    }
    # SAPI may end the async loop on its own (audio device lost, timeout): restart it.
    $done = Wait-Event -SourceIdentifier 'WwBgVoiceDone' -Timeout 0
    if ($null -ne $done) {
      Remove-Event -SourceIdentifier 'WwBgVoiceDone' -ErrorAction SilentlyContinue
      if (-not $paused) {
        try { $engine.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple) } catch {}
      }
    }
  }
  Out-Line 'STOP'
}
catch {
  Out-Line ("ERR " + ($_.Exception.Message -replace '[\r\n]+', ' '))
  exit 1
}
finally {
  if ($null -ne $engine) {
    try { $engine.RecognizeAsyncCancel() } catch {}
    try { $engine.Dispose() } catch {}
  }
  Remove-Event -SourceIdentifier 'WwBgVoice' -ErrorAction SilentlyContinue
  Remove-Event -SourceIdentifier 'WwBgVoiceDone' -ErrorAction SilentlyContinue
  Unregister-Event -SourceIdentifier 'WwBgVoice' -ErrorAction SilentlyContinue
  Unregister-Event -SourceIdentifier 'WwBgVoiceDone' -ErrorAction SilentlyContinue
}
