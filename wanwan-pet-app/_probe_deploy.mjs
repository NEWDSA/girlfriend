import WebSocket from 'ws';import http from 'node:http';
const httpJson=u=>new Promise((r,j)=>http.get(u,s=>{let d='';s.on('data',c=>d+=c);s.on('end',()=>r(JSON.parse(d)));}).on('error',j));
const pages=await httpJson('http://127.0.0.1:9224/json/list');const page=pages.find(x=>x.type==='page'&&x.url.includes('localhost'));
if(!page){console.log('NO_PAGE',pages.map(p=>p.url));process.exit(1);}
const ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise(r=>ws.on('open',r));let seq=0;const pend=new Map();
ws.on('message',m=>{try{const d=JSON.parse(m);if(d.id&&pend.has(d.id)){pend.get(d.id)(d.result);pend.delete(d.id);}}catch{}});
function ev(x){return new Promise(r=>{const id=++seq;pend.set(id,r);ws.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression:x,returnByValue:true,awaitPromise:true,timeout:10000}}));});}
const expr=`(function(){
  if(window.__PROBE && window.__PROBE.on) return 'already running';
  const T0=performance.now();
  const P=window.__PROBE={on:true,t0:T0,frames:[],longtasks:[],touch:[],net:[],snap:[],maxFrames:6000,maxSnap:900};
  // 帧间隔
  let last=T0;
  function raf(n){P.frames.push(Math.round(n-last));last=n;if(P.frames.length>P.maxFrames)P.frames.shift();if(P.on)requestAnimationFrame(raf);}
  requestAnimationFrame(raf);
  // 长任务
  try{new PerformanceObserver(l=>{for(const e of l.getEntries()){P.longtasks.push({t:Math.round(e.startTime-T0),d:Math.round(e.duration)});if(P.longtasks.length>200)P.longtasks.shift();}}).observe({entryTypes:['longtask']});}catch(e){P.ltErr=String(e);}
  // 触摸响应：touchstart 记录，首个 touchmove/click 计算延迟
  let tStart=0;
  document.addEventListener('touchstart',e=>{tStart=performance.now();},{passive:true,capture:true});
  document.addEventListener('touchmove',e=>{if(tStart){P.touch.push({type:'move',lag:Math.round(performance.now()-tStart)});tStart=0;if(P.touch.length>300)P.touch.shift();}},{passive:true,capture:true});
  document.addEventListener('click',e=>{if(tStart){P.touch.push({type:'click',lag:Math.round(performance.now()-tStart),target:(e.target.tagName||'')+'.'+String(e.target.className||'').slice(0,20)});tStart=0;if(P.touch.length>300)P.touch.shift();}},{passive:true,capture:true});
  // 网络
  const of=window.fetch;window.fetch=function(...a){const u=typeof a[0]==='string'?a[0]:a[0]?.url;const st=performance.now();P.net.push({t:Math.round(st-T0),u:(u||'').slice(0,50),type:'start'});return of.apply(this,a).then(r=>{P.net.push({t:Math.round(performance.now()-T0),ms:Math.round(performance.now()-st),status:r.status,type:'end'});if(P.net.length>600)P.net.splice(0,100);return r;},e=>{P.net.push({t:Math.round(performance.now()-T0),ms:Math.round(performance.now()-st),type:'err'});throw e;});};
  // 每250ms 状态快照：看片页是否开、卡片数、loading、滚动位置
  P.timer=setInterval(()=>{const g=document.querySelector('#wwGrid');const d=document.querySelector('#wwDiscover');P.snap.push({t:Math.round(performance.now()-T0),sheet:!!document.querySelector('#sheet')?.classList.contains('on'),cards:g?.querySelectorAll('.ww-card').length||0,loading:!!g?.querySelector('.ww-loading'),scroll:d?.scrollTop||0});if(P.snap.length>P.maxSnap)P.snap.shift();},250);
  return 'PROBE DEPLOYED at '+new Date().toISOString();
})()`;
const r=await ev(expr);
console.log(JSON.stringify(r.result?.value||r));
ws.close();
