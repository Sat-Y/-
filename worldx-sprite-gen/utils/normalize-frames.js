/**
 * 精灵图帧大小归一化（Canvas2D 版）
 *
 * 检测每帧内容的 bounding box，如果最大占比 > 88%，
 * 统一缩放所有帧并居中，防止内容溢出到相邻帧。
 *
 * 输入必须是已去除背景的透明 PNG（chromakey 之后）。
 */

const COLUMNS = 6;
const ROWS = 5;
const CONTENT_ROWS = 4;
const MAX_CONTENT_RATIO = 0.88;
const MIN_OPAQUE_PIXELS = 20;

/**
 * @param {ImageData} imageData - 透明背景的 RGBA 像素数据
 * @returns {ImageData} 归一化后的像素数据
 */
export function normalizeFrames(imageData) {
  const { width, height, data } = imageData;
  const pixels = data;
  const channels = 4;

  const cellW = Math.floor(width / COLUMNS);
  const cellH = Math.floor(height / ROWS);

  // Step 1: 找到最大 bounding box
  let maxContentW = 0;
  let maxContentH = 0;
  let framesAnalyzed = 0;

  for (let row = 0; row < CONTENT_ROWS; row++) {
    const frameCols = row === 3 ? 3 : 6;
    for (let col = 0; col < frameCols; col++) {
      const bbox = getFrameBBox(pixels, width, height, channels, col, row, cellW, cellH);
      if (!bbox) continue;
      framesAnalyzed++;
      maxContentW = Math.max(maxContentW, bbox.w);
      maxContentH = Math.max(maxContentH, bbox.h);
    }
  }

  if (framesAnalyzed === 0) {
    console.log('[normalize] No content frames found, skipping');
    return imageData;
  }

  const ratioW = maxContentW / cellW;
  const ratioH = maxContentH / cellH;
  const maxRatio = Math.max(ratioW, ratioH);

  console.log(
    `[normalize] Max content: ${maxContentW}x${maxContentH} in cell ${cellW}x${cellH} ` +
    `(ratio: ${ratioW.toFixed(2)} x ${ratioH.toFixed(2)}, frames: ${framesAnalyzed})`
  );

  if (maxRatio <= MAX_CONTENT_RATIO) {
    console.log('[normalize] Content fits, no scaling needed');
    return imageData;
  }

  // Step 2: 计算缩放系数
  const scale = MAX_CONTENT_RATIO / maxRatio;
  console.log(`[normalize] Scaling all frames by ${scale.toFixed(3)}`);

  // Step 3: 用 Canvas 逐帧缩放居中
  // 源 canvas
  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = width;
  srcCanvas.height = height;
  const srcCtx = srcCanvas.getContext('2d');
  srcCtx.putImageData(imageData, 0, 0);

  // 目标 canvas（透明）
  const dstCanvas = document.createElement('canvas');
  dstCanvas.width = width;
  dstCanvas.height = height;
  const dstCtx = dstCanvas.getContext('2d');

  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLUMNS; col++) {
      const cellX = col * cellW;
      const cellY = row * cellH;
      const extractW = Math.min(cellW, width - cellX);
      const extractH = Math.min(cellH, height - cellY);
      if (extractW <= 0 || extractH <= 0) continue;

      // 空行或站立行的空槽 → 原样复制
      if (row >= CONTENT_ROWS || (row === 3 && col >= 3)) {
        dstCtx.drawImage(srcCanvas, cellX, cellY, extractW, extractH, cellX, cellY, extractW, extractH);
        continue;
      }

      // 有效帧 → 缩放居中
      const newW = Math.max(1, Math.round(extractW * scale));
      const newH = Math.max(1, Math.round(extractH * scale));
      const offsetX = cellX + Math.round((extractW - newW) / 2);
      const offsetY = cellY + Math.round((extractH - newH) / 2);

      dstCtx.drawImage(srcCanvas, cellX, cellY, extractW, extractH, offsetX, offsetY, newW, newH);
    }
  }

  const result = dstCtx.getImageData(0, 0, width, height);
  console.log(`[normalize] Done`);
  return result;
}

function getFrameBBox(pixels, imgW, imgH, channels, col, row, cellW, cellH) {
  const startX = col * cellW;
  const startY = row * cellH;
  const endX = Math.min(startX + cellW, imgW);
  const endY = Math.min(startY + cellH, imgH);

  let minX = endX, maxX = startX, minY = endY, maxY = startY;
  let opaqueCount = 0;

  for (let y = startY; y < endY; y++) {
    for (let x = startX; x < endX; x++) {
      const idx = (y * imgW + x) * channels;
      if (pixels[idx + 3] > 10) {
        opaqueCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (opaqueCount < MIN_OPAQUE_PIXELS) return null;

  return {
    x: minX - startX,
    y: minY - startY,
    w: maxX - minX + 1,
    h: maxY - minY + 1,
  };
}
