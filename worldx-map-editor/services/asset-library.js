/**
 * services/asset-library.js — 素材库管理
 *
 * 职责：
 *   1. 从 spritesheet 切割 32×32 瓦片并命名
 *   2. 维护 manifest 索引（分类、标签、可行走性）
 *   3. 提供缩略图 Canvas 缓存
 *   4. 支持导入新 spritesheet / 散图
 *   5. Auto-Tile 配置（根据邻居自动选择边角瓦片）
 */

const PLUGIN_DIR = 'plugins/worldx-map-editor';
const TILE_SIZE = 32;
const ASSETS_DIR = 'characters/_game-assets/_tile_assets';

// ═══════════════════════════════════════════════════════
// Auto-Tile 角色映射（Tiny Swords Tilemap 9cols×6rows 布局）
//
// 基于 Tilemap_colorN.png 的标准布局:
//   左半区 (cols 0-4): 宽平台配件 (3+格宽的区域)
//   右半区 (cols 5-8): 窄平台配件 (1-2格宽的柱子)
//
//   Rows 0-2: 表面层 (俯视草地/沙地, 带圆润边缘)
//   Rows 3-5: 悬崖层 (正面石壁, 制造层高效果)
// ═══════════════════════════════════════════════════════

const AUTOTILE_PROFILE = {
  // 表面瓦片 — 3×3九宫格 (标准 cols 0-2, rows 0-2)
  surface: {
    tl: [0, 0],  // 左上角
    t:  [0, 1],  // 上边
    tr: [0, 2],  // 右上角
    l:  [1, 0],  // 左边
    c:  [1, 1],  // 中心填充（唯一完全平坦的瓦片）
    r:  [1, 2],  // 右边
    bl: [2, 0],  // 左下角
    b:  [2, 1],  // 下边（前唇/悬崖口）
    br: [2, 2],  // 右下角
  },
  // 悬崖面（标准 cols 0-2, rows 3-5）
  cliff: {
    tl: [3, 0],  // 悬崖左上
    t:  [3, 1],  // 悬崖顶（接表面底边）
    tr: [3, 2],  // 悬崖右上
    l:  [4, 0],  // 悬崖左
    c:  [4, 1],  // 悬崖面（石壁中心）
    r:  [4, 2],  // 悬崖右
    bl: [5, 0],  // 悬崖左下
    b:  [5, 1],  // 悬崖底
    br: [5, 2],  // 悬崖右下
  },
  // 窄平台（右半区 cols 5-7）— 用于1-2格宽的竖向结构
  narrow: {
    tl: [0, 5],
    t:  [0, 6],
    tr: [0, 7],
    l:  [1, 5],
    c:  [1, 6],
    r:  [1, 7],
    bl: [2, 5],
    b:  [2, 6],
    br: [2, 7],
  },
};

