const fs = require('fs')
const path = require('path')
const {
  Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell,
  ImageRun, Header, Footer, AlignmentType, LevelFormat, HeadingLevel,
  BorderStyle, WidthType, ShadingType, VerticalAlign, PageNumber, PageBreak
} = require('docx')

const OUT = 'e:\\girlfriend\\PLC-MES调试问题汇报_20261207_FINAL.docx'
const W = 9026
const F = { ascii:'Arial', hAnsi:'Arial', eastAsia:'Microsoft YaHei' }
const NAVY='1F4E79', BLUE='2E75B6', RED='C00000', WARN='FFC7CE', WTXT='9C0006', OK='C6EFCE', OTXT='006100'

const SD = 'e:\\girlfriend\\.docx-work\\screenshots'
const S = {
  A:'7d0e4212-fc3c-4ddf-b15f-8ea7c6b5b251_cee939ee-7e59-4c50-bfee-880ddcbdbed5_cd2cb1ef533d8e4246dcb5e161f37c66.png',
  B:'56cd0ab3-4a8a-4401-8a5a-b3b6ec333cc9_ee24b94f-331d-46e2-b26e-8353f118da2d_ccf50cd74e6a5306cff27ad105da45c3.png',
  C:'acfa894f-1247-4ca4-8b1b-b8b1dc366919_947985a4-0c5c-4d3c-bbab-9229fe1c8db8_image.png',
  D:'1c9517fa-4d6a-4c23-b5d2-dcdf61cd3660_29e4b652-796d-40c4-b2c7-e5f0feae2084_image.png',
  F:'d26f247d-05b5-485c-ac22-0b8a746ac969_5df9fe7b-8a11-43b9-8fb7-f6844f9eee8e_image.png',
  G:'a14cc5b6-d8af-4639-a13d-5be60a6e53f8_bf8ae480-8571-4e70-b808-61ad2ae0ad95_image.png',
  H:'4a1ba4ba-58e2-43aa-a67e-10de62a451fd_1e5a2b16-47e7-43fc-8b01-de421d3bba2c_image.png',
  I:'图1_工艺路线页面_标红.jpg', J:'图2_编辑对话框_标红.jpg', K:'MES工艺路线补绑产线_操作指南.jpg'
}
function tr(t, o={}){return new TextRun({text:String(t),font:F,size:o.size||21,bold:!!o.bold,color:o.color||'262626',italics:!!o.italics})}
function p(t,o={}){return new Paragraph({alignment:o.align||AlignmentType.LEFT,spacing:{before:o.before??0,after:o.after??100,line:300},children:Array.isArray(t)?t:[tr(t,o)]})}
function h1(t){return new Paragraph({heading:HeadingLevel.HEADING_1,spacing:{before:320,after:180},children:[tr(t,{size:32,bold:true,color:NAVY})]})}
function h2(t){return new Paragraph({heading:HeadingLevel.HEADING_2,spacing:{before:220,after:120},children:[tr(t,{size:26,bold:true,color:BLUE})]})}
function bullet(t){return new Paragraph({numbering:{reference:'bullets',level:0},spacing:{after:60,line:290},children:[tr(t)]})}
function makeCell(t, j, i) {
  const hdr = i === 0
  const st = hdr ? NAVY : (j === 4 ? WARN : 'FFFFFF')
  const c1 = hdr ? 'FFFFFF' : (j === 4 ? WTXT : '262626')
  const sz = hdr ? 18 : 17
  return new TableCell({
    borders: {
      top: { style: BorderStyle.SINGLE, size: 4, color: 'BFBFBF' },
      bottom: { style: BorderStyle.SINGLE, size: 4, color: 'BFBFBF' },
      left: { style: BorderStyle.SINGLE, size: 4, color: 'BFBFBF' },
      right: { style: BorderStyle.SINGLE, size: 4, color: 'BFBFBF' }
    },
    width: { size: W * [1.5, 1, 4, 5.5, 1.5][j] / 13.5, type: WidthType.DXA },
    shading: { fill: st, type: ShadingType.CLEAR },
    verticalAlign: VerticalAlign.CENTER,
    margins: { top: 60, bottom: 60, left: 90, right: 90 },
    children: [new Paragraph({ spacing: { after: 0, line: 260 }, children: [tr(t, { size: sz, bold: hdr || j === 4, color: c1 })] })]
  })
}
function colR(r, i) { return new TableRow({ cantSplit: true, children: r.map((t, j) => makeCell(t, j, i)) }) }
function shot(k,c,w=500){const p0=path.join(SD,S[k]);if(!fs.existsSync(p0))return p('');const ext=path.extname(p0).toLowerCase().replace('.','');return new Paragraph({spacing:{before:60,after:40},alignment:AlignmentType.CENTER,children:[new ImageRun({type:ext==='jpg'?'jpeg':ext,data:fs.readFileSync(p0),transformation:{width:w,height:0},altText:{title:c,description:c,name:S[k]}})]})}
function cap(t){return new Paragraph({alignment:AlignmentType.CENTER,spacing:{before:0,after:120},children:[tr(t,{size:16,color:'7F7F7F',italics:true})]})}

