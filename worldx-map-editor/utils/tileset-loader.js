/**
 * TilesetLoader — 瓦片地面生成
 *
 * 两套瓦片来源（优先级顺序）：
 *   1. AI 主题瓦片（generateThemeTileset 生成，持久化存 assets/tilesets/{themeKey}.png）
 *   2. 本地 TX Tileset Grass.png（fallback，立即可用）
 *
 * 素材：TX Tileset Grass.png（256×256，32×32格子，8列×8行）
 *   - 右半（col 4-7）row 0-3：纯草地变体，颜色均匀，适合随机平铺
 *   - 左半（col 0-3）：草地+石板过渡瓦片
 *
 * AI 瓦片格式（256×256，32×32格子）：
 *   - Row 0-3（col 0-7）：地面变体（32个），用于 groundCanvas
 *   - Row 4-5（col 0-7）：路面变体（16个），用于 pathCanvas
 */

const PLUGIN_DIR = 'plugins/worldx-map-editor';
const TILE_SIZE = 32;

// TX Tileset Grass.png 中纯草地变体的格子坐标（col, row）
const GRASS_TILE_COORDS = [
  { col: 4, row: 0 }, { col: 5, row: 0 }, { col: 6, row: 0 }, { col: 7, row: 0 },
  { col: 4, row: 1 }, { col: 5, row: 1 }, { col: 6, row: 1 }, { col: 7, row: 1 },
  { col: 4, row: 2 }, { col: 5, row: 2 }, { col: 6, row: 2 }, { col: 7, row: 2 },
  { col: 4, row: 3 }, { col: 5, row: 3 }, { col: 6, row: 3 }, { col: 7, row: 3 },
];
const WEIGHT_BY_ROW = { 0: 4, 1: 4, 2: 3, 3: 3 };

// 本地草地变体（fallback）
let _grassVariants = null;
let _weightTable = null;

// AI 瓦片状态
let _aiTileState = null;      // { variants, weightTable, pathTiles }
let _aiLoadedThemeKey = null;

// 本地石板路变体（fallback）
let _stoneTiles = null;

// TX Tileset Grass.png 左下区域的石板路瓦片坐标
const STONE_TILE_COORDS = [
  { col: 0, row: 4 }, { col: 1, row: 4 }, { col: 2, row: 4 },
  { col: 0, row: 5 }, { col: 1, row: 5 }, { col: 2, row: 5 },
  { col: 0, row: 6 }, { col: 1, row: 6 }, { col: 2, row: 6 },
];

// ══════════════════════════════════════════════════════════════
// 主题 key
// ══════════════════════════════════════════════════════════════

export function themeKey(desc) {
  if (!desc) return 'default';
  return desc.trim().toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '_')
    .slice(0, 20)
    .replace(/^_+|_+$/g, '') || 'default';
}

// AI 瓦片缓存存到可写目录（characters/_game-assets/_tilesets/）
const AI_TILESET_DIR = 'characters/_game-assets/_tilesets';

function _aiTilesetPath(desc) {
  return `${AI_TILESET_DIR}/${themeKey(desc)}.png`;
}

// ══════════════════════════════════════════════════════════════
// AI 瓦片：切割 / 加载 / 保存
// ══════════════════════════════════════════════════════════════

function _sliceAITileset(srcCanvas) {
  const variants = [], weightTable = [], pathTiles = [], sidewalkTiles = [];
  const groundWeights = [4, 4, 3, 3];
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 8; col++) {
      variants.push(_cutTile(srcCanvas, col, row));
      const w = groundWeights[row];
      for (let i = 0; i < w; i++) weightTable.push(variants.length - 1);
    }
  }
  for (let row = 4; row < 6; row++) {
    for (let col = 0; col < 8; col++) {
      pathTiles.push(_cutTile(srcCanvas, col, row));
    }
  }
  for (let row = 6; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      sidewalkTiles.push(_cutTile(srcCanvas, col, row));
    }
  }
  return { variants, weightTable, pathTiles, sidewalkTiles };
}

