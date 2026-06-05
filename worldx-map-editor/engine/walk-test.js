/**
 * engine/walk-test.js — 走动测试引擎
 *
 * 职责：
 *   1. 角色 WASD 移动 (像素级，140px/s)
 *   2. 碰撞检测（查询 map-store 碰撞网格）
 *   3. E键交互（检测附近建筑进入室内）
 */

// 常量（与 editor-core.js 保持同步）
const TILE_SIZE = 32;
const GRID_W = 480;
const GRID_H = 270;
const MAP_PX_W = GRID_W * TILE_SIZE; // 15360
const MAP_PX_H = GRID_H * TILE_SIZE; // 8640

export function createWalkTest() {
  const SPEED = 140; // px/s
  const SPRINT_MULT = 2.2; // 按住 Shift 加速倍数
  const CHARACTER_SIZE = 24; // 碰撞体半宽

  const character = {
    x: MAP_PX_W / 2,
    y: MAP_PX_H / 2,
    facing: 'down',
    moving: false,
    size: 32,
  };

  const keys = {};
  let active = false;
  let _onInteract = null;
  let _collisionGrid = null;
  let _boundsW = MAP_PX_W;
  let _boundsH = MAP_PX_H;
  // 室内独立碰撞网格
  let _interiorGrid = null;
  let _interiorGW = 0;
  let _interiorGH = 0;

  function start(collisionGrid, startX, startY) {
    let sx = startX ?? MAP_PX_W / 2;
    let sy = startY ?? MAP_PX_H / 2;
    _collisionGrid = collisionGrid;

    // 如果 spawn 位置被阻挡，螺旋搜索最近的可走点（避免一开始就被困死）
    if (collisionGrid && _isSpawnBlocked(sx, sy)) {
      const found = _findNearestWalkable(sx, sy);
      if (found) { sx = found.x; sy = found.y; }
    }
    character.x = sx;
    character.y = sy;
    active = true;
    window.addEventListener('keydown', _onKeyDown);
    window.addEventListener('keyup', _onKeyUp);
  }

  function _isSpawnBlocked(px, py) {
    if (!_collisionGrid) return false;
    const gx = Math.floor(px / TILE_SIZE);
    const gy = Math.floor(py / TILE_SIZE);
    if (gx < 0 || gx >= GRID_W || gy < 0 || gy >= GRID_H) return true;
    return _collisionGrid[gy * GRID_W + gx] === 1;
  }

  /** 螺旋搜索最近可走格子（最多搜 80 格半径） */
  function _findNearestWalkable(px, py) {
    const cgx = Math.floor(px / TILE_SIZE);
    const cgy = Math.floor(py / TILE_SIZE);
    for (let r = 1; r <= 80; r++) {
      // 遍历半径 r 的边框
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue; // 仅边框
          const gx = cgx + dx, gy = cgy + dy;
          if (gx < 0 || gx >= GRID_W || gy < 0 || gy >= GRID_H) continue;
          if (_collisionGrid[gy * GRID_W + gx] !== 1) {
            return { x: gx * TILE_SIZE + TILE_SIZE / 2, y: gy * TILE_SIZE + TILE_SIZE / 2 };
          }
        }
      }
    }
    return null;
  }

  function stop() {
    active = false;
    window.removeEventListener('keydown', _onKeyDown);
    window.removeEventListener('keyup', _onKeyUp);
    Object.keys(keys).forEach(k => { keys[k] = false; });
  }

  function update(dt) {
    if (!active) return;

    let dx = 0, dy = 0;
    if (keys['w'] || keys['arrowup']) dy -= 1;
    if (keys['s'] || keys['arrowdown']) dy += 1;
    if (keys['a'] || keys['arrowleft']) dx -= 1;
    if (keys['d'] || keys['arrowright']) dx += 1;

    character.moving = dx !== 0 || dy !== 0;

    if (!character.moving) return;

    // 归一化对角移动
    if (dx !== 0 && dy !== 0) {
      const len = Math.sqrt(dx * dx + dy * dy);
      dx /= len;
      dy /= len;
    }

    // 更新朝向
    if (Math.abs(dx) > Math.abs(dy)) {
      character.facing = dx > 0 ? 'right' : 'left';
    } else {
      character.facing = dy > 0 ? 'down' : 'up';
    }

    const sprint = !!(keys['shift'] || keys['shiftleft'] || keys['shiftright']);
    const speed = sprint ? SPEED * SPRINT_MULT : SPEED;
    const moveX = dx * speed * dt;
    const moveY = dy * speed * dt;

    // 分轴碰撞检测
    const newX = character.x + moveX;
    const newY = character.y + moveY;

    // 尝试X轴移动
    if (!_isBlockedAt(newX, character.y)) {
      character.x = newX;
    }
    // 尝试Y轴移动
    if (!_isBlockedAt(character.x, newY)) {
      character.y = newY;
    }

    // 世界边界限制
    character.x = Math.max(CHARACTER_SIZE, Math.min(_boundsW - CHARACTER_SIZE, character.x));
    character.y = Math.max(CHARACTER_SIZE, Math.min(_boundsH - CHARACTER_SIZE, character.y));
  }

  function _isBlockedAt(px, py) {
    // 在室内时优先使用室内碰撞网格
    if (_boundsW < MAP_PX_W) {
      if (!_interiorGrid) return false; // 没设室内 grid 时仅检查边界
      const halfW = 10;
      const footY = py;
      const checkPoints = [
        [px - halfW, footY - 4],
        [px + halfW, footY - 4],
        [px, footY - 4],
      ];
      for (const [cx, cy] of checkPoints) {
        const gx = Math.floor(cx / TILE_SIZE);
        const gy = Math.floor(cy / TILE_SIZE);
        if (gx < 0 || gx >= _interiorGW || gy < 0 || gy >= _interiorGH) return true;
        if (_interiorGrid[gy * _interiorGW + gx]) return true;
      }
      return false;
    }
    // 世界模式碰撞
    if (!_collisionGrid) return false;
    // 只检查角色脚底区域（小碰撞体），头部可以进入遮挡区域
    const halfW = 10; // 脚底碰撞体半宽（比角色视觉小）
    const footY = py;  // 脚底Y坐标
    const checkPoints = [
      [px - halfW, footY - 4],   // 脚底左
      [px + halfW, footY - 4],   // 脚底右
      [px, footY - 4],           // 脚底中
    ];

    for (const [cx, cy] of checkPoints) {
      const gx = Math.floor(cx / TILE_SIZE);
      const gy = Math.floor(cy / TILE_SIZE);
      if (gx < 0 || gx >= GRID_W || gy < 0 || gy >= GRID_H) return true;
      if (_collisionGrid[gy * GRID_W + gx]) return true;
    }
    return false;
  }

  /**
   * 不消费按键，返回当前角色附近的可交互对象（用于渲染提示）
   * @returns {{type, building?, object?}|null}
   */
  function getNearbyInteraction(mapStore) {
    return _findInteraction(mapStore);
  }

  /** E键检测附近的可交互物件（消费按键） */
  function checkInteraction(mapStore) {
    if (!keys['e']) return null;
    keys['e'] = false; // 消费按键
    return _findInteraction(mapStore);
  }

  function _findInteraction(mapStore) {
    const charGX = Math.floor(character.x / TILE_SIZE);
    const charGY = Math.floor(character.y / TILE_SIZE);

    // 判断角色是否站在建筑"前方可交互区域"
    // 区域：横向覆盖建筑 footprint（含 ±1 格），纵向覆盖建筑底部下方 0~3 格
    function _nearBuilding(bx, by, gw, gh) {
      const x1 = bx - 1;
      const x2 = bx + gw;             // bx + gw - 1 + 1
      const y1 = by + gh - 1;         // 房屋底部一行（玩家可能贴墙站立）
      const y2 = by + gh + 2;         // 房屋下方 2~3 格内都算"门口"
      return charGX >= x1 && charGX <= x2 && charGY >= y1 && charGY <= y2;
    }

    // 搜索 structures
    for (const bld of mapStore.state.structures) {
      const scale = (bld.scale || 100) / 100;
      const gw = Math.max(1, Math.floor((bld.gridW || 1) * scale));
      const gh = Math.max(1, Math.floor((bld.gridH || 1) * scale));
      if (_nearBuilding(bld.x, bld.y, gw, gh)) {
        return { type: 'enter_building', building: bld };
      }
    }

    // 也检查 objects 里有 building 标签的
    for (const obj of mapStore.state.objects) {
      if (!obj.tags || !obj.tags.includes('building')) continue;
      const scale = (obj.scale || 100) / 100;
      const gw = Math.max(1, Math.floor((obj.gridW || 1) * scale));
      const gh = Math.max(1, Math.floor((obj.gridH || 1) * scale));
      if (_nearBuilding(obj.x, obj.y, gw, gh)) {
        return { type: 'enter_building', building: obj };
      }
    }

    // 检查其他物件交互（保持原逻辑：曼哈顿距离 ≤ 2）
    for (const obj of mapStore.state.objects) {
      if (!obj.properties?.interaction) continue;
      const gw = obj.gridW || 1;
      const gh = obj.gridH || 1;
      const objCenterX = obj.x + gw / 2;
      const objCenterY = obj.y + gh / 2;
      const dist = Math.abs(charGX - objCenterX) + Math.abs(charGY - objCenterY);
      if (dist <= 2) {
        return { type: 'interact', object: obj };
      }
    }

    return null;
  }

  function setCollisionGrid(grid) {
    _collisionGrid = grid;
  }

  function setPosition(x, y) {
    character.x = x;
    character.y = y;
  }

  function setInteriorBounds(w, h) {
    _boundsW = w || MAP_PX_W;
    _boundsH = h || MAP_PX_H;
  }

  function setInteriorCollisionGrid(grid, gw, gh) {
    _interiorGrid = grid || null;
    _interiorGW = gw || 0;
    _interiorGH = gh || 0;
  }

  function clearInteriorCollisionGrid() {
    _interiorGrid = null;
    _interiorGW = 0;
    _interiorGH = 0;
  }

  let _onEscape = null;

  function setEscapeHandler(fn) {
    _onEscape = fn;
  }

  function _onKeyDown(e) {
    if (e.key === 'Escape' && _onEscape) {
      _onEscape();
      return;
    }
    const k = e.key.toLowerCase();
    keys[k] = true;
    // 阻止 WASD/方向键/Shift/E 的默认行为（防止 WebView 滚动等吞键）
    if (['w','a','s','d','arrowup','arrowdown','arrowleft','arrowright','shift','e'].includes(k)) {
      e.preventDefault();
    }
  }

  function _onKeyUp(e) {
    keys[e.key.toLowerCase()] = false;
  }

  /** 检测并消费 E 键（用于室内退出等通用交互）。返回 true 表示用户按下了 E。 */
  function consumeEKey() {
    if (keys['e']) {
      keys['e'] = false;
      return true;
    }
    return false;
  }

  return {
    get character() { return character; },
    get active() { return active; },
    start,
    stop,
    update,
    checkInteraction,
    getNearbyInteraction,
    consumeEKey,
    setCollisionGrid,
    setPosition,
    setInteriorBounds,
    setInteriorCollisionGrid,
    clearInteriorCollisionGrid,
    setEscapeHandler,
  };
}
