// 房间场景：晴 / 日出 / 日落 / 阴 / 雨 / 雨夹雪 / 雪 / 冰雹。
// 天空色调用半透明叠加，不覆盖用户自己设置的房间底色；雨雪冰雹画在 canvas 粒子上。
const SKY = {
  clear: null,
  sunrise: 'linear-gradient(180deg, rgba(255, 214, 170, .1) 0%, rgba(255, 186, 138, .34) 52%, rgba(255, 236, 205, .5) 100%)',
  sunset: 'linear-gradient(180deg, rgba(126, 106, 168, .26) 0%, rgba(255, 141, 105, .34) 55%, rgba(255, 196, 128, .42) 100%)',
  overcast: 'linear-gradient(180deg, rgba(128, 136, 146, .34) 0%, rgba(158, 166, 174, .26) 58%, rgba(186, 192, 198, .2) 100%)',
  rain: 'linear-gradient(180deg, rgba(96, 112, 132, .3) 0%, rgba(120, 134, 150, .2) 60%, rgba(150, 160, 170, .14) 100%)',
  sleet: 'linear-gradient(180deg, rgba(110, 124, 140, .34) 0%, rgba(146, 158, 170, .24) 58%, rgba(190, 200, 210, .16) 100%)',
  snow: 'linear-gradient(180deg, rgba(196, 210, 228, .3) 0%, rgba(222, 232, 244, .22) 60%, rgba(240, 246, 252, .16) 100%)',
  hail: 'linear-gradient(180deg, rgba(92, 100, 116, .4) 0%, rgba(122, 132, 146, .3) 58%, rgba(160, 170, 182, .2) 100%)',
};

// 粒子数量：sleet 是雨+雪混合， hail 是冰球
const COUNT = { rain: 130, snow: 90, sleet: 110, hail: 60 };

