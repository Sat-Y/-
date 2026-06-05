/**
 * services/interior-gen.js — 室内场景生成 + 缓存管理
 *
 * 设计原则：
 *   - 按 building.asset 共享缓存（同款房屋共用一个室内）
 *   - 全量队列处理（1.5s 节奏，避免 API 429）
 *   - 双图模式：bg.png（地板墙体） + obj.png（家具透明背景）
 *   - obj.png 经 ImageProcessor BFS 提取 bbox → 室内 collision grid
 *   - 失败重试 2 次，仍失败标记为 failed（玩家进入降级为空房间）
 *
 * 缓存路径：
 *   characters/_game-assets/_tile_assets/interiors/asset_{hash}_bg.png
 *   characters/_game-assets/_tile_assets/interiors/asset_{hash}_obj.png
 *   characters/_game-assets/_tile_assets/interiors/asset_{hash}_meta.json
 *
 * 室内规格：20×15 格 × 32px = 640×480
 */

const INTERIOR_DIR = 'characters/_game-assets/_tile_assets/interiors';
const GW = 20;          // 室内格子宽
const GH = 15;          // 室内格子高
const TILE = 32;        // 每格像素
const IMG_W = GW * TILE; // 640
const IMG_H = GH * TILE; // 480
const QUEUE_INTERVAL_MS = 1500;
const RETRY_LIMIT = 2;

