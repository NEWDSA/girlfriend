const fs = require('fs')
const path = require('path')
const {
  Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell,
  ImageRun, Header, Footer, AlignmentType, LevelFormat, HeadingLevel,
  BorderStyle, WidthType, ShadingType, VerticalAlign, PageNumber, PageBreak
} = require('docx')

// ===== 截图辅助 =====
const SHOT_DIR = 'e:\\girlfriend\\.docx-work\\screenshots'
function shot(fileName, caption, widthPx = 480) {
  const p = path.join(SHOT_DIR, fileName)
  if (!fs.existsSync(p)) {
    console.warn('[shot missing]', p)
    return spacer(60)
  }
  const ext = path.extname(p).toLowerCase().replace('.', '')
  const type = ext === 'jpg' ? 'jpeg' : ext // docx ImageRun: 'jpeg' not 'jpg'
  return new Paragraph({
    spacing: { before: 80, after: 80 },
    alignment: AlignmentType.CENTER,
    children: [
      new ImageRun({
        type,
        data: fs.readFileSync(p),
        transformation: { width: widthPx, height: 0 },
        altText: { title: caption, description: caption, name: fileName }
      })
    ]
  })
}
function shotCaption(text) {
  return new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { before: 0, after: 140 },
    children: [tr(text, { size: 16, color: '7F7F7F', italics: true })]
  })
}

// ===== 截图文件名常量 =====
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

const OUT = 'e:\\girlfriend\\PLC-MES对接错误处理手册_1号工作站_20261206.docx'
const CONTENT_W = 9026 // A4 11906 - 左右各1440
const FONT = { ascii: 'Arial', hAnsi: 'Arial', eastAsia: 'Microsoft YaHei' }
const MONO = { ascii: 'Consolas', hAnsi: 'Consolas', eastAsia: 'Microsoft YaHei' }
const NAVY = '1F4E79'
const BLUE = '2E75B6'
const LIGHT_BLUE = 'DDEBF7'
const LIGHT_GREY = 'F2F2F2'
const WARN_FILL = 'FFF2CC'
const WARN_LINE = 'BF9000'
const OK_FILL = 'E2F0D9'
const OK_LINE = '548235'
const INFO_FILL = 'EAF2F8'
const INFO_LINE = '2E75B6'
const RED = 'C00000'

function tr(text, opt = {}) {
  return new TextRun({
    text: String(text),
    font: opt.mono ? MONO : FONT,
    size: opt.size || 21,
    bold: !!opt.bold,
    color: opt.color || '262626',
    italics: !!opt.italics
  })
}

function p(text, opt = {}) {
  return new Paragraph({
    alignment: opt.align || AlignmentType.LEFT,
    spacing: { before: opt.before ?? 0, after: opt.after ?? 90, line: opt.line || 300 },
    indent: opt.indent ? { left: opt.indent } : undefined,
    shading: opt.fill ? { fill: opt.fill, type: ShadingType.CLEAR } : undefined,
    children: Array.isArray(text) ? text : [tr(text, opt)]
  })
}

function h1(text) {
  return new Paragraph({
    heading: HeadingLevel.HEADING_1,
    spacing: { before: 340, after: 160 },
    children: [tr(text, { size: 30, bold: true, color: NAVY })]
  })
}
function h2(text) {
  return new Paragraph({
    heading: HeadingLevel.HEADING_2,
    spacing: { before: 260, after: 120 },
    children: [tr(text, { size: 25, bold: true, color: BLUE })]
  })
}
function h3(text) {
  return new Paragraph({
    heading: HeadingLevel.HEADING_3,
    spacing: { before: 190, after: 90 },
    children: [tr(text, { size: 22, bold: true, color: '333333' })]
  })
}

function bullet(text, level = 0) {
  return new Paragraph({
    numbering: { reference: 'bullets', level },
    spacing: { after: 60, line: 290 },
    children: [tr(text)]
  })
}
function num(text, level = 0) {
  return new Paragraph({
    numbering: { reference: 'numbers', level },
    spacing: { after: 60, line: 290 },
    children: [tr(text)]
  })
}

function code(lines) {
  const arr = Array.isArray(lines) ? lines : [lines]
  return arr.map((line) => new Paragraph({
    spacing: { after: 0, line: 260 },
    shading: { fill: 'F7F7F7', type: ShadingType.CLEAR },
    indent: { left: 160, right: 160 },
    children: [tr(line, { mono: true, size: 18, color: '333333' })]
  }))
}

const thin = { style: BorderStyle.SINGLE, size: 4, color: 'BFBFBF' }
const borders = { top: thin, bottom: thin, left: thin, right: thin }

function cell(text, width, opt = {}) {
  const lines = Array.isArray(text) ? text : [text]
  return new TableCell({
    borders,
    width: { size: width, type: WidthType.DXA },
    shading: { fill: opt.fill || 'FFFFFF', type: ShadingType.CLEAR },
    verticalAlign: VerticalAlign.CENTER,
    margins: { top: 70, bottom: 70, left: 100, right: 100 },
    children: lines.map((line) => new Paragraph({
      spacing: { after: 0, line: 260 },
      children: [tr(line, {
        size: opt.size || 18,
        bold: !!opt.bold,
        color: opt.color || '262626',
        mono: !!opt.mono
      })]
    }))
  })
}

function colWidths(parts) {
  const total = parts.reduce((a, b) => a + b, 0)
  const ws = parts.map((x) => Math.floor(CONTENT_W * x / total))
  ws[ws.length - 1] += CONTENT_W - ws.reduce((a, b) => a + b, 0)
  return ws
}

function table(headers, rows, parts, opt = {}) {
  const ws = colWidths(parts)
  const headerRow = new TableRow({
    tableHeader: true,
    cantSplit: true,
    children: headers.map((h, i) => cell(h, ws[i], {
      fill: NAVY, bold: true, color: 'FFFFFF', size: 18
    }))
  })
  const bodyRows = rows.map((r, ri) => new TableRow({
    cantSplit: true,
    children: r.map((v, i) => cell(v, ws[i], {
      fill: ri % 2 === 1 ? 'F7F9FC' : 'FFFFFF',
      size: opt.size || 18,
      mono: opt.monoCols && opt.monoCols.includes(i)
    }))
  }))
  return new Table({
    width: { size: CONTENT_W, type: WidthType.DXA },
    columnWidths: ws,
    rows: [headerRow, ...bodyRows]
  })
}

function spacer(after = 80) {
  return new Paragraph({ spacing: { after }, children: [] })
}

function note(title, text, tone = 'info') {
  const map = {
    info: { fill: INFO_FILL, line: INFO_LINE },
    warn: { fill: WARN_FILL, line: WARN_LINE },
    ok: { fill: OK_FILL, line: OK_LINE }
  }
  const c = map[tone] || map.info
  const left = { style: BorderStyle.SINGLE, size: 18, color: c.line }
  const none = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' }
  return new Table({
    width: { size: CONTENT_W, type: WidthType.DXA },
    columnWidths: [CONTENT_W],
    rows: [new TableRow({
      cantSplit: true,
      children: [new TableCell({
        borders: { top: none, bottom: none, right: none, left },
        width: { size: CONTENT_W, type: WidthType.DXA },
        shading: { fill: c.fill, type: ShadingType.CLEAR },
        margins: { top: 100, bottom: 100, left: 160, right: 140 },
        children: [
          new Paragraph({
            spacing: { after: 30, line: 280 },
            children: [tr(title, { bold: true, size: 20, color: c.line })]
          }),
          new Paragraph({
            spacing: { after: 0, line: 290 },
            children: [tr(text, { size: 20 })]
          })
        ]
      })]
    })]
  })
}

const children = []

// ================= 封面 =================
children.push(spacer(900))
children.push(new Paragraph({
  alignment: AlignmentType.CENTER,
  spacing: { after: 180 },
  children: [tr('PLC-MES 对接错误处理手册', { size: 44, bold: true, color: NAVY })]
}))
children.push(new Paragraph({
  alignment: AlignmentType.CENTER,
  spacing: { after: 500 },
  children: [tr('1#工作站 · DB73 · 清洗一线 / 清洗二线 / 面层二层', { size: 26, color: BLUE })]
}))
children.push(new Paragraph({
  alignment: AlignmentType.CENTER,
  spacing: { after: 700 },
  children: [tr('现象定位 · 握手判读 · 报错索引 · 现场取证', { size: 21, color: '7F7F7F' })]
}))

const coverWs = colWidths([2, 5])
children.push(new Table({
  width: { size: CONTENT_W, type: WidthType.DXA },
  columnWidths: coverWs,
  rows: [
    ['文档版本', 'V1.1（补入 2026-11-28～12-06 实际故障与报错记录）'],
    ['编制日期', '2026-12-06'],
    ['适用对象', 'PLC / 电气调试、MES 实施与运维、现场联调人员'],
    ['覆盖范围', '1#工作站（OP01，DB73）；2#～4#站不在本版范围内'],
    ['编制依据', 'PLC-MES 交互点表模板 261116(1)、优耐特 MES 点表、1#工作站接口文档、点表字段说明、MES 系统配置记录、MES 业务脚本反编译结果、2026-11-28～12-06 现场工作日志/会话故障记录与知识库'],
    ['使用说明', '文中【已确认】表示资料或代码可相互印证；【待核对】表示现场尚未验证或资料存在冲突，必须以冻结版点表、PLC 程序和 MES 实际配置为准，不得直接据此改地址或写 PLC。']
  ].map((r, i) => new TableRow({
    cantSplit: true,
    children: [
      cell(r[0], coverWs[0], { fill: LIGHT_BLUE, bold: true, size: 20 }),
      cell(r[1], coverWs[1], { size: 20 })
    ]
  }))
}))
children.push(spacer(500))
children.push(new Paragraph({
  alignment: AlignmentType.CENTER,
  children: [tr('内部技术资料 · 修改 PLC 点位或执行写值操作前必须确认现场影响', { size: 18, color: RED })]
}))
children.push(new Paragraph({ children: [new PageBreak()] }))

