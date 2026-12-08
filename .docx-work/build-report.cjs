const fs = require('fs')
const path = require('path')
const {
  Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell,
  ImageRun, Header, Footer, AlignmentType, LevelFormat, HeadingLevel,
  BorderStyle, WidthType, ShadingType, VerticalAlign, PageNumber, PageBreak
} = require('docx')

const OUT = 'e:\\girlfriend\\PLC-MES调试问题汇报_V3_20261207.docx'
const CONTENT_W = 9026
const FONT = { ascii: 'Arial', hAnsi: 'Arial', eastAsia: 'Microsoft YaHei' }
const NAVY = '1F4E79'
const BLUE = '2E75B6'
const LIGHT_BLUE = 'DDEBF7'
const WARN = 'FFC7CE'
const WARN_TXT = '9C0006'
const OK = 'C6EFCE'
const OK_TXT = '006100'
const PEND = 'FFEB9C'
const PEND_TXT = '9C6500'
const RED = 'C00000'

const SHOT_DIR = 'e:\\girlfriend\\.docx-work\\screenshots'
const SHOT = {
  A: '7d0e4212-fc3c-4ddf-b15f-8ea7c6b5b251_cee939ee-7e59-4c50-bfee-880ddcbdbed5_cd2cb1ef533d8e4246dcb5e161f37c66.png',
  B: '56cd0ab3-4a8a-4401-8a5a-b3b6ec333cc9_ee24b94f-331d-46e2-b26e-8353f118da2d_ccf50cd74e6a5306cff27ad105da45c3.png',
  C: 'acfa894f-1247-4ca4-8b1b-b8b1dc366919_947985a4-0c5c-4d3c-bbab-9229fe1c8db8_image.png',
  D: '1c9517fa-4d6a-4c23-b5d2-dcdf61cd3660_29e4b652-796d-40c4-b2c7-e5f0feae2084_image.png',
  F: 'd26f247d-05b5-485c-ac22-0b8a746ac969_5df9fe7b-8a11-43b9-8fb7-f6844f9eee8e_image.png',
  G: 'a14cc5b6-d8af-4639-a13d-5be60a6e53f8_bf8ae480-8571-4e70-b808-61ad2ae0ad95_image.png',
  H: '4a1ba4ba-58e2-43aa-a67e-10de62a451fd_1e5a2b16-47e7-43fc-8b01-de421d3bba2c_image.png',
  I: '图1_工艺路线页面_标红.jpg',
  J: '图2_编辑对话框_标红.jpg',
  K: 'MES工艺路线补绑产线_操作指南.jpg'
}

function tr(text, opt = {}) {
  return new TextRun({
    text: String(text),
    font: FONT,
    size: opt.size || 21,
    bold: !!opt.bold,
    color: opt.color || '262626',
    italics: !!opt.italics
  })
}
function p(text, opt = {}) {
  return new Paragraph({
    alignment: opt.align || AlignmentType.LEFT,
    spacing: { before: opt.before ?? 0, after: opt.after ?? 90, line: 300 },
    children: Array.isArray(text) ? text : [tr(text, opt)]
  })
}
function h1(text) {
  return new Paragraph({ heading: HeadingLevel.HEADING_1, spacing: { before: 280, after: 160 },
    children: [tr(text, { size: 30, bold: true, color: NAVY })] })
}
function h2(text) {
  return new Paragraph({ heading: HeadingLevel.HEADING_2, spacing: { before: 220, after: 120 },
    children: [tr(text, { size: 25, bold: true, color: BLUE })] })
}
function h3(text) {
  return new Paragraph({ heading: HeadingLevel.HEADING_3, spacing: { before: 160, after: 80 },
    children: [tr(text, { size: 22, bold: true, color: '333333' })] })
}
function bullet(text) {
  return new Paragraph({ numbering: { reference: 'bullets', level: 0 }, spacing: { after: 50, line: 290 },
    children: [tr(text)] })
}
function spacer(after = 80) {
  return new Paragraph({ spacing: { after }, children: [] })
}
const thin = { style: BorderStyle.SINGLE, size: 4, color: 'BFBFBF' }
const borders = { top: thin, bottom: thin, left: thin, right: thin }
function cell(text, width, opt = {}) {
  const arr = Array.isArray(text) ? text : [text]
  return new TableCell({
    borders, width: { size: width, type: WidthType.DXA },
    shading: { fill: opt.fill || 'FFFFFF', type: ShadingType.CLEAR },
    verticalAlign: VerticalAlign.CENTER,
    margins: { top: 60, bottom: 60, left: 90, right: 90 },
    children: arr.map(t => new Paragraph({ spacing: { after: 0, line: 260 },
      children: [tr(t, { size: opt.size || 18, bold: !!opt.bold, color: opt.color || '262626' })] }))
  })
}
function colWs(parts) {
  const total = parts.reduce((a, b) => a + b, 0)
  const ws = parts.map(x => Math.floor(CONTENT_W * x / total))
  ws[ws.length - 1] += CONTENT_W - ws.reduce((a, b) => a + b, 0)
  return ws
}
function shot(key, caption, widthPx = 520) {
  const p0 = path.join(SHOT_DIR, SHOT[key])
  if (!fs.existsSync(p0)) return spacer(60)
  const ext = path.extname(p0).toLowerCase().replace('.', '')
  const type = ext === 'jpg' ? 'jpeg' : ext
  return new Paragraph({
    spacing: { before: 60, after: 40 }, alignment: AlignmentType.CENTER,
    children: [new ImageRun({ type, data: fs.readFileSync(p0),
      transformation: { width: widthPx, height: 0 },
      altText: { title: caption, description: caption, name: SHOT[key] } })]
  })
}
function scap(text) {
  return new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 0, after: 120 },
    children: [tr(text, { size: 16, color: '7F7F7F', italics: true })] })
}

