'use strict';

// Telegram 后台轮询与 AI 回复。只通过主进程 Chromium net 发起请求，避免依赖渲染进程。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TG_API = 'https://api.telegram.org';
const BACKOFF = [3000, 6000, 12000, 30000, 60000];
const ENTRY_LIMIT = 100;
const SEEN_LIMIT = 500;
const CONTEXT_LIMIT = 20;
const POLL_TIMEOUT_MS = 35000;
const POLL_LONG_SECONDS = 25;
const AI_TIMEOUT_MS = 90000;
const TEST_TIMEOUT_MS = 12000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

function defaultState() {
  return {
    token: '',
    enabled: false,
    chatId: '',
    botUsername: '',
    offset: 0,
    pairCode: '',
    pairExpiresAt: 0,
    seen: [],
    entries: [],
    appContext: [],
    dialog: [],
    ai: { base: '', model: '', key: '' },
    persona: null,
  };
}

function boundedArray(value, limit) {
  return Array.isArray(value) ? value.slice(-limit) : [];
}

function normalizeContext(value) {
  return boundedArray(value, CONTEXT_LIMIT)
    .filter(m => m && (m.who === 'me' || m.who === 'her') && typeof m.text === 'string')
    .map(m => ({ who: m.who, text: m.text.slice(0, 8000), at: Number.isFinite(Number(m.at)) ? Number(m.at) : 0 }));
}

function normalizeEntries(value) {
  return boundedArray(value, ENTRY_LIMIT)
    .filter(e => e && e.key && (e.who === 'me' || e.who === 'her') && typeof e.text === 'string')
    .map(e => ({
      key: String(e.key),
      updateId: Number(e.updateId) || 0,
      chatId: String(e.chatId || ''),
      messageId: Number(e.messageId) || 0,
      who: e.who,
      text: e.text.slice(0, 12000),
      at: Number(e.at) || 0,
    }));
}

function normalizeSeen(value) {
  let list = [];
  if (Array.isArray(value)) {
    list = value.map(x => typeof x === 'string' ? x : (x && x.key ? String(x.key) : '')).filter(Boolean);
  } else if (value && typeof value === 'object') {
    list = Object.keys(value).filter(k => value[k]);
  }
  return list.filter((x, i) => list.indexOf(x) === i).slice(-SEEN_LIMIT);
}

function normalizeState(raw) {
  const d = defaultState();
  if (!raw || typeof raw !== 'object') return d;
  const ai = raw.ai && typeof raw.ai === 'object' ? raw.ai : {};
  return {
    token: typeof raw.token === 'string' ? raw.token : '',
    enabled: raw.enabled === true,
    chatId: raw.chatId == null ? '' : String(raw.chatId),
    botUsername: typeof raw.botUsername === 'string' ? raw.botUsername : '',
    offset: Math.max(0, Number(raw.offset) || 0),
    pairCode: typeof raw.pairCode === 'string' ? raw.pairCode : '',
    pairExpiresAt: Number(raw.pairExpiresAt) || 0,
    seen: normalizeSeen(raw.seen),
    entries: normalizeEntries(raw.entries),
    appContext: normalizeContext(raw.appContext),
    dialog: normalizeContext(raw.dialog),
    ai: {
      base: typeof ai.base === 'string' ? ai.base : '',
      model: typeof ai.model === 'string' ? ai.model : '',
      key: typeof ai.key === 'string' ? ai.key : '',
    },
    persona: raw.persona == null ? null : raw.persona,
  };
}

function splitMessage(text, limit = 4000) {
  const value = String(text || '');
  if (!value.length) return [];
  const size = Math.max(1, Math.min(4000, Number(limit) || 4000));
  const parts = [];
  let start = 0;
  while (start < value.length) {
    let end = Math.min(start + size, value.length);
    // 不在代理对中间切开，同时保证每段 JS/UTF-16 长度不超过上限。
    if (end < value.length && end > start) {
      const last = value.charCodeAt(end - 1);
      const next = value.charCodeAt(end);
      if (last >= 0xD800 && last <= 0xDBFF && next >= 0xDC00 && next <= 0xDFFF) end--;
    }
    if (end === start) end = Math.min(start + 1, value.length);
    parts.push(value.slice(start, end));
    start = end;
  }
  return parts;
}