export function createWeather(canvas) {
  const ctx = canvas.getContext('2d');
  let mode = 'clear', parts = [], raf = 0, running = false, wantSound = false;
  let w = 1, h = 1, dpr = 1;

  const resize = () => {
    w = canvas.clientWidth || 1;
    h = canvas.clientHeight || 1;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  const rnd = (a, b) => a + Math.random() * (b - a);
  const build = () => {
    const n = COUNT[mode] || 0;
    parts = Array.from({ length: n }, () => {
      if (mode === 'rain') return { kind: 'rain', x: rnd(0, w), y: rnd(0, h), v: rnd(620, 1080), len: rnd(12, 28), o: rnd(0.16, 0.46) };
      if (mode === 'sleet') {
        // 一半雨线、一半雪粒
        if (Math.random() < 0.5) return { kind: 'rain', x: rnd(0, w), y: rnd(0, h), v: rnd(560, 940), len: rnd(10, 22), o: rnd(0.16, 0.4) };
        return { kind: 'snow', x: rnd(0, w), y: rnd(0, h), v: rnd(90, 170), r: rnd(1.1, 2.6), ph: rnd(0, 6.28), sw: rnd(0.5, 1.4), o: rnd(0.4, 0.85) };
      }
      if (mode === 'hail') return { kind: 'hail', x: rnd(0, w), y: rnd(0, h), v: rnd(760, 1180), r: rnd(2.4, 4.6), ph: rnd(0, 6.28), o: rnd(0.5, 0.9) };
      // snow（默认）
      return { kind: 'snow', x: rnd(0, w), y: rnd(0, h), v: rnd(26, 72), r: rnd(1.1, 3.5), ph: rnd(0, 6.28), sw: rnd(0.5, 1.5), o: rnd(0.4, 0.9) };
    });
  };

  let last = 0;
  const tick = (now) => {
    if (!running) return;
    const dt = Math.min(0.05, (now - last) / 1000 || 0);
    last = now;
    ctx.clearRect(0, 0, w, h);
    const rainy = mode === 'rain' || mode === 'sleet';
    const snowy = mode === 'snow' || mode === 'sleet';
    const haily = mode === 'hail';
    if (rainy) { ctx.lineWidth = 1.1; ctx.strokeStyle = 'rgba(226, 236, 246, .8)'; }
    if (snowy || haily) ctx.fillStyle = haily ? '#e8f0f6' : '#fff';
    for (const p of parts) {
      if (p.kind === 'rain') {
        p.y += p.v * dt; p.x += p.v * dt * 0.18;
        if (p.y > h) { p.y = -p.len; p.x = rnd(-20, w); }
        ctx.globalAlpha = p.o;
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - p.v * dt * 0.18 - 1, p.y - p.len); ctx.stroke();
      } else if (p.kind === 'hail') {
        p.ph += dt * 10;
        p.y += p.v * dt;
        p.x += Math.sin(p.ph) * 22 * dt;
        if (p.y > h + 4) { p.y = -6; p.x = rnd(0, w); }
        ctx.globalAlpha = p.o;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 6.2832); ctx.fill();
        ctx.globalAlpha = p.o * 0.5;
        ctx.beginPath(); ctx.arc(p.x - p.r * 0.3, p.y - p.r * 0.3, p.r * 0.35, 0, 6.2832); ctx.fill();
      } else {
        p.ph += dt * 1.4;
        p.y += p.v * dt;
        p.x += Math.sin(p.ph) * p.sw * 14 * dt;
        if (p.y > h + 4) { p.y = -4; p.x = rnd(0, w); }
        ctx.globalAlpha = p.o;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 6.2832); ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
    raf = requestAnimationFrame(tick);
  };

  const hasParticles = () => COUNT[mode] > 0;
  const stop = () => { running = false; cancelAnimationFrame(raf); ctx.clearRect(0, 0, w, h); };
  const start = () => { if (!running && hasParticles()) { running = true; last = performance.now(); raf = requestAnimationFrame(tick); } };

  // ---- ambient sound (filtered noise) ----
  let ac = null, nodes = null;
  const noiseBuffer = (ctx2) => {
    const len = ctx2.sampleRate * 2;
    const buf = ctx2.createBuffer(1, len, ctx2.sampleRate);
    const d = buf.getChannelData(0);
    let l = 0;
    for (let i = 0; i < len; i++) { const wh = Math.random() * 2 - 1; l = (l + 0.02 * wh) / 1.02; d[i] = l * 3.2 + wh * 0.3; }
    return buf;
  };
  const soundMode = () => {
    if (mode === 'rain' || mode === 'sleet') return 'rain';
    if (mode === 'snow' || mode === 'hail') return 'snow';
    return null;
  };
  const applySound = () => {
    const sm = soundMode();
    const on = wantSound && sm && !document.hidden;
    if (!on) { if (nodes) { nodes.g.gain.value = 0; try { nodes.src.stop(); } catch {} nodes = null; } return; }
    if (nodes) return;
    try {
      ac = ac || new (window.AudioContext || window.webkitAudioContext)();
      const src = ac.createBufferSource();
      src.buffer = noiseBuffer(ac); src.loop = true;
      const f = ac.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.value = sm === 'rain' ? 1500 : 420;
      f.Q.value = sm === 'rain' ? 0.5 : 1.6;
      const g = ac.createGain();
      g.gain.value = 0;
      src.connect(f).connect(g).connect(ac.destination);
      src.start();
      g.gain.linearRampToValueAtTime(sm === 'rain' ? 0.05 : 0.028, ac.currentTime + 1.2);
      nodes = { src, f, g };
    } catch { nodes = null; }
  };

  const ro = new ResizeObserver(() => { resize(); build(); });
  ro.observe(canvas);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { stop(); applySound(); } else { start(); applySound(); }
  });
  resize();

  return {
    get mode() { return mode; },
    set(next) {
      if (!SKY[next]) next = 'clear';
      if (next === mode) return;
      mode = next;
      canvas.style.background = SKY[mode] || 'none';
      build();
      if (hasParticles()) start(); else stop();
      applySound();
    },
    setSound(on) { wantSound = !!on; applySound(); },
  };
}