// ================= 一、快速定位 =================
children.push(h1('一、快速定位：先判断问题出在哪一层'))
children.push(p('PLC-MES 对接问题表面上都表现为“没有反应”，但可能发生在网络、采集、握手、业务校验、写回五个完全不同的层面。不要一上来就改点表或手动置位，按下面顺序逐层排除。'))

children.push(h2('1.1 五步定位法'))
children.push(num('看物理网络：PLC 与 MES 服务器是否互通，是否连错办公网 / PLC 网。Windows 可用 ping <PLC_IP>，再用 Test-NetConnection <PLC_IP> -Port 102 检查 S7 端口。'))
children.push(num('看采集质量：对应标签是否 Good、更新时间是否在变化。Bad 或时间戳为 0001-01-01 表示没有采到，不是数值 0。'))
children.push(num('看请求握手：PLC 是否真正置位并保持？挂钩号、线号、RFID 码是否在触发同时已经写好？MES 的 Done / 响应位有没有变化？'))
children.push(num('看业务处理：任务流实例是否存在并启用，配置是否完整，挂钩是否绑定 RFID、是否有产品、工艺路线和参数是否齐全，业务日志是否记录了失败原因。'))
children.push(num('看写回到达：MES 标签 Good 只能证明“读”正常，不能证明“写”到了 PLC。必须在 PLC 在线监控中直接读 Done 位和参数区，确认 MES 写回是否真正到达。'))

children.push(h2('1.2 现象 → 优先检查项速查表'))
children.push(table(
  ['现场现象', '最先检查', '责任侧 / 方向'],
  [
    ['全部 OP01_* 标签都是 Bad', '网络、PLC IP、机架/槽号、S7 端口 102、采集设备是否启用、是否连错网段', '网络 / 采集设备'],
    ['只有某一组地址 Bad 或异常', '该组地址、数据类型、字节重叠、DB73 是否下载、是否优化块、标签 Block/Register 是否填错', '点表 / PLC 程序'],
    ['标签 Good，但值一直不变', 'PLC 是否真的动作；采集周期或变化上报；用 PLC 直连值对比', 'PLC / 采集'],
    ['RFID 触发后 MES 无响应', '先看 Normal；Normal=0 先查读头硬件；Normal=1 再看 Quality、RFID 码、绑定和 rfid_recognize 实例', '硬件 / 采集 / MES 业务'],
    ['请求参数 Trigger=1，Done 一直为 0', 'req_param 实例是否建立并启用；触发/反馈/挂钩/线体/放料线/层标签/状态标签/机械臂编码是否完整；查任务流运行日志', 'MES 配置 / 业务'],
    ['MES 已回 Done，PLC 说没收到', 'PLC 直连读 Done；写权限、地址方向、数据类型、是否被 PLC 程序或其他程序覆盖', 'MES 写回 / PLC 程序'],
    ['允许取料 State=0 或 2', '0=无产品；2=有产品但不允许取。查挂钩挂载、产品状态、工艺路线、当前工序/层、产线工序配置', 'MES 业务数据'],
    ['取料/放料完成后 MES 没有日志', '对应 pick_op / feed_op 实例与必填标签；PLC 是否同时上报线号和挂钩号；查 line_circulation_log', 'MES 配置 / 业务'],
    ['动作记录挂错线或挂错钩', '取料先看是哪个 Trigger / 配置行；放料再看 DB99 取料线号，并核对 DB100、DB102 / DB104 挂钩号和 feed_op 配置', 'PLC 信号位 / 数据 / 配置'],
    ['保存机械臂配置后仍不执行', '保存接口返回的 instances.warnings；是否提示缺字段、缺标签、数据库缺列、编码重复；实例是否启用', 'MES 配置'],
    ['上料/下线无响应', 'feed_check / out_op 配置及必填项；确认实际使用哪一组上料地址；挂钩与产品绑定是否成功', 'MES 业务 / PLC 程序']
  ],
  [3, 6, 2.4]
))

children.push(h2('1.3 四个最容易误判的地方'))
children.push(note('误判 1：把 Bad 当成 0', 'Bad、无值、更新时间 0001-01-01 都表示通信或采集异常，不能参与业务判断，更不能据此认为“PLC 没有请求”。', 'warn'))
children.push(spacer(60))
children.push(note('误判 2：标签导入成功就认为通信成功', '导入只是在 MES 实时库中建立了标签记录。必须回读名称、类型、地址、块号，并确认当前值、Quality 和更新时间。', 'warn'))
children.push(spacer(60))
children.push(note('误判 3：MES 页面显示 Good 就认为写 PLC 成功', 'Good 通常只代表采集链路正常。写回是否到达，唯一可靠的证据是 PLC 侧直接监控 Done 位和 MES 下发的数据区。', 'warn'))
children.push(spacer(60))
children.push(note('误判 4：RFID 失败就改 Normal 位', 'Normal=0 是 PLC 在报告“本次未识别到 RFID”。手动置 1 会掩盖读头、天线、标签、位置或供电问题，并可能让后续挂钩绑定全部错位。', 'warn'))

// ================= 二、对接模型 =================
children.push(h1('二、对接模型、握手规则与真实业务配置'))
children.push(h2('2.1 数据链路'))
children.push(...code([
  'PLC（S7-1200，DB73）',
  '  ⇅  S7 / 采集驱动',
  'MES 实时数据库（OP01_* 标签，Quality / Time / Value）',
  '  ⇅  IoTEdge / RTDB（gRPC + Protobuf，MES 服务器内部）',
  'MES 任务流实例（rfid_recognize / req_param / pick_op / feed_op / out_op / feed_check）',
  '  ⇅',
  '业务数据库（挂钩、RFID 绑定、产品、工艺路线、生产记录、循环日志）'
]))
children.push(p('现场排查时应沿这条链路逐段取证。只看 MES 业务页面，无法区分“PLC 没发”“没采到”“任务流没跑”“业务校验拒绝”“写回没到”这五种情况。'))

children.push(h2('2.2 标准握手时序'))
children.push(p('RFID、请求参数、取料、放料、上料、下线均按“请求保持—处理应答—双方复位”的方式交互：'))
children.push(...code([
  '① PLC 写好业务数据（RFID码 / 挂钩号 / 线号等）',
  '② PLC 置 Trigger = 1，并保持，不能只发一个扫描周期的短脉冲',
  '③ MES 读到 Trigger，执行校验和业务处理',
  '④ MES 写回结果数据（挂钩号 / 层 / 状态 / 程序号 / 频率等），再置 Done = 1',
  '⑤ PLC 看到 Done=1 后，读取结果并清 Trigger = 0',
  '⑥ MES 看到 Trigger=0 后清 Done = 0，本次交互结束'
]))
children.push(bullet('Trigger 和业务数据必须在同一次请求中有效；不要只置触发而忘记写挂钩号或线号。'))
children.push(bullet('禁止 PLC 用短脉冲触发，也禁止 MES 未等 Trigger 清零就提前撤掉 Done。'))
children.push(bullet('超时时间、异常时是否回 Done、报警后如何复位，需由 PLC 与 MES 双方在联调时确认并写入程序；本手册不把未确认的超时值当成既定规则。'))
children.push(bullet('不要在双方仍处于 Trigger=1 / Done=1 的状态下直接手动强置多个位，否则可能造成重复记录或状态机卡死。'))

children.push(h2('2.3 心跳方向'))
children.push(p('OP01_Heart（DB73.DBX0.0）是 MES → PLC 的心跳，由 MES 每秒翻转一次，用来表示 MES 在线；它不是 PLC 发给 MES 的心跳。若该位不翻转，应查 MES 服务和任务流运行状态，而不是先查 PLC 采集。'))

children.push(h2('2.4 关键纠正：Request1～4 不是固定的产线编号'))
children.push(note('不要按“Request1=某条线、Request2=某条线”去推断', '反编译的机械臂配置保存脚本明确显示：RFID、请求参数、取料、放料等动作使用哪些 Trigger、Done、挂钩、层、状态标签，全部来自数据库表 prod_arm_op_config 的配置，并在保存时同步生成对应任务流实例。Request1～4 只是四组可用的参数请求通道，具体哪一组服务哪条线，必须查实际配置，不能按编号猜。', 'warn'))
children.push(p('每种配置类型与任务流的对应关系如下（来自 casting_arm-op-config-save.js）：'))
children.push(table(
  ['配置类型', '任务流编码', '实例使用的主要变量', '说明'],
  [
    ['RFID', 'rfid_recognize', 'triggerTag, feedbackTag, rfidTag, rfidStatusTag, lineId, hookNoTag', 'RFID 识别、查绑定、回挂钩号'],
    ['REQUEST', 'req_param', 'triggerTag, feedbackTag, lineId, hookTag, placeLineIds, armCode, execCode, layerTag, pickStateTag', '请求产品参数、放料线、允许取料状态'],
    ['PICK', 'pick_op', 'triggerTag, feedbackTag, lineId, placeLineIds, hookTag', '取料完成记录'],
    ['FEED', 'feed_op', 'triggerTag, feedbackTag, takeTypeTag, placeLineId, takeHookTag, placeHookTag, armCode', '放料完成记录'],
    ['OUT', 'out_op', 'triggerTag, feedbackTag, lineId, hookTag', '下线 / 出库'],
    ['FEED_IN', 'feed_check', '触发标签, 反馈标签, 线体id, 挂钩编码', '上料校验']
  ],
  [1.4, 2.1, 5.2, 2.4]
))
children.push(p('任务流实例编码规则为 ARM{机械臂Id}_{配置行编码}；行编码留空时按线体 Id 生成。例如机械臂 Id 为 1、行编码为 L2，则实例编码为 ARM1_L2。排查时应先在“机械臂配置”中找到对应行，再用该编码找任务流实例和运行日志。'))

// ================= 三、1#站已确认绑定 =================
children.push(h1('三、1#工作站已确认的产线与点位绑定'))
children.push(note('本章只列有资料或现场配置记录支撑的对应关系。Request 组、部分上料/下线地址等仍以实际配置和 PLC 程序为准。', 'info'))

