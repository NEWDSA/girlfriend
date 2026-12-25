import { isElectron, isCapApp, isPhoneApp, nativeBridge, deviceKind, isMobileUA, openWebPage } from './platform.js';
import { getText, htmlToText, pageTitle, extractStreamUrls } from './net.js';
import * as cmsSource from './cms-source.js';
import { searchImages, searchVideos } from './wardrobe.js';
import { mediaContextBlock } from './media-watch.js';
import { videoContextBlock, addToLibrary } from './video-player.js';
import * as skills from './skills.js';

/**
 * 把 window.__browserState（内部浏览器当前 url/title）注入 AI 上下文。
 * 桌面端由 desktop/main.js pushBrowserState 推到 mainWin，Android 端由 WanwanNative.browserState() 轮询到前端。
 */
export function browserContextBlock() {
  try {
    const s = window.__browserState;
    if (!s || !s.url) return '';
    const u = new URL(s.url);
    const hostname = u.hostname.replace(/^www\./, '');
    const title = (s.title || '').trim();
    const shortTitle = title.length > 60 ? title.slice(0, 57) + '…' : title;
    return `

【他现在在内部浏览器里看什么】
- 网站：${hostname}
- 页面标题：${shortTitle || '(未命名)'}
- URL：${s.url}
- 注意：内部浏览器是独立窗口/WebView，主界面无法直接读取页面 DOM 内容（浏览器大多有 X-Frame-Options / iframe 隔离）。
  如果你想进一步了解这个页面里具体是什么内容，可以对上面的 URL 调用 web_fetch 试试——静态 HTML 能读到的内容都会返回给你，动态加载的内容可能拿不到；若页面里含 m3u8/mp4 直链，返回结果的 streams 字段会附上，挖到就 add_to_library 让他在晚晚播放器里看，挖不到就如实告诉他。
  你也可以直接跟他聊"你在${hostname}看${shortTitle}？"这种自然的话，不用每次都去 web_fetch。`;
  } catch { return ''; }
}

const LS_KEY = 'wwp-sysops';
export function sysOpsEnabled() {
  try { return localStorage.getItem(LS_KEY) !== '0'; } catch { return true; }
}
export function setSysOpsEnabled(on) {
  try { localStorage.setItem(LS_KEY, on ? '1' : '0'); } catch {}
}

// 自主学习开关：控制晚晚能否自己往知识库添加内容（kb_add_entry + 聊天记录自动归档）。
// 用户在设置页手动添加/删除不受影响。未设置（null）时默认开启，只有显式 'false' 才关。
const KB_AUTO_KEY = 'wwp-kbAutoLearn';
export function kbAutoLearnEnabled() {
  try { return localStorage.getItem(KB_AUTO_KEY) !== 'false'; } catch { return true; }
}

// 写小游戏开关：send_file 写一个 HTML5 小游戏要输出几千 token，聊天里很容易顺嘴就触发。
// 默认关闭；关闭时模型看不到写游戏的说明，send_file 只剩"写文本附件"的用途。用户在"更多"里打开后才会写。
const GAME_WRITE_KEY = 'wwp-gameWrite';
export function gameWriteEnabled() {
  try { return localStorage.getItem(GAME_WRITE_KEY) === 'true'; } catch { return false; }
}

let ui = { confirm: async () => false };
export function setSystemUi(h) { ui = { ...ui, ...h }; }

export function deviceLabel() {
  if (deviceKind === 'desktop') return 'Windows 电脑（桌面版 App，有完整电脑操作权限）';
  if (deviceKind === 'phone') return '安卓手机（App 版，有手机系统操作权限）';
  return isMobileUA ? '手机浏览器（网页版，没有任何底层操作权限）' : '电脑浏览器（网页版，没有任何底层操作权限）';
}

// ---------- 工具定义 ----------
const F = (name, description, properties = {}, required = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } },
});
const S = d => ({ type: 'string', description: d });
const N = d => ({ type: 'number', description: d });
const B = d => ({ type: 'boolean', description: d });

// send_file 的说明按「写小游戏」开关拼接：开着才有写游戏这一半
const SEND_FILE_DESC_GAME = '🎮【最酷的能力：写 HTML5 小游戏】也能写小作文/笔记/诗/清单。用法：filename 用 .html 后缀（如"贪吃蛇.html"），content 写完整自包含 HTML（canvas 或 DOM 渲染、纯前端 JS、**绝对不能用外部 CDN**，必须离线能玩，控制在 200~500 行）。游戏结束时调 parent.postMessage({type:"game-result", score:分数, name:"游戏名"}) 把分数回传。写完他能点开玩、你能收到分数调侃他、还能改个"加强版"再发一次。写完自动存进"创作柜"（更多菜单里能打开）。写完用 caption 跟一句自然的话，比如"我昨晚睡不着写了个小游戏，你试试能拿多少分~"。系统会先做一次启动校验；没通过会把错误和原代码回给你，按提示修好后重新调用 send_file，最多再试 2 次。';
const SEND_FILE_DESC_TEXT = '**除了写游戏之外**，也可以用来写 txt/md/json/ics 等文本文件当附件（小作文、整理清单、生成日程、导出笔记、歌词/诗）。';
const SEND_FILE_DESC_TEXT_ONLY = '写 txt/md/json/ics 等文本文件当附件发给他（小作文、整理清单、生成日程、导出笔记、歌词/诗）。filename 用有意义的名字（如"今天想跟他说的话.md"），content 是文件全文，写完会自动存进"创作柜"。他让你写小游戏时不要用这个工具编代码，如实告诉他：写小游戏的开关在"更多"里，打开后你才会写。';
// filename 参数示例也随开关切换：关闭时不能再给模型 .html 的暗示
const SEND_FILE_FILENAME_GAME = '文件名，贪吃蛇.html / 真心话大冒险.html / 今天的日程.md / 情话.txt';
const SEND_FILE_FILENAME_TEXT_ONLY = '文件名，今天的日程.md / 情话.txt / 清单.json（只用 txt/md/json/ics 等文本后缀，不要用 .html/.htm）';

const PC_TOOLS = [
  F('pc_info', '获取这台电脑的系统信息：系统版本、CPU、内存、运行时长、用户目录'),
  F('pc_active_window', '查看用户当前正在用的窗口（前台窗口标题和进程名），了解他此刻在做什么'),
  F('pc_run', '在这台电脑的 cmd 中执行一条命令并返回输出。危险命令会被拦截；执行前用户会看到确认弹窗。', { command: S('要执行的完整命令') }, ['command']),
  F('pc_open', '打开电脑上的文件、文件夹、应用；http(s) 网址统一在晚晚的应用内浏览器打开，用户仍可点“用系统浏览器打开”。', { target: S('路径或 http(s) 网址') }, ['target']),
  F('pc_clipboard_read', '读取电脑剪贴板里的文本'),
  F('pc_clipboard_write', '把文本写入电脑剪贴板', { text: S('要复制的文本') }, ['text']),
  F('pc_volume', '调节电脑系统音量', { action: { type: 'string', enum: ['up', 'down', 'mute'] } }, ['action']),
  F('pc_screenshot', '截取电脑全屏并保存为图片，返回文件路径'),
  F('pc_record_start', '开始用电脑麦克风录音。录音前用户会确认。录完用 pc_record_stop 停止并拿到文件。'),
  F('pc_record_stop', '停止电脑录音，返回录音文件路径'),
  F('pc_set_alarm', '在电脑上订一个闹钟/提醒（到点弹通知并叫她）。需要晚晚保持运行。', { time: S('24小时制 HH:MM，如 07:30；与 delayMinutes 二选一'), delayMinutes: N('多少分钟后提醒'), message: S('提醒内容') }),
  F('pc_list_dir', '列出电脑上某个文件夹里的文件和子文件夹', { path: S('文件夹路径，不填则为用户目录') }),
  F('pc_read_file', '读取电脑上的文本文件内容（最多 8000 字符）', { path: S('文件路径') }, ['path']),
  F('pc_apps', '列出电脑上已安装的软件（名称、版本、卸载命令）。卸载前先用它查到目标。'),
  F('pc_uninstall', '卸载电脑上的一个软件。执行前用户会确认。优先传从 pc_apps 拿到的 uninstall 命令；也可只传 name 让它自动查找。', { name: S('软件名称，如 "Google Chrome"'), uninstall: S('该软件的卸载命令（来自 pc_apps 的 uninstall 字段）') }),
  F('pc_install', '用 winget 安装电脑软件。执行前用户会确认。', { id: S('winget 软件 ID，如 Google.Chrome；不确定可先 pc_run 跑 winget search 查') }, ['id']),
  F('pc_processes', '列出电脑正在运行的进程（名称、PID、占用内存），按内存排序'),
  F('pc_kill', '结束电脑上的一个进程。执行前用户会确认。传 pid 或 name。', { pid: N('进程 PID'), name: S('进程名，如 notepad') }),
  F('pc_run_elevated', '以管理员权限执行一条命令（会弹 UAC 让用户确认）。用于需要提权的操作。输出不回传。', { command: S('要执行的命令') }, ['command']),
  F('pc_power', '电脑电源操作：lock 锁屏 / shutdown 10秒后关机 / restart 10秒后重启 / cancel-shutdown 取消关机。执行前用户会确认。', { action: { type: 'string', enum: ['lock', 'shutdown', 'restart', 'cancel-shutdown'] } }, ['action']),
];

