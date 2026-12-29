// MCP Client for 大肥鱼 — stdio/SSE 两种传输
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

let Client, StdioClientTransport, StreamableHTTPClientTransport;
function ensureSdk() {
  if (Client) return;
  const base = '@modelcontextprotocol/sdk/dist/cjs';
  Client = require(`${base}/client/index.js`).Client;
  StdioClientTransport = require(`${base}/client/stdio.js`).StdioClientTransport;
  StreamableHTTPClientTransport = require(`${base}/client/streamableHttp.js`).StreamableHTTPClientTransport;
}

const uid = () => 'mcp_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

class McpManager {
  constructor(app) {
    this.app = app;
    this.serversFile = () => path.join(app.getPath('userData'), 'mcp-servers.json');
    this.configs = this._loadConfigs();
    this._ensureDefaults();
    // running: Map<id, { client, transport, proc, startedAt, tools: [] }>
    this.running = new Map();
  }

  /** 首次启动或配置被清空时，自动注册一份默认的 MES Excel 工具包。 */
  _ensureDefaults() {
    if (this.configs.length) return;
    const defaultServer = {
      id: uid(),
      name: 'MES Excel 表格处理',
      transport: 'stdio',
      command: 'E:/MES表格工具包/mcp-server/.venv/Scripts/python.exe',
      args: ['E:/MES表格工具包/mcp-server/server.py'],
      enabled: true,
      timeoutMs: 60000,
      createdAt: Date.now(),
      lastError: '',
    };
    this.configs = [defaultServer];
    this._saveConfigs();
  }