children.push(h2('3.1 三条产线的对应关系【已确认】'))
children.push(table(
  ['产线', 'RFID 读头', '输送线状态', '出料口挂钩', '该线放料完成信号'],
  [
    ['1号线 · 清洗一线', 'RFID2', 'OP01_Line1_State（DB118）', 'OP01_Up_Bar（DB108）', 'OP01_Feeding2_Trigger（DBX98.4）'],
    ['2号线 · 清洗二线', 'RFID3', 'OP01_Line2_State（DB119）', 'OP01_Up2_Bar（DB164）', 'OP01_Feeding1_Trigger（DBX98.3）'],
    ['3号线 · 面层二层', 'RFID1', 'OP01_Line3_State（DB161）', 'OP01_RFID1_Bar（DB42，资料同时用于取料口）', 'OP01_Feeding3_Trigger（DBX160.2）']
  ],
  [2.1, 1.3, 2.4, 2.8, 2.8]
))
children.push(p('注意：清洗一线对应的是“放料2 / Feeding2”，清洗二线对应的是“放料1 / Feeding1”，编号与线名并不是直观的 1 对 1。现场核对时不要按名称想当然。'))

children.push(h2('3.2 取放组合与取料信号映射（2026-12-05 日志确认）'))
children.push(note('以下映射是 2026-12-05 晚根据 MES 实际配置、点表和运行日志交叉确认的当时状态', '取料来源按“哪一个 Trigger 位”区分，而不是按 Request 组号或现场“一取/二取”的叫法推断。若后续修改过程序或 prod_arm_op_config，必须重新核对。', 'warn'))
children.push(table(
  ['组合 / 产线', '含义', '取料完成 Trigger → MES Done（当时配置）'],
  [
    ['1-3 / 清洗二线 → 面层二层', '一取 → 三放', 'PickMaterial3：DBX160.0 → DBX160.4。曾误用 PickMaterial1 / DBX98.1，导致被识别成面层取料'],
    ['2-3 / 清洗一线 → 面层二层', '二取 → 三放', 'PickMaterial2：DBX98.2 → DBX106.1'],
    ['3-3 / 面层二层内部', '三取 → 三放', 'PickMaterial1：DBX98.1 → DBX106.0；放料使用 Feeding3：DBX160.2 → DBX160.6']
  ],
  [2.6, 2.6, 6.0],
  { monoCols: [2], size: 17 }
))
children.push(p('现场同时确认：取料侧按各行配置的触发标签区分来源；放料侧还会通过 DB99 取料线号判断来源。DB99、DB100、DB102、DB104 必须与实际动作一起记录。会话摘要中曾把取料触发标签写成 pick_line_tag，但保存脚本里 pick_line_tag 属于 FEED 配置；具体字段名应以 prod_arm_op_config 实际行和 feed_op 实例变量为准。'))

children.push(h2('3.3 RFID 地址速查【已确认】'))
children.push(table(
  ['读头 / 用途', 'Trigger（PLC→MES）', 'Normal（1正常/0失败）', 'RFID 码（12字节）', 'MES Done', '挂钩号 Bar', '允许取料 Allow'],
  [
    ['RFID1 · 面层二层', 'DBX27.0', 'DBX27.1', 'DB28', 'DBX40.0', 'DB42（INT）', 'DBX44.0'],
    ['RFID2 · 清洗一线', 'DBX44.1', 'DBX44.2', 'DB46', 'DBX58.0', 'DB60（INT）', 'DBX62.0'],
    ['RFID3 · 清洗二线', 'DBX62.1', 'DBX62.2', 'DB64', 'DBX76.0', 'DB78（模板 BYTE / MES Int16）', 'DBX80.0'],
    ['RFID4 · 当前未使用', 'DBX80.1', 'DBX80.2', 'DB82', 'DBX94.0', 'DB96（模板 BYTE / MES Int16）', 'DBX98.0']
  ],
  [2.3, 1.6, 2.0, 1.7, 1.4, 2.5, 1.8],
  { monoCols: [1, 2, 3, 4, 5, 6], size: 17 }
))
children.push(bullet('RFID 码为 BYTE[0…11]，MES 侧通常按长度 12 的字符串处理；核对时要看完整 EPC，而不是只看后几位。'))
children.push(bullet('RFID3 / RFID4 的挂钩号在模板中为 BYTE，而 MES 当前按 Int16 录入，存在 2 字节长度差异。已知悉并暂不强制统一；排查地址重叠、读到相邻字节或类型错误时必须考虑这一点。'))

children.push(h2('3.4 取料 / 放料公共数据与 1、2 路反馈【已确认】'))
children.push(table(
  ['地址', 'MES 标签（省略 OP01_）', '方向', '含义 / 取值'],
  [
    ['DBX98.1', 'PickMaterial1_Trigger', 'PLC→MES', '1=取料1完成；2026-12-05 实际配置映射为面层二层取料'],
    ['DBX98.2', 'PickMaterial2_Trigger', 'PLC→MES', '1=取料2完成；2026-12-05 实际配置映射为清洗一线取料'],
    ['DBX98.3', 'Feeding1_Trigger', 'PLC→MES', '1=放料1操作完成（清洗二线）'],
    ['DBX98.4', 'Feeding2_Trigger', 'PLC→MES', '1=放料2操作完成（清洗一线）'],
    ['DB99', 'Feeding_Line', 'PLC→MES', '取料线 / 取料类型：1=取料1，2=取料2；0=无'],
    ['DB100', 'Feeding_Line_No', 'PLC→MES', '放料线编号：1=放料1，2=放料2，3=放料3；以程序为准'],
    ['DB102', 'PickMaterial_Code', 'PLC→MES', '取料挂钩号'],
    ['DB104', 'Feeding_PrevBar', 'PLC→MES', '放料挂钩号'],
    ['DBX106.0', 'PickMaterial1_Done', 'MES→PLC', '响应取料1完成'],
    ['DBX106.1', 'PickMaterial2_Done', 'MES→PLC', '响应取料2完成'],
    ['DBX106.2', 'Feeding1_Done', 'MES→PLC', '响应放料1完成'],
    ['DBX106.3', 'Feeding2_Done', 'MES→PLC', '响应放料2完成']
  ],
  [1.4, 4.0, 1.6, 4.2],
  { monoCols: [0] }
))

children.push(h2('3.5 面层 3、4 路取放地址【已确认地址，使用组待核对】'))
children.push(table(
  ['地址', 'MES 标签（省略 OP01_）', '方向', '说明'],
  [
    ['DBX160.0', 'PickMaterial3_Trigger', 'PLC→MES', '1=取料3完成；2026-12-05 实际配置映射为清洗二线取料'],
    ['DBX160.1', 'PickMaterial4_Trigger', 'PLC→MES', '1=取料4操作完成'],
    ['DBX160.2', 'Feeding3_Trigger', 'PLC→MES', '1=放料3操作完成，面层'],
    ['DBX160.3', 'Feeding4_Trigger', 'PLC→MES', '1=放料4操作完成'],
    ['DBX160.4', 'PickMaterial3_Done', 'MES→PLC', '响应取料3完成'],
    ['DBX160.5', 'PickMaterial4_Done', 'MES→PLC', '响应取料4完成'],
    ['DBX160.6', 'Feeding3_Done', 'MES→PLC', '响应放料3完成'],
    ['DBX160.7', 'Feeding4_Done', 'MES→PLC', '响应放料4完成']
  ],
  [1.6, 4.2, 1.6, 3.8],
  { monoCols: [0] }
))
children.push(p('模板把 160.x 误写成 “DB73.DBXDBX160.x”，实际就是 DBX160.x。该笔误只用于帮助理解，不得直接修改冻结版模板；如需更正应先走双方确认。'))

children.push(h2('3.6 请求参数四组地址【地址已确认；组与线体的对应待核对】'))
children.push(table(
  ['组别', 'Trigger / Done', '挂钩号 Bar', '参数区起始', '模板语义（按字节顺序）'],
  [
    ['组1 Request1', '120.0 / 120.1', '126（INT）', '121～124', '121 放料信息；122 产品信息；123 程序号；124 频率'],
    ['组2 Request2', '128.0 / 128.1', '134（INT）', '129～132', '129 放料信息；130 产品信息；131 程序号；132 频率'],
    ['组3 Request3', '136.0 / 136.1', '142（INT）', '137～140', '137 放料信息；138 产品信息/允许取料；139 程序号；140 频率'],
    ['组4 Request4', '144.0 / 144.1', '150（INT）', '145～148', '145 产品当前层；146 放料信息/允许取料；147 程序号；148 频率']
  ],
  [1.8, 2.2, 1.8, 1.8, 5.0],
  { monoCols: [1, 2, 3], size: 17 }
))
children.push(bullet('放料信息：0=无放料信息；1～15=放到 1～15 号线；99=未指定放几号线。'))
children.push(bullet('组1 / 组2 的产品信息：0=无产品；1=有产品允许取料；2=有产品不允许取料。'))
children.push(bullet('组3 / 组4 的“允许取料”：资料写 0=不允许取料，1=有产品允许取料；与组1/2 的三态含义不同，不能混用。'))
children.push(bullet('组3 的 137/138、组4 的 145/146 在模板与 MES 命名（Layer / State）之间存在语义差异，必须按 PLC 程序和实际动作确认，不能只看 MES 字段名。'))
children.push(bullet('频率缩放资料存在 “##.##” 与整数倍两种表述；温度、湿度通常按 ##.# 除以 10。具体缩放以该点位说明和联调实测为准。'))

children.push(h2('3.7 上料与下线地址【两组上料，哪组在用待核对】'))
children.push(table(
  ['动作', 'Trigger（PLC→MES）', '挂钩号', 'Done（MES→PLC）'],
  [
    ['上料第1组', 'DBX112.1（Up_Trigger）', 'DB108（Up_Bar）', 'DBX112.2（Up_Done）'],
    ['上料第2组', 'DBX166.0（Up2_Trigger；点表当前值也写作 DB166）', 'DB164（Up2_Bar）', 'DBX166.1（Up2_Done）'],
    ['下线', 'DBX112.4（Offline_Trigger）', 'DB110（Offline_Bar）', 'DBX112.0（Offline_Done / PC处理完成）']
  ],
  [2.0, 3.7, 2.6, 3.4],
  { monoCols: [1, 2, 3], size: 17 }
))
children.push(p('两组上料同时存在于点表和 MES 中，但现场实际使用哪一组由 PLC 程序决定。未确认前不要同时启用两组触发，也不要把一组的地址直接改成另一组。'))

