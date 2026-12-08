// 本地指令层：时间/日期/提醒/应用指令直接在本地处理，跳过大模型调用（省 token）。
// 只处理“工具性”短句；情感对话仍然交给 AI，保持人设温度。
const pick = a => a[Math.floor(Math.random() * a.length)];
const pad = n => String(n).padStart(2, '0');

const TIME_RE = /(现在|当前)?\s*(几点|几时|什么时间|时间是多少|时间了)/;
const DATE_RE = /今天.*(几号|几月|日期|星期|周[一二三四五六日天]|礼拜[一二三四五六日天])/;

export function localCommand(text, ctx) {
  const t = String(text || '').trim();
  if (!t || t.length > 48 || ctx.hasAtts) return null;

  if (TIME_RE.test(t)) {
    const d = new Date();
    return { t: pick([`现在 ${d.getHours()} 点 ${pad(d.getMinutes())} 分啦。`, `${d.getHours()}:${pad(d.getMinutes())}，过得挺快的。`]), e: 'neutral' };
  }
  if (DATE_RE.test(t)) {
    const d = new Date();
    const w = '日一二三四五六'[d.getDay()];
    return { t: `今天 ${d.getMonth() + 1} 月 ${d.getDate()} 号，星期${w}。`, e: 'neutral' };
  }

  let m;
  // 每日提醒：先进列表，再走单次逻辑
  if ((m = t.match(/(?:每天|每早|每晚|每夜|天天).{0,8}?(\d{1,2})\s*[点:：]\s*(\d{1,2})?\s*(?:的)?(?:时候?)?\s*(?:记得)?\s*(?:提醒|叫|喊)我\s*(.{0,30})/))) {
    const h = Number(m[1]), mi = Number(m[2] || 0), msg = (m[3] || '').trim() || '时间到啦';
    if (h < 24 && mi < 60 && ctx.addDaily) {
      const tt = ctx.addDaily({ hour: h, minute: mi, msg });
      return { t: `好，每天 ${tt} 我都会提醒你：${msg}。已经记到提醒列表里了。`, e: 'happy' };
    }
  }
  if ((m = t.match(/(?:删除|删掉|取消|去掉).{0,6}(?:提醒)|不用提醒我了/))) {
    if (ctx.removeLastDaily) return ctx.removeLastDaily();
  }
  if ((m = t.match(/(\d{1,2})\s*[点:：]\s*(\d{1,2})?\s*(?:的)?(?:时候?)?\s*(?:记得)?\s*(?:提醒|叫|喊)我\s*(.{0,30})/))) {
    const h = Number(m[1]), mi = Number(m[2] || 0), msg = (m[3] || '').trim() || '时间到啦';
    if (h < 24 && mi < 60 && ctx.setReminder) {
      ctx.setReminder({ hour: h, minute: mi, msg });
      return { t: `好，${h} 点${mi ? ' ' + mi + ' 分' : ''}我提醒你：${msg}。`, e: 'happy' };
    }
  }
  if ((m = t.match(/(\d{1,4})\s*(分钟|个?小时)后(?:的)?(?:时候?)?\s*(?:记得)?\s*(?:提醒|叫|喊)我\s*(.{0,30})/))) {
    const n = Number(m[1]) * (m[2].includes('小时') ? 60 : 1), msg = (m[3] || '').trim() || '时间到啦';
    if (n > 0 && n < 24 * 60 && ctx.setReminder) {
      ctx.setReminder({ minutes: n, msg });
      return { t: `好，${n} 分钟后我提醒你：${msg}。`, e: 'happy' };
    }
  }

  if (/(?:换|穿).{0,3}(?:衣服|服装|装扮|造型)|换装/.test(t)) {
    ctx.openOutfits?.();
    return { t: pick(['好呀，你看哪件好看？', '那你等我一下，我挑一件～', '衣柜你随便翻，反正都是给你看的。']), e: 'happy' };
  }
  if (/^(?:投喂|喂她|喂晚晚|给她吃)/.test(t)) {
    ctx.openFeed?.();
    return { t: pick(['来啦来啦，我负责吃！', '你喂什么我都吃，先说好不许放香菜。']), e: 'happy' };
  }
  if (/小窗|悬浮窗|缩小.{0,4}(?:窗|一点)/.test(t)) {
    ctx.setMini?.(true);
    return { t: '好，我变小一点，贴在角落陪你。', e: 'happy' };
  }
  if (/(?:退出|取消)小窗|变回大窗|回来吧|放大(?:一点)?(?:吧|$)/.test(t)) {
    ctx.setMini?.(false);
    return { t: '回来啦，这样看你清楚多了。', e: 'happy' };
  }
  if (/唱(?:首|一首|个|一支)?歌|来一首|哼一首|清唱/.test(t)) {
    return { t: pick(['🎵 小故事翻一页，你是我唯一…… 跑调了你也不许笑。', '🎵 月亮代表我的心～ 只唱给你一个人听。', '那我唱了哦，🎵 你笑起来真好看～ 唱完要鼓掌。']), e: 'sing' };
  }
  if (/(?:敲|敲敲|拍|叩)(?:一下)?(?:屏幕|玻璃|窗)/.test(t)) {

    ctx.knock?.();
    return { t: pick(['咚、咚、咚——我敲啦，抬头看我。', '手都敲疼了，你终于理我了！']), e: 'happy' };
  }
  const SCENE = [
    { re: /下雨|落雨|雨天/, id: 'rain', line: ['外面下雨了，我们窝着听雨声吧。', '下雨天最适合待在家里了。'] },
    { re: /下雪|雪景|落雪/, id: 'snow', line: ['下雪啦！伸手接一片给你看。', '好安静，雪落下来了。'] },
    { re: /日出|看太阳升|晨曦/, id: 'sunrise', line: ['天刚亮，太阳要出来了，一起看。', '早上的光是暖的，像你在旁边。'] },
    { re: /日落|夕阳|看落霞|黄昏/, id: 'sunset', line: ['夕阳好好看，我拍不到，给你变出来。', '天要暗了，今天辛苦啦。'] },
    { re: /晴天|天气好|雨停|雪停|回到平时|恢复默认场景|把场景关掉/, id: 'clear', line: ['好，天晴了。', '场景关掉啦，还是这个房间舒服。'] },
  ];
  for (const s of SCENE) {
    if (s.re.test(t)) {
      const got = ctx.setScene?.(s.id);
      if (got) return { t: pick(s.line), e: s.id === 'sunset' ? 'shy' : 'happy' };
    }
  }

  return null;
}