const children = []

// ================= 封面 =================
children.push(spacer(600))
children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 180 },
  children: [tr('PLC-MES 对接调试问题汇报', { size: 44, bold: true, color: NAVY })] }))
children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 500 },
  children: [tr('1#工作站 · 2026-11-28 ～ 2026-12-07', { size: 26, color: BLUE })] }))
const infoWs = colWs([2, 5])
children.push(new Table({ width: { size: CONTENT_W, type: WidthType.DXA }, columnWidths: infoWs, rows: [
  ['汇报日期', '2026-12-07'],
  ['调试范围', '1#工作站（OP01，DB73）· 清洗一线 / 清洗二线 / 面层二层'],
  ['业务背景', '清洗一线、清洗二线 = 上料线（人工或系统选产品上料），机械臂（人）在这两条线上取料；面层二层 = 裹沙生产线'],
  ['问题总数', '6 类未解决问题（实机 API 验证确认）· 2 类需 MES 补配置，1 类需 PLC 修改，1 类硬件'],
  ['资料来源', 'MES 实机 API 接口（192.168.2.180）、运行日志、PLC 在线监控、MES 反编译脚本、10 张现场截图']
].map((r, i) => new TableRow({ cantSplit: true, children: [
  cell(r[0], infoWs[0], { fill: LIGHT_BLUE, bold: true, size: 20 }),
  cell(r[1], infoWs[1], { size: 20 })] })) }))
children.push(spacer(500))
children.push(new Paragraph({ alignment: AlignmentType.CENTER,
  children: [tr('—— 内部技术汇报资料 ——', { size: 18, color: RED })] }))
children.push(new Paragraph({ children: [new PageBreak()] }))

// ================= 一、问题总览 =================
children.push(h1('一、问题总览'))
children.push(p('按时间顺序列出调试过程中遇到的 10 类问题，含报错原文、根因、当前状态。'))

const statusMap = {
  '已修复': { fill: OK, color: OK_TXT },
  '问题持续中': { fill: WARN, color: WARN_TXT },
  '实锤 需MES补绑定': { fill: WARN, color: WARN_TXT },
  '实锤 需PLC修改': { fill: WARN, color: WARN_TXT },
  '硬件问题': { fill: PEND, color: PEND_TXT },
  '配置类 已修复': { fill: OK, color: OK_TXT },
  '待确认': { fill: PEND, color: PEND_TXT }
}

