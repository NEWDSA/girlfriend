'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../wanwan-pet/src/remote-viewport.js'), 'utf8');
const moduleUrl = 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
let viewport;

test.before(async () => {
  viewport = await import(moduleUrl);
});

function close(actual, expected, epsilon = 0.001, message = '') {
  assert.ok(Math.abs(actual - expected) <= epsilon, `${message}: ${actual} != ${expected}`);
}

function corners(view, sourceW, sourceH) {
  const originX = 40;
  const originY = 20;
  const rect = {
    left: originX + view.left, top: originY + view.top,
    scale: view.scale, scaleX: view.scaleX, scaleY: view.scaleY, sourceW, sourceH,
  };
  const points = [
    [view.left, view.top, 0, 0],
    [view.right, view.top, 1, 0],
    [view.left, view.bottom, 0, 1],
    [view.right, view.bottom, 1, 1],
    [(view.left + view.right) / 2, (view.top + view.bottom) / 2, 0.5, 0.5],
  ];
  for (const [x, y, ex, ey] of points) {
    const p = viewport.normalizeClientPoint(originX + x, originY + y, rect);
    close(p.x, ex);
    close(p.y, ey);
  }
}

test('竖屏手机在横屏窗口中完整 contain，黑边不产生坐标', () => {
  const v = viewport.calculateView({ viewW: 1200, viewH: 700, sourceW: 960, sourceH: 2132 });
  assert.ok(v.contentH <= 700 && v.contentW < 400);
  close(v.x, (1200 - v.contentW) / 2);
  corners(v, 960, 2132);
  const rect = { left: 40 + v.x, top: 20 + v.y, scale: v.scale, sourceW: 960, sourceH: 2132 };
  assert.equal(viewport.normalizeClientPoint(40, 350, rect), null, '左侧黑边');
  assert.equal(viewport.normalizeClientPoint(1240, 350, rect), null, '右侧黑边');
});

test('横屏电脑在竖屏平板中完整 contain，控制栏改变高度后仍居中', () => {
  const before = viewport.calculateView({ viewW: 800, viewH: 900, sourceW: 1920, sourceH: 1080 });
  const after = viewport.calculateView({ viewW: 800, viewH: 400, sourceW: 1920, sourceH: 1080 });
  assert.ok(before.contentW === 800, '初始高度充足时按宽度适应');
  assert.ok(after.contentH === 400 && after.contentW < 800, '控制栏压缩高度后改为按高度适应');
  assert.ok(after.contentW < before.contentW);
  corners(after, 1920, 1080);
});

test('cover 填充允许裁切，但可见区域坐标仍映射到正确的远端位置', () => {
  const v = viewport.calculateView({ viewW: 1000, viewH: 500, sourceW: 960, sourceH: 2132, mode: 'fill' });
  assert.ok(v.contentH > 500);
  assert.ok(v.top < 0);
  const p = viewport.normalizeClientPoint(500, 250, {
    left: v.x, top: v.y, scale: v.scale, sourceW: 960, sourceH: 2132,
  });
  close(p.x, 0.5);
  assert.ok(p.y > 0 && p.y < 1, '中心落在被裁切后的中段');
  const outside = viewport.normalizeClientPoint(v.x + v.contentW + 20, v.y + 10, {
    left: v.x, top: v.y, scale: v.scale, sourceW: 960, sourceH: 2132,
  });
  assert.equal(outside, null, '实际图像之外的空白区域必须拒绝');
});

test('zoom 锚点保持远端点不动，pan 被约束在图像边界', () => {
  const base = viewport.calculateView({ viewW: 1000, viewH: 700, sourceW: 1920, sourceH: 1080, mode: 'fit' });
  const zoomed = viewport.calculateView({
    viewW: 1000, viewH: 700, sourceW: 1920, sourceH: 1080,
    mode: 'zoom', zoom: 2, x: base.x, y: base.y,
  });
  assert.ok(zoomed.contentW > 1000 && zoomed.contentH > 700);
  const anchored = viewport.calculateView({
    viewW: 1000, viewH: 700, sourceW: 1920, sourceH: 1080,
    mode: 'zoom', zoom: 2, x: 123, y: -80,
  });
  assert.ok(anchored.x <= 0 && anchored.x >= 1000 - anchored.contentW);
  assert.ok(anchored.y <= 0 && anchored.y >= 700 - anchored.contentH);
  corners(anchored, 1920, 1080);
});

