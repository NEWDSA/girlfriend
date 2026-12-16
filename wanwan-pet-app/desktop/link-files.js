'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MAX_FILE_SIZE = 2 * 1024 * 1024 * 1024;
const GRANT_TTL_MS = 2 * 60 * 60 * 1000;

function safeName(name) {
  const base = path.basename(String(name || 'file').replace(/[\u0000-\u001f]/g, '_'));
  return (base || 'file').slice(0, 180);
}

function mimeOf(name, fallback = '') {
  const ext = path.extname(name).toLowerCase();
  const map = {
    '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska',
    '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.flac': 'audio/flac',
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif',
    '.pdf': 'application/pdf', '.ppt': 'application/vnd.ms-powerpoint',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
    '.json': 'application/json; charset=utf-8', '.zip': 'application/zip',
  };
  return map[ext] || fallback || 'application/octet-stream';
}

class LinkFileStore {
  constructor(app, onUploaded) {
    this.onUploaded = onUploaded || null;
    this.root = path.join(app.getPath('userData'), 'link-files');
    this.uploads = path.join(this.root, 'uploads');
    this.converted = path.join(this.root, 'converted');
    fs.mkdirSync(this.uploads, { recursive: true });
    fs.mkdirSync(this.converted, { recursive: true });
    this.records = new Map();
    this.cleanupTimer = setInterval(() => this.cleanup(), 10 * 60 * 1000);
    if (this.cleanupTimer.unref) this.cleanupTimer.unref();
  }

  cleanup() {
    const now = Date.now();
    for (const [id, rec] of this.records) {
      if (rec.expiresAt < now && !rec.complete) {
        try { fs.unlinkSync(rec.path); } catch {}
        this.records.delete(id);
      }
    }
  }

  createDownload(deviceId, filePath, meta = {}) {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) throw new Error('not-a-file');
    if (stat.size > MAX_FILE_SIZE) throw new Error('file-too-large');
    const id = 'f_' + crypto.randomBytes(10).toString('hex');
    const grant = crypto.randomBytes(24).toString('base64url');
    const name = safeName(meta.name || path.basename(filePath));
    this.records.set(id, {
      id, grant, deviceId, path: filePath, name,
      mime: mimeOf(name, meta.mime), size: stat.size,
      upload: false, complete: true, expiresAt: Date.now() + GRANT_TTL_MS,
    });
    return this.describe(id, grant);
  }

  createUpload(deviceId, meta = {}) {
    const size = Number(meta.size);
    if (!Number.isFinite(size) || size <= 0 || size > MAX_FILE_SIZE) throw new Error('bad-file-size');
    const id = 'f_' + crypto.randomBytes(10).toString('hex');
    const grant = crypto.randomBytes(24).toString('base64url');
    const name = safeName(meta.name);
    const target = path.join(this.uploads, `${id}-${name}`);
    this.records.set(id, {
      id, grant, deviceId, path: target, name,
      mime: mimeOf(name, meta.mime), size,
      upload: true, complete: false, expiresAt: Date.now() + GRANT_TTL_MS,
    });
    return this.describe(id, grant);
  }

  describe(id, grant) {
    const rec = this.records.get(id);
    if (!rec) return null;
    const q = `?grant=${encodeURIComponent(grant)}`;
    return {
      fileId: id,
      name: rec.name,
      size: rec.size,
      mime: rec.mime,
      url: `/v1/files/${id}${q}`,
      uploadUrl: rec.upload ? `/v1/files/${id}${q}` : '',
      expiresAt: rec.expiresAt,
    };
  }

  authorize(url, id) {
    const rec = this.records.get(id);
    const grant = url.searchParams.get('grant') || '';
    if (!rec || !grant || grant.length < 20) return null;
    const a = Buffer.from(grant);
    const b = Buffer.from(rec.grant);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    if (rec.expiresAt < Date.now()) return null;
    return rec;
  }

  cors(res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, PUT, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Content-Length, X-WW-Offset');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, X-WW-Received');
  }

  async handle(req, res, url) {
    this.cors(res);
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return true; }
    const match = /^\/v1\/files\/(f_[a-f0-9]+)$/.exec(url.pathname);
    if (!match) return false;
    const rec = this.authorize(url, match[1]);
    if (!rec) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'invalid-or-expired-grant' }));
      return true;
    }
    if (req.method === 'PUT' && rec.upload && !rec.complete) {
      await this.upload(req, res, rec);
      return true;
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && rec.complete) {
      this.download(req, res, rec);
      return true;
    }
    res.writeHead(405, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'method-not-allowed' }));
    return true;
  }

  upload(req, res, rec) {
    return new Promise(resolve => {
      let received = 0;
      let finished = false;
      const fail = (code, error) => {
        if (finished) return;
        finished = true;
        try { req.destroy(); } catch {}
        try { fs.unlinkSync(rec.path); } catch {}
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error }));
        resolve();
      };
      const out = fs.createWriteStream(rec.path, { flags: 'wx' });
      req.on('data', chunk => {
        received += chunk.length;
        if (received > rec.size) { fail(413, 'file-too-large'); return; }
        if (received > MAX_FILE_SIZE) { fail(413, 'file-too-large'); }
      });
      req.on('aborted', () => fail(400, 'upload-aborted'));
      req.on('error', () => fail(400, 'upload-error'));
      out.on('error', () => fail(500, 'write-failed'));
      out.on('finish', () => {
        if (finished) return;
        if (received !== rec.size) { fail(400, 'size-mismatch'); return; }
        finished = true;
        rec.complete = true;
        rec.expiresAt = Date.now() + 24 * 60 * 60 * 1000;
        if (this.onUploaded) { try { this.onUploaded(rec); } catch {} }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, file: this.describe(rec.id, rec.grant) }));
        resolve();
      });
      req.pipe(out);
    });
  }

  download(req, res, rec) {
    let stat;
    try { stat = fs.statSync(rec.path); }
    catch { res.writeHead(404); res.end(); return; }
    const total = stat.size;
    const range = req.headers.range;
    let start = 0, end = total - 1, status = 200;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)/.exec(String(range));
      if (m) {
        if (!m[1] && m[2]) {
          const suffix = Math.max(1, Math.min(total, Number(m[2])));
          start = total - suffix; end = total - 1; status = 206;
        } else if (m[1]) {
          start = Number(m[1]);
          end = m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
          status = 206;
        }
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) {
        res.writeHead(416, { 'Content-Range': `bytes */${total}` });
        res.end();
        return;
      }
    }
    const chunkSize = end - start + 1;
    const headers = {
      'Content-Type': rec.mime,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Cache-Control': 'private, max-age=3600',
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(rec.name)}`,
    };
    if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
    res.writeHead(status, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    const stream = fs.createReadStream(rec.path, { start, end });
    stream.on('error', () => { try { res.destroy(); } catch {} });
    req.on('close', () => { try { stream.destroy(); } catch {} });
    stream.pipe(res);
  }

  openPath(fileId) {
    const rec = this.records.get(fileId);
    return rec && rec.complete ? rec.path : '';
  }
}

module.exports = { LinkFileStore, MAX_FILE_SIZE, safeName, mimeOf };