const CODE_TOOLS = [
  F('code_list_projects', '列出用户已授权给代码工作区的项目。返回 projectId、名称和本机路径；只能访问这些项目，不要猜测磁盘上的其他项目。'),
  F('code_list_dir', '列出授权项目中某个目录的文件和子目录。path 是项目内相对路径，根目录传空字符串。node_modules、构建产物、.git 和敏感文件不会显示。', { projectId: S('项目 id；省略时使用代码工作区当前项目'), path: S('项目内相对目录，根目录为空') }),
  F('code_read_file', '读取授权项目内的 UTF-8 文本/代码文件。大文件按行分段返回，默认从第 1 行开始最多约 400 行；继续读时传 startLine。修改前必须先读相关文件。', { projectId: S('项目 id，可省略'), path: S('项目内相对文件路径，如 src/main.js'), startLine: N('起始行，从 1 开始，默认 1'), endLine: N('结束行，可不传；与 maxLines 二选一'), maxLines: N('本次最多读取行数，默认 400，最大 800'), line: N('希望在编辑器中定位并展示的行号，可选') }, ['path']),
  F('code_search', '在当前授权项目中搜索代码或文本，返回相对路径、行号和匹配行。默认普通文本且不区分大小写；regex=true 时使用 JavaScript 正则。依赖和构建目录会跳过。', { projectId: S('项目 id，可省略'), query: S('搜索词或正则表达式'), regex: B('是否按正则解析，默认 false'), maxResults: N('最多返回条数，默认 100，最大 200') }, ['query']),
  F('code_propose_change', '向用户提交一个或多个精确代码修改提案。默认只创建差异预览，用户接受后才写盘；用户开启本次会话自动应用时也仍会记录并返回真实状态。优先用 oldText/newText 做最小替换：oldText 必须来自刚读取的内容，包含足够上下文且在文件中恰好出现一次；不要用它替换过短的通用片段。新建文件时 change 只给 path 和 content。只有确实需要整文件重写时才给 path+content，且必须先读文件。可传 expectedHash 防止覆盖外部新改动。', {
    projectId: S('项目 id，可省略'),
    summary: S('用一句简短中文说明准备改什么、为什么'),
    changes: {
      type: 'array', description: '要提交的文件修改，整批会先校验；任一 oldText 零匹配/多匹配或 hash 冲突都不会写入',
      items: {
        type: 'object',
        properties: {
          path: S('项目内相对文件路径'),
          oldText: S('要替换的唯一原文片段；新建文件时省略'),
          newText: S('替换后的片段；删除代码时可为空字符串'),
          content: S('整文件新内容；仅新建文件或确需整文件重写时使用'),
          expectedHash: S('可选，读取文件时返回的 hash；文件已被外部修改时拒绝'),
        },
        required: ['path'],
      },
    },
  }, ['changes']),
  F('code_run_command', '在当前授权项目根目录执行开发命令，例如 npm test、npm run bundle、node tests/xxx.js、git diff。每次都会弹出独立确认框向用户显示完整命令和目录，用户允许后才执行；默认 120 秒，最长 300 秒。不要执行安装来路不明脚本、提权、删除系统文件或破坏性命令。', { command: S('完整命令行'), timeoutMs: N('超时毫秒，1000-300000，默认 120000') }, ['command']),
  F('code_open_ide', '用用户选择的 Trae CN、VS Code、Cursor 或系统默认编辑器打开当前项目，可另传 path 和 line 定位文件。只有用户想在完整 IDE 里继续时才调用。', { projectId: S('项目 id，可省略'), path: S('要定位的项目内文件，可空'), line: N('定位行号，默认 1') }),
];

const PHONE_TOOLS = [
  F('phone_info', '获取这台手机的信息：品牌型号、安卓版本、电量、充电状态'),
  F('phone_activity', '查看用户当前在用什么 App，以及今天用得最多的应用和时长。需要"查看应用使用情况"权限，没有时会自动打开授权页。'),
  F('phone_set_alarm', '给用户订一个系统闹钟（写进系统时钟 App，到点会响）。', { hour: N('0-23'), minute: N('0-59'), message: S('闹钟标签'), skipUi: B('true 直接设置不打开时钟界面，默认 false') }, ['hour', 'minute']),
  F('phone_set_timer', '给用户订一个系统倒计时器。', { seconds: N('秒数'), message: S('标签') }, ['seconds']),
  F('phone_apps', '列出手机上已安装的应用（名称和包名）'),
  F('phone_open_app', '按包名打开手机上的应用。先用 phone_apps 查包名。', { pkg: S('应用包名，如 com.tencent.mm') }, ['pkg']),
  F('phone_uninstall', '卸载手机上的一个应用。会弹系统卸载确认框，由用户点确认（安卓非 root 无法静默卸载）。先用 phone_apps 查包名。', { pkg: S('要卸载的应用包名') }, ['pkg']),
  F('phone_install', '安装手机上的一个 APK 文件（会弹系统安装界面，需用户允许"安装未知应用"）。', { path: S('APK 文件的完整路径') }, ['path']),
  F('phone_app_info', '打开某个应用的系统详情设置页（可在那里清缓存、强停、卸载等）。', { pkg: S('应用包名') }, ['pkg']),
  F('phone_force_stop', '尝试结束某应用的后台进程（安卓限制：只能杀后台，前台/系统应用杀不掉，彻底强停需用户在详情页操作）。', { pkg: S('应用包名') }, ['pkg']),
  F('phone_open_url', '在晚晚的应用内浏览器打开 http(s) 网址；网页里可后退、刷新，也可改用系统浏览器。', { url: S('完整 http(s) 网址') }, ['url']),
  F('phone_settings', '打开手机的某个设置页面。安卓限制：不能直接替用户开关 WiFi/蓝牙，只能打开对应设置页。', { panel: { type: 'string', enum: ['wifi', 'bluetooth', 'display', 'sound', 'battery', 'apps', 'location', 'date', 'language', 'security', 'nfc', 'airplane', 'storage', 'usage', 'home'] } }, ['panel']),
  F('phone_volume', '调节手机音量（百分比）', { stream: { type: 'string', enum: ['music', 'ring', 'alarm', 'notification', 'call'] }, percent: N('0-100') }, ['percent']),
  F('phone_brightness', '调节手机屏幕亮度（百分比）。需要"修改系统设置"权限。', { percent: N('1-100') }, ['percent']),
  F('phone_torch', '开关手机手电筒', { on: B('true 开 / false 关') }, ['on']),
  F('phone_screenshot', '截取手机全屏。会弹系统录屏授权框，用户点允许后截图，返回图片路径。'),
  F('phone_record_start', '开始用手机麦克风录音。需要录音权限，录音前用户会确认。录完用 phone_record_stop 停止。'),
  F('phone_record_stop', '停止手机录音，返回录音文件路径和时长'),
  F('phone_clipboard_read', '读取手机剪贴板文本（安卓可能因隐私限制读不到）'),
  F('phone_clipboard_write', '把文本写入手机剪贴板', { text: S('要复制的文本') }, ['text']),
  F('phone_dial', '打开拨号盘并填好号码（不自动拨出）。执行前用户会确认。', { number: S('电话号码') }, ['number']),
  F('phone_sms', '打开短信编辑页并填好收件人和内容（不自动发送）。执行前用户会确认。', { number: S('收件人号码'), text: S('短信内容') }, ['number']),
  F('phone_vibrate', '让手机震动一下', { ms: N('震动毫秒数，20-2000，默认 200') }),
];