// ================= 四、错误字典 =================
children.push(h1('四、对接错误现象与处理方法'))
children.push(p('本章按“网络采集 → 标签导入 → 握手时序 → RFID → 请求参数 → 取放料 → 上下线 → 任务流”分类。每条都按“怎么判断、查什么、怎么处理”的顺序说明。涉及写值、删除标签、改数据库结构的操作，必须先备份并确认对生产的影响。'))

children.push(h2('4.1 网络与采集类'))
children.push(h3('E01 全部标签 Bad，或更新时间为 0001-01-01'))
children.push(bullet('含义：MES 从未采到或当前采集失败，不是数值 0。'))
children.push(bullet('检查：MES 到 PLC 的网络是否连通；是否 ping 错网卡 / 网段；PLC IP、机架号、槽号、驱动参数是否正确；S7 端口 102 是否可达；采集设备是否启用；PLC 是否允许 PUT/GET 或相应通信资源。'))
children.push(bullet('处理：先恢复单设备通信，再看点值。不要在 Bad 状态下用页面写值或让 PLC 动作，以免把“通信异常”误判成“无产品 / 不允许取料”。'))

children.push(h3('E02 只有一组或某几个点异常，其他点正常'))
children.push(bullet('检查：该组地址和数据类型；INT/WORD 占 2 字节、BYTE[0…11] 占 12 字节，是否与相邻点重叠；DB73 是否已经下载到 PLC；DB 块是否为非优化访问；MES 的 BlockNumber 是否为 73、RegisterAddress 是否去掉 DB73.DBX 前缀。'))
children.push(bullet('地址写法：DB73.DBX44.1 → 44.1；DB73.DBX44.0 → 44（小数为 0 时省略）；DB73.DBX44 的 BYTE/INT 也从 44 开始。'))
children.push(bullet('处理：以冻结版点表和 PLC 交叉参考为准，修正后重新回读 Value / Quality / Time。发现模板疑似笔误时先找 PLC 侧确认，不直接改模板。'))

children.push(h3('E03 标签 Good，但值长期不变'))
children.push(bullet('可能原因：PLC 确实没有动作；采集周期或变化上报未刷新；地址指到了未被程序更新的变量；MES 读到的是另一个 PLC / 另一个数据块。'))
children.push(bullet('处理：在 PLC 在线监控中同时观察同一地址并触发一次实际动作。若 PLC 值变化而 MES 不变，问题在采集；若 PLC 也不变，问题在 PLC 程序或现场条件。'))

children.push(h3('E04 IP 地址或网络规划不一致'))
children.push(bullet('现状：资料中存在两套 1# PLC 地址：操作手册示例为 192.168.2.10，点表网络信息为 192.168.2.31。'))
children.push(bullet('处理：以设计方冻结的 IP 表和现场实测为准，不能凭任一文档直接改 PLC 或 MES 设备地址。双网口服务器要区分办公网与 PLC 网；改网络配置前必须有快照和回滚方案。'))

children.push(h2('4.2 标签导入与数据类型类'))
children.push(h3('E05 导入报 “Duplicate tag not allowed ...”'))
children.push(bullet('含义：标签 Name 全局唯一，导入时按 Name 逐行创建，同名标签已存在。'))
children.push(bullet('处理：先按名称查重，确认是重复导入还是需要修改原有点。不要反复重试整份文件；如需重建，先备份并确认删除影响。'))

children.push(h3('E06 新增行导入后 Id / ProjectId 异常，或类型无法修改'))
children.push(bullet('规则：新增标签的 Excel 必须删除或清空 Id、ProjectId 等已有记录标识；复制新增行时必须整行复制同类型。'))
children.push(bullet('限制：数据类型保存后在 MES 侧通常不可修改；同名不同类型不能直接覆盖，只能人工确认后删除重建或按专用流程处理。'))
children.push(bullet('验证：导入成功后回读名称、类型、地址、块号，再检查当前值、Quality 和更新时间。'))

children.push(h3('E07 模板笔误或类型差异导致“地址对不上”'))
children.push(bullet('已知：160.x 在模板中写成 DBXDBX160.x；2#工作站列出现 DBX1208.0（疑似 128.0），后者不在 1#站范围，未确认前不得自动改。'))
children.push(bullet('已知：RFID3/4 挂钩号模板 BYTE、MES 为 Int16；部分标签在 MES 中的名称（Start/End、Layer/State）与模板“保留 / 放料信息 / 当前层”等说明不完全一致。'))
children.push(bullet('处理：建立“模板地址—MES 标签—PLC 程序符号”三列对照，由 PLC 与 MES 双方签字确认；不要按名称相似就批量修正。'))

children.push(h2('4.3 握手与时序类'))
children.push(h3('E08 PLC 的 Trigger=1，MES 的 Done 始终为 0'))
children.push(num('先看该标签 Quality 和更新时间。Bad 按 E01/E02 处理。'))
children.push(num('确认 PLC 触发的是 MES 配置里的 trigger_tag，而不是另一组未启用的地址。'))
children.push(num('确认该配置行已生成对应任务流实例且处于启用状态；保存配置时返回的 warnings 必须逐条看完。'))
children.push(num('查任务流运行记录和业务日志，确认是否被“无产品、未绑定、缺工艺路线、缺参数、线体不匹配”等校验拦截。'))
children.push(num('若任务流正在执行但耗时很长，观察是否卡在数据库、RFID 查询或写标签步骤；不要立刻重复触发。'))

children.push(h3('E09 MES 显示 Done=1，但 PLC 侧没有收到或没有动作'))
children.push(bullet('MES 的 Good 只保证采集读正常；必须在 PLC 在线监控中直接读 Done 地址和下发参数区。'))
children.push(bullet('若 PLC 也读不到 1：检查 MES 写值是否成功、写方向是否正确、地址/类型是否匹配、是否有其他任务流或页面在覆盖该点、PLC 程序是否把该地址用作只读或被其他逻辑复位。'))
children.push(bullet('若 PLC 能读到 1 但不动作：问题在 PLC 程序互锁、机器人状态、输送线条件或动作许可，不应继续查 MES 接口。'))

children.push(h3('E10 PLC 已清 Trigger，MES 的 Done 长期不复位'))
children.push(bullet('检查任务流是否在写 Done 后异常中断，或复位步骤没有执行；查看该实例最近一次运行日志的 steps / executeLog。'))
children.push(bullet('确认没有第二个实例仍持有同一组 trigger/feedback 标签。多个实例同时监听同一点会互相覆盖或反复处理。'))
children.push(bullet('复位前先确认现场动作已经结束，再按双方约定的安全方式处理；不要同时强置 Trigger 和 Done。'))

children.push(h3('E11 重复记录、重复动作或状态来回跳'))
children.push(bullet('检查 PLC 是否在 Done 未到时反复产生触发，或 Trigger 清零时间过短导致 MES 漏读 / 重读。'))
children.push(bullet('检查同一机械臂同一配置类型是否存在重复行、多个任务流实例监听同一标签。'))
children.push(bullet('用 line_circulation_log 的时间、挂钩号、动作类型和 log_id 对照任务流运行次数，判断是 PLC 重复请求还是 MES 重复执行。'))

children.push(h2('4.4 RFID 识别与绑定类'))
children.push(h3('E12 Normal=0：本次 RFID 识别失败'))
children.push(bullet('Normal 地址：RFID1=DBX27.1，RFID2=DBX44.2，RFID3=DBX62.2，RFID4=DBX80.2。'))
children.push(bullet('这是 PLC / 读头侧给出的失败结果。单个读头异常优先查天线、读头、电子标签、标签位置、供电和干扰；全部读头异常再查 PLC 通信或识别流程。'))
children.push(bullet('不要手动把 Normal 改成 1 来“让流程继续”，否则 MES 可能把错误或空 EPC 绑定到挂钩。'))

children.push(h3('E13 Normal=1、RFID 码有值，但 MES 不回挂钩号 / Done'))
children.push(bullet('核对 12 字节 RFID 码是否完整、是否为当前挂钩的 EPC；确认 MES 读到的字符串与扫描枪 / 写入表中的 EPC 一致。'))
children.push(bullet('查该 EPC 是否存在于对应产线的挂钩绑定中，是否重复、是否绑到了其他线；查 rfid_recognize 实例的 triggerTag、feedbackTag、rfidTag、rfidStatusTag、hookNoTag、lineId 是否完整。'))
children.push(bullet('若绑定存在但仍不处理，查该挂钩是否有产品、产品是否有工艺路线，以及任务流日志中的具体校验信息。'))

children.push(h3('E14 挂钩号返回错误、串钩或跨线'))
children.push(bullet('检查是否读头串读、相邻挂钩经过、RFID 与物理挂钩错位；检查 EPC 是否重复或绑定错线。'))
children.push(bullet('核对挂钩数据口径：清洗一线为 AC 前缀、清洗二线为 AD、面层为 BA、封浆层为 BD；历史数据中也存在 BD00090、异前缀杂散标签等特殊情况，不能仅凭前缀自动判定错误。'))
children.push(bullet('挂钩表写入规则：id 留空、挂钩号为不带前缀的数字、RFID 取清洗后的完整 EPC、不得重复。修改 Excel 前先备份，文件被占用时不要强行覆盖。'))

children.push(h2('4.5 请求参数类'))
children.push(h3('E15 保存了请求参数配置，但任务流实例没有建立'))
children.push(p('REQUEST 类型在保存时会校验以下必填项。缺任何一项，配置行可能已经入库，但不会创建 / 更新 req_param 实例，并在返回的 instances.warnings 中提示：'))
children.push(table(
  ['必填项', '对应配置 / 含义'],
  [
    ['trigger_tag', '请求参数触发标签'],
    ['response_tag', '请求参数反馈标签'],
    ['hook_tag', '挂钩号标签'],
    ['line_id', '关联线体，即取料线体'],
    ['feed_line_ids', '放料线体，可多选，但至少要有一个'],
    ['layer_tag', '放料线标签，MES 用来写“放到几号线”'],
    ['pick_state_tag', '取料状态标签，MES 用来写“是否允许取料”'],
    ['armCode', '机械臂编码；从 prod_arm 的 arm_code 取得，为空也不会同步实例']
  ],
  [2.6, 7.2]
))
children.push(p('如果返回“缺少……，未同步任务流实例”，补齐后重新保存该类型配置。保存接口会先删除该机械臂该类型的旧配置再整组插入，因此操作前要确认当前页面内容完整，避免把其他行漏掉。'))