test('拉伸铺满使用独立 XY 缩放，四角、中心和任意比例位置仍准确映射', () => {
  const v = viewport.calculateView({
    viewW: 900, viewH: 900, sourceW: 1920, sourceH: 1080, mode: 'stretch',
  });
  close(v.scaleX, 900 / 1920);
  close(v.scaleY, 900 / 1080);
  close(v.contentW, 900);
  close(v.contentH, 900);
  close(v.x, 0);
  close(v.y, 0);
  corners(v, 1920, 1080);
  const rect = { left: v.x, top: v.y, scaleX: v.scaleX, scaleY: v.scaleY, sourceW: 1920, sourceH: 1080 };
  const quarter = viewport.normalizeClientPoint(225, 675, rect);
  close(quarter.x, 0.25);
  close(quarter.y, 0.75);
  assert.equal(viewport.normalizeClientPoint(-2, 450, rect), null, '画面外仍不能产生点击');
});

test('原比例 1:1 不缩小，超出视口时居中并保留平移边界', () => {
  const v = viewport.calculateView({
    viewW: 800, viewH: 400, sourceW: 1920, sourceH: 1080, mode: 'actual',
  });
  assert.equal(v.scaleX, 1);
  assert.equal(v.scaleY, 1);
  assert.equal(v.contentW, 1920);
  assert.equal(v.contentH, 1080);
  close(v.x, (800 - 1920) / 2);
  close(v.y, (400 - 1080) / 2);
  corners(v, 1920, 1080);
  const small = viewport.calculateView({
    viewW: 1000, viewH: 700, sourceW: 640, sourceH: 360, mode: 'actual',
  });
  assert.equal(small.contentW, 640);
  assert.equal(small.contentH, 360);
  close(small.x, 180);
  close(small.y, 170);
});

test('RTC 视频层与 JPEG 层共用尺寸、变换和旋转后的坐标', () => {
  globalThis.window = {
    addEventListener() {}, removeEventListener() {},
    visualViewport: { addEventListener() {}, removeEventListener() {} },
  };
  const makeMedia = () => ({
    naturalWidth: 0, naturalHeight: 0, videoWidth: 0, videoHeight: 0,
    style: {}, classList: { add() {}, remove() {} },
    addEventListener() {}, removeEventListener() {},
  });
  const main = makeMedia();
  const extra = makeMedia();
  const stage = {
    classList: { add() {}, remove() {} },
    getBoundingClientRect: () => ({ width: 800, height: 400, left: 0, top: 0 }),
    clientWidth: 800, clientHeight: 400,
  };
  const v = new viewport.RemoteViewport(stage, main);
  v.setExtraMedia([extra]);
  v.setSessionSize(1920, 1080);
  v.layout();
  assert.equal(extra.style.width, main.style.width);
  assert.equal(extra.style.height, main.style.height);
  assert.equal(extra.style.transform, main.style.transform);
  v.zoomBy(1.2);
  assert.equal(extra.style.transform, main.style.transform);
  v.setSourceSize(1080, 2400);
  v.layout();
  assert.equal(extra.style.width, '1080px');
  assert.equal(extra.style.height, '2400px');
  assert.equal(extra.style.transform, main.style.transform);
  assert.ok(!extra.style.transform.includes('NaN'));
  v.destroy();
});

test('尺寸变化与非法输入不会产生 NaN 或错误点击', () => {
  const empty = viewport.calculateView({ viewW: 0, viewH: 0, sourceW: 0, sourceH: 0 });
  assert.equal(empty.scale, 0);
  assert.equal(viewport.normalizeClientPoint(1, 1, empty), null);
  const resized = viewport.calculateView({ viewW: 600, viewH: 800, sourceW: 1080, sourceH: 1920, x: -99999, y: 99999 });
  assert.ok(Number.isFinite(resized.x) && Number.isFinite(resized.y));
  close(resized.x, 75, 0.001, '宽度不足时居中，非法平移不得把画面丢出视口');
  close(resized.y, 0, 0.001, '高度超出时非法正偏移收敛到上边界');
});
