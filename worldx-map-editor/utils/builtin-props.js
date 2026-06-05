/**
 * builtin-props.js — 内置程序化像素道具生成器
 *
 * 用 Canvas API 程序化绘制基础像素风格道具，
 * 无需外部 PNG 文件。作为预制体池的基础素材补充。
 */

/**
 * 生成内置道具集合
 * @param {number} seed - 随机种子（保证同 seed 结果一致）
 * @returns {Array<{canvas, bbox, sortY, type, subtype, aiName}>}
 */
export function generateBuiltinProps(seed = 42) {
  const rng = _rng(seed);
  const props = [];

  // ── 石头（3种大小） ──
  for (let i = 0; i < 3; i++) {
    const size = 20 + i * 12; // 20, 32, 44
    const c = _createCanvas(size, Math.round(size * 0.7));
    _drawRock(c, rng, size > 30 ? 'large' : 'small');
    props.push({ canvas: c, bbox: [0, 0, c.width, c.height], sortY: c.height * 0.85, type: 'prop', subtype: 'rock', aiName: i === 2 ? '大石头' : i === 1 ? '石头' : '小石子' });
  }

  // ── 花丛（4种颜色） ──
  const flowerColors = ['#ff6688', '#ffaa33', '#aa66ff', '#66ccff'];
  for (let i = 0; i < 4; i++) {
    const c = _createCanvas(24 + Math.floor(rng() * 8), 20 + Math.floor(rng() * 6));
    _drawFlowerCluster(c, rng, flowerColors[i]);
    props.push({ canvas: c, bbox: [0, 0, c.width, c.height], sortY: c.height * 0.85, type: 'prop', subtype: 'flower', aiName: ['红花丛', '橙花丛', '紫花丛', '蓝花丛'][i] });
  }

  // ── 灌木（2种） ──
  for (let i = 0; i < 2; i++) {
    const w = 36 + Math.floor(rng() * 12);
    const h = 28 + Math.floor(rng() * 8);
    const c = _createCanvas(w, h);
    _drawBush(c, rng, i === 0 ? '#3a7a30' : '#2a6028');
    props.push({ canvas: c, bbox: [0, 0, c.width, c.height], sortY: c.height * 0.85, type: 'prop', subtype: 'stump', aiName: i === 0 ? '绿灌木' : '深色灌木' });
  }

  // ── 栅栏段（水平） ──
  {
    const c = _createCanvas(56, 28);
    _drawFence(c, rng);
    props.push({ canvas: c, bbox: [0, 0, 56, 28], sortY: 28 * 0.85, type: 'prop', subtype: 'fence', aiName: '木栅栏' });
  }

  // ── 木桶（2种） ──
  for (let i = 0; i < 2; i++) {
    const c = _createCanvas(20, 26);
    _drawBarrel(c, rng, i === 1);
    props.push({ canvas: c, bbox: [0, 0, 20, 26], sortY: 26 * 0.85, type: 'prop', subtype: 'barrel', aiName: i === 0 ? '木桶' : '铁桶' });
  }

  // ── 木箱 ──
  {
    const c = _createCanvas(22, 22);
    _drawCrate(c, rng);
    props.push({ canvas: c, bbox: [0, 0, 22, 22], sortY: 22 * 0.85, type: 'prop', subtype: 'crate', aiName: '板条箱' });
  }

  // ── 树桩 ──
  {
    const c = _createCanvas(24, 20);
    _drawStump(c, rng);
    props.push({ canvas: c, bbox: [0, 0, 24, 20], sortY: 20 * 0.85, type: 'prop', subtype: 'stump', aiName: '树桩' });
  }

  // ── 干草堆 ──
  {
    const c = _createCanvas(32, 24);
    _drawHayBale(c, rng);
    props.push({ canvas: c, bbox: [0, 0, 32, 24], sortY: 24 * 0.85, type: 'prop', subtype: 'hay', aiName: '干草堆' });
  }

  // ── 路牌 ──
  {
    const c = _createCanvas(16, 36);
    _drawSign(c, rng);
    props.push({ canvas: c, bbox: [0, 0, 16, 36], sortY: 36 * 0.85, type: 'prop', subtype: 'sign', aiName: '路牌' });
  }

  // ── 蘑菇（2种） ──
  for (let i = 0; i < 2; i++) {
    const c = _createCanvas(14, 16);
    _drawMushroom(c, rng, i === 0 ? '#cc3333' : '#886633');
    props.push({ canvas: c, bbox: [0, 0, 14, 16], sortY: 16 * 0.85, type: 'prop', subtype: 'flower', aiName: i === 0 ? '红蘑菇' : '棕蘑菇' });
  }

  return props;
}