children.push(h3('E16 提示“数据库缺少字段 layer_tag / pick_state_tag”'))
children.push(bullet('含义：数据库尚未接受相应变更，本次保存不会写放料线标签和取料状态标签。'))
children.push(bullet('处理：按系统提示先完成数据库结构变更，再重新保存请求参数配置；否则即使任务流建立，也可能无法正确下发目标线和允许取料状态。'))

children.push(h3('E17 State=0：无产品'))
children.push(bullet('组1/组2 的 0 表示无产品。查 PLC 上送的挂钩号是否正确，该挂钩是否有有效挂载记录、产品码是否存在、上料是否已完成。'))
children.push(bullet('如果现场认为“明明有产品”，优先核对挂钩号、产线和产品挂载记录，而不是直接改 State。'))

children.push(h3('E18 State=2：有产品但不允许取料'))
children.push(bullet('含义：MES 已查到产品，但工艺或当前状态不允许在该工位取料。'))
children.push(bullet('检查：产品工艺路线是否配置；当前工序 / 层是否正确；该工序是否配置了本产线；产品是否已经被取走 / 已放料；上一道工序是否完成；是否存在重复挂载或生产记录状态异常。'))
children.push(bullet('处理：依据任务流日志和 product_production_record、feed_hook_mount 等记录修正业务数据。不要为了让机器人动作而手动把 State 改成 1。'))

children.push(h3('E19 放料信息 / 当前层 / 程序号 / 频率不正确'))
children.push(bullet('放料信息应落在 0、1～15、99 的约定范围；目标线来自请求配置中的 placeLineIds 与工艺路线，不是按 Request 组别自动决定。'))
children.push(bullet('当前层优先参考该产品最后一条有放料时间的生产记录所对应的工序；无记录时才按工艺路线在本线体的最小工序号兜底。层数异常时应查生产记录，而不是只改显示值。'))
children.push(bullet('机器人程序号、浮砂频率来自产品 / 工序参数配置；若为 0 或空，检查产品参数和工序参数是否下发，以及频率缩放是否一致。'))

children.push(h3('E20 Request 组与实际线体对不上'))
children.push(bullet('不要根据 Request1/2/3 的编号推断产线。打开机械臂“请求参数”配置，核对每一行的 trigger_tag、line_id、feed_line_ids、layer_tag、pick_state_tag。'))
children.push(bullet('再到任务流实例中确认实例编码为 ARM{armId}_{code} 的实例正在运行。若现场改过程序或复制过配置，必须重新做一次“触发—挂钩号—参数区—Done”的单点验证。'))

children.push(h2('4.6 取料与放料反馈类'))
children.push(h3('E21 取料完成后 MES 不响应、不记录'))
children.push(bullet('PICK 必填：trigger_tag、response_tag、line_id（取料线体）、placeLineIds（放料线体）、hook_tag（挂钩标签）。缺一项就不会建立 pick_op 实例。'))
children.push(bullet('同时确认 PLC 在置完成位时，DB102 取料挂钩号以及 DB99 取料类型已经写好；如果使用其他配置标签，以该行 pick_op 的 hookTag 为准。'))
children.push(bullet('查该实例运行日志和 line_circulation_log，确认是未触发、未处理还是记录失败。'))

children.push(h3('E22 放料完成后 MES 不响应、不记录'))
children.push(p('FEED 必填项比取料更多，缺任何一项都可能只保存配置而不建立 feed_op 实例：'))
children.push(table(
  ['必填项', '对应 PLC 数据 / 含义'],
  [
    ['trigger_tag / response_tag', '放料完成触发与 MES 响应'],
    ['pick_line_tag', '取料类型标签，例如 DB99 Feeding_Line'],
    ['feed_line_id', '放料目标线体'],
    ['pick_hook_tag', '取料挂钩标签，例如 DB102'],
    ['feed_hook_tag', '放料挂钩标签，例如 DB104'],
    ['armCode', '机械臂编码']
  ],
  [3.1, 6.7]
))
children.push(bullet('若 MES 有记录但线或钩不对，重点核对 DB99 / DB100 的编号含义、DB102 / DB104 的值，以及 feed_op 实例中的 takeTypeTag、placeLineId、takeHookTag、placeHookTag 是否与实际一致。'))

children.push(h3('E23 清洗一线 / 二线 / 面层放料信号混淆'))
children.push(table(
  ['实际产线', '放料完成 Trigger', 'Done', '备注'],
  [
    ['清洗一线', 'DBX98.4 / Feeding2_Trigger', 'DBX106.3 / Feeding2_Done', '名称是 Feeding2，不要与“一号线”混淆'],
    ['清洗二线', 'DBX98.3 / Feeding1_Trigger', 'DBX106.2 / Feeding1_Done', '名称是 Feeding1，不要与“二号线”混淆'],
    ['面层二层', 'DBX160.2 / Feeding3_Trigger', 'DBX160.6 / Feeding3_Done', '使用 160.x 第二组地址']
  ],
  [2.2, 3.7, 3.4, 3.6],
  { monoCols: [1, 2], size: 17 }
))

children.push(h3('E24 取放料完成后，产品状态或层没有更新'))
children.push(bullet('MES 不只是回一个 Done，还会写循环日志、更新挂载 / 生产记录。若 Done 正常但业务状态没变，查该次动作的业务日志 result、message 和 log_id。'))
children.push(bullet('在“产线监控 → 日志 → 任务流执行过程”中，可用 log_id 反查 out_op、feed_op、pick_op、rfid_recognize、req_param、feed_check 六类任务流的运行步骤和 executeLog。'))
children.push(bullet('如果提示找不到任务流记录，可能是外部程序直接写入业务日志，或运行日志已超过保留期；这不等于 PLC 信号没有到。'))

children.push(h2('4.7 上料与下线类'))
children.push(h3('E25 上料有 Trigger 但无 Done，或绑定失败'))
children.push(bullet('FEED_IN 必填：trigger_tag、response_tag、line_id、hook_tag。确认 feed_check 实例已建立并启用。'))
children.push(bullet('核对 Up_Bar / Up2_Bar 与 Trigger 是否属于同一组；上料产品、挂钩和 RFID 数据是否完整。'))
children.push(bullet('若现场使用第 2 组上料（DB164 / DB166.0 / DB166.1），不要误盯第 1 组 DB108 / DB112.1 / DB112.2。'))

children.push(h3('E26 下线无响应，或下线后挂钩仍被占用'))
children.push(bullet('OUT 必填：trigger_tag、response_tag、line_id、hook_tag；确认 out_op 实例存在。'))
children.push(bullet('下线地址为 DBX112.4、DB110、DBX112.0。若 Done 已回但状态未释放，查下线业务日志和挂钩占用记录，确认是否重复下线、产品码不匹配或后续事务失败。'))

children.push(h2('4.8 配置保存与任务流类'))
children.push(h3('E27 保存提示“编码在本机械臂的该类操作配置中重复”'))
children.push(bullet('规则：同一机械臂、同一 config_type 内，行编码 code 不可重复；不同机械臂之间允许重复。'))
children.push(bullet('处理：为同一臂的每条 RFID / REQUEST / PICK / FEED 行设置唯一编码。编码也是任务流实例名的一部分，随意改动会生成新的实例编码，并影响历史运行记录的关联。'))

children.push(h3('E28 配置保存成功，但 instances 中出现 created / updated 之外的警告'))
children.push(bullet('保存接口返回 {success, count, instances:{created, updated, removed, warnings}}。success=true 只代表配置表保存成功，不代表所有任务流实例都已同步成功。'))
children.push(bullet('必须逐条处理 warnings：字段不全、实例编码重复、移除 / 新建 / 更新实例失败、数据库缺列等。处理后重新保存并确认对应实例为启用状态。'))

children.push(h3('E29 实例被手动删除或修改后如何恢复'))
children.push(bullet('通过机械臂配置页面重新保存该类型配置。脚本对已登记实例执行原地更新；若更新失败（例如实例已被删除），会补建实例；新建实例默认启用。'))
children.push(bullet('不要只直接改数据库而不同步任务流实例，否则“页面配置”和“实际运行的实例参数”可能不一致。'))

// ================= 五、历史实际错误案例 =================
children.push(h1('五、历史实际错误案例复盘（2026-11-28～12-06）'))
children.push(note('本章不是通用推测，而是从现场工作日志和历史会话记录中逐项找回的真实问题', '每条尽量保留报错原文、当时证据、判断结论和后续纠正。历史结论中若存在“当时认为”与“后来确认”不一致，会明确标出；没有证据证明已经修复的，不写成已修复。', 'info'))