export function createAssetLibrary() {
  // manifest: { assetId → metadata }
  const manifest = {};
  // 缩略图缓存: { assetId → Canvas }
  const thumbnails = {};
  // 分类索引: { category → [assetId] }
  const categoryIndex = {};

  let _invoke = null;
  let _fs = null;

  function init(invoke, fs) {
    _invoke = invoke;
    _fs = fs;
  }

  // ═══════════════════════════════════════════════════════
  // Spritesheet 切割
  // ═══════════════════════════════════════════════════════

  /**
   * 切割一张 spritesheet 并全部入库
   * @param {string} sourceName - 来源文件名（如 "TX Tileset Grass"）
   * @param {HTMLCanvasElement|HTMLImageElement} srcImg - 源图
   * @param {object} options - { category, defaultTags, defaultWalkable, nameMap }
   * @returns {string[]} 入库的 assetId 列表
   */
  function sliceSpritesheet(sourceName, srcImg, options = {}) {
    const {
      category = 'terrain',
      defaultTags = ['terrain'],
      defaultWalkable = true,
      nameMap = null,  // { "0_0": "草地中心", "0_1": "草地变体" } 可选命名
    } = options;

    const sw = srcImg.width || srcImg.naturalWidth;
    const sh = srcImg.height || srcImg.naturalHeight;
    const cols = Math.floor(sw / TILE_SIZE);
    const rows = Math.floor(sh / TILE_SIZE);

    // 创建源canvas用于切割
    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = sw;
    srcCanvas.height = sh;
    const srcCtx = srcCanvas.getContext('2d');
    srcCtx.imageSmoothingEnabled = false;
    srcCtx.drawImage(srcImg, 0, 0);

    const ids = [];
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const tile = _cutTile(srcCanvas, col, row);

        // 检查是否为空白/纯透明瓦片
        if (_isBlankTile(tile)) continue;

        const key = `${row}_${col}`;
        const customName = nameMap?.[key];
        const assetId = _makeAssetId(sourceName, row, col);
        const name = customName || _inferTileName(sourceName, row, col, category);

        manifest[assetId] = {
          id: assetId,
          source: sourceName,
          sourcePos: [col, row],
          size: [TILE_SIZE, TILE_SIZE],
          gridSize: [1, 1],
          category,
          name,
          description: '',
          tags: [...defaultTags],
          walkable: defaultWalkable,
        };

        thumbnails[assetId] = tile;
        ids.push(assetId);
      }
    }

    _rebuildCategoryIndex();
    return ids;
  }

  /**
   * 添加单个物件素材（非瓦片，可能多格大小）
   * 自动保存到磁盘
   */
  /**
   * 根据物件类型决定最大允许的格数（避免生成出 2×19 这类怪比例）
   */
  function _maxDimForType(typeName) {
    const t = String(typeName || '');
    // 狭长小道具：栅栏/路灯/招牌/碑/树桩/蘑菇 → 最多 3 格
    if (/(栅栏|篱笆|fence|路灯|油灯|灯笼|lamp|lantern|招牌|路牌|sign|碑|gravestone|树桩|stump|蘑菇|mushroom|仙人掌|cactus)/i.test(t)) {
      return 3;
    }
    // 自然物件：树/石头/灌木/花/草 → 最多 5 格
    if (/(树|tree|花|flower|草|grass|灌木|bush|shrub|石头|岩石|巨石|rock|stone|boulder)/i.test(t)) {
      return 5;
    }
    // 大型建筑：房屋/城堡/塔/神殿 → 最多 8 格
    if (/(房屋|房子|小屋|house|cottage|cabin|城堡|castle|塔|tower|神殿|教堂|temple|church|商店|shop|铁匠|smithy|forge|客栈|旅馆|inn|tavern)/i.test(t)) {
      return 8;
    }
    // 其它默认 6 格
    return 6;
  }

  /**
   * 选择最能保持原图宽高比的整数 grid 尺寸（受 maxDim 限制）
   * @returns {{ gridW, gridH, targetW, targetH }}
   */
  function _findAspectPreservingGrid(srcW, srcH, maxDim = 6) {
    const aspect = srcW / srcH;
    let baseGW = Math.max(1, Math.round(srcW / TILE_SIZE));
    let baseGH = Math.max(1, Math.round(srcH / TILE_SIZE));

    // 若任一维超过 maxDim，按宽高比例等比缩到 maxDim 之内
    if (baseGW > maxDim || baseGH > maxDim) {
      if (baseGW >= baseGH) {
        baseGW = maxDim;
        baseGH = Math.max(1, Math.round(maxDim / aspect));
      } else {
        baseGH = maxDim;
        baseGW = Math.max(1, Math.round(maxDim * aspect));
      }
    }

    // 在 ±1 范围内寻找扭曲度最小的整数 grid（不超过 maxDim）
    let best = {
      gridW: baseGW,
      gridH: baseGH,
      distortion: Math.abs(Math.log(aspect / (baseGW / baseGH))),
    };
    for (let dw = -1; dw <= 1; dw++) {
      for (let dh = -1; dh <= 1; dh++) {
        const gw = Math.max(1, Math.min(maxDim, baseGW + dw));
        const gh = Math.max(1, Math.min(maxDim, baseGH + dh));
        const distortion = Math.abs(Math.log(aspect / (gw / gh)));
        if (distortion < best.distortion) {
          best = { gridW: gw, gridH: gh, distortion };
        }
      }
    }

    return {
      gridW: best.gridW,
      gridH: best.gridH,
      targetW: best.gridW * TILE_SIZE,
      targetH: best.gridH * TILE_SIZE,
    };
  }

  function addPropAsset(assetId, canvas, metadata) {
    // 根据类型确定最大格数限制
    const maxDim = metadata.maxDim || _maxDimForType(metadata.name);
    const fit = _findAspectPreservingGrid(canvas.width, canvas.height, maxDim);

    // 把 canvas 缩放到精确的格尺寸（避免渲染时非等比拉伸）
    let finalCanvas = canvas;
    if (canvas.width !== fit.targetW || canvas.height !== fit.targetH) {
      finalCanvas = document.createElement('canvas');
      finalCanvas.width = fit.targetW;
      finalCanvas.height = fit.targetH;
      const ctx = finalCanvas.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(canvas, 0, 0, fit.targetW, fit.targetH);
    }

    manifest[assetId] = {
      id: assetId,
      source: metadata.source || 'imported',
      sourcePos: null,
      size: [fit.targetW, fit.targetH],
      gridSize: [fit.gridW, fit.gridH],
      category: metadata.category || 'prop',
      name: metadata.name || assetId,
      description: metadata.description || '',
      tags: metadata.tags || [],
      walkable: metadata.walkable ?? false,
      anchor: metadata.anchor || [Math.floor(fit.targetW / 2), fit.targetH],
    };

    thumbnails[assetId] = finalCanvas;
    _rebuildCategoryIndex();

    // 异步保存到磁盘（不阻塞）
    _saveToDisk(assetId, finalCanvas).then(() => saveManifest());

    return manifest[assetId];
  }

  // ═══════════════════════════════════════════════════════
  // 查询
  // ═══════════════════════════════════════════════════════

  function getManifest() { return manifest; }

  function getAsset(assetId) { return manifest[assetId] || null; }

  function getThumbnail(assetId) { return thumbnails[assetId] || null; }

  function _setThumbnail(assetId, canvas) { thumbnails[assetId] = canvas; }

  function getByCategory(category) {
    return categoryIndex[category] || [];
  }

  function getCategories() {
    return Object.keys(categoryIndex).sort();
  }

  function search(query) {
    const q = query.toLowerCase();
    return Object.values(manifest).filter(a =>
      a.name.toLowerCase().includes(q) ||
      a.id.toLowerCase().includes(q) ||
      a.tags.some(t => t.includes(q))
    );
  }

  function getAllTileAssets() {
    return Object.values(manifest).filter(a =>
      a.gridSize[0] === 1 && a.gridSize[1] === 1
    );
  }

  // ═══════════════════════════════════════════════════════
  // Manifest 持久化
  // ═══════════════════════════════════════════════════════

  function exportManifest() {
    return JSON.parse(JSON.stringify(manifest));
  }

  function importManifest(data) {
    for (const [id, meta] of Object.entries(data)) {
      manifest[id] = meta;
    }
    _rebuildCategoryIndex();
  }

  // ═══════════════════════════════════════════════════════
  // 内部工具
  // ═══════════════════════════════════════════════════════

  function _cutTile(srcCanvas, col, row) {
    const tile = document.createElement('canvas');
    tile.width = TILE_SIZE;
    tile.height = TILE_SIZE;
    const ctx = tile.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(srcCanvas, col * TILE_SIZE, row * TILE_SIZE, TILE_SIZE, TILE_SIZE, 0, 0, TILE_SIZE, TILE_SIZE);
    return tile;
  }

  function _isBlankTile(canvas) {
    const ctx = canvas.getContext('2d');
    const data = ctx.getImageData(0, 0, TILE_SIZE, TILE_SIZE).data;
    let nonTransparent = 0;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] > 10) nonTransparent++;
    }
    // 如果超过95%透明，认为是空白
    return nonTransparent < (TILE_SIZE * TILE_SIZE * 0.05);
  }

  /**
   * 根据 spritesheet 中的 (row, col) 位置确定 auto-tile 角色
   * 返回值如 "surface_c", "surface_tl", "cliff_c", "narrow_surface_c" 等
   */
  function _getAutoTileRole(row, col) {
    // 左半区 (cols 0-4): 宽平台 — 用于3+格宽的区域
    // 右半区 (cols 5-8): 窄平台 — 用于1-2格宽的柱子（含侧面崖壁纹理）
    const isNarrow = col >= 5;

    // 行 0-2 = 表面, 行 3-5 = 悬崖
    const isCliff = row >= 3;
    const localRow = isCliff ? row - 3 : row;

    // 列映射
    let localCol;
    if (isNarrow) {
      localCol = col - 5; // 0,1,2,3
    } else {
      localCol = col; // 0,1,2,3,4
    }

    // 基于 localRow + localCol 判断角色
    let role;
    if (localRow === 0) {
      if (localCol === 0) role = 'tl';
      else if (localCol === 1) role = 't';
      else if (localCol === 2) role = 'tr';
      else role = 'extra';
    } else if (localRow === 1) {
      if (localCol === 0) role = 'l';
      else if (localCol === 1) role = 'c';
      else if (localCol === 2) role = 'r';
      else role = 'extra';
    } else {
      if (localCol === 0) role = 'bl';
      else if (localCol === 1) role = 'b';
      else if (localCol === 2) role = 'br';
      else role = 'extra';
    }

    const layer = isCliff ? 'cliff' : 'surface';
    // 窄平台加 narrow_ 前缀避免与宽平台冲突
    const prefix = isNarrow ? 'narrow_' : '';
    return `${prefix}${layer}_${role}`;
  }

  function _makeAssetId(source, row, col) {
    // 清理source名称
    const clean = source.replace(/[^a-zA-Z0-9_一-龥]/g, '_').toLowerCase();
    return `${clean}_r${row}c${col}`;
  }

  function _inferTileName(source, row, col, category) {
    // 根据位置和来源推断瓦片名称
    const names = {
      terrain: {
        prefixes: ['草地', '地面', '土壤', '石板', '水面', '沙地'],
      },
      nature: {
        prefixes: ['树', '花', '灌木', '岩石'],
      },
    };

    const catNames = names[category];
    if (catNames) {
      const prefix = catNames.prefixes[row % catNames.prefixes.length] || category;
      return `${prefix}_变体${col + 1}`;
    }
    return `${category}_r${row}c${col}`;
  }

  function _rebuildCategoryIndex() {
    // 清空
    for (const key of Object.keys(categoryIndex)) delete categoryIndex[key];
    // 重建
    for (const [id, meta] of Object.entries(manifest)) {
      const cat = meta.category || 'other';
      if (!categoryIndex[cat]) categoryIndex[cat] = [];
      categoryIndex[cat].push(id);
    }
  }

  // ═══════════════════════════════════════════════════════
  // 加载默认 tileset
  // ═══════════════════════════════════════════════════════

  async function loadDefaultTileset() {
    if (!_invoke) throw new Error('AssetLibrary not initialized (missing invoke)');

    const path = `${PLUGIN_DIR}/assets/tilesets/TX Tileset Grass.png`;
    const bytes = await _invoke('read_asset_binary', { path });
    const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
    const url = URL.createObjectURL(blob);

    try {
      const img = await new Promise((res, rej) => {
        const i = new Image();
        i.onload = () => res(i);
        i.onerror = () => rej(new Error('Failed to load tileset image'));
        i.src = url;
      });

      // 定义瓦片命名映射（基于TX Tileset Grass已知布局）
      const nameMap = {};
      // Row 0-3, Col 4-7: 草地变体
      for (let r = 0; r < 4; r++) {
        for (let c = 4; c < 8; c++) {
          nameMap[`${r}_${c}`] = `草地_变体${(r * 4 + (c - 4)) + 1}`;
        }
      }
      // Row 4-6, Col 0-2: 石板路
      for (let r = 4; r < 7; r++) {
        for (let c = 0; c < 3; c++) {
          nameMap[`${r}_${c}`] = `石板路_变体${((r - 4) * 3 + c) + 1}`;
        }
      }
      // Row 0-3, Col 0-3: 草地+石板过渡
      for (let r = 0; r < 4; r++) {
        for (let c = 0; c < 4; c++) {
          nameMap[`${r}_${c}`] = `草石过渡_${r * 4 + c + 1}`;
        }
      }

      const ids = sliceSpritesheet('tx_tileset_grass', img, {
        category: 'terrain',
        defaultTags: ['terrain', 'ground', 'walkable'],
        defaultWalkable: true,
        nameMap,
      });

      // 标记石板路类型
      for (const id of ids) {
        const meta = manifest[id];
        if (meta && meta.name.startsWith('石板路')) {
          meta.tags = ['terrain', 'path', 'stone', 'walkable'];
        } else if (meta && meta.name.startsWith('草石过渡')) {
          meta.tags = ['terrain', 'transition', 'walkable'];
        }
      }

      return ids;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  /**
   * 删除素材（从内存+磁盘移除）
   * 不能删除内置素材（source === 'tx_tileset_grass'）
   */
  function deleteAsset(assetId) {
    const meta = manifest[assetId];
    if (!meta) return false;
    if (meta.source === 'tx_tileset_grass') return false; // 不允许删内置

    delete manifest[assetId];
    delete thumbnails[assetId];
    _rebuildCategoryIndex();

    // 异步删除磁盘文件
    _deleteFromDisk(assetId).then(() => saveManifest());
    return true;
  }

  async function _deleteFromDisk(assetId) {
    if (!_fs) return;
    try {
      await _fs.remove(`${ASSETS_DIR}/${assetId}.png`, { baseDir: 11 });
    } catch (_) {
      // 文件不存在也无所谓
    }
  }

  // ═══════════════════════════════════════════════════════
  // 加载 Tiny Swords 素材包
  // ═══════════════════════════════════════════════════════

  async function loadTinySwordsPack() {
    if (!_invoke) throw new Error('AssetLibrary not initialized');
    const PACK_DIR = `${PLUGIN_DIR}/assets/Tiny Swords (Free Pack)`;
    const TILE_SRC_SIZE = 64; // 原始瓦片64px，缩放到32px
    let loaded = 0;

    // 1. 加载地形瓦片 (Tilemap_color1~5 + Water)
    const tileConfigs = [
      { file: 'Terrain/Tileset/Tilemap_color1.png', prefix: 'ts_grass', tags: ['terrain','grass','walkable'], walkable: true },
      { file: 'Terrain/Tileset/Tilemap_color2.png', prefix: 'ts_sand', tags: ['terrain','sand','walkable'], walkable: true },
      { file: 'Terrain/Tileset/Tilemap_color3.png', prefix: 'ts_stone', tags: ['terrain','path','stone','walkable'], walkable: true },
      { file: 'Terrain/Tileset/Tilemap_color4.png', prefix: 'ts_dark', tags: ['terrain','dark','walkable'], walkable: true },
      { file: 'Terrain/Tileset/Tilemap_color5.png', prefix: 'ts_water_edge', tags: ['terrain','water'], walkable: false },
      { file: 'Terrain/Tileset/Water Background color.png', prefix: 'ts_water', tags: ['terrain','water','river'], walkable: false },
    ];

    for (const cfg of tileConfigs) {
      try {
        const bytes = await _invoke('read_asset_binary', { path: `${PACK_DIR}/${cfg.file}` });
        const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
        const url = URL.createObjectURL(blob);
        const img = await _loadImage(url);
        URL.revokeObjectURL(url);

        if (img.width <= TILE_SIZE && img.height <= TILE_SIZE) {
          // 单个小瓦片（如水面背景）
          const canvas = document.createElement('canvas');
          canvas.width = TILE_SIZE; canvas.height = TILE_SIZE;
          const ctx = canvas.getContext('2d');
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(img, 0, 0, TILE_SIZE, TILE_SIZE);

          const id = `${cfg.prefix}_0`;
          manifest[id] = {
            id, source: 'tiny_swords', sourcePos: [0,0],
            size: [TILE_SIZE, TILE_SIZE], gridSize: [1,1],
            category: 'terrain', name: cfg.prefix.replace('ts_','').replace('_',' '),
            description: '', tags: cfg.tags, walkable: cfg.walkable,
          };
          thumbnails[id] = canvas;
          loaded++;
        } else {
          // 切割 spritesheet（64px grid → 32px output）
          const srcCanvas = document.createElement('canvas');
          srcCanvas.width = img.width; srcCanvas.height = img.height;
          srcCanvas.getContext('2d').drawImage(img, 0, 0);

          const cols = Math.floor(img.width / TILE_SRC_SIZE);
          const rows = Math.floor(img.height / TILE_SRC_SIZE);
          for (let row = 0; row < rows; row++) {
            for (let col = 0; col < cols; col++) {
              const tile = document.createElement('canvas');
              tile.width = TILE_SIZE; tile.height = TILE_SIZE;
              const ctx = tile.getContext('2d');
              ctx.imageSmoothingEnabled = false;
              // 从64px源切割并缩放到32px
              ctx.drawImage(srcCanvas, col*TILE_SRC_SIZE, row*TILE_SRC_SIZE, TILE_SRC_SIZE, TILE_SRC_SIZE, 0, 0, TILE_SIZE, TILE_SIZE);

              if (_isBlankTile(tile)) continue;

              // 确定 auto-tile 角色
              const role = _getAutoTileRole(row, col);

              const id = `${cfg.prefix}_r${row}c${col}`;
              manifest[id] = {
                id, source: 'tiny_swords', sourcePos: [col, row],
                size: [TILE_SIZE, TILE_SIZE], gridSize: [1,1],
                category: 'terrain', name: `${cfg.prefix.replace('ts_','')}_${row}_${col}`,
                description: '', tags: [...cfg.tags], walkable: cfg.walkable,
                autotileRole: role,
              };
              thumbnails[id] = tile;
              loaded++;
            }
          }
        }
      } catch (_) { /* file not found, skip */ }
    }

    // 2. 加载物件（建筑、树、装饰）
    const propConfigs = [
      { file: 'Buildings/Blue Buildings/House1.png', name: '蓝色小屋', tags: ['building','blocking'], targetGrid: [3,4] },
      { file: 'Buildings/Blue Buildings/House2.png', name: '蓝色房子', tags: ['building','blocking'], targetGrid: [3,4] },
      { file: 'Buildings/Blue Buildings/Castle.png', name: '蓝色城堡', tags: ['building','blocking'], targetGrid: [5,6] },
      { file: 'Buildings/Blue Buildings/Tower.png', name: '蓝色塔楼', tags: ['building','blocking'], targetGrid: [2,4] },
      { file: 'Buildings/Red Buildings/House1.png', name: '红色小屋', tags: ['building','blocking'], targetGrid: [3,4] },
      { file: 'Buildings/Red Buildings/Castle.png', name: '红色城堡', tags: ['building','blocking'], targetGrid: [5,6] },
      { file: 'Terrain/Decorations/Bushes/Bushe1.png', name: '灌木1', tags: ['nature','bush'], targetGrid: [1,1] },
      { file: 'Terrain/Decorations/Bushes/Bushe2.png', name: '灌木2', tags: ['nature','bush'], targetGrid: [1,1] },
      { file: 'Terrain/Decorations/Rocks/Rock1.png', name: '岩石1', tags: ['nature','rock','blocking'], targetGrid: [2,1] },
      { file: 'Terrain/Decorations/Rocks/Rock2.png', name: '岩石2', tags: ['nature','rock','blocking'], targetGrid: [2,1] },
      { file: 'Terrain/Resources/Wood/Trees/Tree1.png', name: '松树', tags: ['nature','tree','blocking'], targetGrid: [2,3] },
      { file: 'Terrain/Resources/Wood/Trees/Tree2.png', name: '橡树', tags: ['nature','tree','blocking'], targetGrid: [2,3] },
    ];

    for (const cfg of propConfigs) {
      try {
        const bytes = await _invoke('read_asset_binary', { path: `${PACK_DIR}/${cfg.file}` });
        const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
        const url = URL.createObjectURL(blob);
        const img = await _loadImage(url);
        URL.revokeObjectURL(url);

        // 缩放到目标格数
        const targetW = cfg.targetGrid[0] * TILE_SIZE;
        const targetH = cfg.targetGrid[1] * TILE_SIZE;
        const canvas = document.createElement('canvas');
        canvas.width = targetW; canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingEnabled = false;

        // 对于 spritesheet（宽度远大于高度），只取第一帧
        let srcW, srcH;
        if (img.width > img.height * 2) {
          // 横向 spritesheet：尝试标准帧数（Tiny Swords 动画通常8帧）
          srcW = img.height; // fallback
          for (const frames of [8, 6, 4, 10, 12]) {
            if (img.width % frames === 0) {
              srcW = img.width / frames;
              break;
            }
          }
          srcH = img.height;
        } else {
          srcW = img.width;
          srcH = img.height;
        }
        ctx.drawImage(img, 0, 0, srcW, srcH, 0, 0, targetW, targetH);

        const id = 'ts_' + cfg.name.replace(/[^a-zA-Z0-9_一-龥]/g,'_');
        manifest[id] = {
          id, source: 'tiny_swords', sourcePos: null,
          size: [targetW, targetH], gridSize: cfg.targetGrid,
          category: cfg.tags.includes('building') ? 'building' : 'nature',
          name: cfg.name, description: '', tags: cfg.tags,
          walkable: !cfg.tags.includes('blocking'),
        };
        thumbnails[id] = canvas;
        loaded++;
      } catch (_) { /* skip */ }
    }

    _rebuildCategoryIndex();
    return loaded;
  }

  function _loadImage(src) {
    return new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => rej(new Error('load failed'));
      i.src = src;
    });
  }

  // ═══════════════════════════════════════════════════════
  // 持久化（保存/加载生成的素材到磁盘）
  // ═══════════════════════════════════════════════════════

  /**
   * 保存单个素材到磁盘（PNG + manifest更新）
   * 调用时机：addPropAsset 之后
   */
  async function _saveToDisk(assetId, canvas) {
    if (!_fs) return;
    try {
      await _fs.mkdir(ASSETS_DIR, { baseDir: 11, recursive: true });
      // 保存 PNG
      const b64 = canvas.toDataURL('image/png').replace(/^data:image\/\w+;base64,/, '');
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      await _fs.writeFile(`${ASSETS_DIR}/${assetId}.png`, bytes, { baseDir: 11 });
    } catch (e) {
      console.warn(`[AssetLib] 保存素材失败: ${assetId}`, e);
    }
  }

  /**
   * 保存 manifest 到磁盘
   * 只保存非内置（AI生成/导入）的素材元数据
   */
  async function saveManifest() {
    if (!_fs) return;
    try {
      await _fs.mkdir(ASSETS_DIR, { baseDir: 11, recursive: true });
      // 只保存非内置素材（source !== 'tx_tileset_grass'的）
      const toSave = {};
      for (const [id, meta] of Object.entries(manifest)) {
        if (meta.source !== 'tx_tileset_grass') {
          toSave[id] = meta;
        }
      }
      const jsonStr = JSON.stringify(toSave, null, 2);
      const bytes = new TextEncoder().encode(jsonStr);
      await _fs.writeFile(`${ASSETS_DIR}/manifest.json`, bytes, { baseDir: 11 });
    } catch (e) {
      console.warn('[AssetLib] 保存manifest失败:', e);
    }
  }

  /**
   * 加载 Ninja Adventure 素材包（地形瓦片）
   * 16px 原生，放大 2× 到 32px
   */
  async function loadNinjaAdventurePack() {
    if (!_invoke) throw new Error('AssetLibrary not initialized');
    const NINJA_DIR = `${PLUGIN_DIR}/assets/Ninja Adventure - Asset Pack/Backgrounds/Tilesets`;
    const SRC_TILE = 16; // 原始16px
    let loaded = 0;

    // ── 纯色地形瓦片（供手动绘制用）──
    const TERRAIN_COLORS = {
      grass:       '#5fa844',
      farmland:    '#c8a850',
      pasture:     '#b8c848',
      shrub:       '#3d7a35',
      forest:      '#2d5a28',
      dark_camp:   '#3a1a4a',
      water:       '#4a9be8',
      lake:        '#3a7bc8',
      sand:        '#e8c878',
      path:        '#a08050',
      road:        '#888888',
      town:        '#8b5a2b',
      plaza:       '#d4a060',
      town_ground: '#c4a882',
      rock:        '#7a7a6a',
    };
    const TERRAIN_NAMES = {
      grass: '草地', farmland: '农田', pasture: '牧场', shrub: '灌木',
      forest: '森林', dark_camp: '敌营', water: '河流', lake: '湖泊',
      sand: '沙地', path: '土路', road: '石路', town: '建筑区',
      plaza: '广场', town_ground: '城镇地', rock: '矿区',
    };
    for (const [type, color] of Object.entries(TERRAIN_COLORS)) {
      const id = `_color_${type}`;
      const canvas = document.createElement('canvas');
      canvas.width = TILE_SIZE; canvas.height = TILE_SIZE;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, TILE_SIZE, TILE_SIZE);
      manifest[id] = {
        id, source: 'solid_color', sourcePos: null,
        size: [TILE_SIZE, TILE_SIZE], gridSize: [1, 1],
        category: 'terrain', name: TERRAIN_NAMES[type] || type,
        description: color, tags: ['terrain', type],
        walkable: type !== 'water' && type !== 'lake',
        color,
      };
      thumbnails[id] = canvas;
      loaded++;
    }

    // ── TilesetField 地面瓦片（5个色块 × 每块13张 = 边缘+中心+内角）──
    const fieldBlocks = [
      { name: '橙地', prefix: 'field_orange', by: 0 },
      { name: '黄绿', prefix: 'field_grass', by: 3 },
      { name: '深绿', prefix: 'field_dark', by: 6 },
      { name: '亮绿', prefix: 'field_bright', by: 9 },
      { name: '桃色', prefix: 'field_pink', by: 12 },
    ];
    const tileRoles = [
      ['tl', 0, 0], ['t', 1, 0], ['tr', 2, 0], ['ic_tl', 3, 0], ['ic_tr', 4, 0],
      ['l', 0, 1], ['c', 1, 1], ['r', 2, 1], ['ic_bl', 3, 1], ['ic_br', 4, 1],
      ['bl', 0, 2], ['b', 1, 2], ['br', 2, 2],
    ];
    try {
      const fieldBytes = await _invoke('read_asset_binary', { path: `${NINJA_DIR}/TilesetField.png` });
      const fieldBlob = new Blob([new Uint8Array(fieldBytes)], { type: 'image/png' });
      const fieldUrl = URL.createObjectURL(fieldBlob);
      const fieldImg = await _loadImage(fieldUrl);
      URL.revokeObjectURL(fieldUrl);

      for (const block of fieldBlocks) {
        for (const [role, dx, dy] of tileRoles) {
          const tx = dx, ty = block.by + dy;
          const id = `_${block.prefix}_${role}`;
          const canvas = document.createElement('canvas');
          canvas.width = TILE_SIZE; canvas.height = TILE_SIZE;
          const ctx = canvas.getContext('2d');
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(fieldImg, tx * SRC_TILE, ty * SRC_TILE, SRC_TILE, SRC_TILE, 0, 0, TILE_SIZE, TILE_SIZE);
          manifest[id] = {
            id, source: 'ninja_field', sourcePos: [tx, ty],
            size: [TILE_SIZE, TILE_SIZE], gridSize: [1, 1],
            category: 'terrain', name: `${block.name}_${role}`,
            description: `TilesetField ${block.prefix}`, tags: ['terrain', 'field', block.prefix],
            walkable: true,
          };
          thumbnails[id] = canvas;
          loaded++;
        }
      }
    } catch (e) {
      console.warn('[AssetLib] TilesetField load failed:', e);
    }

    // ── TilesetFloor 全部瓦片（22列×26行，过渡边缘瓦片）──
    try {
      const floorBytes = await _invoke('read_asset_binary', { path: `${NINJA_DIR}/TilesetFloor.png` });
      const floorBlob = new Blob([new Uint8Array(floorBytes)], { type: 'image/png' });
      const floorUrl = URL.createObjectURL(floorBlob);
      const floorImg = await _loadImage(floorUrl);
      URL.revokeObjectURL(floorUrl);

      const floorCols = Math.floor(floorImg.width / SRC_TILE);  // 22
      const floorRows = Math.floor(floorImg.height / SRC_TILE); // 26
      for (let ty = 0; ty < floorRows; ty++) {
        for (let tx = 0; tx < floorCols; tx++) {
          const id = `_floor_${tx}_${ty}`;
          const canvas = document.createElement('canvas');
          canvas.width = TILE_SIZE; canvas.height = TILE_SIZE;
          const ctx = canvas.getContext('2d');
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(floorImg, tx * SRC_TILE, ty * SRC_TILE, SRC_TILE, SRC_TILE, 0, 0, TILE_SIZE, TILE_SIZE);
          // 跳过完全透明的瓦片
          const pix = ctx.getImageData(0, 0, 1, 1).data;
          if (pix[3] === 0) continue;
          manifest[id] = {
            id, source: 'ninja_floor', sourcePos: [tx, ty],
            size: [TILE_SIZE, TILE_SIZE], gridSize: [1, 1],
            category: 'terrain', name: `floor_${tx}_${ty}`,
            description: 'TilesetFloor', tags: ['terrain', 'floor'],
            walkable: true,
          };
          thumbnails[id] = canvas;
          loaded++;
        }
      }
    } catch (e) {
      console.warn('[AssetLib] TilesetFloor load failed:', e);
    }

    // ── TilesetVillageAbandoned 连通域抠图（自动识别独立物件）──
    try {
      const villageBytes = await _invoke('read_asset_binary', { path: `${NINJA_DIR}/TilesetVillageAbandoned.png` });
      const villageBlob = new Blob([new Uint8Array(villageBytes)], { type: 'image/png' });
      const villageUrl = URL.createObjectURL(villageBlob);
      const villageImg = await _loadImage(villageUrl);
      URL.revokeObjectURL(villageUrl);

      // 整图绘制到一个canvas以读像素
      const W = villageImg.width, H = villageImg.height;
      const fullCanvas = document.createElement('canvas');
      fullCanvas.width = W; fullCanvas.height = H;
      const fullCtx = fullCanvas.getContext('2d');
      fullCtx.imageSmoothingEnabled = false;
      fullCtx.drawImage(villageImg, 0, 0);
      const pixels = fullCtx.getImageData(0, 0, W, H).data;

      // 透明阈值：alpha > 16 视为有像素
      const alphaAt = (x, y) => pixels[(y * W + x) * 4 + 3];
      const visited = new Uint8Array(W * H);
      const components = []; // {minX,minY,maxX,maxY}

      // 8 连通 BFS（包含对角线，连通域已能很好地分离独立物件，不再做 bbox 合并）
      const dirs = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]];
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const idx = y * W + x;
          if (visited[idx]) continue;
          if (alphaAt(x, y) <= 16) { visited[idx] = 1; continue; }
          // BFS
          let minX = x, minY = y, maxX = x, maxY = y;
          let pixelCount = 0;
          const queue = [idx];
          visited[idx] = 1;
          while (queue.length > 0) {
            const cur = queue.pop();
            const cx = cur % W, cy = (cur - cx) / W;
            pixelCount++;
            if (cx < minX) minX = cx;
            if (cx > maxX) maxX = cx;
            if (cy < minY) minY = cy;
            if (cy > maxY) maxY = cy;
            for (const [dx, dy] of dirs) {
              const nx = cx + dx, ny = cy + dy;
              if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
              const ni = ny * W + nx;
              if (visited[ni]) continue;
              if (alphaAt(nx, ny) <= 16) { visited[ni] = 1; continue; }
              visited[ni] = 1;
              queue.push(ni);
            }
          }
          // 过滤太小的杂点（< 16 像素，约 4×4）
          if (pixelCount < 16) continue;
          components.push({ minX, minY, maxX, maxY });
        }
      }

      // 过滤太小的杂点（< 4×4 像素），并按 16px 对齐到瓦片网格
      const SRC = SRC_TILE;
      let propIdx = 0;
      for (const c of components) {
        if (!c) continue;
        const pw = c.maxX - c.minX + 1;
        const ph = c.maxY - c.minY + 1;
        if (pw < 4 || ph < 4) continue;

        // 按 16px 网格对齐：扩展边界到完整瓦片
        const tx0 = Math.floor(c.minX / SRC);
        const ty0 = Math.floor(c.minY / SRC);
        const tx1 = Math.floor(c.maxX / SRC);
        const ty1 = Math.floor(c.maxY / SRC);
        const gw = tx1 - tx0 + 1;
        const gh = ty1 - ty0 + 1;
        const srcX = tx0 * SRC;
        const srcY = ty0 * SRC;
        const srcW = gw * SRC;
        const srcH = gh * SRC;
        const dstW = gw * TILE_SIZE;
        const dstH = gh * TILE_SIZE;

        const id = `_village_prop_${tx0}_${ty0}`;
        const canvas = document.createElement('canvas');
        canvas.width = dstW; canvas.height = dstH;
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(villageImg, srcX, srcY, srcW, srcH, 0, 0, dstW, dstH);

        // 启发式分类：按尺寸推测物件类型
        let name, tags, walkable = false;
        if (gw >= 3 && gh >= 3) {
          name = `废村-房屋_${tx0}_${ty0}`;
          tags = ['prop', 'village', 'building'];
        } else if (gh >= gw + 1 && gh >= 2) {
          name = `废村-树_${tx0}_${ty0}`;
          tags = ['prop', 'village', 'tree', 'nature'];
        } else if (gw === 1 && gh === 1) {
          name = `废村-小物件_${tx0}_${ty0}`;
          tags = ['prop', 'village', 'small'];
          walkable = true;
        } else {
          name = `废村-物件_${tx0}_${ty0}`;
          tags = ['prop', 'village'];
        }

        manifest[id] = {
          id, source: 'ninja_village', sourcePos: [tx0, ty0],
          size: [dstW, dstH], gridSize: [gw, gh],
          category: 'prop', name,
          description: `TilesetVillageAbandoned ${gw}×${gh}`, tags,
          walkable,
        };
        thumbnails[id] = canvas;
        loaded++;
        propIdx++;
      }
      console.log(`[AssetLib] TilesetVillageAbandoned: 抠出 ${propIdx} 个独立物件`);
    } catch (e) {
      console.warn('[AssetLib] TilesetVillageAbandoned load failed:', e);
    }

    // ── TilesetWater 全部瓦片（28列×17行，水面/木码头）──
    try {
      const waterBytes = await _invoke('read_asset_binary', { path: `${NINJA_DIR}/TilesetWater.png` });
      const waterBlob = new Blob([new Uint8Array(waterBytes)], { type: 'image/png' });
      const waterUrl = URL.createObjectURL(waterBlob);
      const waterImg = await _loadImage(waterUrl);
      URL.revokeObjectURL(waterUrl);

      const wCols = Math.floor(waterImg.width / SRC_TILE);
      const wRows = Math.floor(waterImg.height / SRC_TILE);
      for (let ty = 0; ty < wRows; ty++) {
        for (let tx = 0; tx < wCols; tx++) {
          const id = `_water_${tx}_${ty}`;
          const canvas = document.createElement('canvas');
          canvas.width = TILE_SIZE; canvas.height = TILE_SIZE;
          const ctx = canvas.getContext('2d');
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(waterImg, tx * SRC_TILE, ty * SRC_TILE, SRC_TILE, SRC_TILE, 0, 0, TILE_SIZE, TILE_SIZE);
          // 跳过完全透明的瓦片
          const imgData = ctx.getImageData(0, 0, TILE_SIZE, TILE_SIZE).data;
          let hasPixel = false;
          for (let i = 3; i < imgData.length; i += 4) {
            if (imgData[i] > 0) { hasPixel = true; break; }
          }
          if (!hasPixel) continue;
          manifest[id] = {
            id, source: 'ninja_water', sourcePos: [tx, ty],
            size: [TILE_SIZE, TILE_SIZE], gridSize: [1, 1],
            category: 'terrain', name: `water_${tx}_${ty}`,
            description: 'TilesetWater', tags: ['terrain', 'water'],
            walkable: true,
          };
          thumbnails[id] = canvas;
          loaded++;
        }
      }
    } catch (e) {
      console.warn('[AssetLib] TilesetWater load failed:', e);
    }

    // Ninja Adventure 物件素材（精简：只保留草丛装饰）
    const tiles = [
      { id: '_ninja_grass_tuft',  file: 'TilesetFloorDetail.png', tx: 2, ty: 2, name: '草丛', tags: ['nature','grass','decor'], walkable: true },
    ];

    // 按文件分组加载，避免重复加载同一张图片
    const imgCache = {};

    for (const cfg of tiles) {
      try {
        if (!imgCache[cfg.file]) {
          const bytes = await _invoke('read_asset_binary', { path: `${NINJA_DIR}/${cfg.file}` });
          const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
          const url = URL.createObjectURL(blob);
          imgCache[cfg.file] = await _loadImage(url);
          URL.revokeObjectURL(url);
        }
        const img = imgCache[cfg.file];

        // 支持多格物件：gridW×gridH 个16px瓦片合并为一个大sprite
        const gw = cfg.gridW || 1;
        const gh = cfg.gridH || 1;
        const srcW = SRC_TILE * gw;
        const srcH = SRC_TILE * gh;
        const dstW = TILE_SIZE * gw;
        const dstH = TILE_SIZE * gh;

        const canvas = document.createElement('canvas');
        canvas.width = dstW; canvas.height = dstH;
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(img, cfg.tx * SRC_TILE, cfg.ty * SRC_TILE, srcW, srcH, 0, 0, dstW, dstH);

        const category = cfg.tags.includes('terrain') ? 'terrain'
          : cfg.tags.includes('nature') ? 'nature'
          : cfg.tags.includes('building') ? 'building' : 'misc';

        manifest[cfg.id] = {
          id: cfg.id, source: 'ninja_adventure', sourcePos: [cfg.tx, cfg.ty],
          size: [dstW, dstH], gridSize: [gw, gh],
          category, name: cfg.name,
          description: `Ninja Adventure ${cfg.file}`, tags: cfg.tags,
          walkable: cfg.walkable,
        };
        thumbnails[cfg.id] = canvas;
        loaded++;
      } catch (e) {
        console.warn(`[AssetLib] Ninja tile load failed: ${cfg.id}`, e);
      }
    }

    _rebuildCategoryIndex();
    return loaded;
  }

  /**
   * 从磁盘加载已保存的素材（manifest + PNG恢复为Canvas）
   */
  async function loadSavedAssets() {
    if (!_fs || !_invoke) return 0;
    try {
      // 读取 manifest
      const bytes = await _fs.readFile(`${ASSETS_DIR}/manifest.json`, { baseDir: 11 });
      const text = new TextDecoder().decode(new Uint8Array(bytes));
      const saved = JSON.parse(text);

      let loaded = 0;
      for (const [id, meta] of Object.entries(saved)) {
        try {
          // 加载 PNG
          const pngBytes = await _fs.readFile(`${ASSETS_DIR}/${id}.png`, { baseDir: 11 });
          const blob = new Blob([new Uint8Array(pngBytes)], { type: 'image/png' });
          const url = URL.createObjectURL(blob);
          const img = await new Promise((res, rej) => {
            const i = new Image();
            i.onload = () => res(i);
            i.onerror = () => rej(new Error('load failed'));
            i.src = url;
          });
          URL.revokeObjectURL(url);

          // 创建 Canvas
          const canvas = document.createElement('canvas');
          canvas.width = img.width;
          canvas.height = img.height;
          const ctx = canvas.getContext('2d');
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(img, 0, 0);

          // 入库（不再写磁盘）
          manifest[id] = meta;
          thumbnails[id] = canvas;
          loaded++;
        } catch (_) {
          // 单个文件加载失败，跳过
        }
      }

      _rebuildCategoryIndex();
      return loaded;
    } catch (_) {
      // manifest 不存在，正常情况（首次使用）
      return 0;
    }
  }

  // ═══════════════════════════════════════════════════════
  // Public API
  // ═══════════════════════════════════════════════════════

  return {
    init,
    loadDefaultTileset,
    loadTinySwordsPack,
    loadNinjaAdventurePack,
    loadSavedAssets,
    saveManifest,
    sliceSpritesheet,
    addPropAsset,
    deleteAsset,
    getManifest,
    getAsset,
    getThumbnail,
    getByCategory,
    getCategories,
    search,
    getAllTileAssets,
    getAutoTileSet,
    _setThumbnail,
    exportManifest,
    importManifest,
    get size() { return Object.keys(manifest).length; },
  };

  /**
   * 获取指定地形前缀的 auto-tile 集合（按角色分组）
   * @param {string} prefix - 如 'ts_grass', 'ts_sand', 'ts_stone', 'ts_dark', 'ts_water_edge'
   * @returns {object} { surface_c: 'ts_grass_r1c1', surface_tl: 'ts_grass_r0c0', cliff_c: '...', ... }
   */
  function getAutoTileSet(prefix) {
    const result = {};
    for (const [id, meta] of Object.entries(manifest)) {
      if (!id.startsWith(prefix + '_r') || !meta.autotileRole) continue;
      const role = meta.autotileRole;
      // 如果已有同角色瓦片，保留第一个（优先低col号的）
      if (!result[role]) {
        result[role] = id;
      }
    }
    return result;
  }
}