// ══════════════════════════════════════════════════════════════
// 绘制函数
// ══════════════════════════════════════════════════════════════

function _createCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

function _drawRock(canvas, rng, size) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  const baseColor = size === 'large' ? '#7a8088' : '#8a9098';
  const darkColor = '#5a6068';
  const lightColor = '#a0a8b0';

  // 主体（不规则椭圆）
  ctx.fillStyle = baseColor;
  ctx.beginPath();
  const cx = w / 2, cy = h / 2;
  for (let a = 0; a < Math.PI * 2; a += 0.3) {
    const rx = (w / 2 - 2) * (0.8 + rng() * 0.2);
    const ry = (h / 2 - 2) * (0.8 + rng() * 0.2);
    const px = cx + Math.cos(a) * rx;
    const py = cy + Math.sin(a) * ry;
    if (a === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  ctx.closePath(); ctx.fill();

  // 轮廓
  ctx.strokeStyle = darkColor; ctx.lineWidth = 1.5; ctx.stroke();

  // 高光（左上）
  ctx.fillStyle = lightColor;
  ctx.fillRect(cx - w * 0.2, cy - h * 0.3, 3 + Math.floor(rng() * 3), 2);
  ctx.fillRect(cx - w * 0.1, cy - h * 0.2, 2, 2);

  // 阴影（右下）
  ctx.fillStyle = darkColor;
  ctx.fillRect(cx + w * 0.1, cy + h * 0.1, 3, 2);
}

function _drawFlowerCluster(canvas, rng, petalColor) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;

  // 绿色底座
  ctx.fillStyle = '#3a8030';
  for (let i = 0; i < 5 + Math.floor(rng() * 3); i++) {
    const x = 2 + rng() * (w - 4), y = h * 0.4 + rng() * (h * 0.5);
    ctx.fillRect(x, y, 2 + Math.floor(rng() * 3), 3 + Math.floor(rng() * 4));
  }

  // 花朵（彩色圆点）
  const numFlowers = 3 + Math.floor(rng() * 4);
  for (let i = 0; i < numFlowers; i++) {
    const fx = 3 + rng() * (w - 6);
    const fy = 2 + rng() * (h * 0.6);
    ctx.fillStyle = petalColor;
    ctx.fillRect(fx, fy, 3, 3);
    ctx.fillRect(fx - 1, fy + 1, 1, 1);
    ctx.fillRect(fx + 3, fy + 1, 1, 1);
    // 花心
    ctx.fillStyle = '#ffee44';
    ctx.fillRect(fx + 1, fy + 1, 1, 1);
  }

  // 深色叶子
  ctx.fillStyle = '#2a6020';
  for (let i = 0; i < 3; i++) {
    ctx.fillRect(1 + rng() * (w - 3), h * 0.5 + rng() * (h * 0.4), 2, 2);
  }
}

function _drawBush(canvas, rng, baseGreen) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;

  // 暗色底部
  ctx.fillStyle = _darken(baseGreen, 30);
  _fillEllipse(ctx, w / 2, h * 0.65, w * 0.45, h * 0.35);

  // 主体
  ctx.fillStyle = baseGreen;
  _fillEllipse(ctx, w / 2, h * 0.5, w * 0.42, h * 0.38);

  // 高光斑点
  ctx.fillStyle = _lighten(baseGreen, 40);
  for (let i = 0; i < 4 + Math.floor(rng() * 3); i++) {
    const px = w * 0.2 + rng() * w * 0.5;
    const py = h * 0.2 + rng() * h * 0.4;
    ctx.fillRect(px, py, 2, 2);
  }

  // 轮廓暗点
  ctx.fillStyle = _darken(baseGreen, 50);
  ctx.fillRect(w * 0.15, h * 0.6, 2, 2);
  ctx.fillRect(w * 0.7, h * 0.55, 2, 2);
}