export async function tryLoadAITileset(desc) {
  const key = themeKey(desc);
  if (_aiLoadedThemeKey === key && _aiTileState) return true;
  const invoke = window.__TAURI__?.core?.invoke?.bind(window.__TAURI__.core);
  if (!invoke) return false;
  try {
    const bytes = await invoke('read_asset_binary', { path: _aiTilesetPath(desc) });
    const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
    const url = URL.createObjectURL(blob);
    const img = await _loadImage(url);
    URL.revokeObjectURL(url);
    const src = document.createElement('canvas');
    src.width = img.naturalWidth || img.width;
    src.height = img.naturalHeight || img.height;
    src.getContext('2d').drawImage(img, 0, 0);
    _aiTileState = _sliceAITileset(src);
    _aiLoadedThemeKey = key;
    console.log(`[TilesetLoader] ✅ AI 瓦片缓存命中: ${_aiTilesetPath(desc)}`);
    return true;
  } catch {
    return false;
  }
}

export async function saveAndLoadAITileset(desc, dataUrl) {
  const invoke = window.__TAURI__?.core?.invoke?.bind(window.__TAURI__.core);
  const fs = window.__TAURI__?.fs;
  if (!invoke || !fs) return false;
  try {
    const b64 = dataUrl.replace(/^data:image\/\w+;base64,/, '');
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    // 确保目录存在（可写目录）
    await fs.mkdir(AI_TILESET_DIR, { baseDir: 11, recursive: true });
    await fs.writeFile(_aiTilesetPath(desc), bytes, { baseDir: 11 });
    console.log(`[TilesetLoader] 💾 AI 瓦片已保存: ${_aiTilesetPath(desc)}`);
  } catch (e) {
    console.warn('[TilesetLoader] 保存 AI 瓦片失败:', e);
    return false;
  }
  return await tryLoadAITileset(desc);
}

export function clearAITileset() {
  _aiTileState = null;
  _aiLoadedThemeKey = null;
}

/**
 * 从分类瓦片（每类4张Canvas）加载到 _aiTileState
 * 替代整图 tileset 方案——直接用单独生成的瓦片
 */
export function loadCategoryTiles(categoryTiles) {
  const { ground = [], decor = [], path = [], sidewalk = [] } = categoryTiles;
  if (ground.length === 0) return false;

  // 构建 variants: ground(0-3) + ground重复(4-7) + decor(8-11) + decor重复(12-15) → 共 16 张 ground variants 兼容
  // 实际上直接按类型存储，让 generateGroundFromTilemap 直接使用
  const variants = [...ground, ...ground, ...ground, ...ground, ...decor, ...decor, ...decor, ...decor];
  const weightTable = [];
  // Row 0-1 (ground): 权重 4 each → 索引 0-15
  for (let i = 0; i < 16; i++) { for (let w = 0; w < 4; w++) weightTable.push(i); }
  // Row 2-3 (decor): 权重 3 each → 索引 16-31
  for (let i = 16; i < 32; i++) { for (let w = 0; w < 3; w++) weightTable.push(i); }

  const pathTiles = [...path, ...path, ...path, ...path]; // 4→16 通过重复
  const sidewalkTiles = [...sidewalk, ...sidewalk, ...sidewalk, ...sidewalk];

  _aiTileState = { variants, weightTable, pathTiles, sidewalkTiles };
  _aiLoadedThemeKey = '_category_tiles_';
  console.log(`[TilesetLoader] ✅ 分类瓦片已加载: ground=${ground.length}, decor=${decor.length}, path=${path.length}, sidewalk=${sidewalk.length}`);
  return true;
}

export function hasAITileset() { return !!_aiTileState; }

// ══════════════════════════════════════════════════════════════
// 本地 fallback：加载草地变体
// ══════════════════════════════════════════════════════════════