const problems = [
  // [时间, 编号, 问题标题, 报错原文, 根因, 状态, 截图key数组]
  ['12-05 上午', '①', '没有待取料的工序', 'MES 弹窗："没有待取料的工序"（清洗一线 #91 钩）',
    'route-step-lines **只绑定面层二层(30)**，**清洗一线(28)/清洗二线(29) 完全没绑定**（API 实锤）；但清洗线业务上需要承担取料', '实锤 需MES补绑定', ['A','B','I','J','K']],
  ['12-05 上午', '②', '没有找到待放料的工序记录', 'MES 弹窗："没有找到待放料的工序记录"',
    '与 ① 同源；整组取消放料，产品仍在原挂钩', '实锤 需MES补绑定', ['C']],
  ['12-05 13:30', '③', '本组有产品不能放到面层二层', '"整组取消放料，产品仍在清洗一线174号挂钩"',
    '取料组内存在未配置面层二层工艺路线的产品 → 整组校验失败', '实锤 需MES补绑定', ['B']],
  ['12-05 19:36', '④', '面层二层挂钩没有待放料的取料组', '"面层二层24号挂钩上没有待放料的取料组"',
    '不是放料问题，是 ①+⑤ 取料侧失败的连锁结果。**今天 09:02~09:07 仍密集出现**', '问题持续中', ['D']],
  ['12-05 20:07', '⑤', '【根因】清洗二线取料信号错位', '清洗二线取料被 MES 识别成面层二层取料',
    'MES 侧三线映射 API 验证完全正确；**PLC 错置 Pick1 Trigger(DBX98.1) 而非 Pick3(DBX160.0)**', '实锤 需PLC修改', ['F','G']],
  ['12-05', '⑥', '部分挂钩 RFID 识别失败', '识别状态 false，挂钩号退回到原线',
    '读头/天线/标签位置硬件问题', '硬件问题', ['H']]
]

const hdr = ['时间', '#', '问题简述', '报错原文', '根因', '状态']
const wsT = colWs([1.5, 0.6, 2.2, 2.5, 2.8, 1.6])
const hdrRow = new TableRow({ cantSplit: true, tableHeader: true, children:
  hdr.map((h, i) => cell(h, wsT[i], { fill: NAVY, bold: true, color: 'FFFFFF', size: 18 })) })
const bodyRows = problems.map(r => {
  const st = statusMap[r[5]] || { fill: 'F2F2F2', color: '262626' }
  return new TableRow({ cantSplit: true, children: [
    cell(r[0], wsT[0], { size: 17 }),
    cell(r[1], wsT[1], { size: 17 }),
    cell(r[2], wsT[2], { size: 17, bold: true }),
    cell(r[3], wsT[3], { size: 16, color: RED }),
    cell(r[4], wsT[4], { size: 16 }),
    cell(r[5], wsT[5], { size: 16, bold: true, fill: st.fill, color: st.color })
  ] })
})
children.push(new Table({ width: { size: CONTENT_W, type: WidthType.DXA }, columnWidths: wsT, rows: [hdrRow, ...bodyRows] }))
children.push(spacer(200))

// ================= 二、重点问题详情 =================
children.push(h1('二、重点问题详情（附现场截图）'))

// -------- ⑤ 最关键 --------
children.push(h2('问题 ⑤ · 清洗二线取料信号错位 — 本次调试最关键根因'))
children.push(p('【时间】2026-12-05 20:07 ～ 20:38'))
children.push(p('【报错现象】清洗二线取料动作完成后，MES 把本次取料归到"面层二层"，导致后续放料找不到对应取料组，整条链路卡死。'))
children.push(p('【根因】PLC 程序中，清洗二线取料完成时错误置位了 DBX98.1（PickMaterial1_Trigger），而不是 MES 配置对应的 DBX160.0（PickMaterial3_Trigger）。MES 按 Trigger 标签识别取料来源，DB99 线号只是放料侧的辅助判断，改线号不改变 Trigger 归属。', { color: RED, bold: true }))