const ch = []

// ===== 封面 =====
ch.push(new Paragraph({alignment:AlignmentType.CENTER,spacing:{before:1200,after:200},children:[tr('PLC-MES 对接调试问题汇报',{size:44,bold:true,color:NAVY})]}))
ch.push(new Paragraph({alignment:AlignmentType.CENTER,spacing:{after:600},children:[tr('1#工作站 · 2026-12-07',{size:24,color:BLUE})]}))
const pairs=[['时间范围','2026-11-28 ~ 2026-12-07'],['调试范围','OP01 1#工作站：清洗一线、清洗二线、面层二层'],['汇报人',' — '],['日期','2026-12-07']]
pairs.forEach(r=>{ch.push(new Paragraph({spacing:{after:40},children:[tr(r[0]+'：',{bold:true,size:20}),tr(r[1],{size:20})]}))})
ch.push(new Paragraph({children:[new PageBreak()]}))

// ===== 一、问题清单 =====
ch.push(h1('一、问题清单'))
ch.push(p('以下为本次调试过程中发现的问题及当前现象。'))
const rows=[
  ['2026-12-05 上午','问题①','MES 操作时提示"没有待取料的工序"','清洗一线取料时出现，已在 MES 弹窗和产线日志中多次记录','待处理'],
  ['2026-12-05 上午','问题②','MES 操作时提示"没有找到待放料的工序记录"','与问题①同一批产品，整组取消放料','待处理'],
  ['2026-12-05 13:30','问题③','MES 操作时提示"本组有产品不能放到面层二层，整组取消放料"','产品仍留在清洗一线原挂钩上','待处理'],
  ['2026-12-05 19:36 至今','问题④','MES 提示"面层二层挂钩上没有待放料的取料组"','今日（12-07）09:02~09:07 仍密集出现，面层二层 242/245/248 号挂钩均报此错','持续中'],
  ['2026-12-05 20:07','问题⑤','清洗二线取料后，MES 将本次取料归到面层二线','取料来源归属异常，后续放料找不到对应记录','待处理'],
  ['2026-12-05','问题⑥','部分挂钩 RFID 识别失败','产线日志记录识别状态 false，挂钩号退回到原线','待处理']
]
const all=[['时间','编号','问题描述','现象','当前状态'],...rows]
ch.push(new Table({width:{size:W,type:WidthType.DXA},columnWidths:all[0].map((_,i)=>W*[1.5,1,4,5.5,1.5][i]/13.5),rows:all.map((r,i)=>colR(r,i))}))

// ===== 二、问题详情 =====
ch.push(new Paragraph({children:[new PageBreak()]}))
ch.push(h1('二、问题详情（现场截图）'))

// 问题①②③
ch.push(h2('问题①②③ · 取料/放料弹窗报错'))
ch.push(p('现象描述：MES 系统在取料或放料操作时，弹窗提示：'))
ch.push(bullet('"没有待取料的工序" — 12-05 08:21，清洗一线 #91 号挂钩，产品 WO20261205-01_0091'))
ch.push(bullet('"没有找到待放料的工序记录" — 12-05 10:52，同批产品'))
ch.push(bullet('"本组有产品不能放到面层二层，整组取消放料" — 12-05 13:30，产品仍在清洗一线 174 号挂钩'))
ch.push(shot('A','截图1：MES 弹窗 — 没有待取料的工序'))
ch.push(cap('清洗一线 #91 钩，时间 12-05 08:21'))
ch.push(shot('B','截图2：产线挂钩流转日志 — #91 钩完整链路'))
ch.push(cap('08:17 RFID识别 → 08:18 上料成功 → 08:21 取料报错 → 08:23 放料报错'))
ch.push(shot('K','截图3：MES 工艺路线配置页面'))
ch.push(shot('I','截图4：工艺路线页面 — 工序产线绑定'))
ch.push(shot('J','截图5：编辑对话框 — route-step-lines 绑定操作'))
ch.push(shot('C','截图6：MES 弹窗 — 没有找到待放料的工序记录'))
ch.push(cap('时间 12-05 10:52'))