export async function loadGrassVariants() {
  if (_grassVariants) return _grassVariants;
  const invoke = window.__TAURI__?.core?.invoke?.bind(window.__TAURI__.core);
  if (!invoke) throw new Error('Tauri not available');
  const bytes = await invoke('read_asset_binary', { path: `${PLUGIN_DIR}/assets/tilesets/TX Tileset Grass.png` });
  const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
  const url = URL.createObjectURL(blob);
  const img = await _loadImage(url);
  URL.revokeObjectURL(url);
  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = img.naturalWidth || img.width;
  srcCanvas.height = img.naturalHeight || img.height;
  srcCanvas.getContext('2d').drawImage(img, 0, 0);
  console.log(`[TilesetLoader] TX Tileset Grass.png: ${srcCanvas.width}×${srcCanvas.height}`);
  const variants = [], weightTable = [];
  for (const { col, row } of GRASS_TILE_COORDS) {
    variants.push(_cutTile(srcCanvas, col, row));
    const w = WEIGHT_BY_ROW[row] ?? 1;
    for (let i = 0; i < w; i++) weightTable.push(variants.length - 1);
  }
  console.log(`[TilesetLoader] 切割出 ${variants.length} 种草地变体`);
  _grassVariants = variants;
  _weightTable = weightTable;
  return _grassVariants;
}

/**
 * 读取 TX Tileset Grass.png 的 base64（供 AI 接口用作参考图）
 */
export async function getGrassRefBase64() {
  const invoke = window.__TAURI__?.core?.invoke?.bind(window.__TAURI__.core);
  if (!invoke) return null;
  try {
    const bytes = await invoke('read_asset_binary', { path: `${PLUGIN_DIR}/assets/tilesets/TX Tileset Grass.png` });
    const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
    return await new Promise(res => {
      const fr = new FileReader();
      fr.onload = () => res(fr.result.replace(/^data:image\/\w+;base64,/, ''));
      fr.readAsDataURL(blob);
    });
  } catch { return null; }
}

// ══════════════════════════════════════════════════════════════
// 地面生成（AI 优先，本地 fallback）
// ══════════════════════════════════════════════════════════════

export async function generateGroundCanvas(width, height, worldX, worldY, seed = 42) {
  if (_aiTileState) {
    return _generateGroundFromTiles(_aiTileState.variants, _aiTileState.weightTable, width, height, worldX, worldY, seed);
  }
  const variants = await loadGrassVariants();
  if (!_weightTable) throw new Error('权重表未初始化');
  return _generateGroundFromTiles(variants, _weightTable, width, height, worldX, worldY, seed);
}

function _generateGroundFromTiles(variants, weightTable, width, height, worldX, worldY, seed) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;

  // ── 填充背景色（消除瓦片透明边缘导致的黑边）──
  const bgColor = _sampleTileColor(variants);
  if (bgColor) {
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, width, height);
  }

  const startGridX = Math.floor(worldX / TILE_SIZE);
  const startGridY = Math.floor(worldY / TILE_SIZE);
  const colsNeeded = Math.ceil(width  / TILE_SIZE) + 1;
  const rowsNeeded = Math.ceil(height / TILE_SIZE) + 1;
  for (let gy = 0; gy < rowsNeeded; gy++) {
    for (let gx = 0; gx < colsNeeded; gx++) {
      const worldGX = startGridX + gx;
      const worldGY = startGridY + gy;
      const h = _hash(worldGX, worldGY, seed);
      const tile = variants[weightTable[h % weightTable.length]];
      const drawX = worldGX * TILE_SIZE - worldX;
      const drawY = worldGY * TILE_SIZE - worldY;
      // 用 hash 高位决定翻转变换（0=原样, 1=水平翻转, 2=垂直翻转, 3=180°旋转）
      const transform = (h >>> 16) % 4;
      _drawTileTransformed(ctx, tile, drawX, drawY, transform);
    }
  }
  return canvas;
}

export function getDetectedTileSize() { return TILE_SIZE; }
export function clearCache() { _grassVariants = null; _weightTable = null; }

// ══════════════════════════════════════════════════════════════
// AI Tilemap 模式：根据字符矩阵渲染地面（含路面一体化）
// ══════════════════════════════════════════════════════════════

/**
 * 根据 AI 生成的 tilemap 字符矩阵渲染地面
 * 字符映射：G=地面Row0-1, D=装饰Row2-3, P=路面Row4-5, E=路面边缘(半透明)
 *
 * @param {string[]} tilemapGrid - 全局字符矩阵（rows行×cols列）
 * @param {number} width - 输出画布宽（CHUNK_W=960）
 * @param {number} height - 输出画布高（CHUNK_H=640）
 * @param {number} worldX - 世界坐标偏移X（col*CHUNK_W）
 * @param {number} worldY - 世界坐标偏移Y（row*CHUNK_H）
 * @param {number} seed - 种子（同一位置选哪个具体瓦片）
 */