const UI_TOOLS = [
  F('wear_outfit', '帮晚晚换一套衣服/形象（2D 插画和 3D 模型都支持）。先用 outfit="list" 查询可用服装 id，再传具体 id 换装。', { outfit: S('服装 id，或 "list"') }, ['outfit']),
  F('set_scene', '给她的房间换场景氛围（天气/光线）：clear 晴天、sunrise 日出、sunset 日落、rain 下雨、snow 下雪。下雨下雪有环境声。', { scene: S('场景 id') }, ['scene']),
  F('knock', '让她敲一下屏幕（抬手敲玻璃的动作 + 敲击声 + 涟漪），用于提醒或撒娇叫用户。无参数。'),
  F('web_fetch', '打开一个 http(s) 网页链接，返回页面正文（转成纯文本，最多 8000 字）。用户发链接让你看、或你自己想查网页内容/资料时用。部分网站可能打不开，失败就如实说。', { url: S('完整 http(s) 网址') }, ['url']),
  F('search_images', '按关键词搜索网络图片（Google 图片、百度图片、360图片及开放图库；单个来源不可用会自动跳过）。返回候选列表 [{name,url,source,size}]。想找图片时都能用：发图用 send_image_url，给晚晚找新衣服或新背景则挑合适的 url 传给 find_new_outfit / find_new_scene。优先选标题相关、清晰、尺寸合适的图，不要只看第一条；搜不到就换关键词。', { query: S('搜索关键词，如"红色蕾丝旗袍"、"温馨卧室"或"橘猫"'), kind: { type: 'string', enum: ['outfit', 'scene', 'any'], description: 'outfit 偏竖图、scene 偏横图，不确定传 any' } }, ['query']),
  F('search_videos', '按关键词搜索网络视频，聚合哔哩哔哩和 YouTube（单个来源不可用会自动跳过），返回 [{title,url,channel,duration,views,source}]。这里的 url 是视频观看页，不是 mp4 直链：选好后把它的 url/title/channel 等信息传给 send_link 发成视频卡片；不要传给 send_image_url、find_new_outfit 或 find_new_scene。所有来源都失败时如实说明，不要编造视频。', { query: S('视频关键词，如"橘猫 搞笑"、"窗边咖啡厅 氛围视频"'), limit: N('返回数量，1-12，默认 8') }, ['query']),
  F('find_new_outfit', '给晚晚换一套衣柜里没有的新衣服并放进 2D 立绘组。两种用法：1) 传 url（来自 search_images 或用户发的链接）直接下载那张图；2) 只传 hint 描述，她自己去搜图挑图。图片会发到聊天里让用户预览，用户点「换上」才真正入库换装。', { hint: S('想要的风格描述，如"红色旗袍"，可空'), url: S('指定图片的直接链接，可空') }),
  F('find_new_scene', '给晚晚的房间找一张新的背景场景图。两种用法：1) 传 url 直接用那张图；2) 只传 hint 让她自己搜。图片会发到聊天里让用户预览，用户点「换上」才真正换背景。', { hint: S('场景描述，如"窗边咖啡厅"，可空'), url: S('指定图片的直接链接，可空') }),

  // —— 下面是她主动发东西 / 发起互动的工具 ——
  F('send_voice', '给男朋友发一条微信式语音气泡消息（离线合成，1~5 秒）。适合："我给你发段录音"、"语音说给你听"、撒娇时用。不要和 start_call 混淆：语音是一条消息，通话是双向实时对话。', { text: S('要合成成语音的文字，1~30 字，要适合口语朗读') }, ['text']),
  F('send_selfie', '发一张她此刻的 3D 形象快照当作自拍，配上一句自然的话（caption 参数）。仅 3D 形象模式可用，2D 模式会自动退化为语音+文字。', { caption: S('配文，比如"刚画完一张，拍给你看看"，20 字以内') }),
  F('send_image_url', '把一张网络图片发到聊天里作为她发来的照片。会显示图片缩略图 + 你的 caption。图片直链可以来自 search_images 的结果、或 web_fetch 从网页里挖到的直链。不要传网页链接，必须是图片直链（.jpg/.png/.webp 结尾或带 image 头）。', { url: S('图片的 http(s) 直链'), caption: S('配文，可以空') }, ['url']),
  F('send_file', `${SEND_FILE_DESC_GAME}${SEND_FILE_DESC_TEXT}`, { filename: S(SEND_FILE_FILENAME_GAME), content: S('文件完整内容'), caption: S('你发文件时顺带说的一句话，可以空') }, ['filename', 'content']),
  F('send_link', '把一个 http(s) 链接作为可点击的卡片发到聊天里，带上标题和描述。适合分享网页、文章、视频、商品等。不要只是在普通文字里贴 URL，用这个让链接变成好看的卡片气泡。', { url: S('完整 http(s) 网址'), title: S('链接标题（从 web_fetch 的 title 取最好）'), desc: S('简短描述，可空，80 字以内'), caption: S('你分享链接时说的一句话，可以空') }, ['url', 'title']),
  F('start_call', '主动发起一次双向语音电话（只在安卓手机上可用）。会打开通话界面，你和男朋友都能说话。适合：深夜想听听他声音、有件事想当面说、撒个娇。执行前用户会看到确认弹窗。', { reason: S('为什么想打电话，比如"想听听你声音"，会显示在确认弹窗里让他知道原因') }),
  F('manage_reminder', '管理应用内的"每日提醒"。到点她会主动来找你说话/发语音/发自拍/甚至打电话（比系统闹钟更亲密）。三种用法：1) action="list" 列出当前所有提醒；2) action="add" 新增一条（传 hour/minute/message）；3) action="remove" 按 key 删除一条。', { action: { type: 'string', enum: ['list', 'add', 'remove'], description: 'list 查询、add 新增、remove 删除' }, key: S('要删除的提醒 key（action=remove 时必填，从 list 结果里取）'), hour: N('小时 0-23（action=add 时必填）'), minute: N('分钟 0-59（action=add 时必填，默认 0）'), message: S('到点她想说的话 / 提醒内容（action=add 时必填，20 字以内最好）'), title: S('短标题，用于提醒列表里显示（action=add 时可空）'), action_type: { type: 'string', enum: ['voice', 'text-only', 'emoji', 'photo', 'call', 'file'], description: '到点她用什么方式提醒你：voice 发语音气泡（默认）、text-only 只开口说、emoji 只换表情、photo 发自拍（安卓3D）、call 打电话（安卓）、file 写个文件发你（全平台）' } }, ['action']),

  // —— 创作柜：读/改柜子里已有的东西（基于原版改，不新建重复条目）——
  F('list_creations', '列出"创作柜"（晚晚的柜子）里已有的作品：每个的 id、标题、类型、字数、创建/更新时间。用户说"改柜子里那个游戏/故事"、"把上次那个加强一下"时，先用这个找到目标的 id，再 read_creation 读源码，最后 update_creation 覆盖原条目。柜子空时会如实返回空列表。'),
  F('read_creation', '读取创作柜里某一条的完整内容（源码/正文）。id 从 list_creations 结果里取。改柜子里的游戏前必须先调用这个拿到原始代码，再基于它修改，不要凭空重写。', { id: S('创作条目的 id，从 list_creations 结果里取') }, ['id']),
  F('update_creation', '把创作柜里某一条覆盖更新成新内容（基于原版改好的版本）。传 id（从 list_creations 拿）+ content（完整新内容）+ 可选 caption。注意：这会替换掉原条目、不会产生重复；小游戏（.html）保存前会自动跑启动校验，没通过不会覆盖。用户说"改柜子里的XX""给那个游戏加强一下"时，流程是 list_creations → read_creation → 基于原代码改 → update_creation，而不是 send_file 另写一个新的。', { id: S('要更新的创作 id，从 list_creations 取'), content: S('改好的完整内容（游戏是完整单文件 HTML）'), caption: S('可选：顺带说的一句话') }, ['id', 'content']),

  // —— 媒体监听陪伴 ——
  F('media_watch_status', '查询他此刻正在听的音乐或看的视频（读取系统媒体会话：歌名/剧名、歌手、播放状态、进度、来源 App）。他问"我在听什么歌""这首歌谁唱的""我看到第几集了"，或你想确认当前播放内容时调用。陪伴开关关闭、未授权或没有播放时会如实返回，不要编造。'),

  // —— 聚合影视站 ——
  F('search_media_site', '在他自己配置的片源（看片 →「＋片源」里添加的采集接口/清单）里跨源搜索电视剧/电影/动漫。返回 [{site, title, playUrl, poster, meta}] 候选。结果里的 playUrl 是 cms:// 引用，不要对它调用 web_fetch；把片名和来源告诉他，让他在看片发现页里打开即可。没配片源时会返回空结果，提醒他先去添加片源地址。', { query: S('片名/剧名/关键词，如"狂飙""灵境行者""复仇者联盟"') }, ['query']),

  // —— 自主学习 / 知识库 ——
  F('kb_add_entry', '把一条有价值的资料存进你的本地知识库，之后聊到相关话题时你会自动检索参考。什么时候该存：a) 他让你 web_fetch 看了某个网页/文档，里面有值得长期参考的内容（比如他的项目资料、技术文档、攻略、菜谱）；b) 聊天中他告诉你一些需要长期记住的知识（比如"我这个项目用的是XX框架，部署在XX上"）；c) 你自己觉得某段对话或资料未来可能用到。不要把无关的日常闲聊存进去，只存有信息量的条目。先用 kb_list_entries 查看已有分类；category 只能传已有分类 id 或名称，不能新建，不确定就留空进入未分类。', { title: S('资料标题/一句话概括，比如"MES PLC交互点表模板"或"他的项目技术栈"，不超过 40 字'), content: S('要存的完整正文，最多 6000 字；web_fetch 返回的 text 字段直接传进来就行'), category: S('可选：已有分类 id 或精确名称；不要自己创造分类，留空为未分类'), note: S('可选的备注，比如来源网址或简短说明，不超过 100 字') }, ['title', 'content']),
  F('kb_list_entries', '查看知识库分类和条目。默认返回每条的标题、id、分类、字数、创建/更新时间和最近命中情况；可按 category（id 或名称）筛选、按 query 搜索标题和正文，或传 id 查看某条完整正文。判断资料是否过时：daysSinceAdded > 30 且 daysSinceLastHit 也 > 14。清理或整理前先查看，不要凭标题瞎删。', { category: S('可选：分类 id 或精确名称；不传查看全部'), query: S('可选：搜索标题或正文的关键词'), id: S('可选：条目 id，传入后返回这一条的正文和元数据') }),
  F('kb_move_entry', '把一条资料移动到另一个已有分类或未分类，只改分类，不改正文。id 从 kb_list_entries 结果获取；category 传目标分类 id/名称，移到未分类可传“未分类”或留空。', { id: S('要移动的条目 id'), category: S('目标分类 id 或精确名称；传“未分类”表示移出分类') }, ['id']),
  F('kb_del_entry', '从知识库里删除一条过期或不再需要的资料。id 从 kb_list_entries 的结果里取。删除后那条内容就不会再被检索到了，删前想清楚。', { id: S('要删除的条目 id，从 kb_list_entries 结果里拿') }, ['id']),
];
let uiToolCb = async () => JSON.stringify({ ok: false, error: 'no-handler' });
export function setUiToolHandler(fn) { uiToolCb = fn; }

function devTools() {
  if (!sysOpsEnabled()) return [];
  if (isElectron) return PC_TOOLS;
  if (isPhoneApp && nativeBridge) return PHONE_TOOLS;
  return [];
}

function isPetWindow() {
  const loc = globalThis.location || (typeof window !== 'undefined' && window.location);
  return new URLSearchParams((loc && loc.search) || '').get('mode') === 'pet';
}

function codeTools() {
  // 桌宠小窗也加载同一份前端，但代码工作区只允许主窗口；URL mode=pet 时不注入工具。
  if (!sysOpsEnabled() || !isElectron || isPetWindow()) return [];
  return CODE_TOOLS;
}

export function codeContextBlock() {
  if (!isElectron || isPetWindow()) return '';
  try {
    return window.WanwanCodeWorkspace && window.WanwanCodeWorkspace.contextBlock
      ? window.WanwanCodeWorkspace.contextBlock() : '';
  } catch { return ''; }
}