children.push(p('【正确映射（MES 侧已确认）】', { bold: true }))
const mWs = colWs([2.2, 3.5, 3.5])
children.push(new Table({ width: { size: CONTENT_W, type: WidthType.DXA }, columnWidths: mWs, rows: [
  new TableRow({ cantSplit: true, tableHeader: true, children: [
    cell('产线', mWs[0], { fill: NAVY, bold: true, color: 'FFFFFF' }),
    cell('取料 Trigger', mWs[1], { fill: NAVY, bold: true, color: 'FFFFFF' }),
    cell('MES Done 响应', mWs[2], { fill: NAVY, bold: true, color: 'FFFFFF' })
  ] }),
  new TableRow({ cantSplit: true, children: [
    cell('面层二层', mWs[0], { fill: LIGHT_BLUE, bold: true }),
    cell('DBX98.1 / PickMaterial1', mWs[1]),
    cell('DBX106.0 / PickMaterial1_Done', mWs[2])
  ] }),
  new TableRow({ cantSplit: true, children: [
    cell('清洗一线', mWs[0], { fill: LIGHT_BLUE, bold: true }),
    cell('DBX98.2 / PickMaterial2', mWs[1]),
    cell('DBX106.1 / PickMaterial2_Done', mWs[2])
  ] }),
  new TableRow({ cantSplit: true, children: [
    cell('清洗二线 ⚠️', mWs[0], { fill: WARN, bold: true, color: WARN_TXT }),
    cell('DBX160.0 / PickMaterial3（PLC 错置 DBX98.1）', mWs[1], { color: WARN_TXT, bold: true }),
    cell('DBX160.4 / PickMaterial3_Done', mWs[2])
  ] })
] }))

children.push(shot('F', '截图 ⑤-1：MES 系统配置 — 取料配置（正确配置后）'))
children.push(scap('序号 2=清洗一线，序号 3=清洗二线（Pick3/DBX160.0），序号 1=面层（Pick1/DBX98.1）'))
children.push(shot('G', '截图 ⑤-2：取料配置表（另一视图，确认三线映射正确）'))

// API 实机验证块
children.push(new Paragraph({ spacing: { before: 120, after: 60 },
  children: [tr('【API 实机验证 · 2026-12-07】', { bold: true, color: BLUE, size: 20 })] }))
children.push(new Paragraph({ spacing: { after: 50 },
  children: [tr('POST /Api/casting/arm-op-config-list  {arm_id:15, config_type:"PICK"}', { size: 17, color: '666666' })] }))
const apiWs = colWs([1, 3.5, 2.5, 2])
children.push(new Table({ width: { size: CONTENT_W, type: WidthType.DXA }, columnWidths: apiWs, rows: [
  new TableRow({ cantSplit: true, tableHeader: true, children: [
    cell('code', apiWs[0], { fill: NAVY, bold: true, color: 'FFFFFF' }),
    cell('trigger_tag', apiWs[1], { fill: NAVY, bold: true, color: 'FFFFFF' }),
    cell('line_id', apiWs[2], { fill: NAVY, bold: true, color: 'FFFFFF' }),
    cell('line_name', apiWs[3], { fill: NAVY, bold: true, color: 'FFFFFF' })
  ] }),
  new TableRow({ cantSplit: true, children: [
    cell('1', apiWs[0]),
    cell('OP01_PickMaterial1_Trigger', apiWs[1]),
    cell('30', apiWs[2]),
    cell('面层二层 ✅', apiWs[3])
  ] }),
  new TableRow({ cantSplit: true, children: [
    cell('2', apiWs[0]),
    cell('OP01_PickMaterial2_Trigger', apiWs[1]),
    cell('28', apiWs[2]),
    cell('清洗一线 ✅', apiWs[3])
  ] }),
  new TableRow({ cantSplit: true, children: [
    cell('3', apiWs[0], { fill: WARN, bold: true }),
    cell('OP01_PickMaterial3_Trigger', apiWs[1], { fill: WARN, bold: true }),
    cell('29', apiWs[2], { fill: WARN }),
    cell('清洗二线 ⚠️ PLC 错置 Pick1', apiWs[3], { fill: WARN, color: WARN_TXT, bold: true })
  ] })
] }))
children.push(new Paragraph({ spacing: { before: 60, after: 0 },
  children: [tr('↑ MES 侧三线映射完全正确。错误根因：PLC 清洗二线取料时错置 Pick1 Trigger(DBX98.1) 而非 Pick3(DBX160.0)', { color: RED, size: 18, bold: true })] }))

children.push(p('【需要 PLC 侧修改】', { bold: true, color: RED }))
children.push(bullet('清洗二线动作完成时 → 置 DBX160.0（PickMaterial3_Trigger），不是 DBX98.1'))
children.push(bullet('确认 DBX160.4（PickMaterial3_Done）应答后由 PLC 清 Trigger'))
children.push(bullet('验证标准：清洗二线日志先出现"取料"成功 → 紧接着面层二层出现对应"放料"成功 → 挂钩号一致'))
children.push(spacer(200))