export async function generateGroundFromTilemap(tilemapGrid, width, height, worldX, worldY, seed) {
  // 确定瓦片来源
  const variants = _aiTileState ? _aiTileState.variants : _grassVariants;
  // 确保石板路瓦片已加载（本地 fallback 需要手动加载）
  if (!_aiTileState && !_stoneTiles) {
    try { await _loadStoneTiles(); } catch (_) {}
  }
  const pathTiles = _aiTileState ? _aiTileState.pathTiles : _stoneTiles;
  const sidewalkTiles = _aiTileState ? _aiTileState.sidewalkTiles : null;
  if (!variants || variants.length === 0) return null;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;

  // 填充背景色
  const bgColor = _sampleTileColor(variants);
  if (bgColor) { ctx.fillStyle = bgColor; ctx.fillRect(0, 0, width, height); }

  // 瓦片池分类（AI tileset: 8col×8row = 64 tiles）
  // variants[0..7]=Row0, [8..15]=Row1, [16..23]=Row2, [24..31]=Row3
  // pathTiles[0..7]=Row4, [8..15]=Row5
  // sidewalkTiles: Row6-7（需要额外切割或复用 variants 尾部）
  const poolG = variants.slice(0, Math.min(16, variants.length));    // Row 0-1: 纯地面
  const poolD = variants.length > 16 ? variants.slice(16, 32) : poolG; // Row 2-3: 装饰，不足则用 G
  const poolP = (pathTiles && pathTiles.length > 0) ? pathTiles : poolG; // Row 4-5: 路面

  // Row 6-7 人行道
  const poolS = (sidewalkTiles && sidewalkTiles.length > 0) ? sidewalkTiles
    : (pathTiles && pathTiles.length > 0) ? pathTiles : poolG;

  const startGridX = Math.floor(worldX / TILE_SIZE);
  const startGridY = Math.floor(worldY / TILE_SIZE);
  const colsNeeded = Math.ceil(width / TILE_SIZE) + 1;
  const rowsNeeded = Math.ceil(height / TILE_SIZE) + 1;
  const mapRows = tilemapGrid.length;
  const mapCols = tilemapGrid[0]?.length || 90;

  for (let gy = 0; gy < rowsNeeded; gy++) {
    for (let gx = 0; gx < colsNeeded; gx++) {
      const worldGX = startGridX + gx;
      const worldGY = startGridY + gy;

      // 从 tilemap 字符矩阵中读取字符
      const char = (worldGY >= 0 && worldGY < mapRows && worldGX >= 0 && worldGX < mapCols)
        ? tilemapGrid[worldGY][worldGX]
        : 'G';

      // 选择瓦片池
      let pool;
      let isEdge = false;
      switch (char) {
        case 'P': pool = poolP; break;
        case 'E': pool = poolP; isEdge = true; break;
        case 'S': pool = poolS; break;
        case 'D': pool = poolD.length > 0 ? poolD : poolG; break;
        default:  pool = poolG; break;
      }

      // 用 hash 决定具体选哪个瓦片 + 变换
      const h = _hash(worldGX, worldGY, seed);
      const tile = pool[h % pool.length];
      const transform = (h >>> 16) % 4;
      const drawX = worldGX * TILE_SIZE - worldX;
      const drawY = worldGY * TILE_SIZE - worldY;

      // 路面边缘用半透明绘制，实现过渡效果
      if (isEdge) {
        ctx.globalAlpha = 0.55;
        _drawTileTransformed(ctx, tile, drawX, drawY, transform);
        ctx.globalAlpha = 1.0;
      } else {
        _drawTileTransformed(ctx, tile, drawX, drawY, transform);
      }
    }
  }
  return canvas;
}

// ══════════════════════════════════════════════════════════════
// 石板路生成（AI Row4-5 优先，本地 fallback）— 旧模式兼容
// ══════════════════════════════════════════════════════════════