function _drawFence(canvas, rng) {
  const ctx = canvas.getContext('2d');
  const woodColor = '#8b5e2a';
  const darkWood = '#6a4418';
  const lightWood = '#a07038';

  // 水平横杆（2根）
  ctx.fillStyle = woodColor;
  ctx.fillRect(0, 8, 56, 4);
  ctx.fillRect(0, 18, 56, 4);
  ctx.fillStyle = darkWood;
  ctx.fillRect(0, 12, 56, 1);
  ctx.fillRect(0, 22, 56, 1);

  // 竖桩（每 12px 一根）
  for (let x = 2; x < 54; x += 12) {
    ctx.fillStyle = woodColor;
    ctx.fillRect(x, 2, 4, 24);
    ctx.fillStyle = darkWood;
    ctx.fillRect(x, 2, 1, 24);
    ctx.fillStyle = lightWood;
    ctx.fillRect(x + 2, 3, 1, 22);
    // 桩顶
    ctx.fillStyle = darkWood;
    ctx.fillRect(x, 1, 4, 2);
  }
}

function _drawBarrel(canvas, rng, isMetal) {
  const ctx = canvas.getContext('2d');
  const bodyColor = isMetal ? '#607080' : '#8b5a30';
  const bandColor = isMetal ? '#404850' : '#5a3a18';
  const lightColor = isMetal ? '#8898a8' : '#a07040';

  // 主体
  ctx.fillStyle = bodyColor;
  ctx.fillRect(3, 4, 14, 20);

  // 侧面弧度
  ctx.fillStyle = _darken(bodyColor, 20);
  ctx.fillRect(2, 6, 2, 16);
  ctx.fillRect(16, 6, 2, 16);

  // 金属/木圈（3条）
  ctx.fillStyle = bandColor;
  ctx.fillRect(2, 6, 16, 2);
  ctx.fillRect(2, 13, 16, 2);
  ctx.fillRect(2, 20, 16, 2);

  // 高光
  ctx.fillStyle = lightColor;
  ctx.fillRect(7, 8, 2, 4);
  ctx.fillRect(7, 15, 2, 4);

  // 顶面
  ctx.fillStyle = _darken(bodyColor, 10);
  ctx.fillRect(4, 2, 12, 3);
  ctx.fillStyle = bandColor;
  ctx.fillRect(4, 2, 12, 1);
}

function _drawCrate(canvas, rng) {
  const ctx = canvas.getContext('2d');
  const woodColor = '#a07848';
  const darkWood = '#6a4a28';
  const lightWood = '#c09060';

  // 主体
  ctx.fillStyle = woodColor;
  ctx.fillRect(2, 2, 18, 18);

  // 轮廓
  ctx.strokeStyle = darkWood; ctx.lineWidth = 1;
  ctx.strokeRect(2.5, 2.5, 17, 17);

  // 木板纹理（横线）
  ctx.fillStyle = darkWood;
  ctx.fillRect(3, 8, 16, 1);
  ctx.fillRect(3, 14, 16, 1);

  // 交叉加固条
  ctx.fillStyle = darkWood;
  ctx.fillRect(2, 2, 18, 2); // 顶框
  ctx.fillRect(2, 18, 18, 2); // 底框
  ctx.fillRect(2, 2, 2, 18); // 左框
  ctx.fillRect(18, 2, 2, 18); // 右框

  // 高光
  ctx.fillStyle = lightWood;
  ctx.fillRect(5, 4, 2, 3);
  ctx.fillRect(5, 10, 2, 3);
}