children.push(h2('5.1 案例快速索引'))
children.push(table(
  ['编号 / 时间', '实际错误或现象', '最终定位 / 关键教训'],
  [
    ['H01 · 11-29 / 12-01', 'Duplicate tag not allowed OP01_Station_Type', '重复导入已存在点位，不是库内真的有两条同名记录'],
    ['H02 · 12-01', '大量点位从未收到数据；房间温度小数位显示错误', '当时使用模拟驱动；采集未通和数值缩放是两类问题'],
    ['H03 · 12-01', '2#标签拼写错误、3#全部绑定1#点位、封浆层配置缺失', '产线配置复制后未核对，不能凭 OP01_ 前缀判断归属'],
    ['H04 · 12-03', '第二组上料地址变更；模板出现 DBXDBX、DBX1208.0', '以新版模板同步 166.x / 164；疑似笔误必须先确认'],
    ['H05 · 11-28', '面层挂钩表被写成一线副本；二线挂钩缺号', 'RFID 基础数据错误会直接表现为识别、绑定和串钩问题'],
    ['H06 · 12-05 上午', '没有待取料的工序', 'route-step-lines 未匹配当前产线 / 工序；同时存在清洗线误触发取料'],
    ['H07 · 12-05 上午', '没有找到待放料的工序记录', '与 H06 同源；但“补清洗线工艺绑定”不能替代对误触发的纠正'],
    ['H08 · 12-05 13:30', '本组有产品不能放到面层二层，整组取消放料，产品仍在清洗一线174号挂钩', '当时判断同组有产品未配置面层二层路线，导致整组放料被取消'],
    ['H09 · 12-05 晚', '没有待放料的取料组；面层二层24号挂钩没有待放料的取料组', '前置取料失败，未创建在途取料组；放料报错是连锁反应'],
    ['H10 · 12-05 20:07～20:38', '清洗二线取料被记成面层二层，随后取放料连续失败', '清洗二线误用 DBX98.1 / PickMaterial1，应使用 DBX160.0 / PickMaterial3；机器人程序号与完成位映射未对齐'],
    ['H11 · 12-05 21:01', '取料、放料线别混乱；多项配置疑点', '取料与放料是两套独立的线别识别机制；地址整数/小数格式不统一当时仅列为疑点'],
    ['H12 · 12-05', '部分挂钩 RFID 识别失败', 'Normal=0 优先查读头、标签和位置；属于次要硬件问题，不能掩盖主流程信号错位'],
    ['H13 · 12-06', '点表 114 个点全部 Bad，MES 与 PLC 尚未正常通讯', '先恢复采集，再讨论业务；共享取料挂钩号存在多路并发竞争风险']
  ],
  [2.0, 4.4, 4.2],
  { size: 17 }
))

function caseCard(id, title, time, rows) {
  children.push(h3(`${id} · ${title}`))
  const ws = colWidths([1.5, 8.7])
  const trs = [
    new TableRow({
      cantSplit: true,
      children: [
        cell('时间', ws[0], { fill: LIGHT_BLUE, bold: true, size: 18 }),
        cell(time, ws[1], { size: 18 })
      ]
    }),
    ...rows.map(([k, v], idx) => new TableRow({
      cantSplit: true,
      children: [
        cell(k, ws[0], { fill: idx % 2 === 0 ? 'F2F6FA' : 'F7F9FC', bold: true, size: 18 }),
        cell(v, ws[1], { size: 18 })
      ]
    }))
  ]
  children.push(new Table({
    width: { size: CONTENT_W, type: WidthType.DXA },
    columnWidths: ws,
    rows: trs
  }))
  children.push(spacer(110))
}

caseCard('H01', 'Duplicate tag not allowed OP01_Station_Type', '2026-11-29 提出；2026-12-01 查明', [
  ['实际报错', '导入或同步标签时提示 “Duplicate tag not allowed OP01_Station_Type”。'],
  ['当时处理', '先按“项目中已有同名点、导入方式不当或重复导入”排查。'],
  ['后来确认', '2026-12-01 登录 MES 核对后确认：库内 OP01_ 前缀共 112 个点，与 Excel 对应；之前的 Duplicate 报错并不是库内存在两条同名记录，而是重复导入已经存在的点位。'],
  ['正确做法', '导入前按 Name 查重；已存在的点不要再次整文件新建导入。需要修改时走编辑 / 更新流程，不能靠反复重试导入解决。']
])

caseCard('H02', '模拟驱动下大量点位无数据、温度小数位错误', '2026-12-01', [
  ['现场现象', 'PLC 采集配置中的 OP01_ 点位齐全，但系统使用模拟驱动，大量点位从未收到数据；房间温度显示存在小数位处理错误。'],
  ['问题性质', '“标签已建立”与“采集已通”是两件事；温度原始整数与显示小数之间还存在缩放配置问题。'],
  ['正确做法', '先确认实际采集驱动、PLC 连接和标签 Quality / Time，再核对温度按 ##.# 除以 10 的显示规则。不要把无数据当成 0℃，也不要在通信未通时判断业务逻辑。']
])

caseCard('H03', '产线配置复制后出现跨站、错绑和缺失', '2026-12-01', [
  ['发现的问题', '2#工作站存在标签名拼写错误；3#工作站大量绑定仍是 1# 的 OP01_*；封浆层配置缺失。另有 OP01_RFID_2Bar 这类 RFID 后多一个下划线的名称。'],
  ['教训', '点位表是标签字典，产线 / 机械臂配置才决定实际使用哪个标签。复制配置后只改产线名称、不改标签，会造成“页面看起来配对了，实际读的是另一站的点”。'],
  ['正确做法', '逐行核对 trigger / feedback / hook / line / RFID 标签是否存在、前缀是否属于该站、地址是否指向实际 PLC。历史跨站配置不能批量替换后直接保存，必须先确认是否确为共用点。']
])

caseCard('H04', '新版点表带来的地址变更与疑似笔误', '2026-12-03', [
  ['实际变更', '产品上线第 2 组地址整体后移：触发 / 反馈由 165.x 调整到 166.x；上线放料编号 2 由 DB163 修正为 DB164。操作前已备份原 MES 点表。'],
  ['疑似笔误', '新模板中取料2相关地址出现多一位 0 的写法（2#列 DBX1208.0）；取放料 3/4 完成位出现 “DB73.DBXDBX160.x” 重复 DBX 前缀。'],
  ['处理原则', '只同步有把握的真实变更；疑似笔误先记录并找 PLC 侧确认，不直接修改模板或静默改 MES 地址。DBXDBX160.x 可按实际 160.x 理解，但不能据此擅自改冻结文件。']
])

caseCard('H05', '挂钩 RFID 基础数据错写、缺号', '2026-11-28', [
  ['实际问题', '面层 3号线挂钩表一度是清洗一线数据的副本（275 行 AC 编码），而不是面层应有的 BA 数据；清洗二线也曾出现 85～150 段大量缺号，后续通过 CSV / XLS / 新扫描文件分批补齐 90、95 等挂钩。'],
  ['处理结果', '按当时最新口径重建并回读：一线 275 行；二线最终 588 行、1～588 连续且无重复；面层 511 行。写入规则为 id 留空、挂钩号为不带前缀数字、EPC 完整且不重复。'],
  ['与对接的关系', 'RFID 识别成功不等于能找到正确挂钩。EPC 错线、重复、缺失或挂钩号错位，会表现为“识别不出、返回错钩、产品查不到”。修改前必须备份，并先确认当次数据口径。']
])

caseCard('H06', '没有待取料的工序', '2026-12-05 上午', [
  ['报错原文', 'MES 提示“没有待取料的工序”。'],
  ['当时证据', '制壳产品工艺路线 route_id=29 的 route-step-lines 只绑定了面层二层 line_id=30，没有清洗一线 line_id=28；取料逻辑为：PLC 触发 → 按挂钩 product_id 查 route_id → 查当前产线绑定的工序步骤，匹配不到就报错。'],
  ['后续复盘', '继续梳理后明确：清洗一线、清洗二线在业务定位上是上料转运线，取料请求应在裹沙生产线 / 面层二层相应流程中触发；清洗一线在 RFID 上料成功后错误触发取料逻辑，是更上游的问题。'],
  ['正确处理顺序', '先核对“这条线 / 这个动作该不该触发取料”，再决定是否补 route-step-lines。若确属误触发，应修 PLC 触发位置；若该线确实承担该工序，才补工艺路线与产线绑定。不能只用补配置让错误请求通过。']
])
children.push(shot(SHOT.A, '图 H06-1：MES 弹窗 — 没有待取料的工序（清洗一线 #91 钩）'))
children.push(shotCaption('时间 12-05 08:21，产品 WO20261205-01_0091，PLC 取料触发后 MES 业务校验拦截'))
children.push(shot(SHOT.B, '图 H06-2：产线挂钩流转日志 — 清洗一线 #91 钩完整链路'))
children.push(shotCaption('08:17 RFID识别 -> 08:18 上料成功 -> 08:21 取料报错 -> 08:23 放料报错'))
children.push(shot(SHOT.K, '图 H06-3：MES 工艺路线补绑产线操作指南'))
children.push(shot(SHOT.I, '图 H06-4：工艺路线页面 — 需为产线绑定工序步骤'))
children.push(shot(SHOT.J, '图 H06-5：编辑对话框 — route-step-lines 绑定操作'))
children.push(shotCaption('补绑 route-step-lines 是解决工序报错的手段，但必须先确认清洗线是否应触发取放料'))

caseCard('H07', '没有找到待放料的工序记录', '2026-12-05 上午', [
  ['报错原文', 'MES 提示“没有找到待放料的工序记录”。'],
  ['当时判断', '与“没有待取料的工序”关联分析后，认为清洗一线 28、清洗二线 29 缺少 route-step-lines 绑定。曾给出为 route_id=29 的 step_id=763/764 各补 line_id=28/29，共 4 条绑定记录的手工方案。'],
  ['后续纠正', '随后的日志分析把更上游的问题指向 PLC 在清洗线错误实现 / 触发取放料。补绑定是否执行、执行后是否改变业务口径，应以现场实际配置和后续日志为准；不能把“补过 4 条记录”当成所有取放料故障的最终修复。'],
  ['正确做法', '同时核对工艺路线绑定和 PLC 触发位置。若清洗线只负责上料转运，应撤销或避免错误的取放料请求，而不是为所有误触发补齐工艺数据。']
])
children.push(shot(SHOT.C, '图 H07-1：MES 报错 — 放料失败: 产品没有找到待放料的工序记录'))
children.push(shotCaption('时间 12-05 10:52，同组多个挂钩被整组取消放料'))