// -------- ①②③ 工艺路线 --------
children.push(h2('问题 ①②③ · 工艺路线绑定缺失 + 整组取消放料'))
children.push(p('【时间】2026-12-05 上午 ～ 13:30'))
children.push(p('【原始报错 ①】MES 弹窗："没有待取料的工序"（清洗一线 #91 钩，产品 WO20261205-01_0091）'))
children.push(p('【原始报错 ②】MES 弹窗："没有找到待放料的工序记录"'))
children.push(p('【原始报错 ③】MES 弹窗："本组有产品不能放到面层二层，整组取消放料，产品仍在清洗一线174号挂钩"'))
children.push(p('【根因分析】', { bold: true }))
children.push(bullet('route-step-lines 只绑定了面层二层 line_id=30，**清洗一线 line_id=28 和清洗二线 line_id=29 完全没绑定**（API 实锤）'))
children.push(bullet('但清洗线在业务上是上料线，机械臂确实需要在这两条线取料 — 所以 MES 必须为它们绑定工序步骤'))
children.push(bullet('取料逻辑：PLC 触发 → 按挂钩 product_id 查 route_id → 查当前产线的工序绑定 → 匹配不到就报错'))
children.push(bullet('整组取消放料：MES 对整个取料组做放料前校验，组内任一产品不满足 → 整组取消，产品留在原挂钩'))

// API 验证证据块
children.push(new Paragraph({ spacing: { before: 160, after: 60 },
  children: [tr('【API 实机验证 · 2026-12-07】', { bold: true, color: BLUE, size: 20 })] }))
children.push(new Paragraph({ spacing: { after: 50 },
  children: [tr('POST /Api/casting/route-step-lines  {id: 29}', { size: 17, color: '666666', font: FONT })] }))
const rWs = colWs([3, 2.5, 2.5])
children.push(new Table({ width: { size: CONTENT_W, type: WidthType.DXA }, columnWidths: rWs, rows: [
  new TableRow({ cantSplit: true, tableHeader: true, children: [
    cell('route_id → step_id → step_name', rWs[0], { fill: NAVY, bold: true, color: 'FFFFFF' }),
    cell('实际绑定 line_id', rWs[1], { fill: NAVY, bold: true, color: 'FFFFFF' }),
    cell('线体名称', rWs[2], { fill: NAVY, bold: true, color: 'FFFFFF' })
  ] }),
  new TableRow({ cantSplit: true, children: [
    cell('29 → 763 → 第一层（裹沙）', rWs[0]),
    cell('**30**（仅面层二层）', rWs[1], { color: RED, bold: true }),
    cell('面层二层 ✅', rWs[2])
  ] }),
  new TableRow({ cantSplit: true, children: [
    cell('29 → 764 → 第二层（裹沙）', rWs[0]),
    cell('**30**（仅面层二层）', rWs[1], { color: RED, bold: true }),
    cell('面层二层 ✅', rWs[2])
  ] }),
  new TableRow({ cantSplit: true, children: [
    cell('29 → 763/764 → 清洗线应绑定', rWs[0]),
    cell('**28 / 29 ❌ 缺失**', rWs[1], { fill: WARN, color: WARN_TXT, bold: true }),
    cell('清洗一线 / 清洗二线', rWs[2])
  ] })
] }))

children.push(shot('A', '截图 ①-1：MES 弹窗 — "没有待取料的工序"'))
children.push(scap('时间 12-05 08:21，清洗一线 #91 钩'))
children.push(shot('B', '截图 ①-2：产线挂钩流转日志 — #91 钩完整链路'))
children.push(scap('08:17 RFID识别 → 08:18 上料成功 → 08:21 取料报错 → 08:23 放料报错'))
children.push(shot('K', '截图 ①-3：MES 工艺路线补绑产线操作指南'))
children.push(shot('I', '截图 ①-4：工艺路线页面 — 绑定产线步骤'))
children.push(shot('J', '截图 ①-5：编辑对话框 — route-step-lines 绑定'))
children.push(shot('C', '截图 ②-1：MES 报错 — 放料失败: 没有找到待放料的工序记录'))
children.push(scap('时间 12-05 10:52'))
children.push(shot('B', '截图 ③-1：整组取消放料同系列报错'))