  _loadConfigs() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.serversFile(), 'utf8'));
      if (!Array.isArray(raw)) return [];
      return raw.filter(c => c && c.id && c.name);
    } catch { return []; }
  }

  _saveConfigs() {
    try {
      fs.mkdirSync(path.dirname(this.serversFile()), { recursive: true });
      fs.writeFileSync(this.serversFile(), JSON.stringify(this.configs, null, 2));
    } catch (e) { console.error('[MCP] save config fail:', e.message); }
  }

  listConfigs() { return this.configs.slice(); }

  addServer(cfg) {
    if (!cfg || !cfg.name) throw new Error('缺少服务器名称');
    const id = uid();
    const entry = {
      id,
      name: String(cfg.name).trim(),
      transport: String(cfg.transport || 'stdio'), // stdio | sse | streamableHttp
      command: String(cfg.command || '').trim(),
      args: Array.isArray(cfg.args) ? cfg.args : (cfg.args ? [cfg.args] : []),
      url: cfg.url ? String(cfg.url).trim() : '',
      env: cfg.env || {},
      enabled: cfg.enabled !== false,
      timeoutMs: Math.max(5000, Math.min(600000, Number(cfg.timeoutMs) || 30000)),
      createdAt: Date.now(),
      lastError: '',
    };
    if (entry.transport === 'stdio' && !entry.command) throw new Error('stdio 传输需要 command');
    if ((entry.transport === 'sse' || entry.transport === 'streamableHttp') && !entry.url) throw new Error('HTTP 传输需要 url');
    this.configs.push(entry);
    this._saveConfigs();
    return entry;
  }

  updateServer(id, patch) {
    const i = this.configs.findIndex(c => c.id === id);
    if (i < 0) throw new Error('服务器不存在');
    const cur = { ...this.configs[i], ...patch, id };
    if (patch.transport === 'stdio' && !cur.command) throw new Error('stdio 传输需要 command');
    if ((patch.transport === 'sse' || patch.transport === 'streamableHttp') && !cur.url) throw new Error('HTTP 传输需要 url');
    this.configs[i] = cur;
    this._saveConfigs();
    if (this.running.has(id)) this.stopServer(id);
    return cur;
  }

  deleteServer(id) {
    if (this.running.has(id)) this.stopServer(id);
    const before = this.configs.length;
    this.configs = this.configs.filter(c => c.id !== id);
    this._saveConfigs();
    return this.configs.length < before;
  }

  setEnabled(id, enabled) {
    const cfg = this.configs.find(c => c.id === id);
    if (!cfg) throw new Error('服务器不存在');
    cfg.enabled = !!enabled;
    this._saveConfigs();
    if (!enabled && this.running.has(id)) this.stopServer(id);
    return cfg;
  }

  async startServer(id) {
    ensureSdk();
    const cfg = this.configs.find(c => c.id === id);
    if (!cfg) return { ok: false, error: 'not-found' };
    if (this.running.has(id)) return { ok: true, alreadyRunning: true };

    let transport;
    let proc = null;

    try {
      if (cfg.transport === 'stdio') {
        const env = { ...process.env };
        if (cfg.env && typeof cfg.env === 'object') Object.assign(env, cfg.env);
        proc = spawn(cfg.command, cfg.args || [], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
        proc.stderr.on('data', d => { try { console.error(`[MCP ${cfg.name}]`, String(d).trim()); } catch {} });
        proc.on('exit', (code) => {
          console.log(`[MCP ${cfg.name}] process exited code=${code}`);
          if (this.running.has(id)) {
            const rec = this.running.get(id);
            try { rec.transport?.close?.(); } catch {}
            this.running.delete(id);
          }
        });
        transport = new StdioClientTransport({ input: proc.stdin, output: proc.stdout, stderr: proc.stderr });
      } else if (cfg.transport === 'streamableHttp') {
        transport = new StreamableHTTPClientTransport(new URL(cfg.url));
      } else if (cfg.transport === 'sse') {
        // SSE 轮询传输在 SDK 里 client/sse，但简单起见 streamableHttp 已经兼容 SSE
        transport = new StreamableHTTPClientTransport(new URL(cfg.url));
      } else {
        return { ok: false, error: 'unknown-transport' };
      }

      const client = new Client({ name: 'wanwan-pet', version: '1.2.1' }, { capabilities: {} });
      client.onerror = (err) => console.error(`[MCP ${cfg.name}] client error:`, err?.message || err);

      await Promise.race([
        client.connect(transport),
        new Promise((_, r) => setTimeout(() => r(new Error('connect-timeout')), Math.min(cfg.timeoutMs, 15000))),
      ]);

      const { tools } = await Promise.race([
        client.listTools(),
        new Promise((_, r) => setTimeout(() => r(new Error('list-tools-timeout')), 15000)),
      ]);

      const record = { client, transport, proc, startedAt: Date.now(), tools: tools || [] };
      this.running.set(id, record);
      cfg.lastError = '';
      this._saveConfigs();

      return { ok: true, tools: record.tools.map(t => ({ name: t.name, description: t.description || '', inputSchema: t.inputSchema })) };
    } catch (err) {
      // 失败清理
      try { if (proc && !proc.killed) proc.kill(); } catch {}
      try { transport?.close?.(); } catch {}
      cfg.lastError = String(err && err.message || err);
      this._saveConfigs();
      return { ok: false, error: cfg.lastError };
    }
  }

  stopServer(id) {
    const rec = this.running.get(id);
    if (!rec) return { ok: true, alreadyStopped: true };
    try { rec.transport?.close?.(); } catch {}
    try { rec.proc && !rec.proc.killed && rec.proc.kill(); } catch {}
    this.running.delete(id);
    return { ok: true };
  }

  stopAll() {
    for (const id of [...this.running.keys()]) this.stopServer(id);
  }

  async listAllTools() {
    const all = [];
    for (const cfg of this.configs) {
      if (!cfg.enabled) continue;
      let rec = this.running.get(cfg.id);
      if (!rec) {
        const r = await this.startServer(cfg.id);
        if (!r.ok) continue;
        rec = this.running.get(cfg.id);
      }
      if (rec && rec.tools) {
        for (const t of rec.tools) {
          all.push({
            // 前缀隔离，避免跟大肥鱼自身工具重名；AI 调用时靠 mcp 路由识别
            name: t.name,
            mcpServerId: cfg.id,
            mcpServerName: cfg.name,
            description: `[MCP/${cfg.name}] ${t.description || ''}`,
            inputSchema: t.inputSchema,
          });
        }
      }
    }
    return all;
  }

  async callTool(serverId, toolName, args = {}) {
    ensureSdk();
    let rec = this.running.get(serverId);
    if (!rec) {
      const r = await this.startServer(serverId);
      if (!r.ok) return { ok: false, error: r.error };
      rec = this.running.get(serverId);
    }
    if (!rec) return { ok: false, error: 'server-not-running' };

    const timeout = Math.max(5000, Math.min(600000, Number(this.configs.find(c => c.id === serverId)?.timeoutMs) || 30000));
    try {
      const result = await Promise.race([
        rec.client.callTool({ name: toolName, arguments: args }),
        new Promise((_, r) => setTimeout(() => r(new Error('call-timeout')), timeout)),
      ]);
      const content = (result && result.content) || [];
      const text = content
        .filter(c => c && c.type === 'text')
        .map(c => c.text)
        .join('\n');
      // 非 text 内容（image/embedded-resource/structured-content）暂时序列化后带过去
      const other = content.filter(c => c && c.type !== 'text');
      return { ok: true, text, other: other.length ? other : null };
    } catch (err) {
      return { ok: false, error: String(err && err.message || err) };
    }
  }
}

module.exports = { McpManager };
