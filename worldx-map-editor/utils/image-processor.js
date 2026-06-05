/**
 * ImageProcessor — 去绿幕 + BFS 连通区域切割 + 像素级碰撞推导 + 地面预处理
 */

const MAP_W = 960, MAP_H = 640;
// 渲染用 tile（条带遮挡）
const RENDER_TILE = 32, RENDER_GW = 30, RENDER_GH = 20;
// 碰撞用细粒度 tile（16px）
const COL_TILE = 8, COL_GW = 120, COL_GH = 80;

/**
 * 预处理地面层为模糊布局图（用于传给 AI 生成物件层时做参考）
 * 大幅模糊去掉纹理细节，但保留颜色和空间布局
 * @param {string} groundDataUrl - 地面层 dataURL
 * @returns {Promise<string>} 预处理后的 dataURL
 */
export async function simplifyGround(groundDataUrl) {
  const img = await _loadImage(groundDataUrl);
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;

  // 缩小到 1/8 再放大（极度模糊，纹理彻底消失，只剩色块轮廓）
  const smallW = Math.round(w / 8);
  const smallH = Math.round(h / 8);
  const smallCanvas = document.createElement('canvas');
  smallCanvas.width = smallW;
  smallCanvas.height = smallH;
  const sCtx = smallCanvas.getContext('2d');
  sCtx.imageSmoothingEnabled = true;
  sCtx.drawImage(img, 0, 0, smallW, smallH);

  // 放大回原尺寸（保留颜色，但无任何纹理细节）
  const outCanvas = document.createElement('canvas');
  outCanvas.width = w;
  outCanvas.height = h;
  const oCtx = outCanvas.getContext('2d');
  oCtx.imageSmoothingEnabled = true;
  oCtx.drawImage(smallCanvas, 0, 0, w, h);

  return outCanvas.toDataURL('image/png');
}

