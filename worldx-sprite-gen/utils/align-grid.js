/**
 * 精灵图网格对齐（Canvas2D 版）
 *
 * 在绿色背景上逐行扫描，找到实际内容行位置，
 * 重新对齐到标准 5×6 等分网格。在 chromakey 之前运行。
 */

const TARGET_COLUMNS = 6;
const TARGET_ROWS = 5;
const TARGET_CONTENT_ROWS = 4;

const BG_DIST_THRESHOLD = 60;
const ROW_EMPTY_RATIO = 0.95;
const MIN_GAP_PX = 3;

/**
 * @param {ImageData} imageData - 原始精灵图的 RGBA 像素数据
 * @returns {{ imageData: ImageData, aligned: boolean }}
 */
export function alignGrid(imageData) {
  const { width, height, data } = imageData;
  const pixels = data;
  const channels = 4;

  // Step 1: 检测背景色
  const bgColor = sampleBgColor(pixels, width, height, channels);

  // Step 2: 逐行扫描空白行
  const isEmptyRow = new Array(height);
  for (let y = 0; y < height; y++) {
    let bgCount = 0;
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * channels;
      const dist = colorDist(
        pixels[idx], pixels[idx + 1], pixels[idx + 2],
        bgColor.r, bgColor.g, bgColor.b
      );
      if (dist < BG_DIST_THRESHOLD) bgCount++;
    }
    isEmptyRow[y] = (bgCount / width) >= ROW_EMPTY_RATIO;
  }

  // Step 3: 提取内容带
  const bands = [];
  let inContent = false;
  let bandStart = 0;

  for (let y = 0; y <= height; y++) {
    const empty = y >= height || isEmptyRow[y];

    if (!empty && !inContent) {
      bandStart = y;
      inContent = true;
    } else if (empty && inContent) {
      let gapEnd = y;
      while (gapEnd < height && isEmptyRow[gapEnd]) gapEnd++;
      const gapSize = gapEnd - y;

      if (gapSize >= MIN_GAP_PX || gapEnd >= height) {
        bands.push({ start: bandStart, end: y - 1 });
        inContent = false;
      }
    }
  }
  if (inContent) {
    bands.push({ start: bandStart, end: height - 1 });
  }

  console.log(`[align-grid] Found ${bands.length} content band(s)`);

  // Step 4: 判断是否需要对齐
  const targetCellH = Math.floor(height / TARGET_ROWS);
  const TOLERANCE = 5;
  let alreadyAligned = bands.length <= TARGET_CONTENT_ROWS;
  if (alreadyAligned) {
    for (let i = 0; i < bands.length; i++) {
      const expectedStart = i * targetCellH;
      const expectedEnd = expectedStart + targetCellH - 1;
      const band = bands[i];
      if (band.start < expectedStart - TOLERANCE || band.end > expectedEnd + TOLERANCE) {
        alreadyAligned = false;
        break;
      }
    }
  }

  if (alreadyAligned) {
    console.log('[align-grid] Already aligned, skipping');
    return { imageData, aligned: false };
  }

  // Step 5: 合并多余的 bands
  let mergedBands = bands;
  if (bands.length > TARGET_CONTENT_ROWS) {
    mergedBands = mergeBands(bands, TARGET_CONTENT_ROWS);
    console.log(`[align-grid] Merged ${bands.length} bands → ${mergedBands.length}`);
  }

  // Step 6: 用 Canvas 将每个 band 缩放放入标准网格
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  // 填充背景色
  ctx.fillStyle = `rgb(${bgColor.r},${bgColor.g},${bgColor.b})`;
  ctx.fillRect(0, 0, width, height);

  // 从原始 imageData 创建一个临时 canvas 用于切割
  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = width;
  srcCanvas.height = height;
  const srcCtx = srcCanvas.getContext('2d');
  srcCtx.putImageData(imageData, 0, 0);

  for (let i = 0; i < mergedBands.length && i < TARGET_CONTENT_ROWS; i++) {
    const band = mergedBands[i];
    const srcH = band.end - band.start + 1;
    const targetY = i * targetCellH;

    if (srcH > targetCellH) {
      // 缩放到目标高度
      const scale = targetCellH / srcH;
      const newW = Math.round(width * scale);
      const newH = targetCellH;
      const offsetX = Math.round((width - newW) / 2);
      ctx.drawImage(srcCanvas, 0, band.start, width, srcH, offsetX, targetY, newW, newH);
    } else {
      // 垂直居中
      const offsetY = targetY + Math.round((targetCellH - srcH) / 2);
      ctx.drawImage(srcCanvas, 0, band.start, width, srcH, 0, offsetY, width, srcH);
    }
  }

  const result = ctx.getImageData(0, 0, width, height);
  console.log(`[align-grid] Aligned ${mergedBands.length} bands → standard grid`);
  return { imageData: result, aligned: true };
}

function mergeBands(bands, targetCount) {
  const result = bands.map(b => ({ ...b }));
  while (result.length > targetCount) {
    let minGap = Infinity;
    let minIdx = 0;
    for (let i = 0; i < result.length - 1; i++) {
      const gap = result[i + 1].start - result[i].end;
      if (gap < minGap) { minGap = gap; minIdx = i; }
    }
    result[minIdx].end = result[minIdx + 1].end;
    result.splice(minIdx + 1, 1);
  }
  return result;
}

function sampleBgColor(pixels, width, height, channels) {
  const ps = 5;
  const corners = [
    { x: 0, y: 0 },
    { x: width - ps, y: 0 },
    { x: 0, y: height - ps },
    { x: width - ps, y: height - ps },
  ];
  let tR = 0, tG = 0, tB = 0, n = 0;
  for (const c of corners) {
    for (let dy = 0; dy < ps; dy++) {
      for (let dx = 0; dx < ps; dx++) {
        const idx = ((c.y + dy) * width + (c.x + dx)) * channels;
        tR += pixels[idx]; tG += pixels[idx + 1]; tB += pixels[idx + 2];
        n++;
      }
    }
  }
  return { r: Math.round(tR / n), g: Math.round(tG / n), b: Math.round(tB / n) };
}

function colorDist(r1, g1, b1, r2, g2, b2) {
  return Math.sqrt((r1 - r2) ** 2 + (g1 - g2) ** 2 + (b1 - b2) ** 2);
}
