import WebSocket from 'ws';import http from 'node:http';
const httpJson=u=>new Promise((r,j)=>http.get(u,s=>{let d='';s.on('data',c=>d+=c);s.on('end',()=>r(JSON.parse(d)));}).on('error',j));
const pages=await httpJson('http://127.0.0.1:9224/json/list');const page=pages.find(x=>x.type==='page'&&x.url.includes('localhost'));
if(!page){console.log('NO_PAGE');process.exit(1);}
const ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise(r=>ws.on('open',r));let seq=0;const pend=new Map();
ws.on('message',m=>{try{const d=JSON.parse(m);if(d.id&&pend.has(d.id)){pend.get(d.id)(d.result);pend.delete(d.id);}}catch{}});
function ev(x){return new Promise(r=>{const id=++seq;pend.set(id,r);ws.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression:x,returnByValue:true,awaitPromise:true,timeout:15000}}));});}
const out=await ev(`(() => {
  const P=window.__PROBE;if(!P)return {err:'no probe'};
  const f=[...P.frames].sort((a,b)=>a-b);const pct=q=>f[Math.floor(f.length*q)];
  const lags=P.touch.map(t=>t.lag).sort((a,b)=>a-b);
  // 找帧间隔异常段（>50ms 的帧，及其时间）
  const badFrames=P.frames.map((v,i)=>({v,i})).filter(x=>x.v>50).slice(-20);
  // 长任务聚合
  const lt=P.longtasks.slice(-30);
  // 快照：找 loading 段、卡片数变化、滚动
  const snaps=P.snap;
  const loadingSegs=[];let seg=null;
  for(const s of snaps){if(s.loading&&!seg)seg={start:s.t};else if(!s.loading&&seg){seg.end=s.t;loadingSegs.push(seg);seg=null;}}
  if(seg){seg.end=snaps[snaps.length-1]?.t;loadingSegs.push(seg);}
  // 卡片数变化点
  const cardChanges=[];let lastC=-1;
  for(const s of snaps){if(s.cards!==lastC){cardChanges.push({t:s.t,cards:s.cards,sheet:s.sheet});lastC=s.cards;}}
  // 网络统计
  const netEnds=P.net.filter(n=>n.type==='end');
  const netSlow=netEnds.filter(n=>n.ms>2000).slice(-20);
  return {
    probeAgeSec:Math.round((performance.now()-P.t0)/1000),
    frames:{n:f.length,p50:pct(.5),p90:pct(.9),p99:pct(.99),max:f[f.length-1],over50:P.frames.filter(x=>x>50).length,over100:P.frames.filter(x=>x>100).length},
    touch:{n:P.touch.length,maxLag:lags[lags.length-1]||0,p90Lag:lags[Math.floor(lags.length*.9)]||0,slow:LagsFilter()},
    longtasks:{n:P.longtasks.length,top:lt.sort((a,b)=>b.d-a.d).slice(0,10)},
    loadingSegs:loadingSegs.slice(-10),
    cardChanges:cardChanges.slice(-20),
    net:{total:P.net.length,ends:netEnds.length,slowCount:netSlow.length,slow:netSlow.slice(-10)},
    lastSnap:snaps[snaps.length-1]
  };
  function LagsFilter(){return P.touch.filter(t=>t.lag>100).slice(-15);}
})()`);
console.log(JSON.stringify(out.result?.value||out,null,2));
ws.close();