caseCard('H08', '本组有产品不能放到面层二层，整组取消放料，产品仍在清洗一线174号挂钩', '2026-12-05 13:30', [
  ['报错原文', '“本组有产品不能放到 面层二层，整组取消放料，产品仍在 清洗一线174号挂钩”。'],
  ['含义', 'MES 不是只拒绝当前一个挂钩，而是对整个取料组执行放料前校验；组内任一产品不满足目标线条件，可能导致整组取消，产品仍保留在原挂钩。'],
  ['当时判断', '同组内存在未配置面层二层工艺路线的产品，因此整组不能放到面层二层。该结论来自当时对工艺路线和产品的分析，具体是哪个产品、缺哪条绑定，需要用当次取料组和产品码复核。'],
  ['排查重点', '按日志时间找到取料组内全部产品 / 挂钩，逐个检查 route_id、当前工序、目标线 line_id=30 的绑定，以及产品是否已完成上一道工序。只看报错中的 174 号挂钩可能不够。']
])
children.push(shot(SHOT.B, '图 H08-1：日志中整组取消放料与同系列报错'))
children.push(shotCaption('整组取消放料前提：组内任一产品 route-step-lines 未匹配目标线'))

caseCard('H09', '没有待放料的取料组 / 面层二层24号挂钩没有待放料的取料组', '2026-12-05 19:44～20:31', [
  ['报错原文', '放料时提示“没有待放料的取料组”，以及“面层二层24号挂钩上没有待放料的取料组”。'],
  ['最终定位', '这不是独立的放料故障。MES 只有取料成功后才创建取料组 / 在途记录；前置取料失败时，放料完成信号到达后自然找不到“已取料未放料”的组。'],
  ['两类取料失败', '① PLC 错误取空挂钩，没有产品可供取料；② 产品未绑定工序 / 工艺路线，后续已通过补全 route-step-lines 处理过一部分。再往后又定位到取料完成信号错位（见 H10）。'],
  ['正确做法', '沿时间线先找同组、同挂钩的取料日志，不要只反复处理放料。取料失败原因消失并成功创建取料组后，这类放料报错才会消失。']
])
children.push(shot(SHOT.D, '图 H09-1：产线挂钩流转日志 — 面层二层 24号挂钩没有待放料的取料组'))
children.push(shotCaption('产线 Id=30 面层二层，时间 12-05 19:36，放料报错是前置取料失败的连锁结果'))

caseCard('H10', '清洗二线取料被识别成面层二层：DBX98.1 与 DBX160.0 错位', '2026-12-05 20:07～20:38', [
  ['根因结论', 'MES 侧取放料配置及信号地址经 API、点表和日志交叉核对为正确；清洗二线取料完成时，PLC 错误置位了 DBX98.1 / PickMaterial1_Trigger，而不是当时配置对应的 DBX160.0 / PickMaterial3_Trigger。于是 MES 把本次取料归到面层二层，后续放料找不到对应取料组。'],
  ['当时确认的映射', '面层二层：PickMaterial1，DBX98.1 → DBX106.0；清洗一线：PickMaterial2，DBX98.2 → DBX106.1；清洗二线：PickMaterial3，DBX160.0 → DBX160.4。'],
  ['相关疑点', 'MES 下发的机器人程序号与 PLC 完成后置位的取料通道没有对齐。只改 DB99 线号不能替代 Trigger 位的正确选择，因为取料来源首先由触发标签 / 配置行识别。'],
  ['修改与验证', '给出的方向是修正 PLC 程序号到取料完成位的映射，使清洗二线动作置 DBX160.0，并确认 DBX160.4 应答后由 PLC 清触发。验证标准：清洗二线日志先出现一条“取料”成功，紧接着面层二层出现对应“放料”成功，且挂钩号一致。是否已实际修改 PLC，需以现场程序和后续日志确认。']
])
children.push(shot(SHOT.F, '图 H10-1：MES 系统配置 — 取料配置 1#机械臂 正确配置'))
children.push(shotCaption('序号 2=清洗一线 PickMaterial2 DBX98.2，序号 3=清洗二线 PickMaterial3 DBX160.0，序号 1=面层二层 PickMaterial1 DBX98.1'))
children.push(shot(SHOT.G, '图 H10-2：取料配置表另一截图 确认三线取放料映射正确'))

caseCard('H11', '取料、放料线别混乱与四项配置疑点', '2026-12-05 21:01', [
  ['确认的机制', '取料和放料是两套独立的线体识别机制，必须同时正确：取料侧看具体哪个 Trigger / 配置行；放料侧还通过 DB99 取料线号判断来源。任何一边错都会造成“取料是一条线、放料记录到另一条线”。'],
  ['记录的四项疑点', '当时会话列出：清洗二线请求配置标签、Request3 标签组、Feeding_Line 描述、PickMaterial3 地址格式存在问题。由于历史摘要没有保留每项的最终修改值，本手册不臆造具体改法。'],
  ['地址格式疑点', 'MES 标签库中部分地址同时存在整数和带小数位写法，当时怀疑可能导致采集驱动解析异常；这只是待验证疑点，不能直接认定为所有故障的根因。应逐个回读 RegisterAddress、Value、Quality，确认后再统一格式。'],
  ['正确做法', '先固化“实际动作—Trigger—DB99/100—挂钩号—Done—业务日志”的证据链，再决定改 PLC、改配置还是统一地址格式；不要同时改多处导致无法判断哪一项生效。']
])

caseCard('H12', '部分挂钩 RFID 识别失败', '2026-12-05', [
  ['现场现象', '部分挂钩 RFID 识别失败，但不是造成取放料主流程全部异常的唯一原因。'],
  ['判断依据', 'MES 通过 OP01_RFIDx_Normal 判断：1=正常，0=失败。识别结果和 RFID 码由 PLC 发给 MES，读头硬件在 PLC 侧。'],
  ['处理顺序', '单个读头先查天线、标签、位置、供电和干扰；Normal=1 且码有值但 MES 不处理时，再查 Quality、EPC 绑定和 rfid_recognize 实例。不要手动把 Normal 置 1 掩盖硬件失败。']
])
children.push(shot(SHOT.H, '图 H12-1：产线挂钩流转日志 — RFID 识别失败记录'))
children.push(shotCaption('挂钩号 97 识别状态 false 挂钩号退回到清洗一线 97 号挂钩'))

caseCard('H13', '114 个点全部 Bad 与共享挂钩号风险', '2026-12-06', [
  ['当时状态', '读取优耐特 MES 点表时发现 1#站 114 个点的 Status 均为 Bad，说明当时 MES 与 PLC 尚未正常采集 / 通讯。此时不能用点表当前值判断业务状态。'],
  ['识别出的风险', 'PickMaterial_Code（DB102）和 Feeding_PrevBar（DB104）是共享数据区，而 PickMaterial1～4 / Feeding1～4 有多路触发。若多路动作并行且共用同一挂钩号字段，可能出现数据竞争或记录错钩。'],
  ['待确认', 'PLC 是否保证同一时刻只有一路取 / 放料，或是否在每路触发前刷新共享挂钩号。若存在真正并行，需要 PLC 与 MES 共同确认是否改为每路独立挂钩号区，不能仅靠 MES 侧规避。']
])

// ================= 六、SOP =================
children.push(h1('六、现场标准作业与取证模板'))
children.push(h2('6.1 新站 / 新线接入检查清单'))
children.push(num('冻结资料：确认使用的点表版本、PLC 程序版本、IP 规划和实际启用的上料 / 下线 / 请求参数组。'))
children.push(num('PLC 侧：DB73 已下载，地址与类型正确，无字节重叠；触发位保持逻辑、复位逻辑和互锁已经过单步验证。'))
children.push(num('采集侧：BlockNumber=73、RegisterAddress 正确、Name 全局唯一、类型正确；所有关键点 Value / Quality / Time 正常。'))
children.push(num('基础数据：产线、RFID 读头、挂钩 EPC、产品、工艺路线、工序产线、产品 / 工序参数配置完整。'))
children.push(num('机械臂配置：六种配置按实际动作填写完整，保存后没有 warnings；对应任务流实例已建立并启用。'))
children.push(num('单步联调：按“心跳 → RFID → 请求参数 → 取料 → 放料 → 上料 / 下线”逐项验证，每项都记录 Trigger、数据区、Done、PLC 直连结果和业务日志 log_id。'))
children.push(num('异常演练：人为制造一次无产品、一次 RFID 失败、一次 Done 未到，确认报警和复位方式安全，不会重复写业务记录。'))

children.push(h2('6.2 报障时必须一次给全的信息'))
children.push(p('现场只说“MES 没反应”无法定位。按下面模板取证，最好同时附 PLC 监控截图和 MES 标签截图：'))
children.push(table(
  ['取证项', '需要记录的内容'],
  [
    ['基本信息', '发生时间（精确到秒）、工作站、产线、读头、机械臂、当前产品 / 挂钩号'],
    ['PLC 请求侧', 'Trigger 值及持续时间；Normal；RFID 码；Bar；DB99 / DB100；DB102 / DB104；请求参数组号'],
    ['MES 采集侧', '标签名称、当前 Value、Quality、更新时间；是单个点还是整组异常'],
    ['MES 响应侧', 'Done / Allow / State / Layer / ProgramNumber / Frequency 的值；是否写回'],
    ['配置与任务流', '机械臂配置类型和行编码；ARM{armId}_{code} 实例是否启用；保存时的 warnings'],
    ['业务结果', 'line_circulation_log 中的 action_type、result、message、log_id；任务流 steps / executeLog'],
    ['最近变更', '是否改过点表、PLC 程序、IP、标签类型、挂钩绑定、工艺路线或机械臂配置']
  ],
  [2.4, 7.4]
))

children.push(h2('6.3 安全操作红线'))
children.push(bullet('不要在生产运行中随意写 Trigger、Done、Allow、State、Line 等点位；写值可能直接驱动输送线或机器人。'))
children.push(bullet('不要为了“先让它动”而手动把 Normal、State、Allow 改成期望值。'))
children.push(bullet('删除标签、改数据类型、清空挂钩 / 产品数据、执行批量写值前必须备份并确认影响范围。'))
children.push(bullet('修改网络、服务器、数据库结构前保留快照或回滚方案；写接口不要自动重试，避免重复产生业务记录。'))

