/**
 * ChunkManager — 区块网格生命周期管理（3×3 手动拓展版）
 *
 * 职责：
 *   1. 管理 3×3 区块网格状态（empty / generating / ready）
 *   2. 手动触发生成（用户点击迷雾区块）
 *   3. 多边约束参考图拼接（四邻边缘合成一张参考）
 *   4. 全局碰撞网格合并
 *   5. 边缘模糊混合
 *   6. 隐形墙判定
 *   7. 持久化 map_meta.json + 多 PNG（存储在 _big_maps/{id}/）
 */

export const CHUNK_W = 960;
export const CHUNK_H = 640;
export const MAX_COLS = 3;
export const MAX_ROWS = 3;
export const COL_TILE = 8;
export const COL_CHUNK_GW = 120; // CHUNK_W / COL_TILE
export const COL_CHUNK_GH = 80;  // CHUNK_H / COL_TILE

// 边缘参考条带宽度（缩小以避免AI复制参考内容）
const EDGE_STRIP = 48;
// 混合过渡宽度（越大过渡越平滑）
const BLEND_SIZE = 64;

/**
 * 创建 ChunkManager 实例
 */
export function createChunkManager(deps) {
  const { ImageProcessor, MapGenerator, TilesetLoader, Placement: _Placement } = deps;

  // 防御性处理：若 Placement 模块未注入（旧 adapter 兼容），使用内置 fallback
  const Placement = _Placement || _builtinPlacement();

  const grid = {};  // key: "col_row" → ChunkData
  let scene = '';
  let worldId = '';
  let _tileSeed = 42;

  // ── 预制体池（全局，跨区块共享）──
  const _prefabPool = {
    buildings: [],  // [{ canvas, bbox, sortY, type, collision }]
    props: [],
  };

  // ── 语义名称计数器（按 subtype 自增编号）──
  const _nameCounters = {};

  // ── AI Tilemap 地面布局（字符矩阵）──
  let _tilemapGrid = null;  // string[] | null

  return {
    init,
    getChunk,
    setChunk,
    getGrid: () => grid,
    getWorldId: () => worldId,
    getScene: () => scene,
    setScene: (s) => { scene = s; },
    setWorldId: (id) => { worldId = id; },
    setTileSeed: (s) => { _tileSeed = s; },
    getTileSeed: () => _tileSeed,
    getTotalSize,
    getActiveBounds,
    // 预制体池
    generatePrefabLibrary,
    getPrefabPool: () => _prefabPool,
    // 瓦片模式（底层）
    generateTileGround,
    generateAllTileGrounds,
    // 一键铺满地图（全局撒点）
    generateFullMap,
    // 重新生成室内（不重新撒点）
    regenerateInteriors,
    // 兼容：单区块撒点（保留入口，内部走全局撒点）
    generateTileModeBuilding,
    // 无限扩展：按需生成单个区块
    generateChunkOnDemand,
    // 隐形墙
    isInvisibleWall,
    // 全局数据
    getGlobalCollision,
    getGlobalObjects,
    // AI Tilemap
    getTilemapGrid: () => _tilemapGrid,
    // 边缘混合
    blendAllEdges,
    // 约束参考图
    buildConstraintImage,
    // 持久化
    saveMeta,
    loadMeta,
    saveChunkImages,
    loadChunkImages,
    loadPrefabPool,
    exportMapData,
    // 工具
    chunkKey,
    worldToChunk,
    chunkToWorld,
    getNeighborDirs,
  };

  function chunkKey(col, row) { return `${col}_${row}`; }
  function worldToChunk(wx, wy) {
    return [Math.floor(wx / CHUNK_W), Math.floor(wy / CHUNK_H)];
  }
  function chunkToWorld(col, row) {
    return [col * CHUNK_W, row * CHUNK_H];
  }

  function getChunk(col, row) { return grid[chunkKey(col, row)] || null; }
  function setChunk(col, row, data) { grid[chunkKey(col, row)] = data; }

  function getTotalSize() {
    return [MAX_COLS * CHUNK_W, MAX_ROWS * CHUNK_H];
  }

  function init(sceneDesc, wid) {
    scene = sceneDesc;
    worldId = wid;
    Object.keys(grid).forEach(k => delete grid[k]);
    // 重置语义名称计数器
    for (const k of Object.keys(_nameCounters)) delete _nameCounters[k];
    // 重置 tilemap
    _tilemapGrid = null;
    // 创建出生区块占位
    const key = chunkKey(1, 1);
    grid[key] = _createChunkData(1, 1, 'empty');
  }

  function getActiveBounds() {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const key of Object.keys(grid)) {
      const chunk = grid[key];
      if (chunk.status !== 'ready') continue;
      const wx = chunk.col * CHUNK_W;
      const wy = chunk.row * CHUNK_H;
      if (wx < minX) minX = wx;
      if (wy < minY) minY = wy;
      if (wx + CHUNK_W > maxX) maxX = wx + CHUNK_W;
      if (wy + CHUNK_H > maxY) maxY = wy + CHUNK_H;
    }
    if (minX === Infinity) return [0, 0, CHUNK_W, CHUNK_H];
    return [minX, minY, maxX, maxY];
  }

  /**
   * 获取某个位置的已 ready 邻居方向列表
   */
  function getNeighborDirs(col, row) {
    const dirs = [];
    if (grid[chunkKey(col - 1, row)]?.status === 'ready') dirs.push('left');
    if (grid[chunkKey(col + 1, row)]?.status === 'ready') dirs.push('right');
    if (grid[chunkKey(col, row - 1)]?.status === 'ready') dirs.push('up');
    if (grid[chunkKey(col, row + 1)]?.status === 'ready') dirs.push('down');
    return dirs;
  }

  // ══════════════════════════════════════════════════════════════
  // 瓦片模式：用本地 Tileset 生成地面层
  // ══════════════════════════════════════════════════════════════

  /**
   * 为指定区块生成瓦片地面（替换 groundCanvas，不触碰物件层和碰撞）
   * @param {number} col
   * @param {number} row
   * @param {number} [seed=42] - 随机种子
   * @param {function} [onStatus]
   */
  async function generateTileGround(col, row, seed = 42, onStatus) {
    if (!TilesetLoader) throw new Error('TilesetLoader 未注入');
    const key = chunkKey(col, row);
    if (!grid[key]) grid[key] = _createChunkData(col, row, 'empty');
    const chunk = grid[key];

    if (onStatus) onStatus(`🧱 生成区块 [${col},${row}] 瓦片地面...`);

    const groundCanvas = await TilesetLoader.generateGroundCanvas(
      CHUNK_W, CHUNK_H,
      col * CHUNK_W, row * CHUNK_H,
      seed
    );
    chunk.groundCanvas = groundCanvas;
    if (chunk.status === 'empty') chunk.status = 'ready';

    if (onStatus) onStatus(`✅ 区块 [${col},${row}] 瓦片地面完成`);
  }

  /**
   * 为 3×3 所有区块批量生成瓦片地面
   * 流程：① 立即用本地瓦片生成（0等待）→ ② 后台尝试复用/请求 AI 主题瓦片 → ③ 就绪后替换所有区块
   */
  async function generateAllTileGrounds(seed = 42, onStatus) {
    if (onStatus) onStatus(`🧱 初始化区块...`);

    // 确保所有区块存在且处于 ready 状态（用于后续渲染）
    for (let row = 0; row < MAX_ROWS; row++) {
      for (let col = 0; col < MAX_COLS; col++) {
        const key = chunkKey(col, row);
        if (!grid[key]) grid[key] = _createChunkData(col, row, 'empty');
        grid[key].pathCanvas = null;
        grid[key].status = 'ready';
      }
    }

    const desc = scene;

    // ── 步骤 1：代码算法生成连通路网 + 渲染到 groundCanvas ──
    if (onStatus) onStatus(`🛤️ 生成连通路网...`);
    // 加载石板路瓦片
    if (TilesetLoader && !TilesetLoader.hasAITileset()) {
      try { await TilesetLoader.loadGrassVariants(); } catch (_) {}
    }

    // 用 seed 生成路网布局（确定性，不依赖 AI）
    const TOTAL_W = MAX_COLS * CHUNK_W;
    const TOTAL_H = MAX_ROWS * CHUNK_H;
    const TILE = 32;
    const GRID_COLS = Math.floor(TOTAL_W / TILE); // 90
    const GRID_ROWS = Math.floor(TOTAL_H / TILE); // 60
    const rng = Placement.seededRng(_tileSeed);

    // 生成 tilemap 网格（全 G 起步）
    const tilemapRows = [];
    for (let y = 0; y < GRID_ROWS; y++) tilemapRows.push('G'.repeat(GRID_COLS));

    // 画路线（算法：中心十字 + 随机支路）
    const setChar = (x, y, ch) => {
      if (x < 0 || x >= GRID_COLS || y < 0 || y >= GRID_ROWS) return;
      const row = tilemapRows[y];
      tilemapRows[y] = row.slice(0, x) + ch + row.slice(x + 1);
    };
    const getChar = (x, y) => {
      if (x < 0 || x >= GRID_COLS || y < 0 || y >= GRID_ROWS) return 'G';
      return tilemapRows[y][x];
    };

    // 画一条水平路（y 固定，从 x1 到 x2，宽度 pathW 格）
    const drawHRoad = (y, x1, x2, pathW = 2) => {
      const minX = Math.min(x1, x2), maxX = Math.max(x1, x2);
      for (let x = minX; x <= maxX; x++) {
        for (let dy = 0; dy < pathW; dy++) {
          setChar(x, y + dy, 'P');
        }
        // 边缘 E
        setChar(x, y - 1, 'E');
        setChar(x, y + pathW, 'E');
      }
    };
    // 画一条垂直路（x 固定，从 y1 到 y2）
    const drawVRoad = (x, y1, y2, pathW = 2) => {
      const minY = Math.min(y1, y2), maxY = Math.max(y1, y2);
      for (let y = minY; y <= maxY; y++) {
        for (let dx = 0; dx < pathW; dx++) {
          setChar(x + dx, y, 'P');
        }
        setChar(x - 1, y, 'E');
        setChar(x + pathW, y, 'E');
      }
    };

    // 主路网：一条水平主路 + 一条垂直主路（形成十字）
    const mainY = Math.floor(GRID_ROWS * (0.4 + rng() * 0.2)); // 主水平路 y 位置
    const mainX = Math.floor(GRID_COLS * (0.35 + rng() * 0.3)); // 主垂直路 x 位置
    drawHRoad(mainY, 3, GRID_COLS - 4, 2);
    drawVRoad(mainX, 3, GRID_ROWS - 4, 2);

    // 随机 1-2 条支路
    const numBranches = 1 + Math.floor(rng() * 2);
    for (let i = 0; i < numBranches; i++) {
      if (rng() > 0.5) {
        // 水平支路
        const by = Math.floor(5 + rng() * (GRID_ROWS - 10));
        const bx1 = Math.floor(3 + rng() * (GRID_COLS / 3));
        const bx2 = Math.floor(GRID_COLS * 0.6 + rng() * (GRID_COLS * 0.3));
        drawHRoad(by, bx1, bx2, 1);
      } else {
        // 垂直支路
        const bx = Math.floor(5 + rng() * (GRID_COLS - 10));
        const by1 = Math.floor(3 + rng() * (GRID_ROWS / 3));
        const by2 = Math.floor(GRID_ROWS * 0.6 + rng() * (GRID_ROWS * 0.3));
        drawVRoad(bx, by1, by2, 1);
      }
    }

    _tilemapGrid = tilemapRows;
    await _saveTilemap();
    if (onStatus) onStatus(`✅ 路网已生成，重建地面...`);

    // 用 tilemap 重建所有 groundCanvas（路直接渲染在里面）
    await _rebuildAllGrounds(_tileSeed);
    if (onStatus) onStatus(`✅ 地面+路网已完成`);
  }

  /**
   * 用当前 TilesetLoader 状态（AI 或本地）重建所有已 ready 区块的 groundCanvas
   */
  async function _rebuildAllGrounds(seed) {
    for (let row = 0; row < MAX_ROWS; row++) {
      for (let col = 0; col < MAX_COLS; col++) {
        const chunk = grid[chunkKey(col, row)];
        if (!chunk || chunk.status !== 'ready') continue;
        // 优先用 AI tilemap 模式，否则用 hash 随机模式
        if (_tilemapGrid && TilesetLoader.generateGroundFromTilemap) {
          chunk.groundCanvas = await TilesetLoader.generateGroundFromTilemap(
            _tilemapGrid, CHUNK_W, CHUNK_H, col * CHUNK_W, row * CHUNK_H, seed
          );
        } else {
          chunk.groundCanvas = await TilesetLoader.generateGroundCanvas(
            CHUNK_W, CHUNK_H, col * CHUNK_W, row * CHUNK_H, seed
          );
        }
        // tilemap 模式下路面已一体渲染，不需要 pathCanvas
        if (_tilemapGrid) chunk.pathCanvas = null;
      }
    }
  }

  /**
   * 生产素材库：调用 AI 生成一张白底素材图，BFS 切割后加入预制体池
   * 可多次调用，每次追加新素材进池
   */
  async function generatePrefabLibrary(desc, onStatus) {
    const useDesc = desc || scene || 'village';
    if (onStatus) onStatus(`🏭 生产素材库：调用 AI 生成素材图...`);
    const fullUrl = await MapGenerator.generateBuildingLayer(useDesc, onStatus);
    if (onStatus) onStatus(`🔄 BFS 切割预制体...`);
    const { buildings, props } = await ImageProcessor.extractPrefabs(fullUrl);

    // ── AI 识别物件名称 ──
    const allNew = [...buildings, ...props];
    if (allNew.length > 0 && MapGenerator.identifyPrefabNames) {
      try {
        const names = await MapGenerator.identifyPrefabNames(allNew, useDesc, onStatus);
        if (names && names.length > 0) {
          for (let i = 0; i < Math.min(names.length, allNew.length); i++) {
            if (names[i]) allNew[i].aiName = names[i];
          }
        }
      } catch (e) {
        if (onStatus) onStatus(`⚠️ AI 命名跳过: ${e.message}`);
      }
    }

    _prefabPool.buildings.push(...buildings);
    _prefabPool.props.push(...props);
    if (onStatus) onStatus(`✅ 素材库更新：建筑 ${_prefabPool.buildings.length} 个，物件 ${_prefabPool.props.length} 个（本次新增 建筑${buildings.length} 物件${props.length}）`);
    // 持久化保存
    await savePrefabPool();
    return { buildings: buildings.length, props: props.length };
  }

  /**
   * 一键铺满地图：语义布局撒点 + 路网
   * 流程：① 先预估建筑位置算路段 → ② 撒点（物件避路）→ ③ 生成 pathCanvas
   */
  async function generateFullMap(onStatus) {
    if (_prefabPool.buildings.length === 0 && _prefabPool.props.length === 0) {
      throw new Error('预制体池为空，请先点「生产素材库」');
    }

    // 重置语义名称计数器
    for (const k of Object.keys(_nameCounters)) delete _nameCounters[k];

    // ── Phase 2：物件放置（像素检测路面 + 语义布局）──
    let allPlaced = [];
    const TOTAL_W = MAX_COLS * CHUNK_W;
    const TOTAL_H = MAX_ROWS * CHUNK_H;

    // 从地面图中检测路面区域（深色=路，浅色=可放置）
    if (onStatus) onStatus(`🔍 分析地面图像素，检测路面区域...`);
    const ANALYSIS_W = 360, ANALYSIS_H = 240; // 缩小分析用，每像素=8×8地图像素
    const analysisCanvas = document.createElement('canvas');
    analysisCanvas.width = ANALYSIS_W; analysisCanvas.height = ANALYSIS_H;
    const aCtx = analysisCanvas.getContext('2d');
    for (let row = 0; row < MAX_ROWS; row++) {
      for (let col = 0; col < MAX_COLS; col++) {
        const chunk = grid[chunkKey(col, row)];
        if (chunk?.groundCanvas) {
          aCtx.drawImage(chunk.groundCanvas,
            0, 0, CHUNK_W, CHUNK_H,
            col * (ANALYSIS_W / MAX_COLS), row * (ANALYSIS_H / MAX_ROWS),
            ANALYSIS_W / MAX_COLS, ANALYSIS_H / MAX_ROWS);
        }
      }
    }
    const pixelData = aCtx.getImageData(0, 0, ANALYSIS_W, ANALYSIS_H).data;

    // 构建路面掩码：亮度 < 阈值 = 路面（不可放置）
    const ROAD_BRIGHTNESS_THRESHOLD = 80; // 深色路面的亮度阈值
    const roadMask = new Uint8Array(ANALYSIS_W * ANALYSIS_H); // 1=路面, 0=可放置
    for (let i = 0; i < ANALYSIS_W * ANALYSIS_H; i++) {
      const r = pixelData[i * 4], g = pixelData[i * 4 + 1], b = pixelData[i * 4 + 2];
      const brightness = (r + g + b) / 3;
      roadMask[i] = brightness < ROAD_BRIGHTNESS_THRESHOLD ? 1 : 0;
    }

    // 检查某个物件位置是否在路面上
    const scaleX = ANALYSIS_W / TOTAL_W, scaleY = ANALYSIS_H / TOTAL_H;
    const _isOnRoad = (wx, wy, pw, ph) => {
      // 检查物件底部中心区域是否有路面像素
      const cx = Math.floor((wx + pw / 2) * scaleX);
      const cy = Math.floor((wy + ph * 0.7) * scaleY); // 检查底部 70% 位置
      // 采样物件覆盖区域的几个关键点
      const samples = [
        [cx, cy],
        [Math.floor(wx * scaleX) + 1, cy],
        [Math.floor((wx + pw) * scaleX) - 1, cy],
        [cx, Math.floor(wy * scaleY) + 1],
        [cx, Math.floor((wy + ph) * scaleY) - 1],
      ];
      let roadCount = 0;
      for (const [sx, sy] of samples) {
        if (sx >= 0 && sx < ANALYSIS_W && sy >= 0 && sy < ANALYSIS_H) {
          if (roadMask[sy * ANALYSIS_W + sx]) roadCount++;
        }
      }
      return roadCount >= 2; // 多数采样点在路上才算
    };

    // 找路面边缘位置（用于放路灯）
    const roadEdgePositions = [];
    for (let y = 1; y < ANALYSIS_H - 1; y++) {
      for (let x = 1; x < ANALYSIS_W - 1; x++) {
        const pos = y * ANALYSIS_W + x;
        if (roadMask[pos]) continue; // 是路，跳过
        // 检查是否紧邻路面
        const adj = roadMask[pos - 1] || roadMask[pos + 1] || roadMask[pos - ANALYSIS_W] || roadMask[pos + ANALYSIS_W];
        if (adj) {
          roadEdgePositions.push([
            Math.round(x / scaleX),
            Math.round(y / scaleY)
          ]);
        }
      }
    }
    if (onStatus) onStatus(`✅ 检测到 ${roadEdgePositions.length} 个路面边缘点`);

    // 用改进的 placeGlobal 放置（传入 _isOnRoad 检测函数）
    if (onStatus) onStatus(`🎲 语义布局撒点（像素避路）...`);
    for (const k of Object.keys(_nameCounters)) delete _nameCounters[k];
    allPlaced = Placement.placeGlobal({
      totalW: TOTAL_W, totalH: TOTAL_H,
      chunkW: CHUNK_W, chunkH: CHUNK_H,
      tileSeed: _tileSeed,
      prefabPool: _prefabPool,
      tilemapGrid: _tilemapGrid,
      roadSegments: [],
      isOnRoadFn: _isOnRoad,
      roadEdgePositions: roadEdgePositions,
      nameCounters: _nameCounters,
    });

    // ── Phase 2.5：为每栋建筑异步后台生成室内（按预制体去重，不阻塞铺图）──
    const placedBuildings = allPlaced.filter(o => o.subtype === 'building');
    if (placedBuildings.length > 0 && MapGenerator) {
      const fs = window.__TAURI__?.fs;
      const invoke = window.__TAURI__?.core?.invoke?.bind(window.__TAURI__.core);
      const interiorDir = `${_mapsDir()}/interiors`;
      if (fs) await fs.mkdir(interiorDir, { baseDir: 11, recursive: true }).catch(() => {});

      // 按预制体对象引用去重：同一张预制体图共享同一个室内
      const prefabIndexMap = new Map(); // prefab canvas 对象 → 室内文件索引
      let interiorIdx = 0;
      for (const bld of placedBuildings) {
        // 用预制体的 _sliceCanvas 对象引用作为 key（同一个 prefab 引用必然是同一个对象）
        const canvasKey = bld._sliceCanvas;
        if (!prefabIndexMap.has(canvasKey)) {
          prefabIndexMap.set(canvasKey, interiorIdx++);
        }
        const idx = prefabIndexMap.get(canvasKey);
        bld.interiorFile = `${interiorDir}/building_${idx}_bg.png`;
        bld.interiorObjFile = `${interiorDir}/building_${idx}_obj.png`;
        bld.interiorMetaFile = `${interiorDir}/building_${idx}_meta.json`;
        bld.interiorId = `building_${idx}`;
      }

      // 只对唯一的预制体生成室内（去重后的数量）
      const uniqueBuildings = [...new Map(
        placedBuildings.map(b => [b.interiorId, b])
      ).values()];

      // 后台异步，不 await
      (async () => {
        const COL_T = 8, GW = 80, GH = 60;
        const _wait = (ms) => new Promise(r => setTimeout(r, ms));
        const API_INTERVAL_MS = 15000; // 每次 API 调用间隔 15s（限流 5/min）

        for (let i = 0; i < uniqueBuildings.length; i++) {
          const bld = uniqueBuildings[i];
          let exists = false;
          if (invoke) {
            try { await invoke('read_asset_binary', { path: bld.interiorFile }); exists = true; } catch {}
          }
          if (exists) {
            if (onStatus) onStatus(`🏠 室内 ${i + 1}/${uniqueBuildings.length} 已存在，跳过`);
            continue;
          }
          try {
            if (onStatus) onStatus(`🏠 后台室内 ${i + 1}/${uniqueBuildings.length} 生成全景图...`);
            const fullDataUrl = await MapGenerator.generateInteriorFullscene(scene || 'building', null);
            await _wait(API_INTERVAL_MS);

            if (onStatus) onStatus(`🏠 后台室内 ${i + 1}/${uniqueBuildings.length} 提取物件层...`);
            const objDataUrl = await MapGenerator.extractInteriorObjects(fullDataUrl, null);
            await _wait(API_INTERVAL_MS);

            if (onStatus) onStatus(`🏠 后台室内 ${i + 1}/${uniqueBuildings.length} 提取背景层...`);
            const bgDataUrl = await MapGenerator.extractInteriorBackground(fullDataUrl, null);
            await _wait(API_INTERVAL_MS);
            // 处理物件层：去洋红→BFS切割→碰撞
            const result = await ImageProcessor.process(objDataUrl, { minSize: 20 });
            // 四周墙碰撞 + 物件碰撞
            const wallCollision = new Array(GW * GH).fill(0);
            for (let gx = 0; gx < GW; gx++)
              for (let gy = 0; gy < 8; gy++) wallCollision[gy * GW + gx] = 1; // 上墙60px
            for (let gy = 0; gy < GH; gy++) {
              wallCollision[gy * GW + 0] = 1; wallCollision[gy * GW + 1] = 1;     // 左墙
              wallCollision[gy * GW + GW - 1] = 1; wallCollision[gy * GW + GW - 2] = 1; // 右墙
            }
            const imgW = result.buildingCanvas?.width || 640;
            const imgH = result.buildingCanvas?.height || 480;
            // bbox 从 ImageProcessor 的 960×640 坐标系缩放到 640×480
            const bboxSX = 640 / 960, bboxSY = 480 / 640;
            for (const obj of result.objects) {
              const [mx, my, mw, mh] = obj.bbox;
              const rx = mx * bboxSX, ry = my * bboxSY, rw = mw * bboxSX, rh = mh * bboxSY;
              const cy0 = Math.max(0, Math.floor((ry + rh * 0.7) / COL_T));
              const cy1 = Math.min(GH - 1, Math.floor((ry + rh) / COL_T));
              const cx0 = Math.max(0, Math.floor(rx / COL_T));
              const cx1 = Math.min(GW - 1, Math.floor((rx + rw) / COL_T));
              for (let gy = cy0; gy <= cy1; gy++)
                for (let gx = cx0; gx <= cx1; gx++)
                  wallCollision[gy * GW + gx] = 1;
            }
            const meta = {
              gridW: GW, gridH: GH, tileSize: COL_T,
              collision: Array.from(wallCollision),
              objects: result.objects.map((o, idx) => ({
                id: o.id || `obj_${idx}`,
                bbox: [o.bbox[0] * bboxSX, o.bbox[1] * bboxSY, o.bbox[2] * bboxSX, o.bbox[3] * bboxSY],
                sortY: o.sortY * bboxSY,
                type: o.type || 'furniture',
              })),
            };
            if (fs) {
              const savePng = async (path, dataUrl) => {
                const b64 = dataUrl.replace(/^data:image\/\w+;base64,/, '');
                const bin = atob(b64); const bytes = new Uint8Array(bin.length);
                for (let j = 0; j < bin.length; j++) bytes[j] = bin.charCodeAt(j);
                await fs.writeFile(path, bytes, { baseDir: 11 });
              };
              await savePng(bld.interiorFile, bgDataUrl);
              await savePng(bld.interiorObjFile, objDataUrl);
              await fs.writeFile(bld.interiorMetaFile,
                new TextEncoder().encode(JSON.stringify(meta, null, 2)), { baseDir: 11 });
            }
            if (onStatus) onStatus(`✅ 室内 ${i + 1}/${uniqueBuildings.length} 已就绪`);
          } catch (e) {
            if (onStatus) onStatus(`⚠️ 室内 ${bld.interiorId} 失败: ${e.message}，等待冷却...`);
            await _wait(API_INTERVAL_MS); // 失败后同样等待，避免连续 429
          }
        }
      })();
    }

    // 清空所有区块，重新分配
    for (let row = 0; row < MAX_ROWS; row++) {
      for (let col = 0; col < MAX_COLS; col++) {
        const key = chunkKey(col, row);
        if (!grid[key]) grid[key] = _createChunkData(col, row, 'empty');
        const chunk = grid[key];
        chunk.objects = [];
        chunk.collision = new Array(COL_CHUNK_GW * COL_CHUNK_GH).fill(0);
        chunk.pathCanvas = null;  // 清除旧路网，避免跨世界残留
        if (chunk.groundCanvas) chunk.status = 'ready';
      }
    }

    // 把全局 objects 分配到各区块，碰撞写入所有覆盖的区块
    for (const obj of allPlaced) {
      const [wx, wy, pw, ph] = obj.bbox;
      // 物件归属：按中心点
      const cx = Math.max(0, Math.min(MAX_COLS - 1, Math.floor((wx + pw / 2) / CHUNK_W)));
      const cy = Math.max(0, Math.min(MAX_ROWS - 1, Math.floor((wy + ph / 2) / CHUNK_H)));
      const ownerChunk = grid[chunkKey(cx, cy)];
      if (ownerChunk) ownerChunk.objects.push(obj);

      // 碰撞写入：遍历物件底部碰撞区域，跨区块时同时写多个区块
      const collisionRatio = obj.type === 'building' ? 0.5 : 0.3;
      const collY0 = wy + ph * (1 - collisionRatio);
      const collY1 = wy + ph;

      // 计算物件覆盖的区块列范围
      const colStart = Math.max(0, Math.floor(wx / CHUNK_W));
      const colEnd   = Math.min(MAX_COLS - 1, Math.floor((wx + pw - 1) / CHUNK_W));
      const rowStart = Math.max(0, Math.floor(collY0 / CHUNK_H));
      const rowEnd   = Math.min(MAX_ROWS - 1, Math.floor(collY1 / CHUNK_H));

      for (let cr = rowStart; cr <= rowEnd; cr++) {
        for (let cc = colStart; cc <= colEnd; cc++) {
          const chunk = grid[chunkKey(cc, cr)];
          if (!chunk) continue;
          const originX = cc * CHUNK_W;
          const originY = cr * CHUNK_H;
          const lx0 = Math.max(0, Math.floor((wx - originX) / COL_TILE));
          const lx1 = Math.min(COL_CHUNK_GW - 1, Math.floor((wx + pw - 1 - originX) / COL_TILE));
          const ly0 = Math.max(0, Math.floor((collY0 - originY) / COL_TILE));
          const ly1 = Math.min(COL_CHUNK_GH - 1, Math.floor((collY1 - originY) / COL_TILE));
          for (let gy = ly0; gy <= ly1; gy++)
            for (let gx = lx0; gx <= lx1; gx++)
              chunk.collision[gy * COL_CHUNK_GW + gx] = 1;
        }
      }
    }

    // ── Phase 3：路网渲染 ──
    // tilemap 模式下路面已一体渲染在 groundCanvas 中，跳过 pathCanvas
    if (_tilemapGrid) {
      if (onStatus) onStatus(`🛤️ tilemap 模式：路面已一体渲染，跳过 pathCanvas`);
      for (let row = 0; row < MAX_ROWS; row++) {
        for (let col = 0; col < MAX_COLS; col++) {
          const chunk = grid[chunkKey(col, row)];
          if (chunk) chunk.pathCanvas = null;
        }
      }
    } else {
      // 无 tilemap 时也清空 pathCanvas（像素检测模式下路在地面图中或本地无路）
      for (let row = 0; row < MAX_ROWS; row++) {
        for (let col = 0; col < MAX_COLS; col++) {
          const chunk = grid[chunkKey(col, row)];
          if (chunk) chunk.pathCanvas = null;
        }
      }
    }

    // 保存所有区块
    for (let row = 0; row < MAX_ROWS; row++) {
      for (let col = 0; col < MAX_COLS; col++) {
        const chunk = grid[chunkKey(col, row)];
        if (chunk?.status === 'ready') await saveChunkImages(col, row);
      }
    }

    const totalObjs = allPlaced.length;

    // 自动导出 map_data.json（供 H 游戏读取碰撞+物件数据）
    try { await exportMapData(); } catch {}

    if (onStatus) onStatus(`✅ 全局铺满完成（${totalObjs} 个物件，语义布局）`);
    return totalObjs;
  }

  /**
   * 单独重新生成室内（不重新撒点，使用当前已有建筑物件）
   */
  function regenerateInteriors(onStatus) {
    if (!MapGenerator) { if (onStatus) onStatus('⚠️ MapGenerator 不可用'); return; }
    // 从当前区块数据中收集所有 building 物件
    const allBuildings = [];
    for (const key of Object.keys(grid)) {
      const chunk = grid[key];
      if (!chunk || chunk.status !== 'ready') continue;
      for (const obj of (chunk.objects || [])) {
        if (obj.type === 'building') allBuildings.push(obj);
      }
    }
    if (allBuildings.length === 0) { if (onStatus) onStatus('⚠️ 没有建筑物件'); return; }

    const fs = window.__TAURI__?.fs;
    const invoke = window.__TAURI__?.core?.invoke?.bind(window.__TAURI__.core);
    const interiorDir = `${_mapsDir()}/interiors`;

    // 按预制体去重
    const prefabIndexMap = new Map();
    let interiorIdx = 0;
    for (const bld of allBuildings) {
      const canvasKey = bld._sliceCanvas;
      if (!prefabIndexMap.has(canvasKey)) {
        prefabIndexMap.set(canvasKey, interiorIdx++);
      }
      const idx = prefabIndexMap.get(canvasKey);
      bld.interiorFile = `${interiorDir}/building_${idx}_bg.png`;
      bld.interiorObjFile = `${interiorDir}/building_${idx}_obj.png`;
      bld.interiorMetaFile = `${interiorDir}/building_${idx}_meta.json`;
      bld.interiorId = `building_${idx}`;
    }
    const uniqueBuildings = [...new Map(allBuildings.map(b => [b.interiorId, b])).values()];

    // 后台异步生成
    (async () => {
      const COL_T = 8, GW = 80, GH = 60;
      const _wait = (ms) => new Promise(r => setTimeout(r, ms));
      const API_INTERVAL_MS = 15000;

      if (onStatus) onStatus(`🏠 室内生成等待冷却（15s）...`);
      await _wait(15000);

      for (let i = 0; i < uniqueBuildings.length; i++) {
        const bld = uniqueBuildings[i];
        let exists = false;
        if (invoke) {
          try { await invoke('read_asset_binary', { path: bld.interiorFile }); exists = true; } catch {}
        }
        if (exists) {
          if (onStatus) onStatus(`🏠 室内 ${i + 1}/${uniqueBuildings.length} 已存在，跳过`);
          continue;
        }
        try {
          if (onStatus) onStatus(`🏠 室内 ${i + 1}/${uniqueBuildings.length} 生成全景图...`);
          const fullDataUrl = await MapGenerator.generateInteriorFullscene(scene || 'building', null);
          await _wait(API_INTERVAL_MS);

          if (onStatus) onStatus(`🏠 室内 ${i + 1}/${uniqueBuildings.length} 提取物件层...`);
          const objDataUrl = await MapGenerator.extractInteriorObjects(fullDataUrl, null);
          await _wait(API_INTERVAL_MS);

          if (onStatus) onStatus(`🏠 室内 ${i + 1}/${uniqueBuildings.length} 提取背景层...`);
          const bgDataUrl = await MapGenerator.extractInteriorBackground(fullDataUrl, null);
          await _wait(API_INTERVAL_MS);

          const result = await ImageProcessor.process(objDataUrl, { minSize: 20 });
          const wallCollision = new Array(GW * GH).fill(0);
          for (let gx = 0; gx < GW; gx++)
            for (let gy = 0; gy < 8; gy++) wallCollision[gy * GW + gx] = 1;
          for (let gy = 0; gy < GH; gy++) {
            wallCollision[gy * GW + 0] = 1; wallCollision[gy * GW + 1] = 1;
            wallCollision[gy * GW + GW - 1] = 1; wallCollision[gy * GW + GW - 2] = 1;
          }
          const imgW = result.buildingCanvas?.width || 640;
          const imgH = result.buildingCanvas?.height || 480;
          const bboxSX = 640 / 960, bboxSY = 480 / 640;
          for (const obj of result.objects) {
            const [mx, my, mw, mh] = obj.bbox;
            const rx = mx * bboxSX, ry = my * bboxSY, rw = mw * bboxSX, rh = mh * bboxSY;
            const cy0 = Math.max(0, Math.floor((ry + rh * 0.7) / COL_T));
            const cy1 = Math.min(GH - 1, Math.floor((ry + rh) / COL_T));
            const cx0 = Math.max(0, Math.floor(rx / COL_T));
            const cx1 = Math.min(GW - 1, Math.floor((rx + rw) / COL_T));
            for (let gy = cy0; gy <= cy1; gy++)
              for (let gx = cx0; gx <= cx1; gx++)
                wallCollision[gy * GW + gx] = 1;
          }
          const meta = {
            gridW: GW, gridH: GH, tileSize: COL_T,
            collision: Array.from(wallCollision),
            objects: result.objects.map((o, idx) => ({
              id: o.id || `obj_${idx}`,
              bbox: [o.bbox[0] * bboxSX, o.bbox[1] * bboxSY, o.bbox[2] * bboxSX, o.bbox[3] * bboxSY],
              sortY: o.sortY * bboxSY,
              type: o.type || 'furniture',
            })),
          };
          if (fs) {
            const savePng = async (path, dataUrl) => {
              const b64 = dataUrl.replace(/^data:image\/\w+;base64,/, '');
              const bin = atob(b64); const bytes = new Uint8Array(bin.length);
              for (let j = 0; j < bin.length; j++) bytes[j] = bin.charCodeAt(j);
              await fs.writeFile(path, bytes, { baseDir: 11 });
            };
            await fs.mkdir(interiorDir, { baseDir: 11, recursive: true }).catch(() => {});
            await savePng(bld.interiorFile, bgDataUrl);
            await savePng(bld.interiorObjFile, objDataUrl);
            await fs.writeFile(bld.interiorMetaFile,
              new TextEncoder().encode(JSON.stringify(meta, null, 2)), { baseDir: 11 });
          }
          if (onStatus) onStatus(`✅ 室内 ${i + 1}/${uniqueBuildings.length} 已就绪`);
        } catch (e) {
          if (onStatus) onStatus(`⚠️ 室内 ${bld.interiorId} 失败: ${e.message}，等待冷却...`);
          await _wait(API_INTERVAL_MS);
        }
      }
      if (onStatus) onStatus(`✅ 所有室内生成完毕`);
    })();
  }

  /**
   * 兼容入口：单区块生成（调用全局撒点后只处理指定区块）
   */
  async function generateTileModeBuilding(col, row, onStatus) {
    if (_prefabPool.buildings.length === 0 && _prefabPool.props.length === 0) {
      throw new Error('预制体池为空，请先点「生产素材库」');
    }
    const key = chunkKey(col, row);
    if (!grid[key]) grid[key] = _createChunkData(col, row, 'empty');
    const chunk = grid[key];
    if (chunk.status === 'generating') throw new Error('该区块正在生成中');
    chunk.status = 'generating';
    try {
      if (!chunk.groundCanvas) {
        if (!TilesetLoader) throw new Error('TilesetLoader 未注入');
        await generateTileGround(col, row, _tileSeed, onStatus);
      }
      if (onStatus) onStatus(`🎲 区块 [${col},${row}] 撒点中...`);
      const placed = Placement.placeChunk({
        col, row,
        chunkW: CHUNK_W, chunkH: CHUNK_H,
        chunkGW: COL_CHUNK_GW, chunkGH: COL_CHUNK_GH,
        tileSize: COL_TILE,
        tileSeed: _tileSeed,
        prefabPool: _prefabPool,
        nameCounters: _nameCounters,
      });
      chunk.objects = placed.objects;
      chunk.collision = placed.collision;
      chunk.status = 'ready';
      await saveChunkImages(col, row);
      if (onStatus) onStatus(`✅ 区块 [${col},${row}] 完成（${chunk.objects.length} 个物件）`);
    } catch (e) {
      chunk.status = chunk.groundCanvas ? 'ready' : 'empty';
      throw e;
    }
  }

  /**
   * 无限扩展：按需生成单个区块（地面 + 路网延续 + 物件撒点）
   * 走到边缘时由 plugin.js 触发，非阻塞
   */
  async function generateChunkOnDemand(col, row, onStatus) {
    const key = chunkKey(col, row);
    if (grid[key]?.status === 'ready' || grid[key]?.status === 'generating') return;

    if (!grid[key]) grid[key] = _createChunkData(col, row, 'empty');
    const chunk = grid[key];
    chunk.status = 'generating';

    try {
      // 1. 生成该区块的 tilemap（30×20 字符矩阵，路从邻居边缘接续）
      const chunkTilemap = _generateChunkTilemap(col, row);

      // 2. 渲染地面（用 tilemap 字符矩阵）+ 追加到全局 tilemap
      if (TilesetLoader?.generateGroundFromTilemap) {
        chunk.groundCanvas = await TilesetLoader.generateGroundFromTilemap(
          chunkTilemap, CHUNK_W, CHUNK_H, col * CHUNK_W, row * CHUNK_H, _tileSeed
        );
        // 追加 per-chunk tilemap 到全局 tilemap（供 reload 时重建）
        _appendChunkTilemap(col, row, chunkTilemap);
      } else if (TilesetLoader?.generateGroundCanvas) {
        chunk.groundCanvas = await TilesetLoader.generateGroundCanvas(
          CHUNK_W, CHUNK_H, col * CHUNK_W, row * CHUNK_H, _tileSeed
        );
      }

      // 3. 从预制体池撒点物件
      if (_prefabPool.buildings.length > 0 || _prefabPool.props.length > 0) {
        const placed = Placement.placeChunk({
          col, row,
          chunkW: CHUNK_W, chunkH: CHUNK_H,
          chunkGW: COL_CHUNK_GW, chunkGH: COL_CHUNK_GH,
          tileSize: COL_TILE,
          tileSeed: _tileSeed + col * 7919 + row * 104729, // 每块不同 seed
          prefabPool: _prefabPool,
          nameCounters: _nameCounters,
        });
        chunk.objects = placed.objects;
        chunk.collision = placed.collision;

        // 为建筑设置室内路径（使已有室内可进入）
        const interiorDir = `${_mapsDir()}/interiors`;
        for (const obj of chunk.objects) {
          if (obj.type === 'building' && obj._sliceCanvas) {
            // 复用已有室内（按预制体 canvas 引用匹配）
            const idx = _prefabPool.buildings.indexOf(
              _prefabPool.buildings.find(b => b.canvas === obj._sliceCanvas)
            );
            if (idx >= 0) {
              obj.interiorFile = `${interiorDir}/building_${idx}_bg.png`;
              obj.interiorObjFile = `${interiorDir}/building_${idx}_obj.png`;
              obj.interiorMetaFile = `${interiorDir}/building_${idx}_meta.json`;
              obj.interiorId = `building_${idx}`;
            }
          }
        }
      } else {
        chunk.objects = [];
        chunk.collision = new Array(COL_CHUNK_GW * COL_CHUNK_GH).fill(0);
      }

      chunk.status = 'ready';

      // 5. 保存（确保持久化，重启后可恢复）
      await saveChunkImages(col, row);
      await saveMeta();

      if (onStatus) onStatus(`✅ 区块 [${col},${row}] 扩展完成`);
    } catch (e) {
      chunk.status = 'empty';
      if (onStatus) onStatus(`⚠️ 区块 [${col},${row}] 扩展失败: ${e.message}`);
      throw e;
    }
  }

  /**
   * 为单个区块生成 tilemap（30×20 字符矩阵）
   * 路从相邻已有区块的边缘接续
   */
  function _generateChunkTilemap(col, row) {
    const COLS = 30, ROWS = 20; // 单区块 tilemap 尺寸
    const rng = Placement.seededRng(_tileSeed + col * 3571 + row * 7297);

    // 初始化全 G
    const grid_arr = [];
    for (let y = 0; y < ROWS; y++) grid_arr.push('G'.repeat(COLS).split(''));

    const setChar = (x, y, ch) => { if (x >= 0 && x < COLS && y >= 0 && y < ROWS) grid_arr[y][x] = ch; };
    const getChar = (x, y) => (x >= 0 && x < COLS && y >= 0 && y < ROWS) ? grid_arr[y][x] : 'G';

    // 从相邻区块获取路入口
    const entries = _getRoadEntriesFromNeighbors(col, row, COLS, ROWS);

    // 从入口画路到对面或中心
    for (const entry of entries) {
      _drawRoadFromEntry(grid_arr, entry, rng, COLS, ROWS);
    }

    // 如果没有路入口，80% 概率生成一条连通到邻居方向的路
    if (entries.length === 0 && rng() < 0.8) {
      const cx = Math.floor(COLS / 2);
      const cy = Math.floor(ROWS / 2);
      // 随机选一个方向画从边缘到中心的路
      const dir = Math.floor(rng() * 4);
      if (dir === 0) {
        // 从左边缘到中心
        let y = cy + Math.floor((rng() - 0.5) * 6);
        for (let x = 0; x <= cx; x++) { setChar(x, y, 'P'); setChar(x, y - 1, 'E'); setChar(x, y + 1, 'E'); if (x > 5 && rng() < 0.15) y += rng() > 0.5 ? 1 : -1; y = Math.max(2, Math.min(ROWS - 3, y)); }
      } else if (dir === 1) {
        // 从右边缘到中心
        let y = cy + Math.floor((rng() - 0.5) * 6);
        for (let x = COLS - 1; x >= cx; x--) { setChar(x, y, 'P'); setChar(x, y - 1, 'E'); setChar(x, y + 1, 'E'); if (x < COLS - 5 && rng() < 0.15) y += rng() > 0.5 ? 1 : -1; y = Math.max(2, Math.min(ROWS - 3, y)); }
      } else if (dir === 2) {
        // 从上边缘到中心
        let x = cx + Math.floor((rng() - 0.5) * 6);
        for (let y = 0; y <= cy; y++) { setChar(x, y, 'P'); setChar(x - 1, y, 'E'); setChar(x + 1, y, 'E'); if (y > 5 && rng() < 0.15) x += rng() > 0.5 ? 1 : -1; x = Math.max(2, Math.min(COLS - 3, x)); }
      } else {
        // 从下边缘到中心
        let x = cx + Math.floor((rng() - 0.5) * 6);
        for (let y = ROWS - 1; y >= cy; y--) { setChar(x, y, 'P'); setChar(x - 1, y, 'E'); setChar(x + 1, y, 'E'); if (y < ROWS - 5 && rng() < 0.15) x += rng() > 0.5 ? 1 : -1; x = Math.max(2, Math.min(COLS - 3, x)); }
      }
    }

    // 随机装饰 D（12-18%）
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        if (grid_arr[y][x] === 'G' && rng() < 0.15) grid_arr[y][x] = 'D';
      }
    }

    return grid_arr.map(row => row.join(''));
  }

  /**
   * 从相邻区块边缘获取路入口位置
   */
  function _getRoadEntriesFromNeighbors(col, row, cols, rows) {
    const entries = [];

    // 检查左邻右边缘
    const left = grid[chunkKey(col - 1, row)];
    if (left?.status === 'ready' && _tilemapGrid) {
      // 从全局 tilemap 读取左邻右边缘的路
      const baseY = row * rows;
      const baseX = (col - 1) * cols + cols - 1; // 左邻最右列
      for (let y = 0; y < rows; y++) {
        const ch = _tilemapGrid[baseY + y]?.[baseX];
        if (ch === 'P') entries.push({ side: 'left', y });
      }
    }

    // 检查上邻下边缘
    const up = grid[chunkKey(col, row - 1)];
    if (up?.status === 'ready' && _tilemapGrid) {
      const baseY = (row - 1) * rows + rows - 1; // 上邻最底行
      const baseX = col * cols;
      for (let x = 0; x < cols; x++) {
        const ch = _tilemapGrid[baseY]?.[baseX + x];
        if (ch === 'P') entries.push({ side: 'top', x });
      }
    }

    // 检查右邻左边缘
    const right = grid[chunkKey(col + 1, row)];
    if (right?.status === 'ready' && _tilemapGrid) {
      const baseY = row * rows;
      const baseX = (col + 1) * cols; // 右邻最左列
      for (let y = 0; y < rows; y++) {
        const ch = _tilemapGrid[baseY + y]?.[baseX];
        if (ch === 'P') entries.push({ side: 'right', y });
      }
    }

    // 检查下邻上边缘
    const down = grid[chunkKey(col, row + 1)];
    if (down?.status === 'ready' && _tilemapGrid) {
      const baseY = (row + 1) * rows; // 下邻最顶行
      const baseX = col * cols;
      for (let x = 0; x < cols; x++) {
        const ch = _tilemapGrid[baseY]?.[baseX + x];
        if (ch === 'P') entries.push({ side: 'bottom', x });
      }
    }

    // 去重（只取每边第一个入口，避免画太多路）
    const seen = new Set();
    return entries.filter(e => {
      const k = e.side;
      if (seen.has(k)) return false;
      seen.add(k); return true;
    });
  }

  /**
   * 从入口画路穿过区块
   */
  function _drawRoadFromEntry(grid_arr, entry, rng, cols, rows) {
    const setChar = (x, y, ch) => { if (x >= 0 && x < cols && y >= 0 && y < rows) grid_arr[y][x] = ch; };

    if (entry.side === 'left') {
      // 从左边入口，画到右边（可能拐弯）
      let y = entry.y;
      for (let x = 0; x < cols; x++) {
        setChar(x, y, 'P');
        setChar(x, y - 1, 'E');
        setChar(x, y + 1, 'E');
        // 20% 概率偏移 ±1（自然弯曲）
        if (x > 3 && x < cols - 3 && rng() < 0.2) y += rng() > 0.5 ? 1 : -1;
        y = Math.max(2, Math.min(rows - 3, y));
      }
    } else if (entry.side === 'right') {
      let y = entry.y;
      for (let x = cols - 1; x >= 0; x--) {
        setChar(x, y, 'P');
        setChar(x, y - 1, 'E');
        setChar(x, y + 1, 'E');
        if (x > 3 && x < cols - 3 && rng() < 0.2) y += rng() > 0.5 ? 1 : -1;
        y = Math.max(2, Math.min(rows - 3, y));
      }
    } else if (entry.side === 'top') {
      let x = entry.x;
      for (let y = 0; y < rows; y++) {
        setChar(x, y, 'P');
        setChar(x - 1, y, 'E');
        setChar(x + 1, y, 'E');
        if (y > 3 && y < rows - 3 && rng() < 0.2) x += rng() > 0.5 ? 1 : -1;
        x = Math.max(2, Math.min(cols - 3, x));
      }
    } else if (entry.side === 'bottom') {
      let x = entry.x;
      for (let y = rows - 1; y >= 0; y--) {
        setChar(x, y, 'P');
        setChar(x - 1, y, 'E');
        setChar(x + 1, y, 'E');
        if (y > 3 && y < rows - 3 && rng() < 0.2) x += rng() > 0.5 ? 1 : -1;
        x = Math.max(2, Math.min(cols - 3, x));
      }
    }
  }


  // ══════════════════════════════════════════════════════════════
  // 多边约束参考图
  // ══════════════════════════════════════════════════════════════

  /**
   * 构建约束参考图：将所有已 ready 邻居的边缘条带拼成一张 960×640 参考图
   * 中间区域透明（AI 自由发挥），四周有对应邻居的边缘
   * @returns {string|null} dataURL，无邻居时返回 null
   */
  function buildConstraintImage(col, row) {
    const neighbors = {
      left: col > 0 ? grid[chunkKey(col - 1, row)] : null,
      right: col < MAX_COLS - 1 ? grid[chunkKey(col + 1, row)] : null,
      up: row > 0 ? grid[chunkKey(col, row - 1)] : null,
      down: row < MAX_ROWS - 1 ? grid[chunkKey(col, row + 1)] : null,
    };

    let hasAny = false;
    for (const dir of ['left', 'right', 'up', 'down']) {
      if (neighbors[dir]?.status === 'ready' && neighbors[dir]?.groundCanvas) {
        hasAny = true; break;
      }
    }
    if (!hasAny) return null;

    const canvas = document.createElement('canvas');
    canvas.width = CHUNK_W;
    canvas.height = CHUNK_H;
    const ctx = canvas.getContext('2d');
    // 背景透明

    // 左邻右边缘 → 放在参考图左侧 0~64px
    if (neighbors.left?.status === 'ready' && neighbors.left.groundCanvas) {
      const src = neighbors.left.groundCanvas;
      ctx.drawImage(src, src.width - EDGE_STRIP, 0, EDGE_STRIP, src.height, 0, 0, EDGE_STRIP, CHUNK_H);
    }

    // 右邻左边缘 → 放在参考图右侧 (960-64)~960
    if (neighbors.right?.status === 'ready' && neighbors.right.groundCanvas) {
      const src = neighbors.right.groundCanvas;
      ctx.drawImage(src, 0, 0, EDGE_STRIP, src.height, CHUNK_W - EDGE_STRIP, 0, EDGE_STRIP, CHUNK_H);
    }

    // 上邻下边缘 → 放在参考图顶部 0~64px
    if (neighbors.up?.status === 'ready' && neighbors.up.groundCanvas) {
      const src = neighbors.up.groundCanvas;
      ctx.drawImage(src, 0, src.height - EDGE_STRIP, src.width, EDGE_STRIP, 0, 0, CHUNK_W, EDGE_STRIP);
    }

    // 下邻上边缘 → 放在参考图底部 (640-64)~640
    if (neighbors.down?.status === 'ready' && neighbors.down.groundCanvas) {
      const src = neighbors.down.groundCanvas;
      ctx.drawImage(src, 0, 0, src.width, EDGE_STRIP, 0, CHUNK_H - EDGE_STRIP, CHUNK_W, EDGE_STRIP);
    }

    return canvas.toDataURL('image/png');
  }

  /**
   * 瓦片模式专用约束图：基于邻居的 buildingCanvas 边缘（洋红底）
   * 让 AI 知道相邻区块建筑边界在哪里，便于墙体/围栏衔接
   */
  function _buildBuildingConstraintImage(col, row) {
    const neighbors = {
      left:  col > 0             ? grid[chunkKey(col - 1, row)] : null,
      right: col < MAX_COLS - 1  ? grid[chunkKey(col + 1, row)] : null,
      up:    row > 0             ? grid[chunkKey(col, row - 1)] : null,
      down:  row < MAX_ROWS - 1  ? grid[chunkKey(col, row + 1)] : null,
    };

    // 邻居需有 buildingCanvas 才能提供约束
    let hasAny = false;
    for (const dir of ['left', 'right', 'up', 'down']) {
      if (neighbors[dir]?.status === 'ready' && neighbors[dir]?.buildingCanvas) {
        hasAny = true; break;
      }
    }
    if (!hasAny) return null;

    const canvas = document.createElement('canvas');
    canvas.width = CHUNK_W; canvas.height = CHUNK_H;
    const ctx = canvas.getContext('2d');
    // 底色填洋红（与 AI 生成的建筑层背景一致）
    ctx.fillStyle = '#FF00FF';
    ctx.fillRect(0, 0, CHUNK_W, CHUNK_H);

    if (neighbors.left?.buildingCanvas) {
      const src = neighbors.left.buildingCanvas;
      ctx.drawImage(src, src.width - EDGE_STRIP, 0, EDGE_STRIP, src.height, 0, 0, EDGE_STRIP, CHUNK_H);
    }
    if (neighbors.right?.buildingCanvas) {
      const src = neighbors.right.buildingCanvas;
      ctx.drawImage(src, 0, 0, EDGE_STRIP, src.height, CHUNK_W - EDGE_STRIP, 0, EDGE_STRIP, CHUNK_H);
    }
    if (neighbors.up?.buildingCanvas) {
      const src = neighbors.up.buildingCanvas;
      ctx.drawImage(src, 0, src.height - EDGE_STRIP, src.width, EDGE_STRIP, 0, 0, CHUNK_W, EDGE_STRIP);
    }
    if (neighbors.down?.buildingCanvas) {
      const src = neighbors.down.buildingCanvas;
      ctx.drawImage(src, 0, 0, src.width, EDGE_STRIP, 0, CHUNK_H - EDGE_STRIP, CHUNK_W, EDGE_STRIP);
    }

    return canvas.toDataURL('image/png');
  }

  // ══════════════════════════════════════════════════════════════
  // 边缘模糊混合
  // ══════════════════════════════════════════════════════════════

  function _blendWithNeighbors(col, row) {
    const chunk = grid[chunkKey(col, row)];
    if (!chunk?.groundCanvas) return;

    // 左邻
    const left = col > 0 ? grid[chunkKey(col - 1, row)] : null;
    if (left?.status === 'ready' && left.groundCanvas) {
      _blendHorizontal(left.groundCanvas, chunk.groundCanvas);
    }
    // 右邻
    const right = col < MAX_COLS - 1 ? grid[chunkKey(col + 1, row)] : null;
    if (right?.status === 'ready' && right.groundCanvas) {
      _blendHorizontal(chunk.groundCanvas, right.groundCanvas);
    }
    // 上邻
    const up = row > 0 ? grid[chunkKey(col, row - 1)] : null;
    if (up?.status === 'ready' && up.groundCanvas) {
      _blendVertical(up.groundCanvas, chunk.groundCanvas);
    }
    // 下邻
    const down = row < MAX_ROWS - 1 ? grid[chunkKey(col, row + 1)] : null;
    if (down?.status === 'ready' && down.groundCanvas) {
      _blendVertical(chunk.groundCanvas, down.groundCanvas);
    }
  }

  function blendAllEdges() {
    for (let row = 0; row < MAX_ROWS; row++) {
      for (let col = 0; col < MAX_COLS - 1; col++) {
        const l = grid[chunkKey(col, row)];
        const r = grid[chunkKey(col + 1, row)];
        if (l?.status === 'ready' && r?.status === 'ready' && l.groundCanvas && r.groundCanvas) {
          _blendHorizontal(l.groundCanvas, r.groundCanvas);
        }
      }
    }
    for (let col = 0; col < MAX_COLS; col++) {
      for (let row = 0; row < MAX_ROWS - 1; row++) {
        const t = grid[chunkKey(col, row)];
        const b = grid[chunkKey(col, row + 1)];
        if (t?.status === 'ready' && b?.status === 'ready' && t.groundCanvas && b.groundCanvas) {
          _blendVertical(t.groundCanvas, b.groundCanvas);
        }
      }
    }
  }

  function _blendHorizontal(leftCanvas, rightCanvas) {
    const lCtx = leftCanvas.getContext('2d');
    const rCtx = rightCanvas.getContext('2d');
    const h = Math.min(leftCanvas.height, rightCanvas.height);

    // 提取两边的重叠带
    const lStrip = lCtx.getImageData(leftCanvas.width - BLEND_SIZE, 0, BLEND_SIZE, h);
    const rStrip = rCtx.getImageData(0, 0, BLEND_SIZE, h);

    const resultL = lCtx.createImageData(BLEND_SIZE, h);
    const resultR = rCtx.createImageData(BLEND_SIZE, h);

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < BLEND_SIZE; x++) {
        const idx = (y * BLEND_SIZE + x) * 4;

        // 混合比例：x=0 时左图占 100%，x=BLEND_SIZE 时右图占 100%
        const t = x / (BLEND_SIZE - 1);
        // 平滑曲线让中心过渡更柔和
        const smooth = t * t * (3 - 2 * t);

        for (let c = 0; c < 3; c++) {
          const lColor = lStrip.data[idx + c];
          const rColor = rStrip.data[idx + c];
          // 直接计算颜色的物理叠加
          const blended = Math.round(lColor * (1 - smooth) + rColor * smooth);

          resultL.data[idx + c] = blended;
          resultR.data[idx + c] = blended;
        }
        resultL.data[idx + 3] = 255;
        resultR.data[idx + 3] = 255;
      }
    }
    lCtx.putImageData(resultL, leftCanvas.width - BLEND_SIZE, 0);
    rCtx.putImageData(resultR, 0, 0);
  }

  function _blendVertical(topCanvas, bottomCanvas) {
    const tCtx = topCanvas.getContext('2d');
    const bCtx = bottomCanvas.getContext('2d');
    const w = Math.min(topCanvas.width, bottomCanvas.width);

    const tStrip = tCtx.getImageData(0, topCanvas.height - BLEND_SIZE, w, BLEND_SIZE);
    const bStrip = bCtx.getImageData(0, 0, w, BLEND_SIZE);

    const resultT = tCtx.createImageData(w, BLEND_SIZE);
    const resultB = bCtx.createImageData(w, BLEND_SIZE);

    for (let x = 0; x < w; x++) {
      for (let y = 0; y < BLEND_SIZE; y++) {
        const idx = (y * w + x) * 4;

        const t = y / (BLEND_SIZE - 1);
        const smooth = t * t * (3 - 2 * t);

        for (let c = 0; c < 3; c++) {
          const tColor = tStrip.data[idx + c];
          const bColor = bStrip.data[idx + c];
          const blended = Math.round(tColor * (1 - smooth) + bColor * smooth);

          resultT.data[idx + c] = blended;
          resultB.data[idx + c] = blended;
        }
        resultT.data[idx + 3] = 255;
        resultB.data[idx + 3] = 255;
      }
    }
    tCtx.putImageData(resultT, 0, topCanvas.height - BLEND_SIZE);
    bCtx.putImageData(resultB, 0, 0);
  }

  // ══════════════════════════════════════════════════════════════
  // 隐形墙
  // ══════════════════════════════════════════════════════════════

  function isInvisibleWall(wx, wy) {
    const col = Math.floor(wx / CHUNK_W);
    const row = Math.floor(wy / CHUNK_H);
    if (col < 0 || row < 0) return true; // 负坐标始终阻挡
    const chunk = grid[chunkKey(col, row)];
    if (!chunk || chunk.status !== 'ready') return true;
    return false;
  }

  // ══════════════════════════════════════════════════════════════
  // 全局数据
  // ══════════════════════════════════════════════════════════════

  function getGlobalCollision() {
    const totalGW = MAX_COLS * COL_CHUNK_GW;
    const totalGH = MAX_ROWS * COL_CHUNK_GH;
    const globalGrid = new Uint8Array(totalGW * totalGH);
    for (const key of Object.keys(grid)) {
      const chunk = grid[key];
      if (chunk.status !== 'ready' || !chunk.collision) continue;
      const baseGX = chunk.col * COL_CHUNK_GW;
      const baseGY = chunk.row * COL_CHUNK_GH;
      for (let ly = 0; ly < COL_CHUNK_GH; ly++) {
        for (let lx = 0; lx < COL_CHUNK_GW; lx++) {
          if (chunk.collision[ly * COL_CHUNK_GW + lx]) {
            globalGrid[(baseGY + ly) * totalGW + (baseGX + lx)] = 1;
          }
        }
      }
    }
    return { grid: globalGrid, gw: totalGW, gh: totalGH };
  }

  function getGlobalObjects() {
    const allObjects = [];
    for (const key of Object.keys(grid)) {
      const chunk = grid[key];
      if (chunk.status !== 'ready') continue;
      for (const obj of (chunk.objects || [])) {
        // bbox 已经是世界坐标，直接用，不再叠加区块偏移
        allObjects.push({
          ...obj,
          _chunkKey: key,
        });
      }
      for (const obj of (chunk.wallObjects || [])) {
        allObjects.push({
          ...obj,
          type: 'wall',
          _chunkKey: key,
        });
      }
    }
    return allObjects;
  }

  // ══════════════════════════════════════════════════════════════
  // 持久化（_big_maps/{worldId}/）
  // ══════════════════════════════════════════════════════════════

  function _mapsDir() {
return `characters/_game-assets/_big_maps/${worldId}`;
  }

  async function saveMeta() {
    const fs = window.__TAURI__?.fs;
    if (!fs?.writeFile || !fs?.mkdir) return;
    const dir = _mapsDir();
    await fs.mkdir(dir, { baseDir: 11, recursive: true });
    const meta = {
      version: 3,
      chunkSize: [CHUNK_W, CHUNK_H],
      maxGrid: [MAX_COLS, MAX_ROWS],
      spawnChunk: [1, 1],
      spawnPos: [CHUNK_W / 2, CHUNK_H / 2],
      scene,
      worldId,
      tileSeed: _tileSeed,   // 保存种子，加载时本地重建瓦片地面
      chunks: {},
    };
    for (const key of Object.keys(grid)) {
      const c = grid[key];
      meta.chunks[key] = { status: c.status, col: c.col, row: c.row };
    }
    await fs.writeFile(
      `${dir}/map_meta.json`,
      new TextEncoder().encode(JSON.stringify(meta, null, 2)),
      { baseDir: 11 }
    );
  }

  /**
   * 追加扩展区块的 tilemap 到全局网格（扩展行列按需）
   */
  function _appendChunkTilemap(col, row, chunkTilemap) {
    if (!_tilemapGrid) _tilemapGrid = [];
    if (col < 0 || row < 0) return; // 不处理负坐标区块

    const CHUNK_COLS = 30, CHUNK_ROWS = 20;
    const startX = col * CHUNK_COLS;
    const startY = row * CHUNK_ROWS;
    const needRows = startY + CHUNK_ROWS;
    const needCols = startX + CHUNK_COLS;

    // 扩展行数
    while (_tilemapGrid.length < needRows) {
      _tilemapGrid.push('G'.repeat(_tilemapGrid[0]?.length || needCols));
    }
    // 扩展列数
    if (_tilemapGrid[0] && _tilemapGrid[0].length < needCols) {
      for (let y = 0; y < _tilemapGrid.length; y++) {
        while (_tilemapGrid[y].length < needCols) _tilemapGrid[y] += 'G';
      }
    }
    // 写入 chunk tilemap 数据
    for (let y = 0; y < CHUNK_ROWS && (startY + y) < _tilemapGrid.length; y++) {
      const rowStr = _tilemapGrid[startY + y];
      const before = rowStr.slice(0, startX);
      const after = rowStr.slice(startX + CHUNK_COLS);
      const middle = (chunkTilemap[y] || 'G'.repeat(CHUNK_COLS)).slice(0, CHUNK_COLS);
      _tilemapGrid[startY + y] = before + middle + after;
    }
    // 保存到磁盘
    _saveTilemap().catch(() => {});
  }

  /**
   * 保存 AI tilemap 到磁盘
   */
  async function _saveTilemap() {
    if (!_tilemapGrid || !worldId) return;
    const fs = window.__TAURI__?.fs;
    if (!fs?.writeFile) return;
    const dir = _mapsDir();
    await fs.mkdir(dir, { baseDir: 11, recursive: true });
    const data = {
      version: 1,
      cols: _tilemapGrid[0]?.length || 90,
      rows: _tilemapGrid.length,
      seed: _tileSeed,
      scene,
      grid: _tilemapGrid,
    };
    await fs.writeFile(
      `${dir}/tilemap.json`,
      new TextEncoder().encode(JSON.stringify(data)),
      { baseDir: 11 }
    );
  }

  /**
   * 从磁盘加载 tilemap.json
   * @returns {boolean} 是否成功加载
   */
  async function _loadTilemap() {
    if (!worldId) return false;
    const invoke = window.__TAURI__?.core?.invoke?.bind(window.__TAURI__.core);
    if (!invoke) return false;
    try {
      const text = await invoke('read_asset_file', { path: `${_mapsDir()}/tilemap.json` });
      const data = JSON.parse(text);
      if (data.version === 1 && Array.isArray(data.grid) && data.grid.length > 0) {
        _tilemapGrid = data.grid;
        return true;
      }
    } catch {}
    return false;
  }

  async function loadMeta(wid) {
    const invoke = window.__TAURI__?.core?.invoke?.bind(window.__TAURI__.core);
    if (!invoke) return false;
    try {
const text = await invoke('read_asset_file', { path: `characters/_game-assets/_big_maps/${wid}/map_meta.json` });
      const meta = JSON.parse(text);
      if (meta.version < 2) return false;
      worldId = meta.worldId || wid;
      scene = meta.scene || '';
      _tileSeed = meta.tileSeed ?? 42;
      Object.keys(grid).forEach(k => delete grid[k]);
      for (const [key, info] of Object.entries(meta.chunks)) {
        grid[key] = _createChunkData(info.col, info.row, info.status);
      }
      // 自动加载预制体池
      await loadPrefabPool();
      // 自动加载 tilemap（如果有）
      await _loadTilemap();
      return true;
    } catch { return false; }
  }

  /**
   * 保存预制体池到 _big_maps/{worldId}/prefabs/
   */
  async function savePrefabPool() {
    if (!worldId) return;
    const fs = window.__TAURI__?.fs;
    if (!fs?.writeFile || !fs?.mkdir) return;
    const dir = `${_mapsDir()}/prefabs`;
    await fs.mkdir(dir, { baseDir: 11, recursive: true });

    const metaItems = [];
    const allPrefabs = [
      ..._prefabPool.buildings.map(p => ({ ...p, type: 'building' })),
      ..._prefabPool.props.map(p => ({ ...p, type: 'prop' })),
    ];

    for (let i = 0; i < allPrefabs.length; i++) {
      const p = allPrefabs[i];
      const fname = `${p.type}_${i}.png`;
      await _saveCanvasPng(fs, `${dir}/${fname}`, p.canvas);
      metaItems.push({ file: fname, bbox: p.bbox, sortY: p.sortY, type: p.type, subtype: p.subtype || p.type, aiName: p.aiName || '' });
    }

    await fs.writeFile(
      `${dir}/prefab_meta.json`,
      new TextEncoder().encode(JSON.stringify({ version: 1, prefabs: metaItems }, null, 2)),
      { baseDir: 11 }
    );
  }

  /**
   * 从 _big_maps/{worldId}/prefabs/ 加载预制体池
   */
  async function loadPrefabPool() {
    if (!worldId) return;
    const invoke = window.__TAURI__?.core?.invoke?.bind(window.__TAURI__.core);
    if (!invoke) return;
    const dir = `${_mapsDir()}/prefabs`;

    let meta;
    try {
      const text = await invoke('read_asset_file', { path: `${dir}/prefab_meta.json` });
      meta = JSON.parse(text);
    } catch { return; } // 无预制体文件，静默跳过

    if (meta.version !== 1 || !Array.isArray(meta.prefabs)) return;

    // 清空旧池
    _prefabPool.buildings.length = 0;
    _prefabPool.props.length = 0;

    for (const item of meta.prefabs) {
      try {
        const bytes = await invoke('read_asset_binary', { path: `${dir}/${item.file}` });
        const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
        const url = URL.createObjectURL(blob);
        const canvas = await _loadImageToCanvas(url);
        URL.revokeObjectURL(url);

        const prefab = { canvas, bbox: item.bbox, sortY: item.sortY, type: item.type, subtype: item.subtype || item.type, aiName: item.aiName || '' };
        if (item.type === 'building') _prefabPool.buildings.push(prefab);
        else _prefabPool.props.push(prefab);
      } catch {}
    }
  }

  function _loadImageToCanvas(url) {
    return new Promise((res, rej) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = img.naturalWidth || img.width;
        c.height = img.naturalHeight || img.height;
        c.getContext('2d').drawImage(img, 0, 0);
        res(c);
      };
      img.onerror = () => rej(new Error('prefab 图片加载失败'));
      img.src = url;
    });
  }

  async function saveChunkImages(col, row) {
    const fs = window.__TAURI__?.fs;
    if (!fs?.writeFile || !fs?.mkdir) return;
    const chunk = grid[chunkKey(col, row)];
    if (!chunk || chunk.status !== 'ready') return;

    const dir = _mapsDir();
    await fs.mkdir(dir, { baseDir: 11, recursive: true });
    const prefix = `chunk_${col}_${row}`;

    // ── ground.png：草地瓦片 + 石板路合并，填不透明底色（供 game.js 读取）──
    if (chunk.groundCanvas) {
      const groundMerged = document.createElement('canvas');
      groundMerged.width = CHUNK_W;
      groundMerged.height = CHUNK_H;
      const gCtx = groundMerged.getContext('2d');
      gCtx.fillStyle = '#4a8c3f'; // 草地底色，确保 PNG 完全不透明
      gCtx.fillRect(0, 0, CHUNK_W, CHUNK_H);
      gCtx.drawImage(chunk.groundCanvas, 0, 0);
      if (chunk.pathCanvas) gCtx.drawImage(chunk.pathCanvas, 0, 0);
      await _saveCanvasPng(fs, `${dir}/${prefix}_ground.png`, groundMerged);
    }

    // ── building.png：物件合成到透明背景（供 game.js Y-Sort 遮挡）──
    // 策略：物件按中心点归属，归属于当前区块的物件画 **完整** 图（不裁剪），
    //       溢出区块边界的部分由 canvas 自然裁剪（游戏端 BFS 会在相邻区块忽略这些物件）。
    //       这样避免了跨区块物件被拆成两半的问题。
    {
      const objCanvas = document.createElement('canvas');
      objCanvas.width = CHUNK_W;
      objCanvas.height = CHUNK_H;
      const oCtx = objCanvas.getContext('2d');
      const originX = col * CHUNK_W;
      const originY = row * CHUNK_H;

      // 收集所有区块的物件
      const allObjs = [];
      for (const key of Object.keys(grid)) {
        const c = grid[key];
        if (c?.status === 'ready') for (const obj of (c.objects || [])) allObjs.push(obj);
      }

      for (const obj of allObjs) {
        if (!obj._sliceCanvas) continue;
        const [wx, wy, pw, ph] = obj.bbox;
        // 物件中心点
        const centerX = wx + pw / 2;
        const centerY = wy + ph / 2;
        // 只有中心点落在当前区块内的物件才归属于此区块
        if (centerX < originX || centerX >= originX + CHUNK_W) continue;
        if (centerY < originY || centerY >= originY + CHUNK_H) continue;

        // 画完整物件（不裁剪，让 canvas 自然处理溢出）
        const sc = obj._sliceCanvas;
        const dstX = wx - originX;
        const dstY = wy - originY;
        oCtx.drawImage(sc, 0, 0, sc.width, sc.height, dstX, dstY, pw, ph);
      }
      await _saveCanvasPng(fs, `${dir}/${prefix}_building.png`, objCanvas);
    }

    if (chunk.structureCanvas) {
      await _saveCanvasPng(fs, `${dir}/${prefix}_structure.png`, chunk.structureCanvas);
    }
    if (chunk.fullSceneCanvas) {
      await _saveCanvasPng(fs, `${dir}/${prefix}_fullscene.png`, chunk.fullSceneCanvas);
    }

    // ── 物件元数据 JSON（可靠恢复，不依赖 BFS 重切） ──
    if (chunk.objects && chunk.objects.length > 0) {
      const objMeta = chunk.objects.map(obj => ({
        id: obj.id, name: obj.name,
        bbox: obj.bbox, sortY: obj.sortY,
        type: obj.type, subtype: obj.subtype || obj.type,
        aiName: obj.aiName || '',
        interiorId: obj.interiorId || null,
      }));
      await fs.writeFile(
        `${dir}/${prefix}_objects.json`,
        new TextEncoder().encode(JSON.stringify(objMeta)),
        { baseDir: 11 }
      );
    }

    await saveMeta();
  }

  async function loadChunkImages(col, row) {
    const invoke = window.__TAURI__?.core?.invoke?.bind(window.__TAURI__.core);
    if (!invoke) return false;
    const key = chunkKey(col, row);
    if (!grid[key]) grid[key] = _createChunkData(col, row, 'empty');
    const chunk = grid[key];

    const dir = _mapsDir();
    const prefix = `chunk_${col}_${row}`;

    // ── 瓦片地面：优先 tilemap 模式，fallback 到 hash ──
    if (TilesetLoader) {
      try {
        if (_tilemapGrid && TilesetLoader.generateGroundFromTilemap) {
          chunk.groundCanvas = await TilesetLoader.generateGroundFromTilemap(
            _tilemapGrid, CHUNK_W, CHUNK_H, col * CHUNK_W, row * CHUNK_H, _tileSeed
          );
        }
      } catch {}
      // fallback: 如果 tilemap 模式失败或无 tilemap，用 hash 模式
      if (!chunk.groundCanvas) {
        try {
          chunk.groundCanvas = await TilesetLoader.generateGroundCanvas(
            CHUNK_W, CHUNK_H, col * CHUNK_W, row * CHUNK_H, _tileSeed
          );
        } catch {}
      }
    }
    // 最终 fallback: 画一个纯色 canvas 确保不为 null
    if (!chunk.groundCanvas) {
      const c = document.createElement('canvas');
      c.width = CHUNK_W; c.height = CHUNK_H;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#4a8c3f';
      ctx.fillRect(0, 0, CHUNK_W, CHUNK_H);
      chunk.groundCanvas = c;
    }

    // ── 物件层：优先从 JSON 元数据恢复，fallback 到 BFS 切割 ──
    let objectsLoaded = false;
    try {
      const jsonText = await invoke('read_asset_file', { path: `${dir}/${prefix}_objects.json` });
      const objMeta = JSON.parse(jsonText);
      if (Array.isArray(objMeta) && objMeta.length > 0) {
        chunk.objects = objMeta;
        objectsLoaded = true;
      }
    } catch {} // JSON 不存在，走 fallback

    // 加载 building.png（用于渲染精灵图 + 作为 BFS fallback 源）
    try {
      const bytes = await invoke('read_asset_binary', { path: `${dir}/${prefix}_building.png` });
      const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
      const url = URL.createObjectURL(blob);

      if (!objectsLoaded) {
        // 无 JSON 时用 BFS 切割恢复（兼容旧世界）
        const result = await ImageProcessor.process(url);
        chunk.buildingCanvas = result.buildingCanvas;
        chunk.objects = result.objects;
      } else {
        // 有 JSON 时加载图片，从中裁剪每个物件的 _sliceCanvas
        const img = await _loadImage(url);
        const c = document.createElement('canvas');
        c.width = img.naturalWidth || img.width;
        c.height = img.naturalHeight || img.height;
        c.getContext('2d').drawImage(img, 0, 0);
        chunk.buildingCanvas = c;

        // 从 building.png 中裁剪每个物件的精灵图
        const originX = col * CHUNK_W;
        const originY = row * CHUNK_H;
        for (const obj of chunk.objects) {
          const [wx, wy, pw, ph] = obj.bbox;
          const localX = wx - originX;
          const localY = wy - originY;
          const sliceCanvas = document.createElement('canvas');
          sliceCanvas.width = pw; sliceCanvas.height = ph;
          const sCtx = sliceCanvas.getContext('2d');
          sCtx.drawImage(c, localX, localY, pw, ph, 0, 0, pw, ph);
          obj._sliceCanvas = sliceCanvas;
        }
      }
      URL.revokeObjectURL(url);
    } catch {}

    // ── 建筑层（去物件后的背景层，去白透明后整张渲染）──
    try {
      const bytes = await invoke('read_asset_binary', { path: `${dir}/${prefix}_structure.png` });
      const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
      const url = URL.createObjectURL(blob);
      chunk.structureCanvas = await ImageProcessor.makeWhiteTransparent(url);
      URL.revokeObjectURL(url);
    } catch {}

    // ── fullscene（保留，用于未来重新提取）──
    try {
      const bytes = await invoke('read_asset_binary', { path: `${dir}/${prefix}_fullscene.png` });
      const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
      const url = URL.createObjectURL(blob);
      const img = await _loadImage(url);
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      canvas.getContext('2d').drawImage(img, 0, 0);
      chunk.fullSceneCanvas = canvas;
      chunk.fullSceneDataUrl = canvas.toDataURL('image/png');
      URL.revokeObjectURL(url);
    } catch {}

    chunk.status = 'ready';
    _rebuildCollision(chunk);
    return true;
  }

  async function _saveCanvasPng(fs, path, canvas) {
    const b64 = canvas.toDataURL('image/png').replace(/^data:image\/\w+;base64,/, '');
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    await fs.writeFile(path, bytes, { baseDir: 11 });
  }

  async function exportMapData() {
    const fs = window.__TAURI__?.fs;
    if (!fs?.writeFile) throw new Error('文件系统不可用');
    const dir = _mapsDir();
    await fs.mkdir(dir, { baseDir: 11, recursive: true });

    const { grid: colGrid, gw, gh } = getGlobalCollision();
    const allObjects = getGlobalObjects().map(o => ({
      id: o.id, name: o.name,
      bbox: o.bbox.map(Math.round),
      sortY: Math.round(o.sortY),
      type: o.type,
      subtype: o.subtype || o.type,
    }));
    const bounds = getActiveBounds();

    const data = {
      version: 2,
      mapSize: [bounds[2] - bounds[0], bounds[3] - bounds[1]],
      chunkSize: [CHUNK_W, CHUNK_H],
      maxGrid: [MAX_COLS, MAX_ROWS],
      collisionTileSize: COL_TILE,
      collisionGridSize: [gw, gh],
      activeBounds: bounds,
      spawnChunk: [1, 1],
      spawnPos: [1 * CHUNK_W + CHUNK_W / 2, 1 * CHUNK_H + CHUNK_H / 2],
      objects: allObjects,
      collision: Array.from(colGrid),
      collisionMethod: 'pixel-alpha-8px-chunked',
      scene,
      exportedAt: new Date().toISOString(),
    };
    await fs.writeFile(
      `${dir}/map_data.json`,
      new TextEncoder().encode(JSON.stringify(data, null, 2)),
      { baseDir: 11 }
    );
    await saveMeta();
  }

  // ── 工具 ──
  function _rebuildCollision(chunk) {
    const col = new Array(COL_CHUNK_GW * COL_CHUNK_GH).fill(0);
    // 物件碰撞：bbox 是世界坐标，需转换为区块本地坐标
    if (chunk.objects?.length) {
      const chunkOriginX = chunk.col * CHUNK_W;
      const chunkOriginY = chunk.row * CHUNK_H;
      for (const obj of chunk.objects) {
        const [wx, wy, pw, ph] = obj.bbox;
        const localX = wx - chunkOriginX;
        const localY = wy - chunkOriginY;
        const collisionRatio = obj.type === 'building' ? 0.5 : 0.3;
        const cy0 = Math.max(0, Math.floor((localY + ph * (1 - collisionRatio)) / COL_TILE));
        const cy1 = Math.min(COL_CHUNK_GH - 1, Math.floor((localY + ph) / COL_TILE));
        const cx0 = Math.max(0, Math.floor(localX / COL_TILE));
        const cx1 = Math.min(COL_CHUNK_GW - 1, Math.floor((localX + pw) / COL_TILE));
        for (let cy = cy0; cy <= cy1; cy++)
          for (let cx = cx0; cx <= cx1; cx++)
            col[cy * COL_CHUNK_GW + cx] = 1;
      }
    }
    // 墙碰撞：OR 合并
    if (chunk._wallRawCollision?.length) {
      for (let i = 0; i < chunk._wallRawCollision.length; i++)
        if (chunk._wallRawCollision[i]) col[i] = 1;
    }
    chunk.collision = col;
  }

  function _createChunkData(col, row, status) {
    return {
      col, row, status,
      groundCanvas: null,       // 瓦片地面（本地生成，不持久化）
      pathCanvas: null,         // 石板路层（代码生成，不持久化）
      structureCanvas: null,    // 建筑层（AI提取背景，整张渲染）
      buildingCanvas: null,     // 物件层去背后的完整图（用于约束参考）
      buildingDataUrl: null,
      objects: [],              // BFS切割出的物件（Y-Sort + 碰撞）
      collision: null,
      _wallRawCollision: null,
      fullSceneCanvas: null,    // AI生成的原始完整图
      fullSceneDataUrl: null,
    };
  }

  function _loadImage(src) {
    return new Promise((res, rej) => {
      const img = new Image();
      img.onload = () => res(img);
      img.onerror = () => rej(new Error('图片加载失败'));
      img.src = src;
    });
  }
}