export function removeGreenScreen(img) {
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const imageData = ctx.getImageData(0, 0, w, h);
  const data = imageData.data;

  // 自动检测背景色：采样四角+四边中点+更多边缘点（共16个点），投票判断背景类型
  const samplePositions = [
    0,                              // 左上
    (w - 1) * 4,                    // 右上
    ((h - 1) * w) * 4,             // 左下
    ((h - 1) * w + (w - 1)) * 4,  // 右下
    (Math.floor(w / 2)) * 4,       // 上中
    ((h - 1) * w + Math.floor(w / 2)) * 4, // 下中
    (Math.floor(h / 2) * w) * 4,   // 左中
    (Math.floor(h / 2) * w + (w - 1)) * 4, // 右中
    // 额外边缘采样：四角偏内2px，增强判断可靠性
    (w + 2) * 4,                   // 左上+偏移
    (w + w - 3) * 4,               // 右上+偏移
    ((h - 2) * w + 2) * 4,        // 左下+偏移
    ((h - 2) * w + w - 3) * 4,    // 右下+偏移
  ];
  let greenCount = 0, magentaCount = 0, whiteCount = 0;
  for (const idx of samplePositions) {
    if (idx < 0 || idx + 3 >= data.length) continue;
    const r = data[idx], g = data[idx + 1], b = data[idx + 2];
    if (g > 80 && (g - Math.max(r, b)) > 30 && r < 120 && b < 120) greenCount++;
    // 洋红色判断：精确匹配 #FF00FF，同时兼容 AI 混色偏差（g 上限放宽到 80）
    if (r > 200 && b > 200 && g < 80) magentaCount++;
    if (r > 230 && g > 230 && b > 230) whiteCount++;
  }

  // 判断背景类型：洋红色优先（新流程强制使用洋红背景）
  const bgType = magentaCount >= 3 ? 'magenta' : whiteCount >= 4 ? 'white' : 'green';

  // 判断是否为背景像素
  const isBg = (idx) => {
    const r = data[idx], g = data[idx + 1], b = data[idx + 2], a = data[idx + 3];
    if (a < 10) return true;
    if (bgType === 'magenta') {
      // 洋红色：r>200, b>200, g<80，兼容 AI 混色偏差
      return r > 200 && b > 200 && g < 80;
    }
    if (bgType === 'white') {
      // 白色背景：只去纯白（阈值提高到240，保护建筑浅色地板和树冠高光）
      return r > 240 && g > 240 && b > 240;
    }
    // 绿幕
    if (g < 80) return false;
    const greenDominance = g - Math.max(r, b);
    return greenDominance > 30 && r < 120 && b < 120;
  };

  // 泛洪从四条边开始，去除连通的背景区域
  const visited = new Uint8Array(w * h);
  const queue = [];
  for (let x = 0; x < w; x++) {
    for (const y of [0, h - 1]) {
      const pos = y * w + x;
      if (!visited[pos] && isBg(pos * 4)) { visited[pos] = 1; queue.push(pos); }
    }
  }
  for (let y = 0; y < h; y++) {
    for (const x of [0, w - 1]) {
      const pos = y * w + x;
      if (!visited[pos] && isBg(pos * 4)) { visited[pos] = 1; queue.push(pos); }
    }
  }
  let head = 0;
  while (head < queue.length) {
    const pos = queue[head++];
    const px = pos % w, py = (pos / w) | 0;
    data[pos * 4 + 3] = 0;
    const nbs = [py > 0 ? pos - w : -1, py < h - 1 ? pos + w : -1, px > 0 ? pos - 1 : -1, px < w - 1 ? pos + 1 : -1];
    for (const nb of nbs) {
      if (nb >= 0 && !visited[nb] && isBg(nb * 4)) { visited[nb] = 1; queue.push(nb); }
    }
  }

  // 全局扫描：去除所有背景色像素（包括物件之间未连通到边缘的背景色）
  for (let i = 0; i < w * h; i++) {
    if (data[i * 4 + 3] === 0) continue; // 已透明
    if (isBg(i * 4)) {
      data[i * 4 + 3] = 0;
    }
  }

  // 边缘残留处理：
  // - 洋红色背景：硬切，无需渐隐（洋红和物件颜色不重叠，边缘干净）
  // - 白色背景：渐隐过渡（白色可能与物件高光重叠）
  // - 绿幕：渐隐过渡
  if (bgType !== 'magenta') {
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 0) continue;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (bgType === 'white') {
        // 接近纯白的边缘像素渐隐（只处理240以上，保护物件浅色高光）
        if (r > 240 && g > 240 && b > 240) {
          const brightness = (r + g + b) / 3;
          const fade = Math.min(1, (brightness - 240) / 15);
          if (fade > 0) data[i + 3] = Math.round(data[i + 3] * (1 - fade));
        }
      } else {
        // 绿幕边缘
        const greenDominance = g - Math.max(r, b);
        if (greenDominance > 15 && r < 140 && b < 140) {
          const fade = Math.min(1, greenDominance / 50);
          data[i + 3] = Math.round(data[i + 3] * (1 - fade * 0.8));
        }
      }
    }
  }

  // 去光晕 (defringe)：对紧邻透明像素的浅色边缘像素做 alpha 衰减
  // 解决白色背景抗锯齿残留（树冠/物件轮廓旁的白色/浅灰光晕）
  {
    const DEFRINGE_PASSES = 2;  // 多次腐蚀，去除 2px 宽的光晕
    for (let pass = 0; pass < DEFRINGE_PASSES; pass++) {
      const alphaSnapshot = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) alphaSnapshot[i] = data[i * 4 + 3];

      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const pos = y * w + x;
          if (alphaSnapshot[pos] === 0) continue; // 已透明
          // 检查是否紧邻透明像素
          let nearTransparent = false;
          if (x > 0 && alphaSnapshot[pos - 1] === 0) nearTransparent = true;
          else if (x < w - 1 && alphaSnapshot[pos + 1] === 0) nearTransparent = true;
          else if (y > 0 && alphaSnapshot[pos - w] === 0) nearTransparent = true;
          else if (y < h - 1 && alphaSnapshot[pos + w] === 0) nearTransparent = true;
          if (!nearTransparent) continue;

          const idx = pos * 4;
          const r = data[idx], g = data[idx + 1], b = data[idx + 2];
          const brightness = (r + g + b) / 3;

          // 浅色边缘像素（亮度 > 180）→ 按亮度衰减 alpha
          if (brightness > 180) {
            const fade = (brightness - 180) / 75; // 180→0%, 255→100%
            data[idx + 3] = Math.round(data[idx + 3] * Math.max(0, 1 - fade));
          }
        }
      }
    }
  }

  ctx.putImageData(imageData, 0, 0);
  canvas._pixelData = data;
  return canvas;
}