async function _loadStoneTiles() {
  if (_stoneTiles) return _stoneTiles;
  const invoke = window.__TAURI__?.core?.invoke?.bind(window.__TAURI__.core);
  if (!invoke) throw new Error('Tauri not available');
  const bytes = await invoke('read_asset_binary', { path: `${PLUGIN_DIR}/assets/tilesets/TX Tileset Grass.png` });
  const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
  const url = URL.createObjectURL(blob);
  const img = await _loadImage(url);
  URL.revokeObjectURL(url);
  const src = document.createElement('canvas');
  src.width = img.naturalWidth || img.width;
  src.height = img.naturalHeight || img.height;
  src.getContext('2d').drawImage(img, 0, 0);
  _stoneTiles = STONE_TILE_COORDS.map(({ col, row }) => _cutTile(src, col, row));
  console.log(`[TilesetLoader] 切出 ${_stoneTiles.length} 种石板路变体`);
  return _stoneTiles;
}

export async function generatePathCanvas(chunkW, chunkH, chunkOriginX, chunkOriginY, segments) {
  // AI 路面优先（Row 4-5），否则本地石板
  const tiles = (_aiTileState?.pathTiles?.length)
    ? _aiTileState.pathTiles
    : await _loadStoneTiles();

  const canvas = document.createElement('canvas');
  canvas.width = chunkW;
  canvas.height = chunkH;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;

  for (const seg of segments) {
    const { x1, y1, x2, y2, width = 48 } = seg;
    const halfW = Math.ceil(width / 2);

    if (Math.abs(y2 - y1) <= TILE_SIZE) {
      const minX = Math.min(x1, x2) - halfW;
      const maxX = Math.max(x1, x2) + halfW;
      const minY = Math.round((y1 + y2) / 2) - halfW;
      const maxY = minY + width;
      _drawRectPath(ctx, tiles, chunkOriginX, chunkOriginY, chunkW, chunkH, minX, minY, maxX - minX, maxY - minY);
    } else if (Math.abs(x2 - x1) <= TILE_SIZE) {
      const minX = Math.round((x1 + x2) / 2) - halfW;
      const maxX = minX + width;
      const minY = Math.min(y1, y2) - halfW;
      const maxY = Math.max(y1, y2) + halfW;
      _drawRectPath(ctx, tiles, chunkOriginX, chunkOriginY, chunkW, chunkH, minX, minY, maxX - minX, maxY - minY);
    } else {
      const midX = x2, midY = y1;
      const hMinX = Math.min(x1, midX) - halfW;
      const hMaxX = Math.max(x1, midX) + halfW;
      _drawRectPath(ctx, tiles, chunkOriginX, chunkOriginY, chunkW, chunkH, hMinX, y1 - halfW, hMaxX - hMinX, width);
      const vMinX = midX - halfW;
      const vMinY = Math.min(midY, y2) - halfW;
      const vMaxY = Math.max(midY, y2) + halfW;
      _drawRectPath(ctx, tiles, chunkOriginX, chunkOriginY, chunkW, chunkH, vMinX, vMinY, width, vMaxY - vMinY);
    }
  }

  // ── 边缘羽化：让路面边缘逐渐淡入地面 ──
  _featherPathEdges(ctx, chunkW, chunkH);

  return canvas;
}

/**
 * 路面边缘羽化：找到路面不透明区域的边缘像素，逐步降低 alpha 实现淡入效果
 * 原理：计算每个不透明像素到最近透明像素的距离，距离越近 alpha 越低
 */