// ══════════════════════════════════════════════════════════════
// 内置 Placement fallback（当 adapter 未注入 Placement 模块时使用）
// ══════════════════════════════════════════════════════════════

function _builtinPlacement() {
  const SUBTYPE_NAMES = {
    building: '建筑', tree: '树', stump: '灌木', flower: '花坛',
    rock: '石头', well: '水井', lamp: '路灯', fence: '栅栏',
    barrel: '木桶', hay: '干草堆', chest: '宝箱', crate: '板条箱',
    cart: '推车', sign: '路牌', wall_decor: '墙饰', furniture: '家具', prop: '物件',
  };

  function seededRng(seed) {
    let s = seed >>> 0;
    return () => {
      s += 0x6d2b79f5;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
      return ((t ^ (t >>> 14)) >>> 0) / 0xffffffff;
    };
  }

  function hasOverlap(occupied, x, y, w, h, gap) {
    for (const [ox, oy, ow, oh] of occupied) {
      if (x < ox + ow + gap && x + w + gap > ox && y < oy + oh + gap && y + h + gap > oy) return true;
    }
    return false;
  }

  function fillCollision(collision, localX, localY, pw, ph, type, chunkGW, chunkGH, tileSize) {
    const collisionRatio = type === 'building' ? 0.5 : 0.3;
    const cy0 = Math.max(0, Math.floor((localY + ph * (1 - collisionRatio)) / tileSize));
    const cy1 = Math.min(chunkGH - 1, Math.floor((localY + ph) / tileSize));
    const cx0 = Math.max(0, Math.floor(localX / tileSize));
    const cx1 = Math.min(chunkGW - 1, Math.floor((localX + pw) / tileSize));
    for (let cy = cy0; cy <= cy1; cy++)
      for (let cx = cx0; cx <= cx1; cx++)
        collision[cy * chunkGW + cx] = 1;
  }

  function makePlacedObj(prefab, worldX, worldY, idx, nameCounters) {
    const [, , pw, ph] = prefab.bbox;
    const subtype = prefab.subtype || prefab.type || 'prop';
    const baseLabel = prefab.aiName || SUBTYPE_NAMES[subtype] || subtype;
    nameCounters[baseLabel] = (nameCounters[baseLabel] || 0) + 1;
    const name = `${baseLabel}${nameCounters[baseLabel]}`;
    return {
      id: `prefab_${idx}_${worldX | 0}_${worldY | 0}`,
      name, bbox: [worldX, worldY, pw, ph], sortY: worldY + ph * 0.85,
      type: prefab.type, subtype, aiName: prefab.aiName || '', _sliceCanvas: prefab.canvas,
    };
  }

  function placeGlobal(opts) {
    const {
      totalW, totalH, chunkW, chunkH, tileSeed,
      prefabPool, tilemapGrid, roadSegments,
      isOnRoadFn, roadEdgePositions: inputEdgePos, nameCounters,
    } = opts;
    const TILE = 32, MARGIN = 100;
    const rng = seededRng(tileSeed);
    const occupied = [];
    const objects = [];

    // 路段区域加入 occupied
    if (tilemapGrid && tilemapGrid.length > 0) {
      const mapCols = tilemapGrid[0].length, mapRows = tilemapGrid.length;
      for (let y = 0; y < mapRows; y++) {
        let runStart = -1;
        for (let x = 0; x <= mapCols; x++) {
          const ch = x < mapCols ? tilemapGrid[y][x] : 'G';
          if (ch === 'P') { if (runStart < 0) runStart = x; }
          else { if (runStart >= 0) { occupied.push([runStart * TILE, y * TILE, (x - runStart) * TILE, TILE]); runStart = -1; } }
        }
      }
    } else if (roadSegments?.length) {
      for (const seg of roadSegments) {
        const hw = (seg.width || 48) / 2 + 20;
        occupied.push([Math.min(seg.x1, seg.x2) - hw, Math.min(seg.y1, seg.y2) - hw,
          Math.abs(seg.x2 - seg.x1) + hw * 2, Math.abs(seg.y2 - seg.y1) + hw * 2]);
      }
    }

    const bySubtype = {};
    for (const p of prefabPool.buildings) (bySubtype['building'] ||= []).push(p);
    for (const p of prefabPool.props) (bySubtype[p.subtype || 'prop'] ||= []).push(p);

    const _pick = (arr) => arr[Math.floor(rng() * arr.length)];
    const _try = (attempts, rangeFn, pw, ph, gap, onPlace) => {
      for (let i = 0; i < attempts; i++) {
        const [wx, wy] = rangeFn();
        if (wx < MARGIN || wy < MARGIN || wx + pw > totalW - MARGIN || wy + ph > totalH - MARGIN) continue;
        const cc = Math.floor(wx / chunkW), cr = Math.floor(wy / chunkH);
        if (wx + pw > (cc + 1) * chunkW || wy + ph > (cr + 1) * chunkH) continue;
        if (isOnRoadFn && isOnRoadFn(wx, wy, pw, ph)) continue;
        if (hasOverlap(occupied, wx, wy, pw, ph, gap)) continue;
        occupied.push([wx, wy, pw, ph]); onPlace(wx, wy); return true;
      }
      return false;
    };

    // 路边位置
    const roadEdgePositions = (inputEdgePos && inputEdgePos.length > 0) ? [...inputEdgePos] : [];
    if (roadEdgePositions.length === 0 && tilemapGrid && tilemapGrid.length > 0) {
      const mapCols = tilemapGrid[0].length, mapRows = tilemapGrid.length;
      for (let y = 0; y < mapRows; y++)
        for (let x = 0; x < mapCols; x++)
          if (tilemapGrid[y][x] === 'S' || tilemapGrid[y][x] === 'E')
            roadEdgePositions.push([x * TILE + TILE / 2, y * TILE + TILE / 2]);
    }

    // 建筑（每种放 2-3 次）
    const buildingPool = bySubtype['building'] || [];
    const numBld = Math.max(buildingPool.length * 2, Math.min(buildingPool.length * 3, 6));
    const placedBuildings = [];
    for (let i = 0; i < numBld; i++) {
      const p = buildingPool[i % buildingPool.length]; const [, , pw, ph] = p.bbox;
      if (tilemapGrid && tilemapGrid.length > 0) {
        const mapCols = tilemapGrid[0].length, mapRows = tilemapGrid.length;
        const pwT = Math.ceil(pw / TILE), phT = Math.ceil(ph / TILE);
        for (let att = 0; att < 100; att++) {
          const gx = Math.floor(rng() * (mapCols - pwT - 2)) + 1;
          const gy = Math.floor(rng() * (mapRows - phT - 2)) + 1;
          let ok = true;
          for (let dy = 0; dy < phT && ok; dy++)
            for (let dx = 0; dx < pwT && ok; dx++) { const c = tilemapGrid[gy+dy]?.[gx+dx]||'G'; if('PES'.includes(c)) ok=false; }
          if (!ok) continue;
          const wx = gx*TILE, wy = gy*TILE;
          const cc = Math.floor(wx/chunkW), cr = Math.floor(wy/chunkH);
          if (wx+pw>(cc+1)*chunkW || wy+ph>(cr+1)*chunkH) continue;
          if (hasOverlap(occupied, wx, wy, pw, ph, 150)) continue;
          occupied.push([wx,wy,pw,ph]);
          objects.push(makePlacedObj(p, wx, wy, objects.length, nameCounters));
          placedBuildings.push([wx,wy,pw,ph]); break;
        }
      } else {
        const cxMin = totalW*0.1, cxMax = totalW*0.9-pw, cyMin = totalH*0.1, cyMax = totalH*0.9-ph;
        _try(80, ()=>[cxMin+rng()*(cxMax-cxMin), cyMin+rng()*(cyMax-cyMin)], pw, ph, 200, (wx,wy)=>{
          objects.push(makePlacedObj(p, wx, wy, objects.length, nameCounters));
          placedBuildings.push([wx,wy,pw,ph]);
        });
      }
    }

    // 树（20-29组，3-5棵一组，紧密聚集）
    const treePool = bySubtype['tree'] || [];
    if (treePool.length > 0) {
      for (let g = 0; g < 20 + Math.floor(rng() * 10); g++) {
        let zx0, zy0, zx1, zy1;
        if (rng() < 0.6) { const s = Math.floor(rng()*4); if(s===0){zx0=MARGIN;zy0=MARGIN;zx1=totalW-MARGIN;zy1=totalH*0.3;}else if(s===1){zx0=MARGIN;zy0=totalH*0.7;zx1=totalW-MARGIN;zy1=totalH-MARGIN;}else if(s===2){zx0=MARGIN;zy0=MARGIN;zx1=totalW*0.3;zy1=totalH-MARGIN;}else{zx0=totalW*0.7;zy0=MARGIN;zx1=totalW-MARGIN;zy1=totalH-MARGIN;} }
        else { zx0=totalW*0.15;zy0=totalH*0.15;zx1=totalW*0.85;zy1=totalH*0.85; }
        let ax=-1,ay=-1; const a=_pick(treePool); const[,,apw,aph]=a.bbox;
        const placed = _try(30,()=>[zx0+rng()*(zx1-zx0-apw),zy0+rng()*(zy1-zy0-aph)],apw,aph,40,(wx,wy)=>{objects.push(makePlacedObj(a,wx,wy,objects.length,nameCounters));ax=wx+apw/2;ay=wy+aph/2;});
        if (!placed) continue;
        for (let t=1;t<3+Math.floor(rng()*3);t++){const tp=_pick(treePool);const[,,tpw,tph]=tp.bbox;_try(15,()=>[ax-35+rng()*70-tpw/2,ay-35+rng()*70-tph/2],tpw,tph,25,(wx,wy)=>objects.push(makePlacedObj(tp,wx,wy,objects.length,nameCounters)));}
      }
    }

    // 石头
    const rockPool = bySubtype['rock'] || [];
    if (rockPool.length > 0) { for(let h=0;h<12+Math.floor(rng()*8);h++){const rp=_pick(rockPool);const[,,rpw,rph]=rp.bbox;let ax=-1,ay=-1;_try(30,()=>[MARGIN+rng()*(totalW-rpw-MARGIN*2),MARGIN+rng()*(totalH-rph-MARGIN*2)],rpw,rph,50,(wx,wy)=>{objects.push(makePlacedObj(rp,wx,wy,objects.length,nameCounters));ax=wx+rpw/2;ay=wy+rph/2;});if(ax<0)continue;for(let s=0;s<1+Math.floor(rng()*2);s++){const sp=_pick(rockPool);const[,,spw,sph]=sp.bbox;_try(10,()=>[ax-50+rng()*100-spw/2,ay-50+rng()*100-sph/2],spw,sph,20,(wx,wy)=>objects.push(makePlacedObj(sp,wx,wy,objects.length,nameCounters)));}} }

    // 灯柱
    const lampPool = bySubtype['lamp'] || [];
    if (lampPool.length > 0 && roadEdgePositions.length > 0) {
      const shuffled = [...roadEdgePositions].sort(()=>rng()-0.5);
      const placedLamps = [];
      for (const [ex,ey] of shuffled) {
        if (placedLamps.some(([lx,ly])=>Math.abs(ex-lx)<200&&Math.abs(ey-ly)<200)) continue;
        const lp=_pick(lampPool);const[,,lpw,lph]=lp.bbox;
        const wx=ex-lpw/2,wy=ey-lph/2;
        if(wx<MARGIN||wy<MARGIN||wx+lpw>totalW-MARGIN||wy+lph>totalH-MARGIN)continue;
        const cc=Math.floor(wx/chunkW),cr=Math.floor(wy/chunkH);
        if(wx+lpw>(cc+1)*chunkW||wy+lph>(cr+1)*chunkH)continue;
        if(hasOverlap(occupied,wx,wy,lpw,lph,30))continue;
        occupied.push([wx,wy,lpw,lph]);objects.push(makePlacedObj(lp,wx,wy,objects.length,nameCounters));
        placedLamps.push([ex,ey]);if(placedLamps.length>30)break;
      }
    }

    // 其他物件（增加密度）
    for (const st of ['well','fence','flower','barrel','crate','chest','sign','cart','stump','hay','prop']) {
      const pool = bySubtype[st] || [];
      if (pool.length === 0) continue;
      const count = st === 'prop' ? 20+Math.floor(rng()*15) : st === 'well' ? Math.min(placedBuildings.length,3) : 4+Math.floor(rng()*6);
      for (let i = 0; i < count; i++) {
        const pp = _pick(pool); const [,,ppw,pph] = pp.bbox;
        _try(20, ()=>[MARGIN+rng()*(totalW-ppw-MARGIN*2), MARGIN+rng()*(totalH-pph-MARGIN*2)],
          ppw, pph, 30, (wx,wy)=>objects.push(makePlacedObj(pp,wx,wy,objects.length,nameCounters)));
      }
    }

    return objects;
  }

  function placeChunk(opts) {
    const { col, row, chunkW, chunkH, chunkGW, chunkGH, tileSize, tileSeed, prefabPool, nameCounters } = opts;
    const rng = seededRng(tileSeed + col * 997 + row * 31337);
    const occupied = [], objects = [];
    const collision = new Array(chunkGW * chunkGH).fill(0);
    const MARGIN = 60, GAP = 20;
    const numB = prefabPool.buildings.length > 0 ? Math.floor(rng()*2)+(rng()>0.3?1:0) : 0;
    for (let i=0;i<numB;i++){const p=prefabPool.buildings[Math.floor(rng()*prefabPool.buildings.length)];const[,,pw,ph]=p.bbox;for(let a=0;a<20;a++){const lx=MARGIN+rng()*(chunkW-pw-MARGIN*2),ly=MARGIN+rng()*(chunkH-ph-MARGIN*2);if(hasOverlap(occupied,lx,ly,pw,ph,GAP))continue;occupied.push([lx,ly,pw,ph]);objects.push(makePlacedObj(p,col*chunkW+lx,row*chunkH+ly,objects.length,nameCounters));fillCollision(collision,lx,ly,pw,ph,p.type,chunkGW,chunkGH,tileSize);break;}}
    const numP = prefabPool.props.length > 0 ? 3+Math.floor(rng()*5) : 0;
    for (let i=0;i<numP;i++){const p=prefabPool.props[Math.floor(rng()*prefabPool.props.length)];const[,,pw,ph]=p.bbox;for(let a=0;a<25;a++){const lx=MARGIN+rng()*(chunkW-pw-MARGIN*2),ly=MARGIN+rng()*(chunkH-ph-MARGIN*2);if(hasOverlap(occupied,lx,ly,pw,ph,GAP))continue;occupied.push([lx,ly,pw,ph]);objects.push(makePlacedObj(p,col*chunkW+lx,row*chunkH+ly,objects.length,nameCounters));fillCollision(collision,lx,ly,pw,ph,p.type,chunkGW,chunkGH,tileSize);break;}}
    return { objects, collision };
  }

  return { seededRng, hasOverlap, fillCollision, makePlacedObj, placeGlobal, placeChunk, SUBTYPE_NAMES };
}