/**
 * 从去绿幕后的像素数据推导碰撞网格（8px 细粒度）。
 * 
 * 碰撞策略（配合深度遮挡）：
 *   - 物件只在底部 30% 区域产生碰撞（角色脚部检测）
 *   - 物件上部不产生碰撞，允许角色走入物件后方触发遮挡
 *   - 使用更精确的 alpha 阈值避免误判
 */
export function buildPixelCollision(processedCanvas) {
  const imgW = processedCanvas.width, imgH = processedCanvas.height;
  const pixelData = processedCanvas._pixelData
    || processedCanvas.getContext('2d').getImageData(0, 0, imgW, imgH).data;

  const grid = new Array(COL_GW * COL_GH).fill(0);
  const tileW = imgW / COL_GW, tileH = imgH / COL_GH;
  const THRESHOLD = 0.25; // 降低阈值以捕获更多碰撞区域

  for (let ty = 0; ty < COL_GH; ty++) {
    for (let tx = 0; tx < COL_GW; tx++) {
      const px0 = Math.floor(tx * tileW);
      const px1 = Math.min(imgW, Math.floor((tx + 1) * tileW));
      const py0 = Math.floor(ty * tileH);
      const py1 = Math.min(imgH, Math.floor((ty + 1) * tileH));

      let opaqueCount = 0;
      let totalCount = 0;
      for (let py = py0; py < py1; py++) {
        for (let px = px0; px < px1; px++) {
          totalCount++;
          if (pixelData[(py * imgW + px) * 4 + 3] > 30) opaqueCount++;
        }
      }
      if (totalCount > 0 && opaqueCount / totalCount >= THRESHOLD) {
        grid[ty * COL_GW + tx] = 1;
      }
    }
  }
  return grid;
}

/**
 * 基于物件 bbox 生成碰撞网格（不依赖像素扫描）。
 * 每个物件底部 30% 产生碰撞，顶部 70% 不产生碰撞（允许走入触发遮挡）。
 */
export function buildCollisionFromObjects(objects) {
  const grid = new Array(COL_GW * COL_GH).fill(0);
  for (const obj of objects) {
    const [mx, my, mw, mh] = obj.bbox;
    // 只对底部 30% 区域产生碰撞
    const collTop = my + mh * 0.7;
    const collBottom = my + mh;
    const tx0 = Math.max(0, Math.floor(mx / COL_TILE));
    const tx1 = Math.min(COL_GW - 1, Math.floor((mx + mw) / COL_TILE));
    const ty0 = Math.max(0, Math.floor(collTop / COL_TILE));
    const ty1 = Math.min(COL_GH - 1, Math.floor(collBottom / COL_TILE));
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        grid[ty * COL_GW + tx] = 1;
      }
    }
  }
  return grid;
}

/**
 * 为物件生成精确碰撞体：
 * 只保留每个物件 bbox 底部 30% 区域的碰撞，
 * 顶部 70% 清除碰撞（允许角色走进去，触发深度遮挡）
 */
export function refineCollisionForDepth(collision, objects) {
  // 先清除所有物件顶部区域的碰撞
  for (const obj of objects) {
    const [mx, my, mw, mh] = obj.bbox;
    const tx0 = Math.max(0, Math.floor(mx / COL_TILE));
    const tx1 = Math.min(COL_GW - 1, Math.floor((mx + mw) / COL_TILE));
    const tyTop = Math.max(0, Math.floor(my / COL_TILE));
    // 清除顶部 70% 的碰撞格（留底部 30% 作为碰撞体）
    const tyCutoff = Math.floor((my + mh * 0.7) / COL_TILE);

    for (let ty = tyTop; ty < tyCutoff && ty < COL_GH; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        collision[ty * COL_GW + tx] = 0;
      }
    }
  }
  return collision;
}