export function createInteriorGen() {
  let _mapGenerator = null;
  let _imageProcessor = null;
  let _fs = null;
  let _invoke = null;
  let _onLog = (msg) => console.log('[InteriorGen]', msg);

  // 缓存
  const memCache = new Map();   // assetId → { bgCanvas, objCanvas, meta }
  const queue = [];             // [{ assetId, theme }]
  const inflight = new Set();   // 正在处理的 assetId
  const failed = new Set();     // 已失败超过 RETRY_LIMIT 的
  let processing = false;

  // ── 初始化 ──────────────────────────────────────────

  function init({ mapGenerator, imageProcessor, fs, invoke, onLog }) {
    _mapGenerator = mapGenerator;
    _imageProcessor = imageProcessor;
    _fs = fs;
    _invoke = invoke;
    if (onLog) _onLog = onLog;
  }

  // ── 工具函数 ─────────────────────────────────────────

  function _hashKey(assetId) {
    let h = 5381;
    for (let i = 0; i < assetId.length; i++) {
      h = ((h << 5) + h + assetId.charCodeAt(i)) | 0;
    }
    return ('00000000' + (h >>> 0).toString(16)).slice(-8);
  }

  function _paths(assetId) {
    const k = _hashKey(assetId);
    return {
      bg: `${INTERIOR_DIR}/asset_${k}_bg.png`,
      obj: `${INTERIOR_DIR}/asset_${k}_obj.png`,
      meta: `${INTERIOR_DIR}/asset_${k}_meta.json`,
    };
  }

  const _wait = (ms) => new Promise((r) => setTimeout(r, ms));

  async function _dataUrlToCanvas(dataUrl) {
    const img = await new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => rej(new Error('image load failed'));
      i.src = dataUrl;
    });
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, 0, 0);
    return c;
  }

  async function _bytesToCanvas(bytes) {
    const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
    const url = URL.createObjectURL(blob);
    try {
      return await _dataUrlToCanvas(url);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function _saveDataUrl(path, dataUrl) {
    const b64 = dataUrl.replace(/^data:image\/\w+;base64,/, '');
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    await _fs.writeFile(path, bytes, { baseDir: 11 });
  }

  // ── 缓存读取 ──────────────────────────────────────

  /** 同步检查内存缓存 */
  function isReadySync(assetId) {
    return memCache.has(assetId);
  }

  /** 异步检查（含磁盘） */
  async function isReady(assetId) {
    if (memCache.has(assetId)) return true;
    const data = await _loadFromDisk(assetId);
    if (data) {
      memCache.set(assetId, data);
      return true;
    }
    return false;
  }

  /** 取室内（命中缓存或读盘） */
  async function getInterior(assetId) {
    if (memCache.has(assetId)) return memCache.get(assetId);
    const data = await _loadFromDisk(assetId);
    if (data) memCache.set(assetId, data);
    return data;
  }

  async function _loadFromDisk(assetId) {
    if (!_invoke) return null;
    const p = _paths(assetId);
    try {
      const [bgBytes, objBytes, metaBytes] = await Promise.all([
        _invoke('read_asset_binary', { path: p.bg }),
        _invoke('read_asset_binary', { path: p.obj }),
        _invoke('read_asset_binary', { path: p.meta }),
      ]);
      const [bgCanvas, objCanvas] = await Promise.all([
        _bytesToCanvas(bgBytes),
        _bytesToCanvas(objBytes),
      ]);
      const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(metaBytes)));
      return { bgCanvas, objCanvas, meta };
    } catch (_) {
      return null;
    }
  }

  // ── 队列管理 ─────────────────────────────────────

  /** 加入生成队列（自动去重） */
  function enqueue(assetId, theme) {
    if (!assetId) return;
    if (memCache.has(assetId)) return;
    if (inflight.has(assetId)) return;
    if (failed.has(assetId)) return;
    if (queue.find((j) => j.assetId === assetId)) return;
    queue.push({ assetId, theme: theme || 'cozy wooden interior' });
    _processQueue();
  }

  /** 扫描 mapStore 中所有带 building 标签的 objects，按 asset 去重，加进队列 */
  async function scanAndEnqueue(mapStore, sceneTheme) {
    if (!mapStore?.state?.objects) return { enqueued: 0, totalAssets: 0, cached: 0 };
    const seen = new Set();
    const todo = [];
    let cached = 0;
    for (const obj of mapStore.state.objects) {
      const tags = obj.tags || [];
      if (!tags.includes('building')) continue;
      if (!obj.asset || seen.has(obj.asset)) continue;
      seen.add(obj.asset);
      // 检查磁盘缓存
      // eslint-disable-next-line no-await-in-loop
      const ready = await isReady(obj.asset);
      if (ready) { cached++; continue; }
      todo.push(obj.asset);
    }
    // structures 也算
    for (const bld of (mapStore.state.structures || [])) {
      if (!bld.asset || seen.has(bld.asset)) continue;
      seen.add(bld.asset);
      // eslint-disable-next-line no-await-in-loop
      const ready = await isReady(bld.asset);
      if (ready) { cached++; continue; }
      todo.push(bld.asset);
    }
    for (const assetId of todo) {
      enqueue(assetId, sceneTheme);
    }
    return { enqueued: todo.length, totalAssets: seen.size, cached };
  }

  /**
   * 仅预加载磁盘缓存到内存（不入队、不调 AI）
   * 用于编辑器启动后：让 isReadySync 能反映磁盘缓存状态
   * @returns {{ totalAssets, cached, missing }} missing 是磁盘上未找到的 assetId 列表
   */
  async function preloadCache(mapStore) {
    if (!mapStore?.state?.objects) return { totalAssets: 0, cached: 0, missing: [] };
    const seen = new Set();
    const missing = [];
    let cached = 0;
    const lists = [mapStore.state.objects, mapStore.state.structures || []];
    for (const list of lists) {
      for (const obj of list) {
        const tags = obj.tags || [];
        if (!tags.includes('building')) continue;
        if (!obj.asset || seen.has(obj.asset)) continue;
        seen.add(obj.asset);
        // eslint-disable-next-line no-await-in-loop
        const ready = await isReady(obj.asset);
        if (ready) cached++;
        else missing.push(obj.asset);
      }
    }
    return { totalAssets: seen.size, cached, missing };
  }

  /** 队列状态 */
  function getQueueStatus() {
    return {
      pending: queue.length,
      processing: inflight.size,
      done: memCache.size,
      failed: failed.size,
    };
  }

  /** 重置失败标记（手动重试） */
  function clearFailed() {
    failed.clear();
  }

  async function _processQueue() {
    if (processing) return;
    processing = true;
    while (queue.length > 0) {
      const job = queue.shift();
      inflight.add(job.assetId);
      const ok = await _generateOne(job);
      inflight.delete(job.assetId);
      if (!ok) failed.add(job.assetId);
      await _wait(QUEUE_INTERVAL_MS);
    }
    processing = false;
  }

  // ── 单条生成 ──────────────────────────────────────

  async function _generateOne(job) {
    const { assetId, theme } = job;
    let attempt = 0;
    while (attempt < RETRY_LIMIT) {
      attempt++;
      try {
        _onLog(`🏠 [${assetId}] (${attempt}/${RETRY_LIMIT}) 生成 fullscene...`);
        const fullDataUrl = await _mapGenerator.generateInteriorFullscene(theme, _onLog);
        await _wait(QUEUE_INTERVAL_MS);

        _onLog(`  ↪ 提取 obj 层...`);
        const objDataUrl = await _mapGenerator.extractInteriorObjects(fullDataUrl, _onLog);
        await _wait(QUEUE_INTERVAL_MS);

        _onLog(`  ↪ 提取 bg 层...`);
        const bgDataUrl = await _mapGenerator.extractInteriorBackground(fullDataUrl, _onLog);
        await _wait(QUEUE_INTERVAL_MS);

        _onLog(`  ↪ BFS 抠 bbox + 去洋红...`);
        const result = await _imageProcessor.process(objDataUrl, { minSize: 20 });

        // ImageProcessor 返回的 buildingCanvas 已去洋红（保留 AI 原图尺寸），
        // bbox 在 sliceObjects 内已归一化到 960×640 坐标系。
        // 这里：①二次清洗洋红残留 ②保留原图尺寸不缩放 ③bbox 存为 0-1 归一化
        const objCanvas = result.buildingCanvas;
        if (objCanvas) _scrubMagenta(objCanvas);
        const cleanObjDataUrl = objCanvas
          ? objCanvas.toDataURL('image/png')
          : objDataUrl;

        // bbox 归一化到 [0,1]（基于 ImageProcessor 输出 960×640 坐标系）
        const objects = (result.objects || []).map((o, i) => ({
          id: o.id || `furn_${i}`,
          bboxN: [
            o.bbox[0] / 960,
            o.bbox[1] / 640,
            o.bbox[2] / 960,
            o.bbox[3] / 640,
          ],
          sortYN: o.sortY / 640,
          type: o.type || 'furniture',
        }));

        // 构建室内碰撞网格 (20×15)，从归一化坐标转换
        const collision = _buildCollisionGrid(objects);

        const meta = {
          assetId,
          theme,
          gridW: GW,
          gridH: GH,
          tileSize: TILE,
          imgW: objCanvas?.width || IMG_W,    // AI 原图宽
          imgH: objCanvas?.height || IMG_H,   // AI 原图高
          door: { x: Math.floor(GW / 2), y: GH - 1 }, // 中间下方为门
          collision,
          objects,
          createdAt: new Date().toISOString(),
        };

        // 落盘（确保目录存在）
        const p = _paths(assetId);
        try {
          if (_fs?.mkdir) {
            await _fs.mkdir(INTERIOR_DIR, { baseDir: 11, recursive: true });
          }
        } catch (_) { /* 目录已存在等可忽略 */ }
        await _saveDataUrl(p.bg, bgDataUrl);
        await _saveDataUrl(p.obj, cleanObjDataUrl);   // 去洋红后的 obj 图
        await _fs.writeFile(
          p.meta,
          new TextEncoder().encode(JSON.stringify(meta, null, 2)),
          { baseDir: 11 }
        );

        // 放进内存（obj 直接复用刚清洗的 objCanvas，不重复 dataUrl→canvas）
        const bgCanvas = await _dataUrlToCanvas(bgDataUrl);
        memCache.set(assetId, { bgCanvas, objCanvas, meta });

        _onLog(`✅ 室内 [${assetId}] 已就绪 (${objects.length} 件家具)`);
        return true;
      } catch (e) {
        _onLog(`⚠️ [${assetId}] 失败 (${attempt}/${RETRY_LIMIT}): ${e?.message || e}`);
        await _wait(3000);
      }
    }
    _onLog(`❌ 室内 [${assetId}] 放弃 (重试 ${RETRY_LIMIT} 次仍失败)`);
    return false;
  }

  /**
   * 基于物件 bbox 构建 20×15 碰撞网格
   * - 四周墙阻挡（顶 + 左右 + 底）
   * - 底部中央留 2 格门口
   * - 物件按 bbox 底部 70% 计入碰撞（保留视觉前景）
   */
  function _buildCollisionGrid(objects) {
    const grid = new Array(GW * GH).fill(0);

    // 顶墙
    for (let gx = 0; gx < GW; gx++) grid[0 * GW + gx] = 1;
    // 左右墙
    for (let gy = 0; gy < GH; gy++) {
      grid[gy * GW + 0] = 1;
      grid[gy * GW + (GW - 1)] = 1;
    }
    // 底墙（留 2 格门口在 [GW/2-1, GW/2]）
    const doorX1 = Math.floor(GW / 2) - 1;
    const doorX2 = Math.floor(GW / 2);
    for (let gx = 0; gx < GW; gx++) {
      if (gx === doorX1 || gx === doorX2) continue;
      grid[(GH - 1) * GW + gx] = 1;
    }

    // 物件碰撞（从归一化 bbox 转 grid 坐标）
    for (const o of objects) {
      const n = o.bboxN || (o.bbox ? [o.bbox[0]/IMG_W, o.bbox[1]/IMG_H, o.bbox[2]/IMG_W, o.bbox[3]/IMG_H] : null);
      if (!n) continue;
      // 室内 grid 是 GW×GH；x∈[0,1] 对应 [0,GW)，y∈[0,1] 对应 [0,GH)
      const cy0 = Math.max(1, Math.floor((n[1] + n[3] * 0.7) * GH));
      const cy1 = Math.min(GH - 2, Math.floor((n[1] + n[3]) * GH));
      const cx0 = Math.max(1, Math.floor(n[0] * GW));
      const cx1 = Math.min(GW - 2, Math.floor((n[0] + n[2]) * GW));
      for (let gy = cy0; gy <= cy1; gy++) {
        for (let gx = cx0; gx <= cx1; gx++) {
          grid[gy * GW + gx] = 1;
        }
      }
    }
    return grid;
  }

  /**
   * 洋红清洗：strong 直接透明 + 边缘 defringe 把抗锯齿过渡的"半紫"像素也清掉。
   * 解决 AI 输出洋红和家具边缘抗锯齿混色形成的紫色描边问题。
   */
  function _scrubMagenta(canvas) {
    try {
      const ctx = canvas.getContext('2d');
      const w = canvas.width, h = canvas.height;
      const imgData = ctx.getImageData(0, 0, w, h);
      const d = imgData.data;

      // ── Pass 1: 强洋红 → 直接透明 ──
      // purple = min(r-g, b-g) 衡量"紫红倾向"。> 50 视为明显洋红。
      let strongCount = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 10) continue;
        const r = d[i], g = d[i + 1], b = d[i + 2];
        const purple = Math.min(r - g, b - g);
        if (purple > 50 && r > 140 && b > 140) {
          d[i + 3] = 0;
          strongCount++;
        }
      }

      // ── Pass 2-3: 边缘 defringe（洪水扩散）──
      // 从已透明像素出发，紧邻的"略紫"像素按强度衰减 alpha。
      // 多 pass 处理 2 像素宽光晕。
      let fadedCount = 0;
      const PASSES = 3;
      for (let pass = 0; pass < PASSES; pass++) {
        // 当前 alpha 快照（避免本 pass 修改影响判定）
        const alphaSnap = new Uint8Array(w * h);
        for (let i = 0; i < w * h; i++) alphaSnap[i] = d[i * 4 + 3];

        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const pos = y * w + x;
            if (alphaSnap[pos] === 0) continue;
            // 紧邻透明像素？
            let near = false;
            if (x > 0           && alphaSnap[pos - 1] === 0) near = true;
            else if (x < w - 1  && alphaSnap[pos + 1] === 0) near = true;
            else if (y > 0      && alphaSnap[pos - w] === 0) near = true;
            else if (y < h - 1  && alphaSnap[pos + w] === 0) near = true;
            if (!near) continue;

            const idx = pos * 4;
            const r = d[idx], g = d[idx + 1], b = d[idx + 2];
            const purple = Math.min(r - g, b - g);
            // 略紫边缘像素：purple > 20，按强度做 alpha 衰减
            if (purple > 20 && r > 120 && b > 120) {
              const fade = Math.min(1, (purple - 20) / 40); // 20→0%, 60→100%
              const newA = Math.round(d[idx + 3] * (1 - fade));
              if (newA < d[idx + 3]) {
                d[idx + 3] = newA;
                if (newA === 0) fadedCount++;
              }
            }
          }
        }
      }

      ctx.putImageData(imgData, 0, 0);
      _onLog(`  ↪ 洋红清洗: 强去除 ${strongCount} 像素，边缘 defringe 完全清除 ${fadedCount} 像素`);
    } catch (e) {
      _onLog(`  ⚠️ 洋红清洗失败: ${e?.message || e}`);
    }
  }

  // ── Public API ────────────────────────────────────

  return {
    init,
    enqueue,
    scanAndEnqueue,
    preloadCache,
    getInterior,
    isReady,
    isReadySync,
    getQueueStatus,
    clearFailed,
    // 常量公开
    INTERIOR_GW: GW,
    INTERIOR_GH: GH,
    INTERIOR_TILE: TILE,
  };
}
