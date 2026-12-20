// Windows desktop background voice companion (host side).
// Mirrors what BackgroundVoiceService does on Android, but uses the local Windows
// speech recognizer via desktop/background-voice.ps1 so no network / model download
// is needed. The renderer owns AI + TTS; this module only owns the microphone loop.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SCRIPT = path.join(__dirname, 'background-voice.ps1');
const START_TIMEOUT_MS = 10000;

const sleep = ms => new Promise(r => setTimeout(r, ms));

function clip(s, n = 300) { s = String(s || ''); return s.length > n ? s.slice(0, n) : s; }

class DesktopBackgroundVoice {
  constructor({ userDataPath, onText, onState } = {}) {
    const dir = userDataPath || os.tmpdir();
    try { fs.mkdirSync(dir, { recursive: true }); } catch {}
    this.dir = dir;
    this.controlFile = path.join(dir, 'ww-bg-voice.ctl');
    this.prefFile = path.join(dir, 'ww-bg-voice.json');
    this.onText = typeof onText === 'function' ? onText : () => {};
    this.onState = typeof onState === 'function' ? onState : () => {};
    this.child = null;
    this.wanted = false;
    this.running = false;
    this.muted = false;
    this.culture = '';
    this.error = '';
    this.killing = false;
    this.buf = '';
    this.lastTextAt = 0;
    this._resolveReady = null;
    this._ready = null;
    try { this.wanted = !!JSON.parse(fs.readFileSync(this.prefFile, 'utf8')).on; } catch {}
  }

  status() {
    return {
      ok: true,
      supported: fs.existsSync(SCRIPT),
      on: this.wanted,
      running: this.running,
      muted: this.muted,
      culture: this.culture,
      error: this.error || '',
      lastTextAt: this.lastTextAt,
    };
  }

  _savePref() {
    try { fs.writeFileSync(this.prefFile, JSON.stringify({ on: !!this.wanted })); } catch {}
  }

  _ctl(cmd) {
    try { fs.writeFileSync(this.controlFile, cmd, 'utf8'); } catch {}
  }

  /** asar 内的脚本 PowerShell 读不到，和 media-watch.ps1 一样先落到 userData 再执行。 */
  _scriptPath() {
    let src = '';
    try { src = fs.readFileSync(SCRIPT, 'utf8'); } catch { return ''; }
    const out = path.join(this.dir, 'background-voice.ps1');
    try { fs.writeFileSync(out, src, 'utf8'); return out; } catch { return ''; }
  }

  _emitState() {
    try { this.onState(this.status()); } catch {}
  }

  _resolve(r) {
    if (this._resolveReady) { const fn = this._resolveReady; this._resolveReady = null; fn(r); }
  }

  _line(line) {
    line = line.trim();
    if (!line) return;
    if (line.startsWith('READY ')) {
      this.running = true;
      this.error = '';
      this.culture = line.slice(6).trim();
      this._resolve({ ok: true, culture: this.culture });
      this._emitState();
      return;
    }
    if (line.startsWith('ERR ')) {
      const code = clip(line.slice(4));
      this.running = false;
      this.error = code;
      this._resolve({ ok: false, error: code });
      this._emitState();
      return;
    }
    if (line.startsWith('TEXT ')) {
      try {
        const v = JSON.parse(line.slice(5));
        const text = clip(String(v.text || ''), 500).trim();
        if (!text) return;
        this.lastTextAt = Date.now();
        this.onText({ type: 'text', text, confidence: Number(v.confidence) || 0, at: this.lastTextAt });
      } catch {}
      return;
    }
    if (line === 'PAUSED' || line === 'RESUMED' || line === 'STOP') this._emitState();
  }

  _stdout(chunk) {
    this.buf += chunk;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 1);
      try { this._line(line.replace(/\r$/, '')); } catch {}
    }
  }

  /** Start the local recognizer. Resolves once READY / ERR / timeout arrives. */
  async start() {
    if (this.child && this.running) return { ok: true, already: true, ...this.status() };
    const scriptPath = this._scriptPath();
    if (!scriptPath) return { ok: false, error: 'script-missing' };
    if (this.child) this.stop();

    this.wanted = true;
    this.error = '';
    this.muted = false;
    this._savePref();
    this._ctl('resume');
    this._ready = new Promise(res => { this._resolveReady = res; });
    this.killing = false;

    let child;
    try {
      child = spawn('powershell.exe', [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath,
        '-Culture', 'zh-CN', '-ControlFile', this.controlFile,
      ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      this.wanted = false; this._savePref();
      this.error = 'spawn-failed';
      this._emitState();
      return { ok: false, error: 'spawn-failed', detail: String(e && e.message || e) };
    }
    this.child = child;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', d => this._stdout(d));
    child.on('error', e => {
      this.error = 'process-error:' + clip(String(e && e.message || e), 120);
      this._resolve({ ok: false, error: this.error });
    });
    child.on('exit', () => {
      if (this.child !== child) return;
      this.child = null;
      this.running = false;
      this.buf = '';
      this._resolve({ ok: false, error: this.error || 'recognizer-exited' });
      if (!this.killing) {
        // Unexpected exit: do NOT auto-restart in a loop; let the UI show why.
        this.error = this.error || 'recognizer-exited';
        this.wanted = false;
        this._savePref();
      }
      this._emitState();
    });

    const r = await Promise.race([
      this._ready,
      sleep(START_TIMEOUT_MS).then(() => ({ ok: false, error: 'start-timeout' })),
    ]);
    if (!r.ok) {
      this.error = r.error || 'start-failed';
      this.wanted = false;
      this._savePref();
      this.stop();
      this._emitState();
    }
    // status() 自带 ok:true，必须放在前面，否则启动失败会被覆盖成成功。
    return { ...this.status(), ok: !!r.ok, error: r.ok ? '' : (r.error || 'start-failed') };
  }

  stop() {
    this.wanted = false;
    this._savePref();
    this._ctl('stop');
    this.killing = true;
    const child = this.child;
    this.child = null;
    this.running = false;
    this.muted = false;
    this.buf = '';
    if (child) {
      try { child.kill(); } catch {}
      // PowerShell may need a moment to release the audio device.
      const c = child;
      setTimeout(() => { try { if (!c.killed) c.kill(); } catch {} }, 1500);
    }
    this._resolve({ ok: false, error: 'stopped' });
    this._emitState();
    return { ok: true, ...this.status() };
  }

  /** Mute recognition while she is speaking, to avoid her own TTS being picked up. */
  pause() {
    if (!this.running || this.muted) return { ok: true, ...this.status() };
    this.muted = true;
    this._ctl('pause');
    return { ok: true, ...this.status() };
  }

  resume() {
    if (!this.running || !this.muted) return { ok: true, ...this.status() };
    this.muted = false;
    this._ctl('resume');
    return { ok: true, ...this.status() };
  }

  /** Called once on app ready: restore last preference without blocking startup. */
  restore() {
    if (!this.wanted) return { ok: true, ...this.status() };
    return this.start();
  }

  dispose() {
    try { this.stop(); } catch {}
    try { fs.unlinkSync(this.controlFile); } catch {}
  }
}

module.exports = { DesktopBackgroundVoice };