function _drawStump(canvas, rng) {
  const ctx = canvas.getContext('2d');

  // 树桩侧面
  ctx.fillStyle = '#6a4020';
  ctx.fillRect(4, 8, 16, 12);
  ctx.fillStyle = '#5a3018';
  ctx.fillRect(4, 8, 2, 12);
  ctx.fillRect(18, 8, 2, 12);

  // 树桩顶面（椭圆）
  ctx.fillStyle = '#8b6a40';
  _fillEllipse(ctx, 12, 8, 9, 5);

  // 年轮
  ctx.strokeStyle = '#6a4a28'; ctx.lineWidth = 0.8;
  ctx.beginPath(); ctx.ellipse(12, 8, 5, 3, 0, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.ellipse(12, 8, 2, 1.5, 0, 0, Math.PI * 2); ctx.stroke();

  // 顶面边缘暗色
  ctx.strokeStyle = '#5a3018'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.ellipse(12, 8, 9, 5, 0, 0, Math.PI * 2); ctx.stroke();
}

function _drawHayBale(canvas, rng) {
  const ctx = canvas.getContext('2d');
  const hayColor = '#c8a040';
  const darkHay = '#a08030';
  const lightHay = '#e0c060';

  // 主体（圆角矩形模拟）
  ctx.fillStyle = hayColor;
  ctx.fillRect(3, 6, 26, 16);
  ctx.fillRect(5, 4, 22, 2);
  ctx.fillRect(5, 22, 22, 2);

  // 轮廓
  ctx.strokeStyle = darkHay; ctx.lineWidth = 1;
  ctx.strokeRect(3.5, 6.5, 25, 15);

  // 草叶纹理
  ctx.fillStyle = darkHay;
  for (let i = 0; i < 8; i++) {
    const x = 5 + rng() * 20;
    const y = 7 + rng() * 13;
    ctx.fillRect(x, y, 1, 3 + Math.floor(rng() * 3));
  }

  // 高光
  ctx.fillStyle = lightHay;
  ctx.fillRect(8, 8, 3, 2);
  ctx.fillRect(16, 10, 2, 2);

  // 绳子
  ctx.fillStyle = '#6a5020';
  ctx.fillRect(14, 5, 2, 18);
}

function _drawSign(canvas, rng) {
  const ctx = canvas.getContext('2d');

  // 木桩
  ctx.fillStyle = '#6a4a28';
  ctx.fillRect(6, 12, 4, 24);
  ctx.fillStyle = '#5a3a18';
  ctx.fillRect(6, 12, 1, 24);
  ctx.fillStyle = '#7a5a38';
  ctx.fillRect(9, 13, 1, 22);

  // 招牌板
  ctx.fillStyle = '#a07848';
  ctx.fillRect(1, 2, 14, 12);
  ctx.strokeStyle = '#6a4a28'; ctx.lineWidth = 1;
  ctx.strokeRect(1.5, 2.5, 13, 11);

  // 文字线条（装饰）
  ctx.fillStyle = '#4a3018';
  ctx.fillRect(4, 5, 8, 1);
  ctx.fillRect(4, 8, 6, 1);
}

function _drawMushroom(canvas, rng, capColor) {
  const ctx = canvas.getContext('2d');

  // 菌柄
  ctx.fillStyle = '#e8d8c0';
  ctx.fillRect(5, 8, 4, 8);
  ctx.fillStyle = '#c8b8a0';
  ctx.fillRect(5, 8, 1, 8);

  // 菌帽
  ctx.fillStyle = capColor;
  _fillEllipse(ctx, 7, 7, 6, 5);

  // 菌帽斑点
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(4, 4, 2, 2);
  ctx.fillRect(8, 3, 2, 2);
  ctx.fillRect(6, 6, 1, 1);

  // 轮廓
  ctx.strokeStyle = _darken(capColor, 40); ctx.lineWidth = 0.8;
  ctx.beginPath(); ctx.ellipse(7, 7, 6, 5, 0, 0, Math.PI * 2); ctx.stroke();
}

// ══════════════════════════════════════════════════════════════
// 工具
// ══════════════════════════════════════════════════════════════

function _rng(seed) {
  let s = seed >>> 0;
  return () => {
    s += 0x6d2b79f5;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 0xffffffff;
  };
}

function _fillEllipse(ctx, cx, cy, rx, ry) {
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  ctx.fill();
}

function _darken(hex, amount) {
  const r = Math.max(0, parseInt(hex.slice(1, 3), 16) - amount);
  const g = Math.max(0, parseInt(hex.slice(3, 5), 16) - amount);
  const b = Math.max(0, parseInt(hex.slice(5, 7), 16) - amount);
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function _lighten(hex, amount) {
  const r = Math.min(255, parseInt(hex.slice(1, 3), 16) + amount);
  const g = Math.min(255, parseInt(hex.slice(3, 5), 16) + amount);
  const b = Math.min(255, parseInt(hex.slice(5, 7), 16) + amount);
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}