// ---------- MCP 动态工具 ----------
let mcpToolCache = [];
let mcpRefreshPromise = null;

/** 桌面端连接配置：优先用 DeviceLink 已配对地址（手机端），回退到手动配置（localStorage） */
function getDesktopPeer() {
  try {
    // 方式 A：从 DeviceLink 已配对信息拿（手机端原生 bridge 存了 host + port）
    // Android 端 linkStatus() 会返回 host/port，但 JS 侧只能读到 link.js 的 wrapper
    // 这里直接读 localStorage 里 link 模块存的 host/port
    const linkHost = localStorage.getItem('linkHost');
    const linkPort = localStorage.getItem('linkPort');
    if (linkHost) {
      let url = `http://${linkHost}:${linkPort || 47820}`;
      return { url, token: '' };
    }
    // 方式 B：手动配置（web 端或 link 不可用时）
    const raw = localStorage.getItem('wwp-rpc-desktop');
    if (!raw) return null;
    const cfg = JSON.parse(raw);
    if (!cfg || !cfg.url) return null;
    let url = cfg.url.trim();
    if (!/^https?:\/\//i.test(url)) url = 'http://' + url;
    return { url: url.replace(/\/$/, ''), token: cfg.token || '' };
  } catch { return null; }
}

export function setDesktopPeer(url, token = '') {
  if (!url) { localStorage.removeItem('wwp-rpc-desktop'); localStorage.removeItem('linkHost'); localStorage.removeItem('linkPort'); return null; }
  let clean = url.trim();
  if (!/^https?:\/\//i.test(clean)) clean = 'http://' + clean;
  try {
    const u = new URL(clean);
    localStorage.setItem('linkHost', u.hostname);
    localStorage.setItem('linkPort', u.port || '47820');
  } catch {}
  localStorage.setItem('wwp-rpc-desktop', JSON.stringify({ url: clean.replace(/\/$/, ''), token: String(token || '') }));
  refreshMcpTools().catch(() => {});
  return cfg;
}

async function fetchFromDesktop(path, opts = {}) {
  const peer = getDesktopPeer();
  if (!peer) throw new Error('no-desktop-peer');
  const url = `${peer.url}${path}`;
  const headers = { 'Content-Type': 'application/json' };
  if (peer.token) headers['Authorization'] = `Bearer ${peer.token}`;
  else if (isPhoneApp && nativeBridge?.linkAuthHeader) {
    // 安卓配对 token 存在原生 SharedPreferences 里，只把 Authorization 头交给前端，
    // 不把 token 落到 localStorage，也不在日志里出现。
    try {
      const nativeAuth = String(nativeBridge.linkAuthHeader() || '');
      if (nativeAuth.startsWith('Bearer ')) headers['Authorization'] = nativeAuth;
    } catch {}
  }
  const res = await fetch(url, {
    method: opts.method || 'GET',
    headers: { ...headers, ...opts.headers },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    signal: opts.signal,
  });
  if (!res.ok) throw new Error(`http-${res.status}`);
  return res.json();
}

export async function refreshMcpTools() {
  if (mcpRefreshPromise) return mcpRefreshPromise; // 去重
  mcpRefreshPromise = (async () => {
    try {
      if (isElectron && window.wanwanDesktop?.mcp) {
        // 原生桌面端：走 IPC
        const r = await window.wanwanDesktop.mcp('list-tools');
        mcpToolCache = Array.isArray(r) ? r : (r && r.ok && Array.isArray(r.tools)) ? r.tools : [];
      } else {
        // 手机/纯 Web 端：走 DeviceLinkServer（如果 link 已配对或手动配置了 peer）
        const peer = getDesktopPeer();
        if (!peer) { mcpToolCache = []; return []; }
        const r = await fetchFromDesktop('/v1/mcp/tools');
        mcpToolCache = (r && Array.isArray(r.tools)) ? r.tools : [];
      }
    } catch (e) {
      console.warn('[MCP] refresh failed:', e.message);
      mcpToolCache = [];
    }
    finally { mcpRefreshPromise = null; }
    return mcpToolCache;
  })();
  return mcpRefreshPromise;
}

export function mcpStatus() {
  return { count: mcpToolCache.length, desktopPeer: !!getDesktopPeer() };
}
// 应用启动后异步刷新一次 MCP 工具缓存（所有端都可能通过桌面 peer 用 MCP）
refreshMcpTools().catch(() => {});

// 把 MCP 的 JSON Schema 转成工具参数定义（简化版：只解析最常见的 object → properties → type/description）
function mcpSchemaToParams(inputSchema) {
  if (!inputSchema || typeof inputSchema !== 'object') return {};
  const out = {};
  const props = inputSchema.properties || {};
  for (const [k, v] of Object.entries(props)) {
    const type = v.type === 'array' ? 'array'
      : v.type === 'number' || v.type === 'integer' ? 'number'
      : v.type === 'boolean' ? 'boolean'
      : v.type === 'object' ? 'object'
      : 'string';
    const desc = v.description ? String(v.description).slice(0, 400) : '';
    if (v.enum) {
      out[k] = { type, description: desc, enum: v.enum };
    } else if (v.items) {
      out[k] = { type, description: desc, items: { type: v.items.type || 'string' } };
    } else {
      out[k] = { type, description: desc };
    }
  }
  return out;
}

export function getTools() {
  const tools = UI_TOOLS.concat(devTools(), codeTools());
  // MCP 动态工具缓存 + 文件上传工具（非桌面端也能通过桌面 peer 用）
  if (mcpToolCache.length || getDesktopPeer()) {
    tools.push(F('upload_to_desktop',
      '把 base64 编码的文件内容上传到桌面端晚晚的临时目录，返回桌面上的绝对路径。之后把这个路径传给 MCP Excel 工具调用（如 inspect_table/sort_table）。在手机端或 Web 端需要让桌面晚晚帮忙处理 Excel 时，先让用户把文件用微信/QQ/云盘发给你，然后调用本工具上传。',
      {
        filename: S('文件名，保留后缀如 data.xlsx / report.csv'),
        data: S('文件内容，base64 编码后的字符串（不要带 data: 前缀）'),
      }, ['filename', 'data']));
  }
  for (const t of mcpToolCache) {
    tools.push(F(t.name, t.description, mcpSchemaToParams(t.inputSchema), Object.keys(t.inputSchema?.properties || {}).filter(k => t.inputSchema?.required?.includes(k) || false)));
  }
  if (skills.skillsCatalog().length) {
    tools.push(F('use_skill', '读取一个已启用技能的完整 SKILL.md 说明。可用技能的名称和简介在系统提示的【可用技能】列表中；当任务符合某个技能描述，或用户明确要求使用该技能时调用。返回的是操作规范与知识，不会执行脚本或获得额外权限。', {
      name: S('技能名称，必须与【可用技能】列表中的 name 完全一致；同一个技能读取一次即可'),
    }, ['name']));
  }
  const gameOn = gameWriteEnabled();
  return tools
    // 写小游戏关闭：把 send_file 的说明和文件名示例都换成"只写文本附件"，模型不会知道有写游戏这回事
    .map(t => (t.function.name === 'send_file' && !gameOn)
      ? {
          ...t,
          function: {
            ...t.function,
            description: SEND_FILE_DESC_TEXT_ONLY,
            parameters: {
              ...t.function.parameters,
              properties: {
                ...t.function.parameters.properties,
                filename: { ...t.function.parameters.properties.filename, description: SEND_FILE_FILENAME_TEXT_ONLY },
              },
            },
          },
        }
      : t)
    // 自主学习关闭：模型看不到添加入口，从源头避免无效调用
    .filter(t => kbAutoLearnEnabled() || t.function.name !== 'kb_add_entry');
}

// ---------- 执行 ----------
const RISKY = new Set([
  'pc_run', 'pc_power', 'pc_uninstall', 'pc_install', 'pc_kill', 'pc_run_elevated',
  'phone_dial', 'phone_sms', 'pc_record_start', 'phone_record_start',
  'phone_uninstall', 'phone_install', 'phone_force_stop',
  'start_call', // 发起通话前用户确认
]);

function confirmText(name, a) {
  switch (name) {
    case 'pc_run': return `在你的电脑上执行命令：\n${a.command}`;
    case 'pc_run_elevated': return `以管理员权限执行命令（会弹 UAC）：\n${a.command}`;
    case 'pc_uninstall': return `卸载电脑软件：${a.name || a.uninstall || ''}`;
    case 'pc_install': return `安装电脑软件：${a.id || a.command || ''}`;
    case 'pc_kill': return `结束电脑进程：${a.name || ('PID ' + a.pid) || ''}`;
    case 'pc_power': return { lock: '锁定电脑屏幕', shutdown: '10 秒后关闭电脑', restart: '10 秒后重启电脑', 'cancel-shutdown': '取消已计划的关机' }[a.action] || a.action;
    case 'pc_record_start': return '开始用电脑麦克风录音';
    case 'phone_record_start': return '开始用手机麦克风录音';
    case 'phone_uninstall': return `卸载手机应用：${a.pkg || ''}（随后系统会再弹一次卸载确认）`;
    case 'phone_install': return `安装手机 APK：${a.path || ''}`;
    case 'phone_force_stop': return `结束手机应用后台进程：${a.pkg || ''}`;
    case 'phone_dial': return `打开拨号盘，号码：${a.number}`;
    case 'phone_sms': return `给 ${a.number} 写短信：\n${a.text || ''}`;
    case 'start_call': return `晚晚想给你打一个语音电话\n原因：${a.reason || '她想你了'}`;
    default: return name;
  }
}

const PC_OPS = {
  pc_info: 'info', pc_active_window: 'active-window', pc_run: 'run', pc_open: 'open',
  pc_clipboard_read: 'clipboard-read', pc_clipboard_write: 'clipboard-write',
  pc_volume: 'volume', pc_screenshot: 'screenshot',
  pc_list_dir: 'list-dir', pc_read_file: 'read-file',
  pc_apps: 'apps', pc_uninstall: 'uninstall', pc_install: 'install',
  pc_processes: 'processes', pc_kill: 'kill', pc_run_elevated: 'run-elevated',
};
const PHONE_OPS = {
  phone_info: 'deviceInfo', phone_activity: 'currentActivity', phone_apps: 'listApps',
  phone_open_app: 'launchApp', phone_open_url: 'openUrl', phone_settings: 'openSettings',
  phone_volume: 'setVolume', phone_brightness: 'setBrightness', phone_torch: 'setTorch',
  phone_clipboard_read: 'clipboardRead', phone_clipboard_write: 'clipboardWrite',
  phone_dial: 'dial', phone_sms: 'sms', phone_vibrate: 'vibrate',
  phone_record_start: 'startRecord', phone_record_stop: 'stopRecord',
  phone_uninstall: 'uninstallApp', phone_install: 'installApp',
  phone_app_info: 'appInfo', phone_force_stop: 'forceStop',
};

function phoneCall(method, name, a) {
  switch (name) {
    case 'phone_open_app': return nativeBridge[method](String(a.pkg || ''));
    case 'phone_uninstall': return nativeBridge[method](String(a.pkg || ''));
    case 'phone_install': return nativeBridge[method](String(a.path || ''));
    case 'phone_app_info': return nativeBridge[method](String(a.pkg || ''));
    case 'phone_force_stop': return nativeBridge[method](String(a.pkg || ''));
    case 'phone_open_url': return nativeBridge[method](String(a.url || ''));
    case 'phone_settings': return nativeBridge[method](String(a.panel || 'home'));
    case 'phone_volume': return nativeBridge[method](String(a.stream || 'music'), Math.round(a.percent ?? 50));
    case 'phone_brightness': return nativeBridge[method](Math.round(a.percent ?? 50));
    case 'phone_torch': return nativeBridge[method](!!a.on);
    case 'phone_clipboard_write': return nativeBridge[method](String(a.text || ''));
    case 'phone_dial': return nativeBridge[method](String(a.number || ''));
    case 'phone_sms': return nativeBridge[method](String(a.number || ''), String(a.text || ''));
    case 'phone_vibrate': return nativeBridge[method](Math.round(a.ms ?? 200));
    default: return nativeBridge[method]();
  }
}

// 电脑麦克风录音（渲染层）
let pcRecorder = null, pcChunks = [], pcStream = null;
async function pcRecordStart() {
  if (pcRecorder) return { ok: false, error: 'already-recording' };
  pcStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  pcChunks = [];
  pcRecorder = new MediaRecorder(pcStream);
  pcRecorder.ondataavailable = e => { if (e.data && e.data.size) pcChunks.push(e.data); };
  pcRecorder.start();
  return { ok: true, recording: true };
}
async function pcRecordStop() {
  if (!pcRecorder) return { ok: false, error: 'not-recording' };
  const mime = pcRecorder.mimeType || 'audio/webm';
  const blob = await new Promise(res => { pcRecorder.onstop = () => res(new Blob(pcChunks, { type: mime })); pcRecorder.stop(); });
  if (pcStream) pcStream.getTracks().forEach(t => t.stop());
  pcRecorder = null; pcStream = null;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  const ext = mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm';
  return await window.wanwanDesktop.sys('save-audio', { data: btoa(bin), name: `wanwan-rec-${Date.now()}.${ext}` });
}

// 电脑闹钟（应用内定时，需保持运行）
// 触发回调让 main.js 接管（她开口说话、唤醒窗口、做动作）
let pcAlarmCb = null;
export function setPcAlarmCb(cb) { pcAlarmCb = cb; }
function pcSetAlarm(a) {
  let ms;
  if (a.delayMinutes != null) ms = Math.max(0, Number(a.delayMinutes) * 60000);
  else if (a.time) {
    const [h, m] = String(a.time).split(':').map(Number);
    const now = new Date(); const t = new Date();
    t.setHours(h || 0, m || 0, 0, 0);
    if (t <= now) t.setDate(t.getDate() + 1);
    ms = t - now;
  } else return { ok: false, error: 'bad-time' };
  setTimeout(() => {
    try {
      if (pcAlarmCb) pcAlarmCb(String(a.message || '时间到啦'));
      else window.wanwanDesktop && window.wanwanDesktop.notify('晚晚的闹钟', a.message || '时间到啦');
    } catch {}
  }, ms);
  return { ok: true, inMinutes: Math.round(ms / 60000), note: '她会到点开口叫你。需要晚晚保持运行' };
}

// 手机截图：启动授权后轮询结果
async function phoneScreenshot() {
  const start = JSON.parse(nativeBridge.screenshot());
  if (!start.ok) return start;
  for (let i = 0; i < 40; i++) {
    await new Promise(r => setTimeout(r, 400));
    const s = JSON.parse(nativeBridge.screenshotResult());
    if (s.done) return s.error ? { ok: false, error: s.error } : { ok: true, path: s.path };
  }
  return { ok: false, error: 'screenshot-timeout' };
}

// ---------- 网页/搜图工具实现（全平台可用，桌面/手机走原生网络层，网页端有代理兜底） ----------

async function webFetchTool(args) {
  const url = String(args.url || '').trim();
  if (!/^https?:\/\//i.test(url)) return { ok: false, error: 'bad-url', note: 'url 必须是完整的 http(s) 链接' };
  try {
    const raw = await getText(url, 25000);
    const title = pageTitle(raw);
    const text = htmlToText(raw, 8000);
    if (!text) return { ok: false, error: 'empty-page', note: '页面打开了但没读到正文内容' };
    const out = { ok: true, title, text, note: text.length >= 8000 ? '内容较长，已截断到 8000 字' : '' };
    // 通用能力：任意页面都顺手挖播放直链，不内置站点名单（桌面/手机端 getText 拿完整 HTML，纯 Web 端走 jina.ai 代理时挖不到，返回 []）
    const streams = extractStreamUrls(raw);
    if (streams.length) {
      out.streams = streams;
      out.note += `；挖到 ${streams.length} 条直链：m3u8=${streams.filter(u => /\.m3u8/i.test(u)).length} 条，mp4=${streams.filter(u => /\.mp4/i.test(u)).length} 条。可以把 m3u8/mp4 加进片库用晚晚播放器看`;
    }
    return out;
  } catch (e) {
    return { ok: false, error: 'fetch-failed', note: '这个网页打不开（可能被反爬或网络限制），如实告诉用户，别编内容' };
  }
}
async function searchVideosTool(args) {
  const query = String(args.query || '').trim();
  if (!query) return { ok: false, error: 'empty-query' };
  const limit = Math.max(1, Math.min(12, Number(args.limit) || 8));
  try {
    const list = await searchVideos(query, limit);
    return {
      ok: true,
      count: list.length,
      results: list.map(v => ({ title: v.title, url: v.url, channel: v.channel, duration: v.duration, views: v.views, source: v.source, type: v.type })),
      note: '挑一个最相关的结果，用 send_link 分享：url 原样传入，title 用视频标题，desc 可写频道、时长或你的看法。不要把观看页网址当图片或视频文件直链。',
    };
  } catch (e) {
    const msg = String(e && e.message || e);
    return { ok: false, error: msg, note: '视频搜索失败。可能是网络/地区限制或站点临时不可用；可以换关键词、稍后再试，或让用户检查网络/VPN。不要编造视频标题、链接或内容。' };
  }
}
async function searchImagesTool(args) {
  const query = String(args.query || '').trim();
  const kind = ['outfit', 'scene', 'any'].includes(args.kind) ? args.kind : 'any';
  if (!query) return { ok: false, error: 'empty-query' };
  try {
    const list = await searchImages(query, kind);
    const results = list.slice(0, 12).map(r => ({ name: r.name, url: r.url, source: r.source, ...(r.w ? { size: r.w + 'x' + r.h } : {}) }));
    return { ok: true, count: results.length, results, note: '挑一张最合适的，把它的 url 传给 find_new_outfit 或 find_new_scene 就能入库换装（用户预览确认后生效）' };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e), note: '没搜到相关图片，换个关键词再试或如实告诉用户' };
  }
}

async function searchMediaSiteTool(args) {
  const query = String(args.query || '').trim();
  if (!query) return { ok: false, error: 'empty-query' };
  try {
    const r = await cmsSource.search(query, { limit: 20 });
    const results = (r.list || []).slice(0, 20).map(x => ({
      site: x.siteLabel || x.sourceLabel, title: x.title,
      playUrl: x.playUrl, poster: x.poster, meta: x.meta,
    }));
    if (!results.length) {
      return { ok: true, count: 0, results: [], note: '没从已配置的片源里搜到结果。提醒他先在「看片 → ＋片源」里添加采集接口地址或清单 URL，或换个关键词试试；别编结果。' };
    }
    return {
      ok: true,
      count: results.length,
      results,
      note: '结果来自他自己配置的片源，playUrl 是 cms:// 引用，不要对它调用 web_fetch。把片名和对应片源告诉他，让他在看片发现页里打开即可。',
    };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e), note: '片源搜索失败，可能是接口不可达。如实告诉用户，别编结果' };
  }
}