function parsePersona(persona) {
  let value = persona;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return { core: value.slice(0, 20000), context: '' }; }
  }
  if (!value || typeof value !== 'object') return { core: '', context: '' };
  const core = Array.isArray(value.core)
    ? value.core.map(x => String(x || '')).join('\n')
    : String(value.core || '');
  return {
    core: core.slice(0, 20000),
    context: String(value.context || '').slice(0, 12000),
    custom: String(value.telegramCustom || '').slice(0, 14000),
  };
}

function nowText(now) {
  const d = new Date(now);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${p(d.getHours())}:${p(d.getMinutes())}`;
}

class TelegramBot {
  constructor(deps = {}) {
    // ready 前只保存依赖，不读取 app.getPath('userData')，也不访问 defaultSession。
    this.app = deps.app;
    this.net = deps.net;
    this.session = deps.session;
    this.fs = deps.fs || fs;
    this.path = deps.path || path;
    this.onUpdate = typeof deps.onUpdate === 'function' ? deps.onUpdate : null;
    this.notifyReply = typeof deps.notifyReply === 'function' ? deps.notifyReply : null;
    this.backoff = Array.isArray(deps.backoff) ? deps.backoff : BACKOFF;
    this.now = typeof deps.now === 'function' ? deps.now : Date.now;

    this.state = defaultState();
    this.file = '';
    this.initialized = false;
    this.running = false;
    this.generation = 0;
    this.retryTimer = null;
    this.wakeWait = null;
    this.abortPoll = null;
    this.status = 'stopped';
    this.message = '';
    this.lastError = '';
    this.errorSource = '';
    this.busy = false;
    this.testing = 0;
    this.chatOpen = false;
  }

  init() {
    if (this.initialized) return;
    this.initialized = true;
    try {
      this.file = this.path.join(this.app.getPath('userData'), 'telegram.json');
      const raw = JSON.parse(this.fs.readFileSync(this.file, 'utf8'));
      this.state = normalizeState(raw);
    } catch {
      this.state = defaultState();
    }
    this.status = this.state.enabled && this.state.token ? 'waiting' : 'stopped';
    this.message = this.state.enabled ? '正在恢复 Telegram 连接…' : 'Telegram 未启用';
    this.emit();
    if (this.state.enabled && this.state.token) this.start();
  }

  persistedState() {
    return {
      token: this.state.token,
      enabled: this.state.enabled,
      chatId: this.state.chatId,
      botUsername: this.state.botUsername,
      offset: this.state.offset,
      pairCode: this.state.pairCode,
      pairExpiresAt: this.state.pairExpiresAt,
      seen: this.state.seen,
      entries: this.state.entries,
      appContext: this.state.appContext,
      dialog: this.state.dialog,
      ai: this.state.ai,
      persona: this.state.persona,
    };
  }

  save() {
    if (!this.file) return false;
    let ok = true;
    try {
      this.fs.mkdirSync(this.path.dirname(this.file), { recursive: true });
      const json = JSON.stringify(this.persistedState());
      const tmp = this.file + '.tmp';
      try {
        this.fs.writeFileSync(tmp, json, { encoding: 'utf8', mode: 0o600 });
        this.fs.renameSync(tmp, this.file);
      } catch {
        // 某些 Windows 文件系统替换临时文件失败；直接写入仍有 try/catch 保护。
        try { this.fs.unlinkSync(tmp); } catch {}
        this.fs.writeFileSync(this.file, json, { encoding: 'utf8', mode: 0o600 });
      }
    } catch {
      ok = false;
      this.lastError = 'Telegram 配置写入失败，请检查用户目录权限';
    }
    return ok;
  }

  redact(error, extraSecret = '') {
    let text = String(error && error.message ? error.message : (error || ''));
    const secrets = [extraSecret, this.state.token, this.state.ai && this.state.ai.key];
    for (const secret of secrets) {
      if (secret) text = text.split(String(secret)).join('[redacted]');
    }
    return text
      .replace(/(\/bot)[^/\s]+/gi, '$1[redacted]')
      .replace(/(Bearer\s+)[A-Za-z0-9._~+\/=-]+/gi, '$1[redacted]')
      .replace(/([?&](?:token|api[_-]?key|key)=)[^&\s]+/gi, '$1[redacted]')
      .slice(0, 300);
  }

  emit() {
    if (!this.onUpdate) return;
    try { this.onUpdate(this.snapshot()); } catch {}
  }

  snapshot() {
    const s = this.state;
    const pairAlive = !!(s.pairCode && s.pairExpiresAt > this.now());
    let status = this.status;
    let message = this.message;
    if (this.testing > 0) {
      status = 'testing';
      message = '正在测试 Bot 连接…';
    } else if (!s.enabled || !s.token || !this.running) {
      status = 'stopped';
    }
    return {
      ok: true,
      configured: !!s.token,
      enabled: !!s.enabled,
      running: !!this.running,
      paired: !!s.chatId,
      chatId: s.chatId || '',
      botUsername: s.botUsername || '',
      status,
      message: message || '',
      lastError: this.lastError || '',
      busy: !!this.busy,
      pairCode: pairAlive ? s.pairCode : '',
      pairExpiresAt: pairAlive ? s.pairExpiresAt : 0,
      entries: s.entries.map(e => ({ ...e })),
    };
  }

  async handle(op, args) {
    const a = args && typeof args === 'object' ? args : {};
    try {
      switch (op) {
        case 'snapshot':
          return this.snapshot();

        case 'saveToken': {
          const token = String(typeof args === 'string' ? args : (a.token || a.botToken || '')).trim();
          if (!token || token.length > 200 || /[\s/?#]/.test(token)) {
            return { ok: false, error: 'Bot Token 格式无效' };
          }
          const changed = token !== this.state.token;
          if (changed) this.stop();
          this.state.token = token;
          if (changed) {
            // 不同 Bot 的 update_id/message_id 命名空间不同，必须一起清空去重记录。
            this.state.chatId = '';
            this.state.botUsername = '';
            this.state.offset = 0;
            this.state.pairCode = '';
            this.state.pairExpiresAt = 0;
            this.state.dialog = [];
            this.state.seen = [];
            this.state.entries = [];
          }
          this.lastError = '';
          this.errorSource = '';
          this.status = this.state.enabled ? 'waiting' : 'stopped';
          this.message = this.state.enabled ? '正在连接 Telegram…' : 'Token 已保存，启用后开始轮询';
          this.save();
          this.emit();
          if (this.state.enabled) this.start();
          return this.snapshot();
        }

        case 'setEnabled': {
          const enabled = typeof args === 'boolean' ? args : !!(a.enabled != null ? a.enabled : a.on);
          if (enabled && !this.state.token) {
            this.state.enabled = false;
            this.save();
            this.stop('请先保存 Bot Token');
            return { ...this.snapshot(), ok: false, error: 'no-token' };
          }
          this.state.enabled = enabled;
          this.lastError = '';
          this.errorSource = '';
          this.save();
          if (enabled) this.start();
          else this.stop('已停用 Telegram 本机轮询');
          return this.snapshot();
        }

        case 'startPair': {
          const code = this.makePairCode();
          this.state.pairCode = code;
          this.state.pairExpiresAt = this.now() + 10 * 60 * 1000;
          this.save();
          this.message = '请在 10 分钟内向 Bot 私聊发送 /start ' + code;
          this.emit();
          return this.snapshot();
        }

        case 'test':
          return await this.test(typeof a.token === 'string' ? a.token : '');

        case 'syncContext': {
          this.applyContext(a);
          this.save();
          this.emit();
          return this.snapshot();
        }

        case 'setChatVisible': {
          const visible = typeof args === 'boolean'
            ? args
            : !!(a.visible != null ? a.visible : (a.open != null ? a.open : a.chatOpen));
          this.chatOpen = visible;
          this.emit();
          return this.snapshot();
        }

        case 'clearContext': {
          this.state.appContext = [];
          this.state.dialog = [];
          this.save();
          this.emit();
          return this.snapshot();
        }

        default:
          return { ok: false, error: 'unknown-op' };
      }
    } catch (err) {
      const error = this.redact(err);
      this.lastError = error;
      this.emit();
      return { ok: false, error };
    }
  }

  makePairCode() {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 8; i++) code += alphabet[crypto.randomInt(alphabet.length)];
    return code;
  }

  applyContext(a) {
    // 显式 ai:null 表示前端已没有可用模型，必须清掉旧配置，不能继续用旧 Key。
    if (Object.prototype.hasOwnProperty.call(a, 'ai') && a.ai === null) {
      this.state.ai = { base: '', model: '', key: '' };
    } else {
      const ai = a.ai && typeof a.ai === 'object' ? a.ai : null;
      const base = ai ? ai.base : a.base;
      const model = ai ? ai.model : a.model;
      const key = ai ? ai.key : a.key;
      if (base !== undefined || model !== undefined || key !== undefined) {
        this.state.ai = {
          base: String(base == null ? this.state.ai.base : base).trim(),
          model: String(model == null ? this.state.ai.model : model).trim(),
          key: String(key == null ? this.state.ai.key : key).trim(),
        };
      }
    }
    const persona = a.persona !== undefined ? a.persona : a.personaJson;
    if (persona !== undefined) this.state.persona = persona;
    const history = Array.isArray(a.history) ? a.history : (Array.isArray(a.appContext) ? a.appContext : null);
    if (history) {
      this.state.appContext = history
        .filter(m => m && typeof m.text === 'string' && m.text && !m.tg && m.source !== 'telegram' && m.source !== 'tg')
        .slice(-CONTEXT_LIMIT)
        .map(m => ({ who: m.who === 'me' ? 'me' : 'her', text: String(m.text).slice(0, 8000), at: 0 }));
    }
    const chatOpen = a.chatOpen != null ? a.chatOpen : a.open;
    if (chatOpen !== undefined) this.chatOpen = !!chatOpen;
  }

  async test(tempToken) {
    const token = String(tempToken || '').trim() || this.state.token;
    if (!token) return { ok: false, error: '请先填写 Bot Token' };
    if (/[\s/?#]/.test(token)) return { ok: false, error: 'Bot Token 格式无效' };
    this.testing++;
    this.emit();
    try {
      const bot = await this.callTelegram(token, 'getMe', {}, TEST_TIMEOUT_MS);
      if (token === this.state.token && bot && bot.username) {
        this.state.botUsername = String(bot.username);
        this.save();
      }
      return { ok: true, bot };
    } catch (err) {
      const error = this.redact(err, token);
      return { ok: false, error };
    } finally {
      this.testing = Math.max(0, this.testing - 1);
      this.emit();
    }
  }

  isCurrent(generation, token) {
    return generation === this.generation && this.running && this.state.enabled && this.state.token === token;
  }

  start() {
    if (!this.initialized || this.running || !this.state.enabled || !this.state.token) return;
    const generation = ++this.generation;
    const token = this.state.token;
    this.running = true;
    this.status = this.state.chatId ? 'running' : 'waiting';
    this.message = this.state.chatId ? 'Telegram 后台运行中' : '等待私聊配对';
    this.emit();
    this.pollLoop(generation, token);
  }

  stop(message = 'Telegram 已停止') {
    this.generation++;
    this.running = false;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.wakeWait) {
      const wake = this.wakeWait;
      this.wakeWait = null;
      try { wake(); } catch {}
    }
    if (this.abortPoll) {
      try { this.abortPoll(); } catch {}
      this.abortPoll = null;
    }
    this.busy = false;
    this.status = 'stopped';
    this.message = message;
    this.emit();
  }

  waitForRetry(ms, generation) {
    return new Promise(resolve => {
      if (generation !== this.generation) return resolve();
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (this.retryTimer) clearTimeout(this.retryTimer);
        this.retryTimer = null;
        this.wakeWait = null;
        resolve();
      };
      this.wakeWait = finish;
      this.retryTimer = setTimeout(finish, ms);
    });
  }

  async pollLoop(generation, token) {
    let failures = 0;
    let abortPoll = null;
    const clearAbort = () => {
      if (this.abortPoll === abortPoll) this.abortPoll = null;
    };
    try {
      while (this.isCurrent(generation, token)) {
        try {
          abortPoll = null;
          const updates = await this.callTelegram(
            token,
            'getUpdates',
            { offset: this.state.offset, timeout: POLL_LONG_SECONDS, allowed_updates: ['message'] },
            POLL_TIMEOUT_MS,
            abort => {
              abortPoll = abort;
              if (this.isCurrent(generation, token)) this.abortPoll = abort;
            }
          );
          clearAbort();
          if (!this.isCurrent(generation, token)) return;
          failures = 0;
          if (this.errorSource !== 'processing') {
            this.errorSource = '';
            this.lastError = '';
            this.status = this.state.chatId ? 'running' : 'waiting';
            this.message = this.state.chatId ? 'Telegram 后台运行中' : '等待私聊配对';
          }
          this.emit();
          const list = Array.isArray(updates) ? updates : [];
          for (const update of list) {
            if (!this.isCurrent(generation, token)) return;
            await this.processUpdate(update, token, generation);
          }
          // 正常长轮询会挂起约 25 秒；若服务端/代理立刻返回空数组，避免无间隔空转。
          if (!list.length && this.isCurrent(generation, token)) await this.waitForRetry(500, generation);
        } catch (err) {
          clearAbort();
          if (!this.isCurrent(generation, token)) return;
          const conflict = err && (err.code === 409 || err.status === 409);
          const index = Math.min(failures, this.backoff.length - 1);
          const delay = this.backoff[index] || 3000;
          failures++;
          this.errorSource = 'network';
          this.lastError = this.redact(err, token);
          this.status = conflict ? 'conflict' : 'error';
          this.message = conflict
            ? `另一设备正在轮询，${Math.round(delay / 1000)} 秒后重试；不会清除 offset`
            : `连接失败，${Math.round(delay / 1000)} 秒后重试`;
          this.emit();
          await this.waitForRetry(delay, generation);
        }
      }
    } finally {
      clearAbort();
      if (generation === this.generation) {
        this.running = false;
        this.busy = false;
        this.status = 'stopped';
        this.emit();
      }
    }
  }

  seenKey(kind, id) {
    return kind + ':' + String(id);
  }

  entryKey(chatId, kind, messageId) {
    const botId = String(this.state.token || '').split(':')[0] || 'bot';
    return `b${botId}c${chatId}${kind}${messageId}`;
  }

  hasSeen(key) {
    return this.state.seen.includes(key);
  }

  rememberSeen(key) {
    if (this.state.seen.includes(key)) return false;
    this.state.seen.push(key);
    if (this.state.seen.length > SEEN_LIMIT) this.state.seen = this.state.seen.slice(-SEEN_LIMIT);
    return true;
  }

  advanceOffset(updateId) {
    const id = Number(updateId);
    if (!Number.isFinite(id)) return;
    this.state.offset = Math.max(this.state.offset, id + 1);
  }

  async processUpdate(update, token, generation = this.generation) {
    const validRun = () => generation === this.generation && this.state.token === token;
    if (!update || typeof update !== 'object') return;
    const updateId = Number(update.update_id);
    if (!Number.isFinite(updateId) || updateId < this.state.offset) return;
    const updateKey = this.seenKey('u', updateId);
    if (this.hasSeen(updateKey)) {
      // 已接收过的 update 直接确认，采用“至多一次回复”：
      // 即使进程恰好在 AI/发送途中被强杀，也不在重启后重复生成或重复发送。
      this.advanceOffset(updateId);
      this.save();
      return;
    }
    this.rememberSeen(updateKey);

    const msg = update.message;
    if (!msg || typeof msg !== 'object') {
      this.advanceOffset(updateId);
      this.save();
      return;
    }
    const chat = msg.chat || {};
    const chatId = chat.id == null ? '' : String(chat.id);
    const messageId = Number(msg.message_id) || 0;
    const messageKey = this.seenKey('m', chatId + ':' + messageId);
    if (messageId && this.hasSeen(messageKey)) {
      this.advanceOffset(updateId);
      this.save();
      return;
    }
    if (messageId) this.rememberSeen(messageKey);
    // 对外发送前先落盘去重标记；重启后即使 offset 尚未推进，也不会重复处理同一更新。
    this.save();

    try {
      if (chat.type !== 'private' || !chatId || !messageId) {
        // 群、频道及缺少必要 ID 的更新直接忽略。
      } else if (this.state.chatId) {
        if (chatId === this.state.chatId) await this.handleBoundMessage(msg, chatId, messageId, updateId, token, generation);
      } else {
        await this.handleUnboundMessage(msg, chatId, token);
      }
    } catch (err) {
      if (!validRun()) return;
      // 单条消息异常不能终止轮询；错误已在 AI/发送分支中尽量记录。
      this.errorSource = 'processing';
      this.lastError = this.redact(err, token);
      this.status = 'error';
      this.message = '处理 Telegram 消息时出错';
    } finally {
      // 停用或换 Token 后，旧请求不得推进新 Token 的 offset 或覆盖新状态。
      if (validRun()) {
        this.advanceOffset(updateId);
        this.busy = false;
        this.save();
        this.emit();
      }
    }
  }

  async handleUnboundMessage(msg, chatId, token) {
    const text = typeof msg.text === 'string' ? msg.text.trim() : '';
    if (!text || !/^\/start(?:\s+|$)/i.test(text)) return;
    const parts = text.split(/\s+/);
    if (parts.length !== 2) {
      await this.sendMessage(token, chatId, '请发送 /start 加上设置页显示的 8 位配对码。');
      return;
    }
    const code = parts[1].toUpperCase();
    const valid = this.state.pairCode
      && this.state.pairExpiresAt > this.now()
      && code === this.state.pairCode.toUpperCase();
    if (!valid) {
      await this.sendMessage(token, chatId, '配对码无效或已过期，请回到大肥鱼设置里重新生成。');
      return;
    }
    this.state.chatId = chatId;
    this.state.pairCode = '';
    this.state.pairExpiresAt = 0;
    this.state.dialog = [];
    this.lastError = '';
    this.errorSource = '';
    this.status = 'running';
    this.message = 'Telegram 配对成功，后台运行中';
    this.save();
    this.emit();
    await this.sendMessage(token, chatId, '配对成功啦，以后直接在这里给大肥鱼发文字就好。');
  }

  async handleBoundMessage(msg, chatId, messageId, updateId, token, generation) {
    if (typeof msg.text !== 'string') {
      await this.sendMessage(token, chatId, '目前只能回复文字，图片、语音和文件暂时收不到哦。');
      return;
    }
    const text = msg.text;
    const trimmed = text.trim();
    if (!trimmed) return;
    if (/^\/start(?:\s|$)/i.test(trimmed)) {
      await this.sendMessage(token, chatId, '已经配对啦，直接发文字给我就好。');
      return;
    }
    if (trimmed.startsWith('/')) return;

    const me = {
      key: this.entryKey(chatId, 'm', messageId),
      updateId,
      chatId,
      messageId,
      who: 'me',
      text,
      at: this.now(),
    };
    if (this.state.entries.some(e => e.key === me.key)) return;
    this.state.entries.push(me);
    if (this.state.entries.length > ENTRY_LIMIT) this.state.entries = this.state.entries.slice(-ENTRY_LIMIT);
    this.state.dialog.push({ who: 'me', text, at: me.at });
    if (this.state.dialog.length > CONTEXT_LIMIT) this.state.dialog = this.state.dialog.slice(-CONTEXT_LIMIT);
    // AI 前先落盘已见 update/message，崩溃或重启后不会重复生成、重复发送。
    this.save();
    this.emit();
    await this.generateAndReply(text, chatId, updateId, token, generation);
  }

  aiConfig() {
    const ai = this.state.ai || {};
    if (!ai.base || !ai.model) return null;
    if (!/^https?:\/\//i.test(ai.base)) return null;
    return ai;
  }

  buildAiMessages(text, priorDialog) {
    const persona = parsePersona(this.state.persona);
    const systemParts = [];
    if (persona.core) systemParts.push(persona.core);
    if (persona.context) systemParts.push(persona.context);
    if (persona.custom) systemParts.push(persona.custom);
    systemParts.push('现在时间：' + nowText(this.now()));
    systemParts.push('正在 Telegram 私聊，直接输出简短自然回复，不用工具/卡片。');
    const messages = [{ role: 'system', content: systemParts.join('\n\n') }];
    for (const m of this.state.appContext.slice(-CONTEXT_LIMIT)) {
      messages.push({ role: m.who === 'me' ? 'user' : 'assistant', content: m.text });
    }
    for (const m of priorDialog.slice(-CONTEXT_LIMIT)) {
      messages.push({ role: m.who === 'me' ? 'user' : 'assistant', content: m.text });
    }
    messages.push({ role: 'user', content: text });
    return messages;
  }

  async generateAndReply(text, chatId, updateId, token, generation = this.generation) {
    const validRun = () => generation === this.generation && this.state.token === token;
    const ai = this.aiConfig();
    const priorDialog = this.state.dialog.slice(0, -1);
    this.busy = true;
    this.emit();
    let reply = '';
    let requestError = null;
    try {
      if (!ai) throw new Error('尚未配置完整的 AI 地址、模型和 Key');
      const base = ai.base.replace(/\/+$/, '');
      const url = /\/chat\/completions$/i.test(base) ? base : base + '/chat/completions';
      const response = await this.requestJson(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(ai.key ? { Authorization: 'Bearer ' + ai.key } : {}),
        },
        body: {
          model: ai.model,
          messages: this.buildAiMessages(text, priorDialog),
          temperature: 0.9,
          max_tokens: 500,
        },
        timeout: AI_TIMEOUT_MS,
      });
      if (response.status < 200 || response.status >= 300) {
        const err = new Error('AI HTTP ' + response.status);
        err.status = response.status;
        throw err;
      }
      const json = response.json;
      const content = json && json.choices && json.choices[0] && json.choices[0].message
        ? json.choices[0].message.content : '';
      if (Array.isArray(content)) {
        reply = content.map(x => x && (x.text || x.content) || '').join('').trim();
      } else {
        reply = String(content || '').trim();
      }
      if (!reply) throw new Error('AI 返回了空回复');
    } catch (err) {
      requestError = err;
    }

    if (!validRun()) return;
    if (requestError || !reply) {
      this.errorSource = 'processing';
      this.lastError = this.redact(requestError || new Error('AI 空回复'), ai && ai.key);
      this.status = 'error';
      this.message = 'AI 回复失败';
      this.emit();
      try {
        await this.sendMessage(token, chatId, '大肥鱼这边暂时没接上，稍后再发一次试试。');
      } catch (sendErr) {
        this.lastError = this.redact(sendErr, token);
      }
      this.busy = false;
      this.emit();
      return;
    }

    let sentText = '';
    let firstSentMessageId = 0;
    try {
      if (!validRun()) return;
      const parts = splitMessage(reply, 4000);
      for (const part of parts) {
        const result = await this.callTelegram(token, 'sendMessage', {
          chat_id: chatId,
          text: part,
        }, 30000);
        if (!validRun()) return;
        const messageId = Number(result && result.message_id) || 0;
        if (!messageId) throw new Error('Telegram sendMessage 缺少 message_id');
        if (!firstSentMessageId) firstSentMessageId = messageId;
        sentText += part;
        this.upsertSentReply(updateId, chatId, firstSentMessageId, sentText, true);
      }
      this.lastError = '';
      this.errorSource = '';
      this.status = 'running';
      this.message = 'Telegram 后台运行中';
      this.busy = false;
      this.save();
      this.emit();
      if (this.notifyReply) {
        try { this.notifyReply(sentText); } catch {}
      }
    } catch (err) {
      // 已成功的段落已经逐段落盘；这里只报告未完成部分，不重新调用 AI。
      this.errorSource = 'processing';
      this.lastError = this.redact(err, token);
      this.status = 'error';
      this.message = sentText ? 'Telegram 回复部分发送失败，已保留发送成功的内容' : 'Telegram 回复发送失败';
      this.busy = false;
      this.save();
      this.emit();
    }
  }

  upsertSentReply(updateId, chatId, firstSentMessageId, text, addDialog) {
    if (!firstSentMessageId || !text) return;
    const at = this.now();
    const key = this.entryKey(chatId, 'a', firstSentMessageId);
    const existing = this.state.entries.find(e => e.key === key);
    if (existing) existing.text = text;
    else {
      this.state.entries.push({
        key, updateId, chatId, messageId: firstSentMessageId,
        who: 'her', text, at,
      });
      if (this.state.entries.length > ENTRY_LIMIT) this.state.entries = this.state.entries.slice(-ENTRY_LIMIT);
    }
    if (addDialog) {
      const dialogText = String(text);
      const previous = this.state.dialog[this.state.dialog.length - 1];
      if (previous && previous.who === 'her' && previous.tgKey === key) previous.text = dialogText;
      else this.state.dialog.push({ who: 'her', text: dialogText, at, tgKey: key });
      if (this.state.dialog.length > CONTEXT_LIMIT) this.state.dialog = this.state.dialog.slice(-CONTEXT_LIMIT);
    }
    this.save();
    this.emit();
  }

  async sendMessage(token, chatId, text) {
    const ids = [];
    for (const part of splitMessage(text, 4000)) {
      const result = await this.callTelegram(token, 'sendMessage', {
        chat_id: chatId,
        text: part,
      }, 30000);
      if (result && result.message_id != null) ids.push(result.message_id);
    }
    return ids;
  }

  callTelegram(token, method, payload, timeout, onRequest) {
    const url = `${TG_API}/bot${token}/${method}`;
    return this.requestJson(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: payload || {},
      timeout: timeout || 30000,
      onRequest,
    }).then(response => {
      const json = response.json;
      if (response.status < 200 || response.status >= 300 || !json || json.ok !== true) {
        const code = json && typeof json.error_code === 'number' ? json.error_code : response.status;
        const description = json && typeof json.description === 'string' ? json.description : '';
        const err = new Error(`Telegram ${method} failed (${code || 'unknown'})${description ? ': ' + description : ''}`);
        err.code = code;
        err.status = response.status;
        err.retryAfter = json && json.parameters && Number(json.parameters.retry_after) || 0;
        throw err;
      }
      return json.result;
    });
  }

  requestJson(url, options = {}) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let timer = null;
      let req = null;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        fn(value);
      };
      try {
        const body = options.body === undefined ? null : Buffer.from(JSON.stringify(options.body), 'utf8');
        req = this.net.request({
          url,
          method: options.method || 'GET',
          session: this.session.defaultSession,
          redirect: 'follow',
        });
        const headers = options.headers || {};
        for (const [name, value] of Object.entries(headers)) req.setHeader(name, value);
        if (body) req.setHeader('Content-Length', String(body.length));
        timer = setTimeout(() => {
          try { req.abort(); } catch {}
          const err = new Error('请求超时');
          err.code = 'timeout';
          finish(reject, err);
        }, options.timeout || 30000);
        req.on('response', res => {
          const status = Number(res.statusCode) || 0;
          const chunks = [];
          let size = 0;
          res.on('data', chunk => {
            size += chunk.length;
            if (size > MAX_RESPONSE_BYTES) {
              try { req.abort(); } catch {}
              const err = new Error('响应过大');
              err.code = 'too_large';
              finish(reject, err);
              return;
            }
            chunks.push(Buffer.from(chunk));
          });
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            let json = null;
            try { json = JSON.parse(raw); } catch {}
            finish(resolve, { status, json, raw });
          });
          res.on('error', err => finish(reject, err));
          res.on('aborted', () => {
            const err = new Error('连接中断');
            err.code = 'aborted';
            finish(reject, err);
          });
        });
        req.on('error', err => finish(reject, err));
        if (typeof options.onRequest === 'function') options.onRequest(() => { try { req.abort(); } catch {} });
        if (body) req.write(body);
        req.end();
      } catch (err) {
        finish(reject, err);
      }
    });
  }
}

module.exports = TelegramBot;
module.exports.TelegramBot = TelegramBot;
module.exports.splitMessage = splitMessage;