export function sliceObjects(processedCanvas, options = {}) {
  const imgW = processedCanvas.width, imgH = processedCanvas.height;
  const ctx = processedCanvas.getContext('2d');
  const pixelData = processedCanvas._pixelData || ctx.getImageData(0, 0, imgW, imgH).data;

  const MIN_OBJ_SIZE = options.minSize || 30;
  const ALPHA_THRESHOLD = 50;

  // ── 原始不透明掩码 ──
  const opaque = new Uint8Array(imgW * imgH);
  for (let i = 0; i < imgW * imgH; i++) opaque[i] = pixelData[i * 4 + 3] > ALPHA_THRESHOLD ? 1 : 0;

  // ── 方向一：腐蚀（Erosion 1px）──
  // 对不透明掩码做一次 4邻域腐蚀，断开相邻物件之间细小的连接像素
  // 腐蚀后的掩码只用于 BFS 连通分析，不影响实际渲染像素
  const eroded = new Uint8Array(imgW * imgH);
  for (let y = 0; y < imgH; y++) {
    for (let x = 0; x < imgW; x++) {
      const pos = y * imgW + x;
      if (!opaque[pos]) continue;
      // 4邻域全为不透明才保留（腐蚀）
      const top    = y > 0           ? opaque[(y - 1) * imgW + x] : 0;
      const bottom = y < imgH - 1    ? opaque[(y + 1) * imgW + x] : 0;
      const left   = x > 0           ? opaque[y * imgW + x - 1]   : 0;
      const right  = x < imgW - 1    ? opaque[y * imgW + x + 1]   : 0;
      if (top && bottom && left && right) eroded[pos] = 1;
    }
  }

  // ── BFS 连通区域（基于腐蚀后掩码）──
  const labels = new Int32Array(imgW * imgH);
  let labelCount = 0;
  const regions = [];

  for (let sy = 0; sy < imgH; sy++) {
    for (let sx = 0; sx < imgW; sx++) {
      const pos = sy * imgW + sx;
      if (!eroded[pos] || labels[pos]) continue;
      labelCount++;
      const pixels = [];
      const q = [pos]; labels[pos] = labelCount; let hd = 0;
      while (hd < q.length) {
        const p = q[hd++];
        pixels.push(p);
        const px = p % imgW, py = (p / imgW) | 0;
        const nbs = [py > 0 ? p - imgW : -1, py < imgH - 1 ? p + imgW : -1, px > 0 ? p - 1 : -1, px < imgW - 1 ? p + 1 : -1];
        for (const nb of nbs) { if (nb >= 0 && eroded[nb] && !labels[nb]) { labels[nb] = labelCount; q.push(nb); } }
      }
      regions.push(pixels);
    }
  }

  // ── 计算 tight bbox（基于腐蚀区域）──
  const bboxes = regions.map(pixels => {
    let minX = imgW, minY = imgH, maxX = 0, maxY = 0;
    for (const p of pixels) {
      const px = p % imgW, py = (p / imgW) | 0;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    return { minX, minY, maxX, maxY, pixelCount: pixels.length };
  });

  // ── 过滤噪点 ──
  const MIN_PIXELS = MIN_OBJ_SIZE * MIN_OBJ_SIZE * 0.3;
  const filtered = bboxes.filter(b => b.pixelCount >= MIN_PIXELS);

  // ── 过滤过大物件（建筑整体，由 structureCanvas 渲染）──
  const MAX_BBOX_RATIO = 0.5;
  let valid = filtered.filter(b => {
    const w = b.maxX - b.minX, h = b.maxY - b.minY;
    if (w < MIN_OBJ_SIZE || h < MIN_OBJ_SIZE) return false;
    if (w > imgW * MAX_BBOX_RATIO || h > imgH * MAX_BBOX_RATIO) return false;
    return true;
  });

  // ── 方向二：投影切割（对仍然过大的区域，找密度为0的分割线拆分）──
  const SPLIT_THRESHOLD = imgW * 0.25; // bbox 宽度超过图片 25% 才尝试切割
  const splitResults = [];
  for (const b of valid) {
    const bw = b.maxX - b.minX + 1;
    const bh = b.maxY - b.minY + 1;
    if (bw < SPLIT_THRESHOLD && bh < SPLIT_THRESHOLD) {
      splitResults.push(b);
      continue;
    }
    // 尝试在原始 opaque 掩码上找垂直/水平分割线（投影密度为0的列/行）
    const split = _trySplitBbox(b, opaque, imgW, imgH, MIN_OBJ_SIZE);
    for (const s of split) splitResults.push(s);
  }
  valid = splitResults;

  // ── 生成物件切片 ──
  const scX = MAP_W / imgW, scY = MAP_H / imgH;
  const objects = [];

  for (let i = 0; i < valid.length; i++) {
    const b = valid[i];
    // bbox 扩展 1px（腐蚀收缩了边缘，需要补回来），并用原始 opaque 掩码
    const bMinX = Math.max(0, b.minX - 1);
    const bMinY = Math.max(0, b.minY - 1);
    const bMaxX = Math.min(imgW - 1, b.maxX + 1);
    const bMaxY = Math.min(imgH - 1, b.maxY + 1);
    const sw = bMaxX - bMinX + 1, sh = bMaxY - bMinY + 1;

    // 紧缩裁剪：基于原始 opaque（非腐蚀）精确扫描边界
    let tMinX = sw, tMinY = sh, tMaxX = 0, tMaxY = 0;
    for (let sy = 0; sy < sh; sy++) {
      for (let sx = 0; sx < sw; sx++) {
        const gx = bMinX + sx, gy = bMinY + sy;
        if (gx >= 0 && gx < imgW && gy >= 0 && gy < imgH && opaque[gy * imgW + gx]) {
          if (sx < tMinX) tMinX = sx;
          if (sx > tMaxX) tMaxX = sx;
          if (sy < tMinY) tMinY = sy;
          if (sy > tMaxY) tMaxY = sy;
        }
      }
    }

    if (tMaxX < tMinX || tMaxY < tMinY) continue;

    const tightW = tMaxX - tMinX + 1;
    const tightH = tMaxY - tMinY + 1;

    const slice = document.createElement('canvas');
    slice.width = tightW; slice.height = tightH;
    slice.getContext('2d').drawImage(
      processedCanvas,
      bMinX + tMinX, bMinY + tMinY, tightW, tightH,
      0, 0, tightW, tightH
    );

    const mx = (bMinX + tMinX) * scX;
    const my = (bMinY + tMinY) * scY;
    const mw = tightW * scX;
    const mh = tightH * scY;

    const minMapSize = MIN_OBJ_SIZE * scX;
    if (mw < minMapSize || mh < minMapSize) continue;

    // 找切片中最低不透明行（真实接地点）
    let groundRow = tightH - 1;
    const sliceCtx = slice.getContext('2d');
    const slicePixels = sliceCtx.getImageData(0, 0, tightW, tightH).data;
    for (let sy = tightH - 1; sy >= 0; sy--) {
      let hasOpaque = false;
      for (let sx = 0; sx < tightW; sx++) {
        if (slicePixels[(sy * tightW + sx) * 4 + 3] > 30) { hasOpaque = true; break; }
      }
      if (hasOpaque) { groundRow = sy; break; }
    }
    const sortY = my + groundRow * scY;

    objects.push({
      id: `obj_${i}`, name: `物件${i + 1}`,
      bbox: [mx, my, mw, mh],
      sortY,
      type: (my < MAP_H * 0.15) ? 'wall_decor' : 'furniture',
      _sliceCanvas: slice,
    });
  }
  return objects;
}

/**
 * 方向二：对单个 bbox 区域尝试投影切割
 * 在原始 opaque 掩码上，找该区域内垂直/水平方向投影密度为0的分割线
 * 返回切割后的子 bbox 数组（无法切割则返回原 bbox）
 */
function _trySplitBbox(b, opaque, imgW, imgH, minSize) {
  const bw = b.maxX - b.minX + 1;
  const bh = b.maxY - b.minY + 1;

  // ── 尝试垂直切割（找列投影密度为0的列）──
  const colDensity = new Uint16Array(bw);
  for (let y = b.minY; y <= b.maxY; y++) {
    for (let x = b.minX; x <= b.maxX; x++) {
      if (opaque[y * imgW + x]) colDensity[x - b.minX]++;
    }
  }

  const vGaps = _findGaps(colDensity, bw); // 密度为0的列范围
  if (vGaps.length > 0) {
    return _splitByGaps(b, vGaps, 'vertical', opaque, imgW, imgH, minSize);
  }

  // ── 尝试水平切割（找行投影密度为0的行）──
  const rowDensity = new Uint16Array(bh);
  for (let y = b.minY; y <= b.maxY; y++) {
    for (let x = b.minX; x <= b.maxX; x++) {
      if (opaque[y * imgW + x]) rowDensity[y - b.minY]++;
    }
  }

  const hGaps = _findGaps(rowDensity, bh);
  if (hGaps.length > 0) {
    return _splitByGaps(b, hGaps, 'horizontal', opaque, imgW, imgH, minSize);
  }

  return [b]; // 无法切割
}

/**
 * 在投影密度数组中找到密度为0的连续区间（分割线）
 */
function _findGaps(density, len) {
  const gaps = [];
  let inGap = false, gapStart = 0;
  for (let i = 0; i < len; i++) {
    if (density[i] === 0) {
      if (!inGap) { inGap = true; gapStart = i; }
    } else {
      if (inGap) { gaps.push({ start: gapStart, end: i - 1 }); inGap = false; }
    }
  }
  if (inGap) gaps.push({ start: gapStart, end: len - 1 });
  return gaps;
}

/**
 * 按分割线把一个 bbox 切成多个子 bbox
 */
function _splitByGaps(b, gaps, dir, opaque, imgW, imgH, minSize) {
  const results = [];
  let prev = dir === 'vertical' ? b.minX : b.minY;

  for (const gap of gaps) {
    const absStart = (dir === 'vertical' ? b.minX : b.minY) + gap.start;
    const absEnd   = (dir === 'vertical' ? b.minX : b.minY) + gap.end;
    const mid = Math.round((absStart + absEnd) / 2);

    // 左/上半
    const sub = dir === 'vertical'
      ? { minX: prev, maxX: mid, minY: b.minY, maxY: b.maxY }
      : { minX: b.minX, maxX: b.maxX, minY: prev, maxY: mid };
    const sw = sub.maxX - sub.minX, sh = sub.maxY - sub.minY;
    if (sw >= minSize && sh >= minSize) results.push({ ...sub, pixelCount: _countPixels(sub, opaque, imgW) });
    prev = mid + 1;
  }

  // 最后一段
  const last = dir === 'vertical'
    ? { minX: prev, maxX: b.maxX, minY: b.minY, maxY: b.maxY }
    : { minX: b.minX, maxX: b.maxX, minY: prev, maxY: b.maxY };
  const lw = last.maxX - last.minX, lh = last.maxY - last.minY;
  if (lw >= minSize && lh >= minSize) results.push({ ...last, pixelCount: _countPixels(last, opaque, imgW) });

  return results.length > 1 ? results : [b];
}

function _countPixels(b, opaque, imgW) {
  let count = 0;
  for (let y = b.minY; y <= b.maxY; y++)
    for (let x = b.minX; x <= b.maxX; x++)
      if (opaque[y * imgW + x]) count++;
  return count;
}

/**
 * 处理建筑层：去背景 → BFS 切割 → 基于物件bbox生成碰撞（配合深度遮挡）
 * @param {string} buildingDataUrl
 * @param {object} [options] - { minSize: 最小物件像素尺寸, 默认30 }
 * 返回 { buildingCanvas, collision, rawCollision, collisionGrid: {gw,gh,tile}, objects }
 */
export async function process(buildingDataUrl, options = {}) {
  const img = await _loadImage(buildingDataUrl);
  const processed = removeGreenScreen(img);
  const objects = sliceObjects(processed, options);

  // 使用基于物件 bbox 的碰撞（底部30%），更精准
  const collision = buildCollisionFromObjects(objects);

  return {
    buildingCanvas: processed,
    collision,
    rawCollision: null,  // 不再需要像素级碰撞扫描
    collisionGrid: { gw: COL_GW, gh: COL_GH, tile: COL_TILE },
    objects,
  };
}

/**
 * 从白底素材图中提取预制体（Prefab）列表，并自动打语义标签（subtype）
 *
 * subtype 取值：
 *   building 类：'building'
 *   prop 类：'tree' | 'rock' | 'well' | 'lamp' | 'fence' | 'flower' | 'barrel' | 'prop'
 *
 * @param {string} dataUrl - 白底素材图 dataURL
 * @returns {Promise<{ buildings: Prefab[], props: Prefab[] }>}
 */
export async function extractPrefabs(dataUrl) {
  const img = await _loadImage(dataUrl);
  const processed = removeGreenScreen(img);
  const allObjects = sliceObjects(processed, { minSize: 20 });

  const BUILDING_AREA_THRESHOLD = MAP_W * MAP_H * 0.05;
  const buildings = [], props = [];

  for (const obj of allObjects) {
    const [mx, my, mw, mh] = obj.bbox;
    // 先做颜色分类，排除大树/灌木等被面积误判为建筑的情况
    const colorSubtype = _classifyPrefab(obj._sliceCanvas, mw, mh);
    const NON_BUILDING_SUBTYPES = new Set(['tree', 'stump', 'flower', 'hay', 'rock']);
    const isBuilding = mw * mh > BUILDING_AREA_THRESHOLD && !NON_BUILDING_SUBTYPES.has(colorSubtype);
    const collisionRatio = isBuilding ? 0.5 : 0.3;
    const collision = _buildRectCollision(mx, my + mh * (1 - collisionRatio), mw, mh * collisionRatio);

    // 自动打语义标签
    const subtype = isBuilding ? 'building' : colorSubtype;

    const prefab = {
      canvas: obj._sliceCanvas,
      bbox: [mx, my, mw, mh],
      sortY: obj.sortY,
      type: isBuilding ? 'building' : 'prop',
      subtype,
      collision,
    };
    if (isBuilding) buildings.push(prefab);
    else props.push(prefab);
  }

  return { buildings, props };
}

/**
 * 自动分类 prop：基于宽高比 + 像素颜色主色调 + 面积
 *
 * 宽高比规则（形状优先）：
 *   宽/高 > 2.8 → fence（横向长条）
 *   高/宽 > 2.5 → lamp（细高柱）
 *
 * 颜色 + 面积规则：
 *   绿色主导 → tree（大）/ flower（小）
 *   黄/金色主导 → hay（干草堆，大）/ chest（小）
 *   灰色主导（低饱和）：
 *     较大且接近正方形 → well（水井）—— 权重降低，需额外尺寸判断
 *     高且细            → lamp（补充判断）
 *     较小且扁          → rock
 *     其他              → crate（木箱/石块兜底）
 *   棕色主导（R高G中B低）：
 *     宽高近似正方形   → barrel
 *     宽扁             → chest（木箱/宝箱）
 *     其他             → cart（推车/大物件）
 *   红/橙色主导 → sign（路牌/告示牌，通常有红棕色木框）
 *   其他 → prop（通用兜底）
 */
function _classifyPrefab(canvas, mw, mh) {
  const aspectRatio = mw / mh;

  // 形状优先判断
  if (aspectRatio > 2.8) return 'fence';
  if (aspectRatio < 0.38) return 'lamp';

  // 颜色分析
  const ctx = canvas.getContext('2d');
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;

  let totalR = 0, totalG = 0, totalB = 0, count = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 30) continue;
    totalR += data[i];
    totalG += data[i + 1];
    totalB += data[i + 2];
    count++;
  }
  if (count === 0) return 'prop';

  const avgR = totalR / count;
  const avgG = totalG / count;
  const avgB = totalB / count;
  const area = mw * mh;

  const maxCh = Math.max(avgR, avgG, avgB);
  const minCh = Math.min(avgR, avgG, avgB);
  const saturation = maxCh > 0 ? (maxCh - minCh) / maxCh : 0;

  // 绿色主导
  if (avgG > avgR * 1.12 && avgG > avgB * 1.2) {
    if (area > 6000) return 'tree';
    if (area > 1500) return 'stump'; // 中等绿色：树桩/灌木
    return 'flower';
  }

  // 黄/金色主导（R高、G较高、B低 → 干草、木料）
  if (avgR > 160 && avgG > 120 && avgG > avgB * 1.6 && avgR > avgB * 1.8 && saturation > 0.25) {
    return area > 4000 ? 'hay' : 'chest';
  }

  // 灰色主导（低饱和度）
  if (saturation < 0.22 && avgR > 55) {
    if (area > 5000 && aspectRatio > 0.7 && aspectRatio < 1.5) return 'well'; // 较大且接近方形才是水井
    if (mh > mw * 1.6) return 'lamp';   // 细高灰色 → 灯柱/路标柱
    if (area < 2000) return 'rock';      // 小灰色 → 石头
    return 'crate';                      // 中等灰色 → 石箱/板条箱
  }

  // 棕色主导（R最高，G中等，B最低）
  if (avgR > avgG * 1.12 && avgR > avgB * 1.45 && avgG > avgB) {
    if (aspectRatio > 0.75 && aspectRatio < 1.35) return 'barrel'; // 接近方形 → 桶
    if (aspectRatio >= 1.35) return 'chest';  // 宽扁 → 木箱
    return 'cart';                            // 高窄棕色 → 推车/木架
  }

  // 红/橙色主导（路牌、告示牌常有红棕木框）
  if (avgR > avgG * 1.3 && avgR > avgB * 1.6 && avgR > 120) {
    return 'sign';
  }

  return 'prop';
}