function _featherPathEdges(ctx, w, h) {
  const FEATHER_PX = 6; // 羽化宽度（像素）

  const imageData = ctx.getImageData(0, 0, w, h);
  const d = imageData.data;

  // 1) 构建不透明掩码
  const opaque = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    opaque[i] = d[i * 4 + 3] > 30 ? 1 : 0;
  }

  // 2) 计算每个不透明像素到边缘的距离（简化版距离变换）
  // 使用多次腐蚀层来近似距离
  const dist = new Uint8Array(w * h);
  // 初始化：不透明像素起始距离为 FEATHER_PX，边缘处为 0
  for (let i = 0; i < w * h; i++) {
    if (!opaque[i]) { dist[i] = 0; continue; }
    const x = i % w, y = (i / w) | 0;
    // 检查 4 邻域是否有透明像素
    let atEdge = false;
    if (x > 0     && !opaque[i - 1])  atEdge = true;
    if (x < w - 1 && !opaque[i + 1])  atEdge = true;
    if (y > 0     && !opaque[i - w])   atEdge = true;
    if (y < h - 1 && !opaque[i + w])   atEdge = true;
    dist[i] = atEdge ? 0 : FEATHER_PX;
  }

  // 向内传播距离（两遍扫描：左上→右下，右下→左上）
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!opaque[i]) continue;
      if (x > 0) dist[i] = Math.min(dist[i], dist[i - 1] + 1);
      if (y > 0) dist[i] = Math.min(dist[i], dist[i - w] + 1);
    }
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (!opaque[i]) continue;
      if (x < w - 1) dist[i] = Math.min(dist[i], dist[i + 1] + 1);
      if (y < h - 1) dist[i] = Math.min(dist[i], dist[i + w] + 1);
    }
  }

  // 3) 根据距离应用 alpha 衰减
  for (let i = 0; i < w * h; i++) {
    if (!opaque[i]) continue;
    if (dist[i] >= FEATHER_PX) continue; // 内部像素保持不变
    // 边缘像素：距离 0 → alpha ≈ 30%，距离 FEATHER_PX → alpha 100%
    const t = dist[i] / FEATHER_PX;
    const alpha = Math.round((0.3 + 0.7 * t * t) * d[i * 4 + 3]);
    d[i * 4 + 3] = alpha;
  }

  ctx.putImageData(imageData, 0, 0);
}

function _drawRectPath(ctx, tiles, originX, originY, chunkW, chunkH, wx, wy, rw, rh) {
  const startGX = Math.floor(wx / TILE_SIZE), startGY = Math.floor(wy / TILE_SIZE);
  const endGX = Math.ceil((wx + rw) / TILE_SIZE), endGY = Math.ceil((wy + rh) / TILE_SIZE);
  for (let gy = startGY; gy < endGY; gy++) {
    for (let gx = startGX; gx < endGX; gx++) {
      const drawX = gx * TILE_SIZE - originX;
      const drawY = gy * TILE_SIZE - originY;
      if (drawX + TILE_SIZE < 0 || drawX > chunkW || drawY + TILE_SIZE < 0 || drawY > chunkH) continue;
      const h = Math.abs((gx * 1619 + gy * 31337) | 0);
      const tile = tiles[h % tiles.length];
      const transform = (h >>> 12) % 4;
      _drawTileTransformed(ctx, tile, drawX, drawY, transform);
    }
  }
}

// ── 内部工具 ──

/**
 * 采样瓦片集的主色调（用于填充 canvas 背景避免黑边）
 */
function _sampleTileColor(variants) {
  if (!variants || variants.length === 0) return null;
  const tile = variants[0];
  const ctx = tile.getContext('2d');
  const data = ctx.getImageData(0, 0, tile.width, tile.height).data;
  let totalR = 0, totalG = 0, totalB = 0, count = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 30) continue; // 跳过透明像素
    totalR += data[i];
    totalG += data[i + 1];
    totalB += data[i + 2];
    count++;
  }
  if (count === 0) return '#000000';
  const r = Math.round(totalR / count);
  const g = Math.round(totalG / count);
  const b = Math.round(totalB / count);
  return `rgb(${r},${g},${b})`;
}

/**
 * 绘制瓦片并应用翻转变换（增加视觉多样性）
 * transform: 0=原样, 1=水平翻转, 2=垂直翻转, 3=180°旋转
 */
function _drawTileTransformed(ctx, tile, x, y, transform) {
  if (transform === 0) {
    ctx.drawImage(tile, x, y, TILE_SIZE, TILE_SIZE);
    return;
  }
  ctx.save();
  const cx = x + TILE_SIZE / 2;
  const cy = y + TILE_SIZE / 2;
  ctx.translate(cx, cy);
  switch (transform) {
    case 1: ctx.scale(-1, 1); break;   // 水平翻转
    case 2: ctx.scale(1, -1); break;   // 垂直翻转
    case 3: ctx.scale(-1, -1); break;  // 180°旋转
  }
  ctx.drawImage(tile, -TILE_SIZE / 2, -TILE_SIZE / 2, TILE_SIZE, TILE_SIZE);
  ctx.restore();
}

