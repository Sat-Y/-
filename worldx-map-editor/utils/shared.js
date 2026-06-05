/**
 * shared.js — 共享工具函数（消除跨文件重复代码）
 */

/**
 * 加载图片（Promise 包装）
 */
export function loadImage(src) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('图片加载失败: ' + (typeof src === 'string' ? src.slice(0, 60) : 'unknown')));
    img.src = src;
  });
}

/**
 * 创建 canvas 并可选绘制图片
 */
export function createCanvas(w, h, img = null, smooth = false) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = smooth;
  if (img) ctx.drawImage(img, 0, 0, w, h);
  return canvas;
}

/**
 * DataURL → base64 字符串
 */
export function dataUrlToBase64(dataUrl) {
  if (!dataUrl) return null;
  if (!dataUrl.includes(',') && /^[A-Za-z0-9+/=]+$/.test(dataUrl)) return dataUrl;
  return dataUrl.replace(/^data:image\/\w+;base64,/, '');
}

/**
 * Base64 → Uint8Array
 */
export function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/**
 * 保存 Canvas 为 PNG 文件（Tauri fs）
 */
export async function saveCanvasPng(fs, path, canvas) {
  const b64 = canvas.toDataURL('image/png').replace(/^data:image\/\w+;base64,/, '');
  const bytes = base64ToBytes(b64);
  await fs.writeFile(path, bytes, { baseDir: 11 });
}

/**
 * 保存 DataURL 为 PNG 文件
 */
export async function saveDataUrlPng(fs, path, dataUrl) {
  const b64 = dataUrlToBase64(dataUrl);
  if (!b64) return;
  const bytes = base64ToBytes(b64);
  await fs.writeFile(path, bytes, { baseDir: 11 });
}

/**
 * 从 Tauri 读取图片文件为 Canvas
 */
export async function loadImageFromFile(invoke, path) {
  const bytes = await invoke('read_asset_binary', { path });
  const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
  const url = URL.createObjectURL(blob);
  try {
    const img = await loadImage(url);
    return createCanvas(img.naturalWidth || img.width, img.naturalHeight || img.height, img);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * 检查物件放置是否在有效区域内（边界+区块边界检查）
 */
export function isValidPlacement(wx, wy, pw, ph, margin, totalW, totalH, chunkW, chunkH) {
  if (wx < margin || wy < margin || wx + pw > totalW - margin || wy + ph > totalH - margin) return false;
  const chunkCol = Math.floor(wx / chunkW);
  const chunkRow = Math.floor(wy / chunkH);
  if (wx + pw > (chunkCol + 1) * chunkW) return false;
  if (wy + ph > (chunkRow + 1) * chunkH) return false;
  return true;
}

/**
 * 计算图片像素平均颜色
 */
export function averageColor(imageData, minAlpha = 30) {
  const d = imageData.data;
  let totalR = 0, totalG = 0, totalB = 0, count = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < minAlpha) continue;
    totalR += d[i]; totalG += d[i + 1]; totalB += d[i + 2]; count++;
  }
  if (count === 0) return { r: 0, g: 0, b: 0, count: 0 };
  return { r: totalR / count, g: totalG / count, b: totalB / count, count };
}

/**
 * 带超时的 fetch 封装
 */
export async function fetchWithTimeout(url, options, timeoutMs = 60000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: ctrl.signal });
    return res;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`请求超时 (${timeoutMs / 1000}s)`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
