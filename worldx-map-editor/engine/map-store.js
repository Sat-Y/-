/**
 * engine/map-store.js — 地图数据层
 *
 * 管理 4 层瓦片地图数据 + RLE 序列化 + 碰撞计算
 *
 * 层级:
 *   Layer 0: ground      — 90×60 二维数组，每格一个 assetId
 *   Layer 1: decorations — 稀疏对象数组（花、落叶等）
 *   Layer 2: objects     — 物件（树、石头、路牌等，带元数据）
 *   Layer 3: structures  — 建筑（分body/roof层，关联室内）
 */

// 常量（与 editor-core.js 保持同步）
const TILE_SIZE = 32;
const GRID_W = 480;
const GRID_H = 270;

// ═══════════════════════════════════════════════════════
// 创建空地图
// ═══════════════════════════════════════════════════════

export function createMapStore() {
  let state = _createEmptyState();
  let _nextId = 1;

  function _createEmptyState() {
    // Ground: 480×270, 默认 null（空）
    const ground = [];
    const groundBase = []; // 纯色底层（每格存 hex color string）
    for (let y = 0; y < GRID_H; y++) {
      ground.push(new Array(GRID_W).fill(null));
      groundBase.push(new Array(GRID_W).fill(null));
    }
    return {
      meta: {
        id: 'world_' + Date.now().toString(36),
        name: '未命名地图',
        gridW: GRID_W,
        gridH: GRID_H,
        tileSize: TILE_SIZE,
        created: new Date().toISOString(),
        styleAnchor: 'stardew_valley',
      },
      ground,
      groundBase,
      decorations: [],
      objects: [],
      structures: [],
      collision: { auto: true, overrides: [] },
      zones: [],
      interiors: {},
    };
  }

  // ── Ground 层操作 ──

  function getGroundTile(x, y) {
    if (x < 0 || x >= GRID_W || y < 0 || y >= GRID_H) return null;
    return state.ground[y][x];
  }

  function setGroundTile(x, y, assetId) {
    if (x < 0 || x >= GRID_W || y < 0 || y >= GRID_H) return;
    state.ground[y][x] = assetId;
  }

  function getGroundBase(x, y) {
    if (x < 0 || x >= GRID_W || y < 0 || y >= GRID_H) return null;
    return state.groundBase[y][x];
  }

  function setGroundBase(x, y, color) {
    if (x < 0 || x >= GRID_W || y < 0 || y >= GRID_H) return;
    state.groundBase[y][x] = color;
  }

  /** Flood fill — 从 (startX, startY) 填充相同瓦片区域 */
  function floodFill(startX, startY, newAssetId) {
    if (startX < 0 || startX >= GRID_W || startY < 0 || startY >= GRID_H) return [];
    const target = state.ground[startY][startX];
    if (target === newAssetId) return [];

    const filled = [];
    const visited = new Set();
    const queue = [[startX, startY]];

    while (queue.length > 0) {
      const [x, y] = queue.shift();
      const key = `${x},${y}`;
      if (visited.has(key)) continue;
      if (x < 0 || x >= GRID_W || y < 0 || y >= GRID_H) continue;
      if (state.ground[y][x] !== target) continue;

      visited.add(key);
      filled.push({ x, y, prev: state.ground[y][x] });
      state.ground[y][x] = newAssetId;

      queue.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
    }
    return filled;
  }

  /** 矩形区域填充 */
  function fillRegion(x1, y1, x2, y2, assetId) {
    const minX = Math.max(0, Math.min(x1, x2));
    const maxX = Math.min(GRID_W - 1, Math.max(x1, x2));
    const minY = Math.max(0, Math.min(y1, y2));
    const maxY = Math.min(GRID_H - 1, Math.max(y1, y2));
    const changed = [];
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        if (state.ground[y][x] !== assetId) {
          changed.push({ x, y, prev: state.ground[y][x] });
          state.ground[y][x] = assetId;
        }
      }
    }
    return changed;
  }

  // ── 上层对象操作 ──

  function _genId(prefix) {
    return `${prefix}_${String(_nextId++).padStart(4, '0')}`;
  }

  function addDecoration(data) {
    const obj = { id: _genId('deco'), ...data };
    state.decorations.push(obj);
    return obj;
  }

  function removeDecoration(id) {
    const idx = state.decorations.findIndex(o => o.id === id);
    if (idx < 0) return null;
    return state.decorations.splice(idx, 1)[0];
  }

  function addObject(data) {
    const obj = { id: _genId('obj'), ...data };
    state.objects.push(obj);
    return obj;
  }

  function removeObject(id) {
    const idx = state.objects.findIndex(o => o.id === id);
    if (idx < 0) return null;
    return state.objects.splice(idx, 1)[0];
  }

  function updateObject(id, patch) {
    const obj = state.objects.find(o => o.id === id) ||
                state.decorations.find(o => o.id === id) ||
                state.structures.find(o => o.id === id);
    if (!obj) return null;
    Object.assign(obj, patch);
    return obj;
  }

  function addStructure(data) {
    const obj = { id: _genId('bld'), ...data };
    state.structures.push(obj);
    return obj;
  }

  function removeStructure(id) {
    const idx = state.structures.findIndex(o => o.id === id);
    if (idx < 0) return null;
    return state.structures.splice(idx, 1)[0];
  }

  // ── 物件查询 ──

  function getObjectAt(gridX, gridY, layer) {
    // 检查哪个物件覆盖了该格子
    const lists = layer === 'decoration' ? [state.decorations]
      : layer === 'object' ? [state.objects]
      : layer === 'structure' ? [state.structures]
      : [state.structures, state.objects, state.decorations];

    for (const list of lists) {
      for (let i = list.length - 1; i >= 0; i--) {
        const obj = list[i];
        const scale = (obj.scale || 100) / 100;
        const gw = Math.max(1, Math.floor((obj.gridW || 1) * scale));
        const gh = Math.max(1, Math.floor((obj.gridH || 1) * scale));
        if (gridX >= obj.x && gridX < obj.x + gw &&
            gridY >= obj.y && gridY < obj.y + gh) {
          return obj;
        }
      }
    }
    return null;
  }

  // ── 碰撞网格计算 ──

  function computeCollisionGrid() {
    const grid = new Uint8Array(GRID_W * GRID_H);

    // 从物件/建筑/装饰的 walkable 属性计算
    const allObjects = [...state.objects, ...state.structures, ...state.decorations];
    for (const obj of allObjects) {
      const tags = obj.tags || [];
      let walkable = obj.properties?.walkable ?? obj.walkable;
      if (walkable === undefined || walkable === null) walkable = true; // 默认可通行
      // 强制可通行：草/花/树桩 等地面小装饰永不阻挡（修复历史误标 + 兜底）
      if (tags.includes('grass') || tags.includes('flower') || tags.includes('stump')) {
        walkable = true;
      }
      if (walkable) continue;

      const scale = (obj.scale || 100) / 100;
      // 碰撞宽高用 floor（宁可小一点也不要超出渲染区域）
      const gw = Math.max(1, Math.floor((obj.gridW || 1) * scale));
      const gh = Math.max(1, Math.floor((obj.gridH || 1) * scale));
      const mask = obj.properties?.collision_mask;

      // 检测是否为"墙状"物件（栅栏/围墙等）— 这类物件没有树冠遮挡需求，整个 footprint 都阻挡
      const isWall = tags.includes('fence') || tags.includes('wall') ||
                     tags.includes('sign') || tags.includes('post');
      // 灯柱/路灯：竖向高物件，只有底部柱子接地阻挡，灯头部分允许角色走入（视觉遮挡更自然）
      const isLamp = tags.includes('lamp');

      // 碰撞起始行：
      //   - 墙状物件 (fence/wall/sign/post)：全部 footprint 阻挡
      //   - 灯 (lamp)：只阻挡底部 1 格（柱子触地区域）
      //   - 1-2 格高的小物件：全部阻挡
      //   - 其他高物件 (树/建筑)：只阻挡底部 40%（上部用于树冠/屋顶遮挡）
      let collisionStartRow;
      if (isLamp) collisionStartRow = Math.max(0, gh - 1);
      else if (isWall || gh <= 2) collisionStartRow = 0;
      else collisionStartRow = Math.floor(gh * 0.6);

      for (let dy = collisionStartRow; dy < gh; dy++) {
        for (let dx = 0; dx < gw; dx++) {
          // 如果有 collision_mask 且未缩放，按mask判断
          if (mask && scale === 1 && mask[dy] && mask[dy][dx] === 0) continue;
          const gx = obj.x + dx;
          const gy = obj.y + dy;
          if (gx >= 0 && gx < GRID_W && gy >= 0 && gy < GRID_H) {
            grid[gy * GRID_W + gx] = 1;
          }
        }
      }
    }

    // 应用手动覆盖
    for (const ov of state.collision.overrides) {
      const idx = ov.y * GRID_W + ov.x;
      if (idx >= 0 && idx < grid.length) {
        grid[idx] = ov.blocked ? 1 : 0;
      }
    }

    return grid;
  }

  function isBlocked(gridX, gridY, collisionGrid) {
    if (gridX < 0 || gridX >= GRID_W || gridY < 0 || gridY >= GRID_H) return true;
    return collisionGrid[gridY * GRID_W + gridX] === 1;
  }

  // ── 室内管理 ──

  function getInterior(id) {
    return state.interiors[id] || null;
  }

  function saveInterior(id, data) {
    state.interiors[id] = data;
  }

  function createInterior(id, gridW = 20, gridH = 15) {
    const ground = [];
    for (let y = 0; y < gridH; y++) {
      ground.push(new Array(gridW).fill(null));
    }
    const interior = {
      id,
      gridW, gridH,
      ground,
      objects: [],
      door: { x: Math.floor(gridW / 2), y: gridH - 1 },
    };
    state.interiors[id] = interior;
    return interior;
  }

  // ── 序列化（RLE压缩） ──

  function toJSON() {
    return {
      meta: { ...state.meta },
      ground: {
        encoding: 'rle',
        data: _encodeGroundRLE(state.ground),
      },
      groundBase: {
        encoding: 'rle',
        data: _encodeGroundRLE(state.groundBase),
      },
      decorations: state.decorations.map(o => ({ ...o })),
      objects: state.objects.map(o => ({ ...o, properties: { ...o.properties } })),
      structures: state.structures.map(o => ({ ...o, properties: { ...o.properties }, layers: { ...o.layers } })),
      collision: { ...state.collision, overrides: [...state.collision.overrides] },
      zones: state.zones.map(z => ({ ...z })),
      interiors: _serializeInteriors(),
    };
  }

  function _serializeInteriors() {
    const result = {};
    for (const [id, interior] of Object.entries(state.interiors)) {
      result[id] = {
        ...interior,
        ground: { encoding: 'rle', data: _encodeGroundRLE(interior.ground) },
        objects: interior.objects.map(o => ({ ...o })),
      };
    }
    return result;
  }

  function _encodeGroundRLE(ground) {
    const rows = [];
    for (const row of ground) {
      let rle = '';
      let i = 0;
      while (i < row.length) {
        const val = row[i] || '_empty_';
        let count = 1;
        while (i + count < row.length && (row[i + count] || '_empty_') === val) {
          count++;
        }
        if (rle) rle += ',';
        rle += count > 1 ? `${val}*${count}` : val;
        i += count;
      }
      rows.push(rle);
    }
    return rows;
  }

  // ── 反序列化 ──

  function fromJSON(json) {
    state = _createEmptyState();

    if (json.meta) state.meta = { ...state.meta, ...json.meta };

    // 解码 ground
    if (json.ground) {
      const rows = json.ground.encoding === 'rle' ? json.ground.data : json.ground;
      for (let y = 0; y < Math.min(rows.length, GRID_H); y++) {
        if (typeof rows[y] === 'string') {
          // RLE 解码
          state.ground[y] = _decodeRLERow(rows[y], GRID_W);
        } else if (Array.isArray(rows[y])) {
          state.ground[y] = rows[y].slice(0, GRID_W);
        }
      }
    }

    // 解码 groundBase（纯色底层）
    if (json.groundBase) {
      const rows = json.groundBase.encoding === 'rle' ? json.groundBase.data : json.groundBase;
      for (let y = 0; y < Math.min(rows.length, GRID_H); y++) {
        if (typeof rows[y] === 'string') {
          state.groundBase[y] = _decodeRLERow(rows[y], GRID_W);
        } else if (Array.isArray(rows[y])) {
          state.groundBase[y] = rows[y].slice(0, GRID_W);
        }
      }
    }

    if (json.decorations) state.decorations = json.decorations;
    if (json.objects) state.objects = json.objects;
    if (json.structures) state.structures = json.structures;
    if (json.collision) state.collision = json.collision;
    if (json.zones) state.zones = json.zones;

    // 解码室内
    if (json.interiors) {
      for (const [id, interior] of Object.entries(json.interiors)) {
        const gridW = interior.gridW || 20;
        const gridH = interior.gridH || 15;
        const ground = [];
        const rows = interior.ground?.encoding === 'rle' ? interior.ground.data : (interior.ground || []);
        for (let y = 0; y < gridH; y++) {
          if (rows[y] && typeof rows[y] === 'string') {
            ground.push(_decodeRLERow(rows[y], gridW));
          } else if (Array.isArray(rows[y])) {
            ground.push(rows[y].slice(0, gridW));
          } else {
            ground.push(new Array(gridW).fill(null));
          }
        }
        state.interiors[id] = {
          id, gridW, gridH, ground,
          objects: interior.objects || [],
          door: interior.door || { x: Math.floor(gridW / 2), y: gridH - 1 },
        };
      }
    }

    // 更新 ID 计数器
    const allIds = [
      ...state.decorations.map(o => o.id),
      ...state.objects.map(o => o.id),
      ...state.structures.map(o => o.id),
    ];
    for (const id of allIds) {
      const match = id.match(/_(\d+)$/);
      if (match) _nextId = Math.max(_nextId, parseInt(match[1]) + 1);
    }
  }

  function _decodeRLERow(rleStr, width) {
    const row = new Array(width).fill(null);
    let pos = 0;
    const parts = rleStr.split(',');
    for (const part of parts) {
      const starIdx = part.lastIndexOf('*');
      let assetId, count;
      if (starIdx > 0) {
        assetId = part.substring(0, starIdx);
        count = parseInt(part.substring(starIdx + 1)) || 1;
      } else {
        assetId = part;
        count = 1;
      }
      const val = assetId === '_empty_' ? null : assetId;
      for (let i = 0; i < count && pos < width; i++) {
        row[pos++] = val;
      }
    }
    return row;
  }

  // ── 重置 ──

  function reset() {
    state = _createEmptyState();
    _nextId = 1;
  }

  // ── Public API ──

  return {
    get state() { return state; },
    get meta() { return state.meta; },

    // Ground
    getGroundTile,
    setGroundTile,
    getGroundBase,
    setGroundBase,
    floodFill,
    fillRegion,

    // Layers
    addDecoration,
    removeDecoration,
    addObject,
    removeObject,
    addStructure,
    removeStructure,
    updateObject,
    getObjectAt,

    // Collision
    computeCollisionGrid,
    isBlocked,

    // Interior
    getInterior,
    saveInterior,
    createInterior,

    // Serialization
    toJSON,
    fromJSON,
    reset,
  };
}