function _cutTile(srcCanvas, col, row) {
  const tile = document.createElement('canvas');
  tile.width = TILE_SIZE;
  tile.height = TILE_SIZE;
  const ctx = tile.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(srcCanvas, col * TILE_SIZE, row * TILE_SIZE, TILE_SIZE, TILE_SIZE, 0, 0, TILE_SIZE, TILE_SIZE);
  // ── 边缘处理：淡化边缘 + 消除透明 + 减弱过重黑线 ──
  _processEdges(ctx, TILE_SIZE, TILE_SIZE);
  return tile;
}

/**
 * 瓦片边缘处理三合一：
 * 1. 将边缘 FADE_PX 像素渐变融入平均色（消除拼接缝隙）
 * 2. 填充所有透明像素为平均色
 * 3. 将过暗像素提亮到 minBrightness（减弱黑色砖缝线的突兀感）
 */
function _processEdges(ctx, w, h) {
  const FADE_PX = 3;           // 边缘淡化宽度
  const MIN_BRIGHTNESS = 45;   // 最暗像素的亮度下限（0-255）

  const imageData = ctx.getImageData(0, 0, w, h);
  const d = imageData.data;

  // 1) 计算平均色（仅采样中心区域，避免边缘黑线影响采样）
  let totalR = 0, totalG = 0, totalB = 0, count = 0;
  const margin = FADE_PX + 2;
  for (let y = margin; y < h - margin; y++) {
    for (let x = margin; x < w - margin; x++) {
      const i = (y * w + x) * 4;
      if (d[i + 3] < 50) continue;
      totalR += d[i]; totalG += d[i + 1]; totalB += d[i + 2]; count++;
    }
  }
  if (count === 0) {
    // 中心区域全透明，采样全部
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 50) continue;
      totalR += d[i]; totalG += d[i + 1]; totalB += d[i + 2]; count++;
    }
  }
  if (count === 0) return;
  const avgR = totalR / count;
  const avgG = totalG / count;
  const avgB = totalB / count;

  // 2) 逐像素处理
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;

      // 计算到边缘的最小距离（0 = 最边缘）
      const distToEdge = Math.min(x, y, w - 1 - x, h - 1 - y);

      let r = d[i], g = d[i + 1], b = d[i + 2], a = d[i + 3];

      // 2a) 填充透明像素
      if (a < 255) {
        const alpha = a / 255;
        r = Math.round(r * alpha + avgR * (1 - alpha));
        g = Math.round(g * alpha + avgG * (1 - alpha));
        b = Math.round(b * alpha + avgB * (1 - alpha));
        a = 255;
      }

      // 2b) 边缘像素渐变融入平均色（距离越近边缘混合越多）
      if (distToEdge < FADE_PX) {
        const t = distToEdge / FADE_PX;  // 0=最边缘, 1=淡化区末端
        // 二次曲线让过渡更自然（边缘处 blend 强度最大）
        const blend = t * t;
        r = Math.round(r * blend + avgR * (1 - blend));
        g = Math.round(g * blend + avgG * (1 - blend));
        b = Math.round(b * blend + avgB * (1 - blend));
      }

      // 2c) 提亮过暗像素（减弱黑色砖缝线的突兀感）
      const brightness = (r + g + b) / 3;
      if (brightness < MIN_BRIGHTNESS) {
        const lift = (MIN_BRIGHTNESS - brightness) / MIN_BRIGHTNESS;
        r = Math.round(r + (avgR - r) * lift * 0.7);
        g = Math.round(g + (avgG - g) * lift * 0.7);
        b = Math.round(b + (avgB - b) * lift * 0.7);
      }

      d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = a;
    }
  }
  ctx.putImageData(imageData, 0, 0);
}

function _hash(x, y, seed) {
  let h = (x * 1619 + y * 31337 + seed * 1000003) | 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x45d9f3b);
  h ^= h >>> 16;
  h = Math.imul(h, 0x45d9f3b);
  h ^= h >>> 16;
  return h >>> 0;
}

function _loadImage(src) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('图片加载失败: ' + src));
    img.src = src;
  });
}