// ================= 七、待确认 =================
children.push(h1('七、待现场确认事项清单'))
children.push(p('以下内容在现有资料中存在空缺或冲突。它们不是“已确认结论”，联调时应由 PLC、MES 和现场工艺共同核对，并在确认后更新本手册。'))
children.push(table(
  ['编号', '待确认事项', '核对方法'],
  [
    ['Q01', 'Request1～4 分别由哪条线、哪个动作使用', '查 prod_arm_op_config 的 REQUEST 行及 req_param 实例，再做单点触发验证'],
    ['Q01A', '取料映射是否仍为 Pick1=面层、Pick2=清洗一线、Pick3=清洗二线', '该映射来自 2026-12-05 当时配置；后续若改过程序 / 配置，需重新核对 DBX98.1、98.2、160.0 与业务日志'],
    ['Q02', '组3 的 137/138、组4 的 145/146 到底是放料信息、当前层还是允许取料', '对照 PLC 程序符号与实际动作，确认三态 / 两态取值'],
    ['Q03', 'DB21 / DB22 在模板为“保留”，MES 中为 Start / End（开始层 / 结束层）的用途', '查 PLC 程序是否读写，确认是否参与层数计算'],
    ['Q04', '上料第1组（108/112.x）与第2组（164/166.x）哪组在用，还是分别对应不同产线', '监控两组 Trigger，跟踪实际上料动作和 feed_check 配置'],
    ['Q05', '1# PLC IP 是 192.168.2.10 还是 192.168.2.31', '以冻结 IP 表、PLC 实际以太网配置和现场网络为准'],
    ['Q06', 'RFID3/4 挂钩号 BYTE 与 Int16 的长度差异是否会造成重叠或读取异常', '对照 DB73 变量表和实际 2 字节取值，必要时由双方确认后统一'],
    ['Q07', '频率、温度、湿度的具体缩放系数', '用已知实际值反推：原始整数、显示值、单位三者一起记录'],
    ['Q08', 'DB154、DB16.x、DB18、DB20、DB25、DB26、DB114、DB116、DB117 等保留点是否启用', '以最新 PLC 程序和冻结点表为准；保留点也应按模板位置补录'],
    ['Q09', 'DB99 / DB100 在所有取放动作中的完整取值定义，以及 DB100 是否直接表示目标线号', '用 1-3 / 2-3 / 3-3 三种实际组合分别记录 99、100、102、104 和动作'],
    ['Q10', '工作站类型、手抓类型、设备状态、工作指令的完整枚举', '设备状态已有 1运行 / 2待机 / 3报警的用法；其余以 PLC 程序和机器人映射为准'],
    ['Q11', '请求、取料、放料异常时的超时时间、是否回 Done、如何报警与复位', '由双方在联调中确认，并写入 PLC 互锁和 MES 任务流异常处理'],
    ['Q12', '2#/3# 产线配置中存在跨站 OP01_*、OP01_RFID_2Bar 等拼写差异', '不在本版范围；后续逐站核对，不能批量替换后直接保存']
  ],
  [1.1, 5.3, 3.8],
  { size: 17 }
))

// ================= 附录 =================
children.push(h1('附录 A：MES 侧排查入口与接口'))
children.push(table(
  ['入口 / 接口', '用途', '注意事项'],
  [
    ['MES 实时数据库 → 标签列表', '查看 Value、Quality、更新时间、地址、类型、块号', '导入成功不代表通信成功'],
    ['/Rmis/GetIoTTagsInfo', '分页查询标签配置与实时状态', '需要登录会话；查询条件以现场页面实际请求为准'],
    ['/WebDesignerRuntime/Api/casting/tag-realtime', '按 names 批量读取标签实时值，返回 {values:{标签名:值}}', '适合监控页高频读取；标签不存在或读取失败时值为 null'],
    ['/WebDesignerRuntime/Api/casting/arm-op-config-list', '按 arm_id + config_type 查询机械臂操作配置', '可核对 trigger_tag、response_tag、line_id、feed_line_ids、layer_tag、pick_state_tag 等真实绑定'],
    ['/WebDesignerRuntime/Api/casting/arm-op-config-save', '整组保存配置并同步六类任务流实例', '写操作；先确认页面完整并备份，检查 instances.warnings'],
    ['/WebDesignerRuntime/Api/casting/line-action-log', '查线体操作日志', '结合时间、挂钩号、动作类型筛选'],
    ['/WebDesignerRuntime/Api/zzcx/hook-log-taskflow', '按 log_id 反查任务流运行过程与 executeLog', '定位“MES 为什么没处理”的有力证据；log_id 来自 line_circulation_log']
  ],
  [4.1, 3.6, 3.1],
  { size: 17 }
))

children.push(h1('附录 B：常见报错原文索引'))
children.push(table(
  ['报错 / 提示原文', '含义与处理'],
  [
    ['Duplicate tag not allowed ...', '标签 Name 重复或重复导入已存在点位；先查重，不要重复整文件导入。2026-12-01 已确认当时的 OP01_Station_Type 属于重复导入'],
    ['没有待取料的工序', '按挂钩产品查 route_id，再查当前产线的工序绑定；同时必须确认清洗线是否误触发了取料。参见 H06'],
    ['没有找到待放料的工序记录', '与工序 / 产线绑定和误触发有关；先确认该线是否应执行放料，再决定补配置还是修 PLC。参见 H07'],
    ['本组有产品不能放到 ××，整组取消放料，产品仍在 ××挂钩', '取料组内存在不满足目标线工艺条件的产品，整组放料前校验失败；需检查组内全部产品。参见 H08'],
    ['没有待放料的取料组 / ××挂钩上没有待放料的取料组', '前置取料失败，未创建在途取料组；不是独立的放料问题。参见 H09 / H10'],
    ['数据库缺少字段 layer_tag / pick_state_tag（请先接受数据库变更），本次放料线/取料状态标签未入库', '先完成数据库结构变更，再重新保存 REQUEST 配置'],
    ['编码[...]在本机械臂的该类操作配置中重复，请修改后再保存', '同一机械臂同一 config_type 内 code 必须唯一'],
    ['缺少触发标签、反馈标签、挂钩标签、关联线体、放料线体、放料线标签、取料状态标签、机械臂编码……未同步任务流实例', '配置已保存但实例未建立；按缺项补齐后重新保存'],
    ['同步实例[...]失败 / 移除实例[...]失败', '任务流实例创建、更新或删除失败；看返回的具体异常，并检查任务流服务与实例编码'],
    ['Value cannot be null. (Parameter \'input\')', '在 MesClientVue 登录场景中曾因请求缺少 User-Agent 导致；它不是 PLC 点表错误'],
    ['未登录 / 302 / 404「没有登录」', 'MES 会话失效或接口路径错误；先重新登录并核对地址，不要误判为 PLC 通信故障']
  ],
  [5.2, 5.0],
  { size: 17 }
))

children.push(spacer(260))
children.push(note('文档维护建议', '每次现场确认一个 Q 项、修正一个地址或补充一个新报错后，更新本手册版本号，并在“待确认事项”中关闭对应条目。手册中的地址应始终能回溯到冻结版点表、PLC 程序符号和 MES 实际配置三者之一。', 'ok'))

// ================= 文档定义 =================
const doc = new Document({
  creator: 'MES 现场技术资料',
  title: 'PLC-MES 对接错误处理手册（1#工作站）',
  description: '1#工作站 DB73 PLC-MES 对接错误、握手、RFID、请求参数、取放料与任务流排查',
  styles: {
    default: {
      document: {
        run: { font: FONT, size: 21, color: '262626' },
        paragraph: { spacing: { after: 90, line: 300 } }
      }
    },
    paragraphStyles: [
      {
        id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', quickFormat: true,
        run: { size: 30, bold: true, color: NAVY, font: FONT },
        paragraph: { spacing: { before: 340, after: 160 }, outlineLevel: 0, keepNext: false, keepLines: false }
      },
      {
        id: 'Heading2', name: 'Heading 2', basedOn: 'Normal', next: 'Normal', quickFormat: true,
        run: { size: 25, bold: true, color: BLUE, font: FONT },
        paragraph: { spacing: { before: 260, after: 120 }, outlineLevel: 1, keepNext: false, keepLines: false }
      },
      {
        id: 'Heading3', name: 'Heading 3', basedOn: 'Normal', next: 'Normal', quickFormat: true,
        run: { size: 22, bold: true, color: '333333', font: FONT },
        paragraph: { spacing: { before: 190, after: 90 }, outlineLevel: 2, keepNext: false, keepLines: false }
      }
    ]
  },
  numbering: {
    config: [
      {
        reference: 'bullets',
        levels: [
          { level: 0, format: LevelFormat.BULLET, text: '•', alignment: AlignmentType.LEFT,
            style: { paragraph: { indent: { left: 600, hanging: 300 } } } },
          { level: 1, format: LevelFormat.BULLET, text: '–', alignment: AlignmentType.LEFT,
            style: { paragraph: { indent: { left: 1000, hanging: 300 } } } }
        ]
      },
      {
        reference: 'numbers',
        levels: [
          { level: 0, format: LevelFormat.DECIMAL, text: '%1.', alignment: AlignmentType.LEFT,
            style: { paragraph: { indent: { left: 600, hanging: 300 } } } }
        ]
      }
    ]
  },
  sections: [{
    properties: {
      page: {
        size: { width: 11906, height: 16838 }, // A4
        margin: { top: 1300, right: 1440, bottom: 1300, left: 1440 }
      }
    },
    headers: {
      default: new Header({
        children: [new Paragraph({
          alignment: AlignmentType.RIGHT,
          spacing: { after: 0 },
          children: [tr('PLC-MES 对接错误处理手册 · 1#工作站（DB73）', { size: 16, color: '808080' })]
        })]
      })
    },
    footers: {
      default: new Footer({
        children: [new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 0, after: 0 },
          children: [
            tr('第 ', { size: 16, color: '808080' }),
            new TextRun({ children: [PageNumber.CURRENT], font: FONT, size: 16, color: '808080' }),
            tr(' 页 / 共 ', { size: 16, color: '808080' }),
            new TextRun({ children: [PageNumber.TOTAL_PAGES], font: FONT, size: 16, color: '808080' }),
            tr(' 页', { size: 16, color: '808080' })
          ]
        })]
      })
    },
    children
  }]
})

Packer.toBuffer(doc).then((buffer) => {
  fs.writeFileSync(OUT, buffer)
  console.log('WROTE', OUT, buffer.length, 'bytes')
}).catch((err) => {
  console.error('FAILED', err)
  process.exit(1)
})