function _buildRectCollision(mx, my, mw, mh) {
  const grid = new Array(COL_GW * COL_GH).fill(0);
  const tx0 = Math.max(0, Math.floor(mx / COL_TILE));
  const tx1 = Math.min(COL_GW - 1, Math.floor((mx + mw) / COL_TILE));
  const ty0 = Math.max(0, Math.floor(my / COL_TILE));
  const ty1 = Math.min(COL_GH - 1, Math.floor((my + mh) / COL_TILE));
  for (let ty = ty0; ty <= ty1; ty++)
    for (let tx = tx0; tx <= tx1; tx++)
      grid[ty * COL_GW + tx] = 1;
  return grid;
}

function _loadImage(src) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('图片加载失败'));
    img.src = src;
  });
}

/**
 * 把图片中的白色/接近白色背景变为透明，非白色内容完整保留。
 * 用于瓦片模式的背景层处理：白底完整图去掉白色 → 透明底背景层
 * （建筑壳、石路、树坑等保留；室外草地白色→透明，露出底层瓦片）
 *
 * @param {string} dataUrl - 白底背景层图片 dataURL
 * @param {number} [threshold=240] - 白色判断阈值，RGB 均超过此值视为白色
 * @returns {Promise<HTMLCanvasElement>} 透明底背景层 Canvas
 */
export async function makeWhiteTransparent(dataUrl, threshold = 240) {
  const img = await _loadImage(dataUrl);
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;

  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);

  const imageData = ctx.getImageData(0, 0, w, h);
  const data = imageData.data;

  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
    if (a < 10) continue;
    if (r >= threshold && g >= threshold && b >= threshold) {
      // 接近纯白：完全透明
      data[i + 3] = 0;
    } else if (r > 220 && g > 220 && b > 220) {
      // 接近白但未达阈值：按亮度做渐隐过渡，软化边缘
      const brightness = (r + g + b) / 3;
      const fade = (brightness - 220) / (threshold - 220);
      data[i + 3] = Math.round(a * (1 - Math.min(1, fade)));
    }
  }

  ctx.putImageData(imageData, 0, 0);
  return canvas;
}