// 问题④
ch.push(h2('问题④ · 面层二层挂钩没有待放料的取料组'))
ch.push(p('现象描述：MES 提示面层二层 XX 号挂钩上没有待放料的取料组。'))
ch.push(p('最新日志：2026-12-07 上午 09:02~09:07，面层二层 242、245、248 号挂钩连续出现此报错。'))
ch.push(shot('D','截图7：产线挂钩流转日志'))
ch.push(cap('产线 Id=30（面层二层），时间 12-05 19:36'))

// 问题⑤
ch.push(h2('问题⑤ · 取料来源归属异常'))
ch.push(p('现象描述：清洗二线完成取料后，MES 系统将本次取料记录归到了面层二线（实际应为清洗二线），导致后续放料时找不到对应的取料记录。'))
ch.push(shot('F','截图8：MES 取料配置页面'))
ch.push(shot('G','截图9：取料配置表（另一视图）'))

// 问题⑥
ch.push(h2('问题⑥ · RFID 识别失败'))
ch.push(p('现象描述：部分挂钩 RFID 标签识别失败，MES 系统记录识别状态为 false，挂钩号退回到原线。'))
ch.push(shot('H','截图10：RFID 识别失败日志记录'))
ch.push(cap('挂钩号 97，识别状态 false'))

// ===== 三、需处理事项 =====
ch.push(new Paragraph({children:[new PageBreak()]}))
ch.push(h1('三、需处理事项'))
ch.push(p('以下事项需要相关人员跟进处理：'))
ch.push(h2('需要 MES 侧处理'))
ch.push(bullet('为清洗一线（line_id=28）和清洗二线（line_id=29）补 route-step-lines 工序绑定'))
ch.push(h2('需要 PLC 侧处理'))
ch.push(bullet('确认清洗二线取料完成时触发的 PLC 信号地址是否正确'))
ch.push(bullet('验证 PLC 程序号与取料完成置位位的对应关系'))
ch.push(h2('硬件侧'))
ch.push(bullet('排查 RFID 读头、天线、标签位置'))

// ===== 文档 =====
const doc = new Document({
  creator:'PLC-MES 调试汇报', title:'PLC-MES 对接调试问题汇报（1#工作站）',
  styles:{default:{document:{run:{font:F,size:21,color:'262626'},paragraph:{spacing:{after:90,line:300}}}},
    paragraphStyles:[
      {id:'Heading1',name:'Heading 1',basedOn:'Normal',next:'Normal',quickFormat:true,run:{size:32,bold:true,color:NAVY,font:F},paragraph:{spacing:{before:320,after:180},outlineLevel:0,keepNext:false,keepLines:false}},
      {id:'Heading2',name:'Heading 2',basedOn:'Normal',next:'Normal',quickFormat:true,run:{size:26,bold:true,color:BLUE,font:F},paragraph:{spacing:{before:220,after:120},outlineLevel:1,keepNext:false,keepLines:false}}
    ]},
  numbering:{config:[{reference:'bullets',levels:[{level:0,format:LevelFormat.BULLET,text:'•',alignment:AlignmentType.LEFT,style:{paragraph:{indent:{left:600,hanging:300}}}}]}]},
  sections:[{properties:{page:{size:{width:11906,height:16838},margin:{top:1300,right:1440,bottom:1300,left:1440}}},
    headers:{default:new Header({children:[new Paragraph({alignment:AlignmentType.RIGHT,spacing:{after:0},children:[tr('PLC-MES 调试问题汇报 · 1#工作站',{size:15,color:'808080'})]})]})},
    footers:{default:new Footer({children:[new Paragraph({alignment:AlignmentType.CENTER,children:[tr('第 ',{size:16,color:'808080'}),new TextRun({children:[PageNumber.CURRENT],font:F,size:16,color:'808080'}),tr(' 页',{size:16,color:'808080'})]})]})},
    children:ch}]})
Packer.toBuffer(doc).then(b=>{fs.writeFileSync(OUT,b);console.log('WROTE',OUT,b.length,'bytes')})
