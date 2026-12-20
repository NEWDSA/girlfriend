// 附件处理：图片压缩、视频抽帧、文件文字提取（txt/md/代码直读，PDF 用 pdf.js，docx 用 mammoth）。
// PDF.js 与 mammoth 体积较大，改成按需注入 assets3d/doc-readers.js，不进首屏 bundle。
let docReadersPromise = null;
export function loadDocReaders() {
  if (globalThis.WanwanDocReaders) return Promise.resolve(globalThis.WanwanDocReaders);
  if (!docReadersPromise) {
    docReadersPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'assets3d/doc-readers.js?v=1';
      s.onload = () => resolve(globalThis.WanwanDocReaders);
      s.onerror = () => reject(new Error('文档解析模块加载失败'));
      document.head.appendChild(s);
    }).catch(e => { docReadersPromise = null; throw e; });
  }
  return docReadersPromise;
}

export function pickFiles(accept, multiple = true, capture = '') {
  return new Promise(resolve => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = accept;
    inp.multiple = multiple;
    if (capture) inp.capture = capture;
    inp.style.display = 'none';
    document.body.appendChild(inp);
    inp.onchange = () => { const files = [...inp.files]; inp.remove(); resolve(files); };
    inp.click();
  });
}

function loadImg(url) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('图片读不出来'));
    img.src = url;
  });
}

function once(el, ev, ms) {
  return new Promise((res, rej) => {
    const timer = setTimeout(() => { cleanup(); rej(new Error('处理超时')); }, ms);
    const ok = () => { cleanup(); res(); };
    const bad = () => { cleanup(); rej(new Error('文件读不出来')); };
    const cleanup = () => { clearTimeout(timer); el.removeEventListener(ev, ok); el.removeEventListener('error', bad); };
    el.addEventListener(ev, ok);
    el.addEventListener('error', bad);
  });
}

function thumbOf(source, w, h, max = 96) {
  const scale = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * scale));
  c.height = Math.max(1, Math.round(h * scale));
  c.getContext('2d').drawImage(source, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.6);
}

export async function imageAttachment(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImg(url);
    const scale = Math.min(1, 1280 / Math.max(img.width, img.height));
    const w = Math.round(img.width * scale), h = Math.round(img.height * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    canvas.getContext('2d').drawImage(img, 0, 0, w, h);
    return { kind: 'image', name: file.name, data: canvas.toDataURL('image/jpeg', 0.85), thumb: thumbOf(canvas, w, h) };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function videoAttachment(file, maxFrames = 6) {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = url;
  try {
    await once(video, 'loadedmetadata', 20000);
    let dur = video.duration;
    if (!isFinite(dur)) {
      // MediaRecorder 录的 webm 没有时长元数据，seek 到极大值强制浏览器算出时长
      await new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error('读不到视频时长')), 8000);
        video.ontimeupdate = () => { clearTimeout(t); video.ontimeupdate = null; res(); };
        video.currentTime = 1e101;
      });
      dur = video.duration;
    }
    if (!isFinite(dur) || dur <= 0 || !video.videoWidth) throw new Error('读不到视频画面');
    const n = Math.min(maxFrames, Math.max(2, Math.ceil(dur)));
    const scale = Math.min(1, 768 / Math.max(video.videoWidth, video.videoHeight));
    const w = Math.round(video.videoWidth * scale), h = Math.round(video.videoHeight * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    const frames = [];
    let thumb = '';
    for (let i = 0; i < n; i++) {
      video.currentTime = dur * (i + 0.5) / n;
      await once(video, 'seeked', 10000);
      ctx.drawImage(video, 0, 0, w, h);
      frames.push(canvas.toDataURL('image/jpeg', 0.7));
      if (i === 0) thumb = thumbOf(canvas, w, h);
    }
    return { kind: 'video', name: file.name, frames, thumb, duration: Math.round(dur) };
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

const TEXT_EXT = /\.(txt|md|markdown|csv|json|log|js|mjs|ts|jsx|tsx|py|java|c|cpp|h|hpp|css|html|xml|yml|yaml|ini|conf|sh|bat|sql|go|rs|rb|php|vue|svelte)$/i;
export const FILE_ACCEPT = '.txt,.md,.markdown,.csv,.json,.log,.js,.mjs,.ts,.jsx,.tsx,.py,.java,.c,.cpp,.h,.css,.html,.xml,.yml,.yaml,.ini,.conf,.sh,.bat,.sql,.go,.rs,.rb,.php,.vue,.svelte,.pdf,.docx,text/*,application/pdf';

async function pdfText(file) {
  const { pdfjs } = await loadDocReaders();
  const data = new Uint8Array(await file.arrayBuffer());
  const task = pdfjs.getDocument({ data, isEvalSupported: false, disableFontFace: true });
  const doc = await task.promise;
  let out = '';
  try {
    for (let i = 1; i <= Math.min(doc.numPages, 80); i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      out += tc.items.map(it => it.str).join(' ') + '\n';
      if (out.length > 200000) break;
    }
  } finally {
    await task.destroy();
  }
  return out;
}

async function docxText(file) {
  const { mammoth } = await loadDocReaders();
  const r = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
  return r.value || '';
}

export async function readFileText(file, limit = 200000) {
  const name = file.name || '';
  let text;
  if (/\.pdf$/i.test(name)) text = await pdfText(file);
  else if (/\.docx$/i.test(name)) text = await docxText(file);
  else if (/\.doc$/i.test(name)) throw new Error('老版 .doc 不支持，另存为 .docx 再试');
  else if (TEXT_EXT.test(name) || (file.type || '').startsWith('text/')) text = await file.text();
  else throw new Error('不支持的文件类型：' + name);
  text = String(text).replace(/\u0000/g, '').trim();
  if (!text) throw new Error('没提取到文字：' + name);
  return { text: text.slice(0, limit), truncated: text.length > limit };
}

export async function fileAttachment(file) {
  const { text, truncated } = await readFileText(file, 12000);
  return { kind: 'file', name: file.name, text, truncated };
}