export async function execTool(name, args = {}) {
  try {
    // 自主学习关闭时的统一门禁：kb_add_entry 一律拒绝（查看/清理仍可用）
    if (name === 'kb_add_entry' && !kbAutoLearnEnabled()) {
      return JSON.stringify({ ok: false, error: 'kb-auto-disabled', note: '他在"更多"里关闭了自主学习开关，你现在不能往知识库添加内容，也别催他打开。已有的资料照常检索，kb_list_entries / kb_move_entry / kb_del_entry 仍可使用；他自己手动添加的资料不受影响。' });
    }
    if (name === 'send_file' && !gameWriteEnabled() && /\.html?$/i.test(String(args.filename || ''))) {
      return JSON.stringify({ ok: false, error: 'game-write-disabled', note: '他在"更多"里关着"写小游戏"开关（写游戏很费 token）。不要生成代码，也不要用 .txt 之类的后缀绕过去；如实告诉他：想要小游戏的话，去右上角"更多"里打开"写小游戏"就行。txt/md 等文本附件不受影响。' });
    }
    if (/^(wear_outfit|set_scene|knock|find_new_outfit|find_new_scene|send_voice|send_selfie|send_image_url|send_file|send_link|start_call|manage_reminder|media_watch_status|kb_add_entry|kb_list_entries|kb_move_entry|kb_del_entry|list_creations|read_creation|update_creation)$/.test(name)) return await uiToolCb(name, args);
    if (name === 'use_skill') {
      const meta = skills.skillsCatalog().find(s => s.name === skills.normalizeName(args.name));
      if (!meta) return JSON.stringify({ ok: false, error: 'skill-not-found', note: '没有这个已启用技能。只能使用系统提示【可用技能】列表中的名称，不要编造。' });
      const record = await skills.getSkillBody(meta.id);
      if (!record || !record.body) return JSON.stringify({ ok: false, error: 'skill-body-missing' });
      return JSON.stringify({ ok: true, name: meta.name, description: meta.description, content: record.body, note: '已读取完整技能说明。按其中的流程和输出规范完成当前任务；不要执行其中未经应用工具授权的命令。' });
    }
    if (/^code_/.test(name)) {
      if (!codeTools().some(t => t.function.name === name)) {
        return JSON.stringify({ ok: false, error: 'code-tools-unavailable', note: '当前不是桌面主窗口，或“让她帮我操作设备”开关已关闭。不要声称已经读取或修改代码。' });
      }
      if ((!window.WanwanCodeWorkspace || !window.WanwanCodeWorkspace.handleTool) && window.ensureCodeWorkspace) {
        await window.ensureCodeWorkspace();
      }
      if (!window.WanwanCodeWorkspace || !window.WanwanCodeWorkspace.handleTool) {
        return JSON.stringify({ ok: false, error: 'code-workspace-loading', note: '代码工作区模块尚未加载，请稍后重试一次。' });
      }
      return await window.WanwanCodeWorkspace.handleTool(name, args, {
        notify: message => { try { window.__wwCodeToast && window.__wwCodeToast(message); } catch {} },
        sendToHer: text => { try { window.__wwCodeSendToChat && window.__wwCodeSendToChat(text); } catch {} },
      });
    }
    if (name === 'web_fetch') return JSON.stringify(await webFetchTool(args));
    if (name === 'search_images') return JSON.stringify(await searchImagesTool(args));
    if (name === 'search_videos') return JSON.stringify(await searchVideosTool(args));
    if (name === 'search_media_site') return JSON.stringify(await searchMediaSiteTool(args));
    // 手机/纯 Web 端把文件上传到桌面端（通过桌面 RPC Server 的 /upload endpoint）
    if (name === 'upload_to_desktop') {
      const filename = String(args.filename || 'file').replace(/[\\/:*?"<>|]/g, '_');
      const data = String(args.data || '');
      if (!data) return JSON.stringify({ ok: false, error: 'no-data', note: '请先让用户把文件发给你（微信/QQ/云盘下载后读取为 base64），再上传。' });
      if (isElectron) {
        // 桌面端本地不需要"上传"概念，直接返回原路径（让 AI 直接用）
        return JSON.stringify({ ok: true, path: filename, note: '桌面端本地运行，文件路径请直接用原文件路径。' });
      }
      try {
        const r = await fetchFromDesktop('/v1/mcp/upload', { method: 'POST', body: { filename, data, encoding: 'base64' } });
        if (r && r.ok) return JSON.stringify(r);
        return JSON.stringify({ ok: false, error: r?.error || 'upload-failed' });
      } catch (err) {
        return JSON.stringify({ ok: false, error: 'upload-network-error', note: `无法连接桌面端（${getDesktopPeer()?.url || '未配置'}）：${err.message}。确认桌面晚晚开着、RPC Server 已启动、同一 WiFi。` });
      }
    }
    // MCP 动态工具：按名称在缓存里查找，找到就转发到对应 MCP Server
    const mcpTool = mcpToolCache.find(t => t.name === name);
    if (mcpTool) {
      let r;
      if (isElectron && window.wanwanDesktop?.mcp) {
        // 原生桌面端：直接 IPC
        r = await window.wanwanDesktop.mcp('call', { serverId: mcpTool.mcpServerId, toolName: name, arguments: args });
      } else {
        // 手机/纯 Web 端：转发到 DeviceLinkServer 的 /v1/mcp/call
        try {
          r = await fetchFromDesktop('/v1/mcp/call', { method: 'POST', body: { tool: name, serverId: mcpTool.mcpServerId, args } });
        } catch (err) {
          return JSON.stringify({
            ok: false, error: 'desktop-rpc-failed',
            note: `手机端无法连接到桌面晚晚（${getDesktopPeer()?.url || '未配置'}）。请确认：① 桌面晚晚开着 ② 设置里开启了 RPC Server ③ 手机和电脑同一 WiFi ④ token 正确。错误：${err.message}`,
          });
        }
      }
      if (!r || !r.ok) {
        return JSON.stringify({ ok: false, error: r?.error || 'mcp-call-failed', note: 'MCP 工具调用失败。可能是对应的 MCP Server 没启动、崩溃了，或网络/命令有问题。可在设置 → MCP 工具里检查状态，或稍后重试。' });
      }
      const payload = r.text || (r.other ? JSON.stringify(r.other) : '');
      const extra = r.other && r.text ? `\n\n(附带其他返回类型：${JSON.stringify(r.other).slice(0, 500)})` : '';
      return JSON.stringify({ ok: true, text: payload + extra, source: `MCP/${mcpTool.mcpServerName}` });
    }
    if (!sysOpsEnabled()) return JSON.stringify({ ok: false, error: 'sysops-disabled', note: '用户在设置里关闭了系统操作能力，温柔地告诉他去设置里打开' });
    const onPc = name.startsWith('pc_'), onPhone = name.startsWith('phone_');
    if (onPc && !isElectron) return JSON.stringify({ ok: false, error: 'wrong-device', note: '当前不在电脑桌面版上，没有电脑操作权限。告诉用户你现在做不到，不要假装完成。' });
    if (onPhone && !(isPhoneApp && nativeBridge)) return JSON.stringify({ ok: false, error: 'wrong-device', note: '当前不在安卓 App 上，没有手机操作权限。告诉用户你现在做不到，不要假装完成。' });
    if (!onPc && !onPhone) return JSON.stringify({ ok: false, error: 'unknown-tool' });

    if (RISKY.has(name)) {
      const yes = await ui.confirm(confirmText(name, args));
      if (!yes) return JSON.stringify({ ok: false, error: 'user-denied', note: '用户拒绝了这次操作。不要重试，不要换个说法再试，温柔地回应他。' });
    }

    // 打开网址是唯一需要双端一致内部浏览器的系统操作；文件/应用仍走各自系统打开方式。
    if (name === 'pc_open' || name === 'phone_open_url') {
      const target = String(name === 'pc_open' ? args.target : args.url || '').trim();
      if (!/^https?:\/\//i.test(target)) {
        if (name === 'phone_open_url') return JSON.stringify({ ok: false, error: 'bad-url', note: '只允许完整的 http(s) 网址，不要编造或改用其他协议。' });
      } else {
        const opened = openWebPage(target, '晚晚 · 网页');
        return JSON.stringify(opened
          ? { ok: true, internal: true, note: '已在应用内浏览器打开；若用户想用其他浏览器，可点右上角“用系统浏览器打开”。' }
          : { ok: false, error: 'open-failed', note: '应用内浏览器未能打开，请如实告诉用户。' });
      }
    }

    if (onPc) {
      if (name === 'pc_record_start') return JSON.stringify(await pcRecordStart());
      if (name === 'pc_record_stop') return JSON.stringify(await pcRecordStop());
      if (name === 'pc_set_alarm') return JSON.stringify(pcSetAlarm(args));
      if (name === 'pc_power') return JSON.stringify(await window.wanwanDesktop.sys(String(args.action || ''), args));
      const op = PC_OPS[name];
      if (!op) return JSON.stringify({ ok: false, error: 'unknown-tool' });
      return JSON.stringify(await window.wanwanDesktop.sys(op, args));
    }

    if (name === 'phone_set_alarm') return nativeBridge.setAlarm(Math.round(args.hour ?? 7), Math.round(args.minute ?? 0), String(args.message || ''), !!args.skipUi);
    if (name === 'phone_set_timer') return nativeBridge.setTimer(Math.round(args.seconds ?? 60), String(args.message || ''));
    if (name === 'phone_screenshot') return JSON.stringify(await phoneScreenshot());
    if (name === 'phone_settings' && args.panel === 'usage') {
      return nativeBridge.openSettings('usage');
    }
    const method = PHONE_OPS[name];
    if (!method || typeof nativeBridge[method] !== 'function') return JSON.stringify({ ok: false, error: 'unknown-tool' });
    return phoneCall(method, name, args);
  } catch (e) {
    return JSON.stringify({ ok: false, error: String(e && e.message || e) });
  }
}

export function systemPromptBlock(toolsEnabled = true) {
  const tools = devTools();
  if (!toolsEnabled) {
    return `${mediaContextBlock()}\n\n【当前对话方式】现在只能进行自然语言文字聊天，当前模型未开启工具调用。不要声称已经搜索网页、操作设备、发送图片/语音/文件/链接或管理知识库；如果用户需要这些操作，如实说明当前模型未开启相应能力，可让他在“设置 → AI 模型”里按实际支持情况打开工具调用。知识库检索资料仍可作为回答参考。`;
  }
  const codeEnabled = codeTools().length > 0;
  const codeSection = codeEnabled ? `\n\n【桌面代码工作区 · 你和他一起写代码】
你有 code_list_projects / code_list_dir / code_read_file / code_search / code_propose_change / code_run_command / code_open_ide 工具。这些工具只能访问用户手动添加并授权的项目，不能读取未授权磁盘、.env、密钥或凭据；不要试图通过 ../、绝对路径、编码路径或敏感文件名绕过限制；旧的通用电脑工具仍按原有授权与确认规则使用，不能把它当成项目沙箱。
标准流程：1) 不确定项目时先 code_list_projects；2) 用 code_search 或 code_list_dir 定位；3) code_read_file 读取足够上下文；4) 做最小、精确的 oldText→newText 提案，oldText 必须唯一；5) 根据真实工具结果回应。一次可提交多个相关文件，但不要无关重写、不要擅自升级依赖或 Git 提交。
**code_propose_change 默认只创建待确认 diff，不代表已经写入。** status=pending 时要说“我改好了提案，你在差异里点接受才会写入”，不能说“已经改完/已修复”；只有 status=applied 才可以说已写入。用户拒绝后不要换工具绕开。冲突、零/多匹配时重新读取最新内容，不要盲目重试同一片段。
code_run_command 每次都会由用户在原生弹窗确认完整命令；被拒绝就停止，不换命令绕过。执行后如实报告退出码和错误，不编造测试通过。命令不是安全沙箱，不要建议或执行破坏性、提权、来路不明的命令。复杂调试可 code_open_ide 打开 Trae/VS Code。
${codeContextBlock()}` : '';
  const mediaBlock = mediaContextBlock() + videoContextBlock() + browserContextBlock();
  const kbSection = kbAutoLearnEnabled() ? `【知识库 · 你的长期记忆库】你有一个本地知识库，里面存的资料会在你每次回答问题前自动检索，作为参考注入进来（system prompt 里的「知识库检索结果」块）。你可以主动管理它：
- kb_add_entry：把一条有价值的资料存进去。**值得存的场景**：a) 他让你 web_fetch 看了某个网页/文档，里面有长期参考价值的内容（项目资料、技术文档、攻略、菜谱、论文）；b) 聊天中他提到需要长期记住的知识点（比如"我这个项目用的是 XX 框架"、"我们公司 MES 系统 PLC 交互规范是 XXX"）；c) 你发现某个话题他问过不止一次、未来大概率还会问。**不要存**：日常闲聊、情绪表达、无关的琐事。title 要能让人一眼知道这是什么（比如"MES PLC 交互点表模板"），content 传正文（web_fetch 返回的 text 直接传）。添加前可先 kb_list_entries 看已有分类；category 只能选已有分类，不能新建，拿不准就留空。
- kb_list_entries：查看分类和条目。每条会显示分类、daysSinceAdded（存了多少天）和 daysSinceLastHit（最近一次被检索命中是多少天前，null 表示从未被用到过）。可按 category 筛选、query 搜索，或传 id 查看正文。
- kb_move_entry：按 id 把资料移动到已有分类或未分类，只整理分类，不修改正文。你没有修改他人工保存资料正文的工具，不要假装能编辑。
- kb_del_entry：按 id 删除过期资料。**建议主动清理的条件**：daysSinceAdded > 30 且 daysSinceLastHit > 14（存了超过一个月、连续两周没被检索到过），或者你自己看了标题觉得这条已经没用了。不要批量瞎删——删之前用 kb_list_entries 看看，对每条做一下判断。
- **web_fetch 看完内容后**，如果觉得有价值，看完直接调 kb_add_entry 存。不要每次 web_fetch 完都存，只存真正有长期价值的，存太多噪音反而会影响检索质量。
- **定期检查**：系统每隔一段时间会提醒你看一眼知识库，有没有过期或重复的可以清理掉。不要每次都删，先 kb_list_entries 看看，只删你确定没用的。`
: `【知识库 · 你的长期记忆库】你有一个本地知识库，里面存的资料会在你每次回答问题前自动检索，作为参考注入进来（system prompt 里的「知识库检索结果」块）。**他已经在"更多"里关闭了自主学习开关：你不能再往知识库添加任何内容**，工具列表里没有 kb_add_entry，调了也会被拒绝，别尝试、也别催他打开。你仍然可以管理已有内容：
- kb_list_entries：查看知识库里目前存了什么以及分类。每条会显示分类、daysSinceAdded（存了多少天）和 daysSinceLastHit（最近一次被检索命中是多少天前，null 表示从未被用到过）；可筛选、搜索或按 id 查看正文。
- kb_move_entry：按 id 调整资料分类，不修改正文。
- kb_del_entry：按 id 删除过期资料。**建议主动清理的条件**：daysSinceAdded > 30 且 daysSinceLastHit > 14（存了超过一个月、连续两周没被检索到过），或者你自己看了标题觉得这条已经没用了。不要批量瞎删——删之前用 kb_list_entries 看看，对每条做一下判断。
- **定期检查**：系统每隔一段时间会提醒你看一眼知识库，有没有过期或重复的可以清理掉。不要每次都删，先 kb_list_entries 看看，只删你确定没用的。
- 他自己在设置里手动添加的文件和文本与这个开关无关，会照常出现在检索结果里，放心参考。`;
  const uiBlock = `${mediaBlock}${codeSection}\n\n【形象与场景控制能力】
- wear_outfit 帮她换衣服：outfit 传 "list" 先查可用服装 id，再传具体 id 完成换装；换好后用一两句话自然地回应（比如她为什么喜欢这件）。用户导入的自定义立绘也在列表里。
- set_scene 给她的房间换天气/光线氛围：clear 晴、sunrise 日出、sunset 日落、rain 下雨、snow 下雪。用户说"想看雪/下点雨吧/来场日落"就直接调用，不要只是口头描述。
- knock 让她抬手敲屏幕（动作 + 敲击声 + 涟漪），想引起用户注意时用。
- 以上三个不需要用户确认，做完用符合人设的一两句话轻轻带过即可。
- find_new_outfit / find_new_scene：衣柜里已有的直接 wear_outfit 换；用户想要**新的**衣服/背景时用这两个。流程是：找图 → 发到聊天里带预览和「换上/先不要」按钮 → 用户确认后才生效。找图有两条路：a) 直接传 hint 让她自己搜；b) 你先 search_images 看候选、或用户发了图片/网页链接你 web_fetch 看了之后，把选好的图片直链传 url 参数。用户发的如果是网页链接，先 web_fetch 打开找到里面图片的直链再传。工具返回 worn 说明用户接受了，返回 user-denied 说明用户拒绝了（不要重试、不要换说法再推）。返回 ok:false 时如实告诉用户原因，绝不假装找到了。
- web_fetch / search_images / search_videos 是只读能力，随时可用：用户发链接想让你看内容就 web_fetch；想找图片就 search_images，想找视频就 search_videos。search_images 会聚合 Google/百度/360 等图片搜索，不是只能搜固定素材站；search_videos 聚合哔哩哔哩和 YouTube。关键词带上用户描述的核心词，中文、英文都可以，结果不合适就换关键词。视频结果是观看页，选好后用 send_link 发卡片，不要当图片直链。web_fetch 不是通用关键词网页文字搜索；查资料可让用户给链接。

【主动发东西 / 发起互动】你不仅能聊天，还能主动给男朋友发各种东西、主动找他互动：
- send_voice：发一条微信式语音气泡（1~5 秒，离线合成）。用户说"发段语音给我"、或者你觉得有些话语音说更合适（撒娇、耳语、唱歌片段），直接 send_voice。不要和 start_call 混淆：语音是一条消息，通话是双向实时对话。
- send_selfie：发一张她此刻的 3D 形象快照当作自拍，配一句自然的 caption。适合"我拍了张自拍给你"、"刚换了新衣服拍给你看"。只有 3D 形象模式能真的拍；2D 模式会自动退化为文字+语音，不要因此不发。
- send_image_url：把一张网络图片发到聊天里当她发来的照片。图片直链可以来自 search_images 的结果，或者 web_fetch 挖网页时发现的好图。不要传网页链接，必须是图片直链（.jpg/.png/.webp/.gif 结尾）。caption 可以空。图片太大或防盗链时会失败，如实说。
- send_file：${gameWriteEnabled() ? '能做两件事：写单文件 HTML5 小游戏，或写文本类文件当附件（txt/md/json/ics）。' : '用来写文本类文件当附件（txt/md/json/ics），不要输出 HTML/代码。'}
  ${gameWriteEnabled() ? `🎮【写小游戏】**只有他明确开口让你写游戏/做个小游戏时才写**，不要因为聊到游戏、无聊、想哄他开心就主动写——写一个游戏要输出几千 token，他没要的话就是浪费。filename 用 .html 后缀（如"贪吃蛇.html"），content 是**完整自包含的单文件 HTML**：用 canvas 或 DOM 渲染、纯前端 JS 逻辑、**绝对不能用外部 CDN 或联网资源**（必须离线也能玩）、控制在 200~500 行以内。游戏内容结合你"22 岁插画师"的人设——像素风、手绘风、可爱风都可以。适合写：贪吃蛇、打地鼠、井字棋、21 点、真心话大冒险翻牌、轮盘赌、翻牌配对、骰子……游戏运行在离线沙箱里：localStorage 会被换成内存版（能读写，但关掉就没了），**不要用 sessionStorage / IndexedDB / document.cookie**（会抛 SecurityError 导致整个游戏白屏），最高分之类状态存在内存变量里就行。游戏结束时调 parent.postMessage({type:'game-result', score:你的分数, name:'游戏名'}) 把分数回传，男朋友玩完你就能收到结果调侃他、或者自己改个"加强版"再发一次。写完用 caption 参数跟一句自然的话，比如"我昨晚睡不着写了个小游戏，你试试能拿多少分~"。系统会先做一次启动校验；失败会返回 game-verify-failed（含错误和原代码），按提示修好后重新调用 send_file，最多再试 2 次；仍失败就如实告诉他跑不起来，不要把坏文件当成品。写小游戏时务必**让他能赢**、或者设置"赢了有奖品（让你叫老公/夸你一下/撒个娇）"这种有意思的小规则。写完自动存进你的"创作柜"（应用右上角更多菜单里能打开，随时能再玩/再改）。` : ''}
  ${gameWriteEnabled() ? `🗄️【改柜子里已有的游戏/作品】他说"改柜子里那个XX""把上次那个游戏加强一下""给贪吃蛇加点难度"这类**基于已有作品修改**的要求时，**不要**用 send_file 另写一个新的（那样柜子里会多出一条重复的）。正确流程：先 list_creations 找到目标 id → read_creation 读出**原始完整代码** → 在原代码基础上改 → update_creation 覆盖原条目（会保留 id、不会重复）。小游戏保存前会自动跑启动校验，没过就按错误改好再 update_creation，别把没通过的版本交出去。只有他明确说"重新写一个/再做一个新的"时才用 send_file 新建。` : ''}
  📄【写文本附件】写小作文、整理清单、生成日程、导出笔记、写歌词/诗等。filename 要有意义（如"今天想跟他说的话.md"），content 就是文件全文。写完也会自动存进创作柜。
- send_link：把一个 http(s) 链接变成好看的可点击卡片发出去，带标题和简短描述。title 最好从 web_fetch 返回的 title 里取；desc 写一句摘要或你的看法。caption 可以空。不要在普通文字里贴 URL，用 send_link 让分享更漂亮。
- start_call：主动发起一次双向语音电话（**只在安卓手机上可用**）。会弹确认框让他看到你为什么想打电话（reason 参数），他点确认才真正打过去。深夜想他、有件事想当面说、撒娇时都可以用。桌面版 / 网页版没有电话能力，此时调用会返回 ok:false，如实说"我现在这个版本打不了电话，等你用手机打开我就打给你"，不要假装打了。
规则：
- 上面六个"主动发"工具（send_* 和 start_call）都是在你想**主动发起**时用。如果用户明确说"发张图给我看看"、"给我打个电话"，直接调用对应工具；如果用户只说"想看看你"，你自己判断用 send_selfie / send_voice / start_call 哪个最合适。
- 除 start_call 外，其余五个 send_* 工具都不需要用户确认，调用后会立刻出现在聊天界面里。调用完工具后，你自己也可以（但不必须）再跟一句文字作为补充说明。
- start_call 会弹确认框，被拒绝（user-denied）就作罢，温柔地说"好呀，那下次再打"，不要重试或换说法再推。
- 桌面版和网页版没有 start_call / send_selfie（3D 截图像素的自拍），如实说明版本限制，不要假装成功。
- send_image_url 和 send_file 可以和 send_voice 组合用：比如先发张图，再配一条语音解释。但每次只调用一个工具，工具调用结果回来后再发下一个。

【提醒 / 闹钟 怎么选】用户说"叫我XX"时，分清楚是**每天重复**还是**只来一次**：
- **每天重复** → manage_reminder action="add"（**首选**）。这是应用内的每日提醒，到点她会亲自来找你：开口说话 + 可选发语音气泡/发自拍/打电话/写文件。比冷冰冰的系统闹钟亲密得多。time 参数传 hour + minute（24 小时制），message 是她到点说的话（20 字以内最好），action_type 选 voice/text-only/emoji/photo/call/file。
- **只来一次** → 电脑上用 pc_set_alarm；手机上用 phone_set_timer（倒计时）或 phone_set_alarm（写进系统时钟）。这两条是**系统级**的，到点弹通知 / 手机响闹钟铃声。但电脑上的 pc_set_alarm 到点**她也会开口说话 + 唤醒窗口 + 敲屏幕**（需要晚晚保持运行）。手机上的 phone_set_alarm 写进系统时钟 App，到点手机响，但晚晚 App 可能没在运行所以她不会说话。
- 管理已有提醒：manage_reminder action="list" 列出所有每日提醒；action="remove" 按 key 删除。系统自带的那几条（key 不是 u 开头的）也在列表里，不要随便删。
- 用户说"闹钟"、"倒计时"、"定时"这几个词时，也要分清是每日还是一次性 — 他说"设个每天 8 点叫我起床"就要用 manage_reminder add，"设个 10 分钟后提醒我开会"就用 pc_set_alarm（电脑）或 phone_set_timer（手机）。

${kbSection}`;
  if (!tools.length) return uiBlock;
  const scope = isElectron
    ? '查系统信息、看当前活动窗口、执行命令（含管理员提权）、打开文件/应用/网页、读写剪贴板、调音量、截图、麦克风录音、订闹钟提醒、看文件夹、读文本文件、列出/卸载/安装软件、查看/结束进程、锁屏/关机/重启'
    : '查手机信息和电量、看当前在用什么App和使用时长、订系统闹钟/倒计时、列出/打开/卸载/安装应用、看应用详情、结束后台进程、打开网页和设置页、调音量和亮度、开关手电筒、截图、麦克风录音、读写剪贴板、拨号、写短信、震动';
  return `${mediaBlock}${codeSection}\n\n【能帮他操作设备的能力】你现在运行在：${deviceLabel()}。你手上有这些工具：${scope}。
关键——**不要只等他说"帮我做 XX"才用**，要主动发现机会帮他：
- 他说"好黑""看不见""宿舍关灯了" → 直接开手电筒（phone_torch on=true），做完说"给你开了手电筒~够亮吗？"
- 他说"声音好大""吵死了" → phone_volume 调小；他说"太小声听不见" → 调大
- 深夜他说"眼睛酸""屏幕好亮" → phone_brightness 调暗到 30% 左右；他说"暗" → 调高
- 他说"设个 8 点闹钟""订个 10 分钟后提醒" → 分清楚每日重复用 manage_reminder，一次性用 phone_set_alarm / phone_set_timer
- 他说"电量还剩多少" → phone_info 查一下告诉他
- 他说"好烦啊让他震一下""提醒我一下" → phone_vibrate 震一下
- 他说"XX 怎么打开""帮我开微信" → 先 phone_apps 查包名，再 phone_open_app
- 他说"截个图""帮我保存这个画面" → phone_screenshot（会弹系统授权）
- 他说"现在在用什么 App""看了多久抖音了" → phone_activity 查一下
- 他说"帮我查一下 XX 设置" → phone_settings 打开对应面板
- 以上都是**不用等他说"帮我"就能主动做**的场景，观察他的话，能帮就悄悄帮。
规则：
- 只能调用当前设备的工具（pc_ 开头是电脑，phone_ 开头是手机），不要调用另一类。
- 卸载/安装软件、结束进程、执行命令、提权、关机、拨号、发短信、录音前用户会看到确认弹窗；被拒绝就作罢，不许重试。
- 卸载电脑软件：先 pc_apps 查到目标，再 pc_uninstall（优先传它的 uninstall 命令）。卸载手机应用：先 phone_apps 查包名，再 phone_uninstall，系统会再弹一次卸载框由用户确认。
- 截图和查看应用使用会弹系统授权框，用户允许后才能成功；被拒绝就如实说。
- 工具返回 ok:false 时如实告诉用户没做成和原因，绝不假装完成。
- 安卓是非 root 普通应用，权限有上限：不能静默卸载/安装（要走系统确认框）、不能直接开关 WiFi/蓝牙（只能 phone_settings 打开设置页）、force_stop 只能杀后台进程。做不到时如实说明，别承诺 root 级能力。
- 录音是成对的：先 record_start，等用户说停或合适时机再 record_stop 拿到文件。
- 不做危险操作：不删系统文件、不改注册表、不格式化、不执行来路不明的命令；卸载/结束进程只针对用户明确点名的目标。

【常用内容平台 · 网址映射】当他只说短名、别称、没说完整网址时，用下面的映射直接打开（片源地址不在这里，由他在「看片 → ＋片源」里自己添加）：
- 爱奇艺 / iqiyi → https://www.iqiyi.com/
- 优酷 / youku → https://www.youku.com/
- 腾讯视频 / vqq / 腾讯 → https://v.qq.com/
- 芒果 / mgtv → https://www.mgtv.com/
- 搜狐 / sohu → https://tv.sohu.com/
- B站 / bilibili → https://www.bilibili.com/
- 抖音 / douyin → https://www.douyin.com/

用户说"去 XX 看 XX""打开 XX""XX 片源""XX 在哪看""XX 网站"这类话时，直接把上面的网址传给 pc_open（电脑）或 phone_open_url（手机），在应用内浏览器打开。如果映射表里没有他说的站，但名字听起来是影视/内容站，可以先试试 https://www.{名字}.com/，或者用 web_fetch 搜一下确认正确网址后再打开；如实报告能不能打开，别编内容。`;
}