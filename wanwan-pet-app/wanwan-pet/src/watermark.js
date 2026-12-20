// 水印去除：纯前端 Canvas 实现，只操作角落 ROI，绝不修改 ROI 外像素。
// 基于历史经验教训：
//   1) 严格限制在角落区域（右下/左下），禁止全图扫描
//   2) 不用模糊/中值/邻域平均等会扩散污染的算法
//   3) 检测用低分辨率方差比较，填充用"上方邻域条带向下平移"的硬拷贝
// 依赖：浏览器端 Canvas API（桌面 Electron / Android WebView 都支持）。

/** 统计一个 ImageData 矩形区域的亮度均值和方差，用于水印检测。 */
function regionStats(data, w, h, rx, ry, rw, rh) {
  let sum = 0, sumSq = 0, n = 0;
  for (let y = ry; y < ry + rh; y++) {
    for (let x = rx; x < rx + rw; x++) {
      const i = (y * w + x) * 4;
      // 感知亮度近似值
      const lum = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
      sum += lum;
      sumSq += lum * lum;
      n++;
    }
  }
  if (!n) return { mean: 0, std: 0 };
  const m = sum / n;
  const v = Math.max(0, sumSq / n - m * m);
  return { mean: m, std: Math.sqrt(v) };
}

/**
 * 在指定角落矩形里检测是否有水印。
 * 思路：水印（文字/图标/logo）通常比周围背景有更高的边缘密度。
 * 把 ROI 分成 4×4 的子块，找到方差异常高的子块——
 * 如果连续 2 个以上子块都高方差，就判定有水印。
 */
function detectCornerWatermark(ctx, rect) {
  const { x, y, w, h } = rect;
  const fullW = ctx.canvas.width, fullH = ctx.canvas.height;
  const img = ctx.getImageData(0, 0, fullW, fullH);
  const data = img.data;

  // ROI 本身的基线方差
  const roiStats = regionStats(data, fullW, fullH, x, y, w, h);

  // 上方紧邻区域（用于比较：如果上方干净，ROI 方差显著高则判定水印）
  const aboveY = Math.max(0, y - h);
  const aboveH = Math.max(4, y - aboveY);
  const aboveStats = regionStats(data, fullW, fullH, x, aboveY, w, aboveH);

  // 若 ROI 方差是上方 1.5 倍以上 + ROI 内部子块方差明显不均匀 → 水印
  const ratioAbove = roiStats.std / Math.max(1, aboveStats.std);
  if (ratioAbove < 1.4) return false; // 背景一致，没水印

  // 子块检测：4×4 网格，数有多少个子块的标准差超过 ROI 均值 + 25
  const gridX = 4, gridY = 4;
  const cellW = Math.max(2, Math.floor(w / gridX));
  const cellH = Math.max(2, Math.floor(h / gridY));
  let highVarCount = 0;
  const threshold = roiStats.mean > 128 ? 18 : 22;
  for (let gy = 0; gy < gridY; gy++) {
    for (let gx = 0; gx < gridX; gx++) {
      const cs = regionStats(data, fullW, fullH,
        x + gx * cellW, y + gy * cellH, cellW, cellH);
      if (cs.std > threshold) highVarCount++;
    }
  }
  // 至少 2 个高方差子块才认定（避免单块噪声误判）
  return highVarCount >= 2;
}

/**
 * 把"水印条带"用它正上方的一条干净条带向下平移覆盖。
 * 纯像素硬拷贝，不做模糊/插值，保留分辨率和锐度。
 * bandHeight：每次拷贝的垂直高度（单位：像素）。
 */
function fillStripFromAbove(ctx, rect, bandHeight) {
  const { x, y, w, h } = rect;
  // 取上方一个 bandHeight 高度的条带作为"模板"，然后向下平移覆盖
  const srcTop = Math.max(0, y - bandHeight);
  const srcBottom = Math.max(srcTop + 1, y - 1);
  const srcH = Math.max(1, srcBottom - srcTop);

  // 分多次平移：每一次把"干净条带"往下推 bandHeight 像素
  let destTop = y;
  while (destTop < y + h) {
    const thisH = Math.min(srcH, y + h - destTop);
    ctx.drawImage(
      ctx.canvas,
      x, srcTop, w, thisH,      // 源：上方干净区域
      x, destTop, w, thisH      // 目标：水印区域
    );
    destTop += thisH;
  }
}

/**
 * 公开入口：对一个已绘制好图像的 canvas，尝试去除角落水印。
 * 函数就地修改 canvas 像素，不改变尺寸。调用方继续用同一个 canvas 取 dataURL。
 * 只处理底部两个角（右下优先，左下其次）——覆盖 90% 以上水印场景。
 */
export function stripWatermark(canvas) {
  const w = canvas.width, h = canvas.height;
  if (w < 64 || h < 64) return; // 太小不值得处理

  const ctx = canvas.getContext('2d');
  const EDGE_W = Math.max(24, Math.round(w * 0.09));   // 角点宽度 9%
  const EDGE_H = Math.max(22, Math.round(h * 0.14));   // 角点高度 14%
  const bandH = Math.max(14, Math.round(h * 0.06));   // 每次拷贝的条带高度

  // 右下角落
  const br = { x: w - EDGE_W, y: h - EDGE_H, w: EDGE_W, h: EDGE_H };
  try {
    if (detectCornerWatermark(ctx, br)) fillStripFromAbove(ctx, br, bandH);
  } catch { /* getImageData 可能抛（跨源污染），跳过不崩 */ }

  // 左下角落（某些水印打在左边）
  const bl = { x: 0, y: h - EDGE_H, w: EDGE_W, h: EDGE_H };
  try {
    if (detectCornerWatermark(ctx, bl)) fillStripFromAbove(ctx, bl, bandH);
  } catch { /* 同上 */ }
}
