const fs = require('fs')
const src = 'e:\\girlfriend\\.docx-work\\build-plc-error-manual.cjs'
let code = fs.readFileSync(src, 'utf8')

function insertAfterCase(caseId, shotLines) {
  const re = new RegExp(
    "(caseCard\\('" + caseId + "'[\\s\\S]*?\\]\\))\\n\\n(?=caseCard\\()",
    'm'
  )
  const m = code.match(re)
  if (!m) {
    console.error('FAIL to find case', caseId)
    return
  }
  const replacement = m[1] + '\n' + shotLines.join('\n') + '\n\n'
  code = code.replace(re, replacement)
  console.log('OK patched', caseId)
}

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

insertAfterCase('H06', [
  "children.push(shot(SHOT.A, '图 H06-1：MES 弹窗 — 没有待取料的工序（清洗一线 #91 钩）'))",
  "children.push(shotCaption('时间 12-05 08:21，产品 WO20261205-01_0091，PLC 取料触发后 MES 业务校验拦截'))",
  "children.push(shot(SHOT.B, '图 H06-2：产线挂钩流转日志 — 清洗一线 #91 钩完整链路'))",
  "children.push(shotCaption('08:17 RFID识别 -> 08:18 上料成功 -> 08:21 取料报错 -> 08:23 放料报错'))",
  "children.push(shot(SHOT.K, '图 H06-3：MES 工艺路线补绑产线操作指南'))",
  "children.push(shot(SHOT.I, '图 H06-4：工艺路线页面 — 需为产线绑定工序步骤'))",
  "children.push(shot(SHOT.J, '图 H06-5：编辑对话框 — route-step-lines 绑定操作'))",
  "children.push(shotCaption('补绑 route-step-lines 是解决工序报错的手段，但必须先确认清洗线是否应触发取放料'))"
])

insertAfterCase('H07', [
  "children.push(shot(SHOT.C, '图 H07-1：MES 报错 — 放料失败: 产品没有找到待放料的工序记录'))",
  "children.push(shotCaption('时间 12-05 10:52，同组多个挂钩被整组取消放料'))"
])

insertAfterCase('H08', [
  "children.push(shot(SHOT.B, '图 H08-1：日志中整组取消放料与同系列报错'))",
  "children.push(shotCaption('整组取消放料前提：组内任一产品 route-step-lines 未匹配目标线'))"
])

insertAfterCase('H09', [
  "children.push(shot(SHOT.D, '图 H09-1：产线挂钩流转日志 — 面层二层 24号挂钩没有待放料的取料组'))",
  "children.push(shotCaption('产线 Id=30 面层二层，时间 12-05 19:36，放料报错是前置取料失败的连锁结果'))"
])

insertAfterCase('H10', [
  "children.push(shot(SHOT.F, '图 H10-1：MES 系统配置 — 取料配置 1#机械臂 正确配置'))",
  "children.push(shotCaption('序号 2=清洗一线 PickMaterial2 DBX98.2，序号 3=清洗二线 PickMaterial3 DBX160.0，序号 1=面层二层 PickMaterial1 DBX98.1'))",
  "children.push(shot(SHOT.G, '图 H10-2：取料配置表另一截图 确认三线取放料映射正确'))"
])

insertAfterCase('H12', [
  "children.push(shot(SHOT.H, '图 H12-1：产线挂钩流转日志 — RFID 识别失败记录'))",
  "children.push(shotCaption('挂钩号 97 识别状态 false 挂钩号退回到清洗一线 97 号挂钩'))"
])

fs.writeFileSync(src, code, 'utf8')
console.log('DONE. File written:', src)