children.push(p('【处理方向】', { bold: true }))
children.push(bullet('先确认"清洗线到底该不该触发取放料"— 如果只是上料转运线，应撤销 PLC 的错误触发位置'))
children.push(bullet('如果清洗线确实承担该工序，再补 route-step-lines 绑定（为 route_id=29 的 step_id=763/764 各补 line_id=28/29）'))
children.push(spacer(200))

// -------- ④ 连锁 --------
children.push(h2('问题 ④ · 面层二层挂钩没有待放料的取料组（连锁）'))
children.push(p('【时间】2026-12-05 19:36'))
children.push(p('【报错原文】"面层二层24号挂钩上没有待放料的取料组"'))
children.push(p('【根因】这不是独立的放料故障。MES 只有取料成功后才创建"在途取料组"。前置取料失败（问题 ①②⑤）时，放料完成信号到达后自然找不到取料组。属于连锁反应，不应只处理放料侧。'))
children.push(shot('D', '截图 ④-1：产线挂钩流转日志'))
children.push(scap('产线 Id=30（面层二层），时间 12-05 19:36'))
children.push(spacer(200))

// -------- ⑥ RFID --------
children.push(h2('问题 ⑥ · 部分挂钩 RFID 识别失败'))
children.push(p('【时间】2026-12-05'))
children.push(p('【现场现象】部分挂钩 RFID 识别失败，MES 记录"识别状态 false，挂钩号退回到 XX 号挂钩"'))
children.push(p('【根因】读头/天线/标签位置等硬件问题。属于次要问题，不能掩盖主流程的信号错位问题（问题 ⑤）。'))
children.push(shot('H', '截图 ⑥-1：RFID 识别失败日志'))
children.push(scap('挂钩号 97，识别状态 false'))
children.push(spacer(200))

// ================= 三、待 PLC 侧修改 =================
children.push(h1('三、需要 PLC 侧修改的事项（关键）'))
children.push(p('以下问题 MES 侧已定位根因，但修改权在 PLC 程序，需要电气配合：'))
children.push(spacer(60))
const plcWs = colWs([0.6, 3.5, 4.9, 3.4])
children.push(new Table({ width: { size: CONTENT_W, type: WidthType.DXA }, columnWidths: plcWs, rows: [
  new TableRow({ cantSplit: true, tableHeader: true, children: [
    cell('#', plcWs[0], { fill: NAVY, bold: true, color: 'FFFFFF' }),
    cell('修改项', plcWs[1], { fill: NAVY, bold: true, color: 'FFFFFF' }),
    cell('原因 / 证据', plcWs[2], { fill: NAVY, bold: true, color: 'FFFFFF' }),
    cell('验证方式', plcWs[3], { fill: NAVY, bold: true, color: 'FFFFFF' })
  ] }),
  new TableRow({ cantSplit: true, children: [
    cell('1', plcWs[0], { bold: true, color: RED }),
    cell('清洗二线取料完成 → 置 DBX160.0 (Pick3)，而非 DBX98.1 (Pick1)', plcWs[1], { bold: true, color: RED }),
    cell('MES 按 Trigger 标签识别取料来源；当前 PLC 错置 DBX98.1 → MES 把清洗二线取料归到面层', plcWs[2]),
    cell('清洗二线日志→取料成功；面层日志→对应放料成功；挂钩号一致', plcWs[3], { fill: WARN })] }),
  new TableRow({ cantSplit: true, children: [
    cell('2', plcWs[0], { bold: true }),
    cell('确认清洗一线/二线是否应触发取放料逻辑', plcWs[1], { bold: true }),
    cell('当前 route-step-lines 未绑定清洗线 → 每次触发都报"没有待取料工序"；如果清洗线只是上料转运线，应删除取放料触发', plcWs[2]),
    cell('现场工艺确认后决定：改 PLC 触发位置 or 补 MES 工艺绑定', plcWs[3], { fill: PEND })] }),
  new TableRow({ cantSplit: true, children: [
    cell('3', plcWs[0], { bold: true }),
    cell('确认多路取放料是否并行执行', plcWs[1], { bold: true }),
    cell('PickMaterial_Code (DB102) 和 Feeding_PrevBar (DB104) 是共享数据区，多路触发存在数据竞争风险', plcWs[2]),
    cell('PLC 侧保证同一时刻只有一路取/放料；或改为每路独立挂钩号区', plcWs[3], { fill: PEND })] })
] }))
children.push(spacer(200))

