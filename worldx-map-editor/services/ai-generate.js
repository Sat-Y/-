/**
 * services/ai-generate.js — AI 素材生成服务
 *
 * 复用 map-generator.js 的 API 基础设施
 * 支持三种模式：
 *   1. 瓦片组生成：主题 → 256×256 spritesheet → 切割入库
 *   2. 单体物件生成：描述 → PNG → 去背 → 入库
 *   3. 批量生成一套：主题 → 先生成地面瓦片 + 多个物件 → 全部入库
 */

const TILE_SIZE = 32;

export function createAIGenerator() {
  let _mapGenerator = null;

  function init(mapGenerator) {
    _mapGenerator = mapGenerator;
  }

  // ═══════════════════════════════════════════════════════
  // 1. 瓦片组生成（Spritesheet）
  // ═══════════════════════════════════════════════════════

  async function generateTileset(theme, style, onLog) {
    if (!_mapGenerator) throw new Error('AI Generator not initialized');

    const prompt = _buildTilesetPrompt(theme, style);
    if (onLog) onLog(`🎨 AI生成瓦片组: "${theme}"...`);

    let base64;
    try {
      base64 = await _callWithProgress(_mapGenerator.callImageAPI, [prompt, null, onLog], onLog, '生成瓦片组');
    } catch (e) {
      if (onLog) onLog(`❌ API调用失败: ${e?.message || String(e)}`);
      throw new Error(`生图API失败: ${e?.message || String(e)}`);
    }

    if (!base64 || base64.length < 100) {
      throw new Error('API返回的图片数据无效（为空或太小）');
    }

    if (onLog) onLog(`📦 收到图片数据 (${(base64.length / 1024).toFixed(0)}KB)，正在切割...`);

    const img = await _base64ToImage(base64);
    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = img.width;
    srcCanvas.height = img.height;
    srcCanvas.getContext('2d').drawImage(img, 0, 0);

    const cols = Math.floor(img.width / TILE_SIZE);
    const rows = Math.floor(img.height / TILE_SIZE);
    const tiles = [];
    const meta = [];

    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const tile = document.createElement('canvas');
        tile.width = TILE_SIZE;
        tile.height = TILE_SIZE;
        const ctx = tile.getContext('2d');
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(srcCanvas, col * TILE_SIZE, row * TILE_SIZE, TILE_SIZE, TILE_SIZE, 0, 0, TILE_SIZE, TILE_SIZE);

        if (_isBlankTile(tile)) continue;

        tiles.push(tile);
        meta.push({ row, col, category: 'terrain', name: `${theme}_r${row}c${col}` });
      }
    }

    if (onLog) onLog(`✅ 切割完成: ${tiles.length} 个有效瓦片 (${img.width}×${img.height}, ${cols}×${rows}格)`);
    return { tiles, meta, sourceCanvas: srcCanvas };
  }

  // ═══════════════════════════════════════════════════════
  // 2. 单体物件生成（去背）
  // ═══════════════════════════════════════════════════════

  async function generateProp(description, options = {}, onLog) {
    if (!_mapGenerator) throw new Error('AI Generator not initialized');

    const { estimatedSize = [64, 96], style = 'stardew_valley' } = options;
    const prompt = _buildPropPrompt(description, estimatedSize, style);
    if (onLog) onLog(`🌳 AI生成物件: "${description}"...`);

    let base64;
    try {
      base64 = await _callWithProgress(_mapGenerator.callImageAPI, [prompt, null, onLog], onLog, '生成物件');
    } catch (e) {
      if (onLog) onLog(`❌ API调用失败: ${e?.message || String(e)}`);
      throw new Error(`生图API失败: ${e?.message || String(e)}`);
    }

    if (!base64 || base64.length < 100) {
      throw new Error('API返回的图片数据无效');
    }

    if (onLog) onLog(`📦 收到图片 (${(base64.length / 1024).toFixed(0)}KB)，去除背景...`);

    const img = await _base64ToImage(base64);
    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = img.width;
    srcCanvas.height = img.height;
    srcCanvas.getContext('2d').drawImage(img, 0, 0);

    const cleanCanvas = _removeBackground(srcCanvas);
    const cropped = _cropToContent(cleanCanvas);

    if (onLog) onLog(`✅ 物件完成: ${cropped.width}×${cropped.height}px`);
    return { canvas: cropped, width: cropped.width, height: cropped.height };
  }

  // ═══════════════════════════════════════════════════════
  // 3. 批量生成一套
  // ═══════════════════════════════════════════════════════

  /**
   * 一键生成一整套素材
   * @param {string} theme - 主题（如"星露谷小镇"）
   * @param {Function} onLog - 日志回调
   * @param {Function} onProgress - 进度回调 (current, total, item)
   * @returns {{ tilesets: object, props: object[] }}
   */
  async function generatePack(theme, onLog, onProgress) {
    if (!_mapGenerator) throw new Error('AI Generator not initialized');

    // 一键生成只生成物件（不含瓦片，瓦片由单独的瓦片组模式生成）
    const propList = [
      { desc: `${theme}中的一棵大树`, size: [64, 96], targetGrid: [2, 3], tags: ['nature', 'tree', 'blocking'] },
      { desc: `${theme}中的小灌木`, size: [32, 32], targetGrid: [1, 1], tags: ['nature', 'bush'] },
      { desc: `${theme}中的一栋房子建筑`, size: [128, 160], targetGrid: [4, 5], tags: ['building', 'blocking'] },
      { desc: `${theme}中的木栅栏段`, size: [32, 32], targetGrid: [1, 1], tags: ['prop', 'fence', 'blocking'] },
      { desc: `${theme}中的路灯或灯柱`, size: [32, 64], targetGrid: [1, 2], tags: ['prop', 'lamp', 'blocking'] },
      { desc: `${theme}中的装饰花丛`, size: [32, 32], targetGrid: [1, 1], tags: ['nature', 'flower'] },
      { desc: `${theme}中的石头堆`, size: [64, 32], targetGrid: [2, 1], tags: ['nature', 'rock', 'blocking'] },
      { desc: `${theme}中的路边标识牌`, size: [32, 48], targetGrid: [1, 2], tags: ['prop', 'sign'] },
    ];

    const total = propList.length;
    let current = 0;
    const results = { tileset: null, props: [] };

    if (onLog) onLog(`📋 开始生成一套物件 [${theme}] (共${total}项)...`);

    // Step 2: 逐个生成物件
    for (let i = 0; i < propList.length; i++) {
      const item = propList[i];
      const shortName = item.desc.replace(theme, '').replace('中的', '').trim();
      if (onProgress) onProgress(current, total, shortName);

      try {
        const result = await generateProp(item.desc, { estimatedSize: item.size }, onLog);

        // 自动缩放到目标格数
        const targetW = item.targetGrid[0] * TILE_SIZE;
        const targetH = item.targetGrid[1] * TILE_SIZE;
        let finalCanvas = result.canvas;
        if (result.width !== targetW || result.height !== targetH) {
          finalCanvas = scaleCanvas(result.canvas, targetW, targetH);
          if (onLog) onLog(`📐 缩放: ${result.width}×${result.height} → ${targetW}×${targetH}px (${item.targetGrid[0]}×${item.targetGrid[1]}格)`);
        }

        results.props.push({
          canvas: finalCanvas,
          width: targetW,
          height: targetH,
          name: shortName,
          tags: item.tags,
          walkable: !item.tags.includes('blocking'),
        });
        current++;
        if (onProgress) onProgress(current, total, `${shortName} ✓`);
      } catch (e) {
        if (onLog) onLog(`⚠️ ${shortName}生成失败: ${e.message}，跳过`);
        current++;
      }

      // 每次生成间隔1秒避免API限流
      if (i < propList.length - 1) {
        await _delay(1000);
      }
    }

    if (onLog) onLog(`🎉 批量生成完成! 瓦片: ${results.tileset ? results.tileset.tiles.length : 0}个, 物件: ${results.props.length}个`);
    return results;
  }

  // ═══════════════════════════════════════════════════════
  // Prompt 构建
  // ═══════════════════════════════════════════════════════

  function _buildTilesetPrompt(theme, style) {
    return `Create a 256x256 pixel art tileset spritesheet for a 2D top-down RPG game.
Theme: "${theme}"
Style: ${style || 'Stardew Valley pixel art'}

STRICT LAYOUT REQUIREMENTS:
- Image MUST be exactly 256x256 pixels
- MUST contain exactly 8 columns × 8 rows of 32x32 pixel tiles
- Each tile MUST be self-contained within its 32x32 cell - NO element should cross cell boundaries
- Draw grid lines mentally: every 32px is a boundary that NO artwork should cross
- Each tile must work as an independent, seamless piece

Content per row:
- Row 0-1: Plain ground variants (grass, dirt) - subtle color/texture differences only
- Row 2-3: Ground with small centered decorations (tiny flower, pebble, leaf - FULLY inside 32x32)
- Row 4-5: Path/road surface tiles
- Row 6-7: Alternative terrain (water, sand, stone)

Style rules:
- Top-down orthographic view, clean pixel art
- Consistent color palette throughout
- NO anti-aliasing, NO blur between cells
- Each 32x32 cell is visually independent`;
  }

  function _buildPropPrompt(description, estimatedSize, style) {
    const [w, h] = estimatedSize;
    return `Create a single isolated pixel art game object for a 2D top-down RPG.

Object: "${description}"
Style: ${style || 'Stardew Valley'} pixel art
Approximate size: ${w}x${h} pixels

CRITICAL Requirements:
- Single object ONLY, centered in image
- Background MUST be pure white (#FFFFFF), completely uniform
- Top-down view with slight 3/4 perspective (like Stardew Valley)
- Clean pixel art with clear outlines
- NO ground, NO shadows on background, NO other objects
- Rich color and detail within the object itself`;
  }

  // ═══════════════════════════════════════════════════════
  // 图像处理
  // ═══════════════════════════════════════════════════════

  function _removeBackground(canvas) {
    const w = canvas.width, h = canvas.height;
    const result = document.createElement('canvas');
    result.width = w;
    result.height = h;
    const ctx = result.getContext('2d');
    ctx.drawImage(canvas, 0, 0);

    const imageData = ctx.getImageData(0, 0, w, h);
    const d = imageData.data;

    // 采样四角背景色
    const corners = [[0,0],[w-1,0],[0,h-1],[w-1,h-1]];
    let bgR = 0, bgG = 0, bgB = 0;
    for (const [cx, cy] of corners) {
      const i = (cy * w + cx) * 4;
      bgR += d[i]; bgG += d[i+1]; bgB += d[i+2];
    }
    bgR /= 4; bgG /= 4; bgB /= 4;

    // Flood-fill 从边缘标记背景
    const visited = new Uint8Array(w * h);
    const threshold = 45;
    const queue = [];

    // 从所有边缘像素开始
    for (let x = 0; x < w; x++) { queue.push(x); queue.push((h-1)*w + x); }
    for (let y = 1; y < h-1; y++) { queue.push(y*w); queue.push(y*w + w-1); }

    while (queue.length > 0) {
      const idx = queue.pop();
      if (idx < 0 || idx >= w*h || visited[idx]) continue;
      const pi = idx * 4;
      const dist = Math.abs(d[pi]-bgR) + Math.abs(d[pi+1]-bgG) + Math.abs(d[pi+2]-bgB);
      if (dist > threshold) continue;

      visited[idx] = 1;
      d[pi+3] = 0; // 透明

      const x = idx % w, y = (idx / w) | 0;
      if (x > 0) queue.push(idx-1);
      if (x < w-1) queue.push(idx+1);
      if (y > 0) queue.push(idx-w);
      if (y < h-1) queue.push(idx+w);
    }

    // 边缘柔化
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y*w+x)*4;
        if (d[idx+3] === 0) continue;
        let tCount = 0;
        if (x > 0 && d[((y*w)+x-1)*4+3] === 0) tCount++;
        if (x < w-1 && d[((y*w)+x+1)*4+3] === 0) tCount++;
        if (y > 0 && d[((y-1)*w+x)*4+3] === 0) tCount++;
        if (y < h-1 && d[((y+1)*w+x)*4+3] === 0) tCount++;
        if (tCount > 0 && tCount < 4) {
          d[idx+3] = Math.round(d[idx+3] * (1 - tCount * 0.2));
        }
      }
    }

    ctx.putImageData(imageData, 0, 0);
    return result;
  }

  function _cropToContent(canvas) {
    const w = canvas.width, h = canvas.height;
    const d = canvas.getContext('2d').getImageData(0, 0, w, h).data;
    let minX = w, minY = h, maxX = 0, maxY = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (d[(y*w+x)*4+3] > 10) {
          minX = Math.min(minX, x); minY = Math.min(minY, y);
          maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
        }
      }
    }
    if (maxX < minX) return canvas;
    minX = Math.max(0, minX-2); minY = Math.max(0, minY-2);
    maxX = Math.min(w-1, maxX+2); maxY = Math.min(h-1, maxY+2);
    const cw = maxX-minX+1, ch = maxY-minY+1;
    const cropped = document.createElement('canvas');
    cropped.width = cw; cropped.height = ch;
    const ctx = cropped.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(canvas, minX, minY, cw, ch, 0, 0, cw, ch);
    return cropped;
  }

  // ═══════════════════════════════════════════════════════
  // 工具
  // ═══════════════════════════════════════════════════════

  function _base64ToImage(base64) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Base64图片解码失败'));
      img.src = `data:image/png;base64,${base64}`;
    });
  }

  function _isBlankTile(canvas) {
    const d = canvas.getContext('2d').getImageData(0, 0, TILE_SIZE, TILE_SIZE).data;
    let nonWhite = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i+3] > 10 && (d[i] < 245 || d[i+1] < 245 || d[i+2] < 245)) nonWhite++;
    }
    return nonWhite < (TILE_SIZE * TILE_SIZE * 0.05);
  }

  function _delay(ms) { return new Promise(r => setTimeout(r, ms)); }

  /**
   * 包装API调用，在等待期间每5秒输出进度日志，429时自动重试
   */
  async function _callWithProgress(apiFn, args, onLog, taskName) {
    const MAX_RETRIES = 3;
    const RETRY_DELAYS = [5000, 15000, 30000]; // 5s, 15s, 30s

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      const t0 = Date.now();
      let timer = null;
      let seconds = 0;

      if (onLog && attempt > 0) {
        onLog(`🔄 第${attempt}次重试 (${taskName})...`);
      }

      if (onLog) {
        timer = setInterval(() => {
          seconds += 5;
          const dots = '.'.repeat((seconds / 5) % 4);
          onLog(`⏳ ${taskName} - AI处理中 (${seconds}s)${dots}`);
        }, 5000);
      }

      try {
        const result = await apiFn(...args);
        const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
        if (onLog) onLog(`📨 AI返回完成 (耗时${elapsed}s)`);
        return result;
      } catch (e) {
        if (timer) clearInterval(timer);
        const msg = e?.message || String(e);

        // 429 限流 → 等待后重试
        if (msg.includes('429') && attempt < MAX_RETRIES) {
          const delay = RETRY_DELAYS[attempt];
          if (onLog) onLog(`⚠️ API限流(429)，${delay/1000}秒后重试 [${attempt+1}/${MAX_RETRIES}]...`);
          await _delay(delay);
          continue;
        }

        // 其他错误或重试用尽 → 抛出
        throw e;
      } finally {
        if (timer) clearInterval(timer);
      }
    }
  }

  /**
   * 缩放 Canvas 到指定尺寸（像素完美）
   */
  function scaleCanvas(srcCanvas, targetW, targetH) {
    const dst = document.createElement('canvas');
    dst.width = targetW;
    dst.height = targetH;
    const ctx = dst.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(srcCanvas, 0, 0, targetW, targetH);
    return dst;
  }

  /**
   * 按比例缩放 Canvas
   */
  function scaleCanvasRatio(srcCanvas, ratio) {
    const w = Math.round(srcCanvas.width * ratio);
    const h = Math.round(srcCanvas.height * ratio);
    return scaleCanvas(srcCanvas, Math.max(1, w), Math.max(1, h));
  }

  return {
    init,
    generateTileset,
    generateProp,
    generatePack,
    scaleCanvas,
    scaleCanvasRatio,
  };
}