// ================= 四、下一步计划 =================
children.push(h1('四、下一步计划'))
children.push(p('优先级排序：', { bold: true }))
children.push(new Paragraph({ numbering: { reference: 'numbers', level: 0 }, spacing: { after: 80, line: 300 },
  children: [tr('【紧急】PLC 侧修改取料 Trigger 映射（问题 ⑤）— 清洗二线改置 DBX160.0。预计联调 1 小时可完成验证', { bold: true, color: RED })] }))
children.push(new Paragraph({ numbering: { reference: 'numbers', level: 0 }, spacing: { after: 80, line: 300 },
  children: [tr('【紧急】工艺路线绑定确认（问题 ①②③）— 与工艺/PLC 共同确认清洗线是否应承担取放料动作，决定是补 MES 配置还是改 PLC 触发', { bold: true })] }))
children.push(new Paragraph({ numbering: { reference: 'numbers', level: 0 }, spacing: { after: 80, line: 300 },
  children: [tr('【本周内】按 DBX98.1/98.2/160.0 实际动作各做一次单点联调，记录 Trigger → 数据区 → Done → 业务日志完整证据链')] }))
children.push(new Paragraph({ numbering: { reference: 'numbers', level: 0 }, spacing: { after: 80, line: 300 },
  children: [tr('【本周内】统一 MES 标签地址整数/小数格式；确认 IP 地址（192.168.2.10 vs .31）；排查 RFID3/4 挂钩号 BYTE vs Int16 类型差异')] }))
children.push(new Paragraph({ numbering: { reference: 'numbers', level: 0 }, spacing: { after: 80, line: 300 },
  children: [tr('【联调后】完成 1# 站单步联调全流程（心跳 → RFID → 请求参数 → 取料 → 放料 → 上料 → 下线），每步记录 log_id 取证')] }))

// ================= 文档定义 =================
const doc = new Document({
  creator: 'PLC-MES 调试汇报',
  title: 'PLC-MES 对接调试问题汇报（1#工作站）',
  styles: {
    default: { document: { run: { font: FONT, size: 21, color: '262626' },
      paragraph: { spacing: { after: 90, line: 300 } } } },
    paragraphStyles: [
      { id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', quickFormat: true,
        run: { size: 30, bold: true, color: NAVY, font: FONT },
        paragraph: { spacing: { before: 280, after: 160 }, outlineLevel: 0, keepNext: false, keepLines: false } },
      { id: 'Heading2', name: 'Heading 2', basedOn: 'Normal', next: 'Normal', quickFormat: true,
        run: { size: 25, bold: true, color: BLUE, font: FONT },
        paragraph: { spacing: { before: 220, after: 120 }, outlineLevel: 1, keepNext: false, keepLines: false } },
      { id: 'Heading3', name: 'Heading 3', basedOn: 'Normal', next: 'Normal', quickFormat: true,
        run: { size: 22, bold: true, color: '333333', font: FONT },
        paragraph: { spacing: { before: 160, after: 80 }, outlineLevel: 2, keepNext: false, keepLines: false } }
    ]
  },
  numbering: { config: [
    { reference: 'bullets', levels: [{ level: 0, format: LevelFormat.BULLET, text: '•', alignment: AlignmentType.LEFT,
      style: { paragraph: { indent: { left: 600, hanging: 300 } } } }] },
    { reference: 'numbers', levels: [{ level: 0, format: LevelFormat.DECIMAL, text: '%1.', alignment: AlignmentType.LEFT,
      style: { paragraph: { indent: { left: 600, hanging: 300 } } } }] }
  ] },
  sections: [{
    properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1300, right: 1440, bottom: 1300, left: 1440 } } },
    headers: { default: new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, spacing: { after: 0 },
      children: [tr('PLC-MES 调试问题汇报 · 1#工作站', { size: 16, color: '808080' })] })] }) },
    footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER,
      spacing: { before: 0, after: 0 }, children: [
        tr('第 ', { size: 16, color: '808080' }),
        new TextRun({ children: [PageNumber.CURRENT], font: FONT, size: 16, color: '808080' }),
        tr(' 页', { size: 16, color: '808080' })
      ] })] }) },
    children
  }]
})

Packer.toBuffer(doc).then(buffer => {
  fs.writeFileSync(OUT, buffer)
  console.log('WROTE', OUT, buffer.length, 'bytes')
}).catch(err => { console.error('FAILED', err); process.exit(1) })
