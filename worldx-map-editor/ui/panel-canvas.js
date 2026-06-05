/**
 * ui/panel-canvas.js — 中央画布交互
 *
 * 职责：
 *   1. Canvas 鼠标事件处理（click/drag/wheel/middle-click pan）
 *   2. 像素坐标 → 格子坐标转换
 *   3. 编辑模式：地面画笔/填充/橡皮，物件放置/移动/删除
 *   4. 发送编辑命令到 editor-core（带undo支持）
 */

// 常量（与 editor-core.js 保持同步）
const TOOL = {
  BRUSH: 'brush',
  FILL: 'fill',
  ERASER: 'eraser',
  SELECT: 'select',
  EYEDROPPER: 'eyedropper',
  TILE_FILL: 'tile_fill', // 铺设瓦片：按底色连通区填充瓦片
  MOVE: 'move',
};
const MODE = {
  EDIT_GROUND: 'edit_ground',
  EDIT_DECORATION: 'edit_decoration',
  EDIT_OBJECT: 'edit_object',
  EDIT_STRUCTURE: 'edit_structure',
  WALK_TEST: 'walk_test',
  EDIT_INTERIOR: 'edit_interior',
};
const TILE_SIZE = 32;
const GRID_W = 480;
const GRID_H = 270;

export function createPanelCanvas(container, core, mapStore, renderer, assetLibrary) {
  let _canvas = null;
  let _ctx = null;
  let _hoverTile = null;
  let _isPanning = false;
  let _lastMx = 0, _lastMy = 0;
  let _isDrawing = false;
  let _drawBatch = [];  // 当前拖动绘制的批次（用于undo整批）

  // 选区状态
  let _selection = null;
  let _selectStart = null;

  // AI布局预览
  let _layoutPreview = null;

  // 物件拖动状态
  let _draggingObj = null;
  let _dragStartGrid = null;
  let _selectedObjId = null;

  function build() {
    const wrap = document.createElement('div');
    Object.assign(wrap.style, {
      flex: '1',
      overflow: 'hidden',
      position: 'relative',
      background: '#2a3a2a',
    });

    _canvas = document.createElement('canvas');
    Object.assign(_canvas.style, {
      width: '100%',
      height: '100%',
      imageRendering: 'pixelated',
      cursor: 'crosshair',
    });
    wrap.appendChild(_canvas);
    container.appendChild(wrap);

    // 高DPI支持
    const resize = () => {
      const rect = wrap.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      _canvas.width = rect.width * dpr;
      _canvas.height = rect.height * dpr;
      _ctx = _canvas.getContext('2d');
      _ctx.scale(dpr, dpr);
      _canvas._cssW = rect.width;
      _canvas._cssH = rect.height;
    };
    resize();
    const resizeObs = new ResizeObserver(resize);
    resizeObs.observe(wrap);

    _bindMouse();
    _bindKeyboard();
  }

  // 辅助: 获取鼠标相对canvas的CSS坐标 + canvas CSS尺寸
  function _getMousePos(e) {
    const rect = _canvas.getBoundingClientRect();
    return {
      mx: e.clientX - rect.left,
      my: e.clientY - rect.top,
      cw: rect.width,
      ch: rect.height,
    };
  }

  // 判断当前是否在物件编辑模式
  function _isObjectMode() {
    return core.mode === MODE.EDIT_OBJECT ||
           core.mode === MODE.EDIT_DECORATION ||
           core.mode === MODE.EDIT_STRUCTURE;
  }

  function _bindMouse() {
    // ── 鼠标按下 ──
    _canvas.addEventListener('mousedown', (e) => {
      const { mx, my, cw, ch } = _getMousePos(e);

      // 中键平移
      if (e.button === 1) {
        e.preventDefault();
        _isPanning = true;
        _lastMx = e.clientX;
        _lastMy = e.clientY;
        _canvas.style.cursor = 'grabbing';
        return;
      }

      const grid = renderer.screenToGrid(mx, my, cw, ch);
      if (grid.x < 0 || grid.x >= GRID_W || grid.y < 0 || grid.y >= GRID_H) return;

      // 左键
      if (e.button === 0) {
        if (_isObjectMode()) {
          _handleObjectMouseDown(grid, e.shiftKey);
        } else {
          _handleGroundMouseDown(grid);
        }
      }

      // 右键 — 物件模式下选中/查看属性
      if (e.button === 2) {
        const obj = mapStore.getObjectAt(grid.x, grid.y);
        if (obj) {
          _selectedObjId = obj.id;
          core.bus.emit('object:selected', obj);
        } else {
          // 点击空白处也显示地面瓦片属性
          const assetId = mapStore.getGroundTile(grid.x, grid.y);
          core.bus.emit('tile:selected', { gridX: grid.x, gridY: grid.y, assetId });
        }
      }
    });

    // ── 鼠标移动 ──
    _canvas.addEventListener('mousemove', (e) => {
      // 平移
      if (_isPanning) {
        renderer.pan(e.clientX - _lastMx, e.clientY - _lastMy);
        _lastMx = e.clientX;
        _lastMy = e.clientY;
        return;
      }

      const { mx, my, cw, ch } = _getMousePos(e);
      const grid = renderer.screenToGrid(mx, my, cw, ch);

      // 悬停高亮
      if (grid.x >= 0 && grid.x < GRID_W && grid.y >= 0 && grid.y < GRID_H) {
        _hoverTile = grid;
      } else {
        _hoverTile = null;
      }

      // 地面模式 — 拖动绘制
      if (!_isObjectMode() && _isDrawing && _hoverTile) {
        if (core.tool === TOOL.BRUSH) _applyBrush(_hoverTile.x, _hoverTile.y);
        if (core.tool === TOOL.ERASER) _applyEraser(_hoverTile.x, _hoverTile.y);
      }

      // 物件模式 — 拖动移动
      if (_draggingObj && _hoverTile) {
        _draggingObj._previewX = _hoverTile.x;
        _draggingObj._previewY = _hoverTile.y;
      }

      // 拖动选区
      if (_selectStart && core.tool === TOOL.SELECT) {
        _selection = {
          x1: _selectStart.x,
          y1: _selectStart.y,
          x2: grid.x,
          y2: grid.y,
        };
      }
    });

    // ── 鼠标释放 ──
    _canvas.addEventListener('mouseup', (e) => {
      if (e.button === 1) {
        _isPanning = false;
        _canvas.style.cursor = 'crosshair';
      }
      if (e.button === 0) {
        // 地面模式 — 完成绘制批次
        if (!_isObjectMode() && _isDrawing && _drawBatch.length > 0) {
          _commitDrawBatch();
        }
        _isDrawing = false;
        _selectStart = null;

        // 物件模式 — 完成拖动
        if (_draggingObj) {
          _commitObjectDrag();
        }
      }
    });

    _canvas.addEventListener('mouseleave', () => {
      _hoverTile = null;
      if (_isPanning) { _isPanning = false; _canvas.style.cursor = 'crosshair'; }
      if (_isDrawing && _drawBatch.length > 0) {
        _commitDrawBatch();
      }
      _isDrawing = false;
      if (_draggingObj) {
        _draggingObj._previewX = undefined;
        _draggingObj._previewY = undefined;
        _draggingObj = null;
      }
    });

    // ── 滚轮缩放 ──
    _canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      const rect = _canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      renderer.zoom(factor, mx, my);
    }, { passive: false });

    // 禁止右键菜单
    _canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  function _bindKeyboard() {
    const onKeyDown = (e) => {
      // Ctrl+Z / Ctrl+Y
      if (e.ctrlKey && e.key === 'z') {
        e.preventDefault();
        core.undo();
      } else if (e.ctrlKey && e.key === 'y') {
        e.preventDefault();
        core.redo();
      }
      // Delete 键删除选中物件
      if ((e.key === 'Delete' || e.key === 'Backspace') && _selectedObjId && _isObjectMode()) {
        e.preventDefault();
        _deleteSelectedObject();
      }
    };
    window.addEventListener('keydown', onKeyDown);
  }

  // ═══════════════════════════════════════════════════════
  // 地面层编辑操作
  // ═══════════════════════════════════════════════════════

  function _handleGroundMouseDown(grid) {
    switch (core.tool) {
      case TOOL.BRUSH:
        _isDrawing = true;
        _drawBatch = [];
        _applyBrush(grid.x, grid.y);
        break;
      case TOOL.ERASER:
        _isDrawing = true;
        _drawBatch = [];
        _applyEraser(grid.x, grid.y);
        break;
      case TOOL.FILL:
        _applyFill(grid.x, grid.y);
        break;
      case TOOL.TILE_FILL:
        _applyTileFill(grid.x, grid.y);
        break;
      case TOOL.EYEDROPPER:
        _applyEyedropper(grid.x, grid.y);
        break;
      case TOOL.SELECT:
        _selectStart = { x: grid.x, y: grid.y };
        _selection = { x1: grid.x, y1: grid.y, x2: grid.x, y2: grid.y };
        break;
    }
    // 显示瓦片属性
    const assetId = mapStore.getGroundTile(grid.x, grid.y);
    core.bus.emit('tile:selected', { gridX: grid.x, gridY: grid.y, assetId });
  }

  function _applyBrush(gx, gy) {
    const assetId = core.selectedAsset;
    if (!assetId) return;
    // 纯色瓦片 → 直接写 groundBase 颜色
    const meta = assetLibrary.getAsset(assetId);
    if (meta && meta.color) {
      const prevColor = mapStore.getGroundBase(gx, gy);
      if (prevColor === meta.color) return;
      mapStore.setGroundBase(gx, gy, meta.color);
      _drawBatch.push({ x: gx, y: gy, prev: prevColor, next: meta.color, isColor: true });
      return;
    }
    const prev = mapStore.getGroundTile(gx, gy);
    if (prev === assetId) return;
    mapStore.setGroundTile(gx, gy, assetId);
    _drawBatch.push({ x: gx, y: gy, prev, next: assetId });
  }

  function _applyEraser(gx, gy) {
    const prev = mapStore.getGroundTile(gx, gy);
    if (prev === null) return;
    mapStore.setGroundTile(gx, gy, null);
    _drawBatch.push({ x: gx, y: gy, prev, next: null });
  }

  function _applyFill(gx, gy) {
    const assetId = core.selectedAsset;
    if (!assetId) return;
    const filled = mapStore.floodFill(gx, gy, assetId);
    if (filled.length === 0) return;
    const command = {
      desc: `填充 ${filled.length} 格 → ${assetId}`,
      do() { for (const f of filled) mapStore.setGroundTile(f.x, f.y, assetId); },
      undo() { for (const f of filled) mapStore.setGroundTile(f.x, f.y, f.prev); },
    };
    core.history.push(command);
    core.bus.emit('map:changed', { source: 'edit' });
    core.logger.action(`填充 ${filled.length} 格 → ${assetId}`);
  }

  /**
   * 铺设瓦片：按底色(groundBase)连通区填充选中的瓦片到 ground 层
   */
  function _applyTileFill(gx, gy) {
    const assetId = core.selectedAsset;
    if (!assetId) return;
    const targetColor = mapStore.getGroundBase(gx, gy);
    if (!targetColor) return;

    // BFS找所有同色连通格子
    const GRID_W = mapStore.meta.gridW;
    const GRID_H = mapStore.meta.gridH;
    const visited = new Set();
    const queue = [[gx, gy]];
    const cells = []; // { x, y, prev }
    visited.add(`${gx},${gy}`);

    while (queue.length > 0) {
      const [cx, cy] = queue.shift();
      const prev = mapStore.getGroundTile(cx, cy);
      cells.push({ x: cx, y: cy, prev });

      const dirs = [[0,-1],[0,1],[-1,0],[1,0]];
      for (const [dx, dy] of dirs) {
        const nx = cx + dx, ny = cy + dy;
        const key = `${nx},${ny}`;
        if (nx < 0 || nx >= GRID_W || ny < 0 || ny >= GRID_H) continue;
        if (visited.has(key)) continue;
        if (mapStore.getGroundBase(nx, ny) === targetColor) {
          visited.add(key);
          queue.push([nx, ny]);
        }
      }
    }

    if (cells.length === 0) return;

    // 应用
    for (const c of cells) {
      mapStore.setGroundTile(c.x, c.y, assetId);
    }
    const command = {
      desc: `铺设瓦片 ${cells.length} 格 (${targetColor})`,
      do() { for (const c of cells) mapStore.setGroundTile(c.x, c.y, assetId); },
      undo() { for (const c of cells) mapStore.setGroundTile(c.x, c.y, c.prev); },
    };
    core.history.push(command);
    core.bus.emit('map:changed', { source: 'edit' });
    core.logger.action(`铺设瓦片 ${cells.length} 格 → ${assetId}`);
  }

  function _applyEyedropper(gx, gy) {
    const assetId = mapStore.getGroundTile(gx, gy);
    if (assetId) {
      core.setSelectedAsset(assetId);
      core.setTool(TOOL.BRUSH);
      core.logger.info(`吸取瓦片: ${assetId}`);
    }
  }

  function _commitDrawBatch() {
    const batch = [..._drawBatch];
    _drawBatch = [];
    const assetName = batch[0]?.next || '清除';
    const command = {
      desc: `绘制 ${batch.length} 格 (${assetName})`,
      do() { for (const b of batch) {
        if (b.isColor) mapStore.setGroundBase(b.x, b.y, b.next);
        else mapStore.setGroundTile(b.x, b.y, b.next);
      }},
      undo() { for (const b of batch) {
        if (b.isColor) mapStore.setGroundBase(b.x, b.y, b.prev);
        else mapStore.setGroundTile(b.x, b.y, b.prev);
      }},
    };
    core.history.push(command);
    core.bus.emit('map:changed', { source: 'edit' });
    core.logger.action(`绘制 ${batch.length} 格`);
  }

  // ═══════════════════════════════════════════════════════
  // 物件层编辑操作
  // ═══════════════════════════════════════════════════════

  function _handleObjectMouseDown(grid, shiftKey) {
    // 先检查是否点中了已有物件
    const existingObj = mapStore.getObjectAt(grid.x, grid.y);

    if (existingObj) {
      // 选中已有物件
      _selectedObjId = existingObj.id;
      core.bus.emit('object:selected', existingObj);

      // 如果是 MOVE 工具或 shift 按住 → 开始拖动
      if (core.tool === TOOL.MOVE || shiftKey) {
        _draggingObj = existingObj;
        _dragStartGrid = { x: existingObj.x, y: existingObj.y };
        _canvas.style.cursor = 'move';
      }
      return;
    }

    // 没点中已有物件 → 放置新物件
    if (core.tool === TOOL.BRUSH || core.tool === TOOL.MOVE) {
      _placeObject(grid.x, grid.y);
    } else if (core.tool === TOOL.ERASER) {
      // 橡皮模式下删除物件（已经判断没有物件所以不做操作）
    }
  }

  function _placeObject(gx, gy) {
    const assetId = core.selectedAsset;
    if (!assetId) {
      core.logger.warn('请先在左侧选择要放置的物件');
      return;
    }

    const assetMeta = assetLibrary.getAsset(assetId);
    if (!assetMeta) return;

    const gridW = assetMeta.gridSize[0];
    const gridH = assetMeta.gridSize[1];

    // 边界检查
    if (gx + gridW > GRID_W || gy + gridH > GRID_H) {
      core.logger.warn('物件超出地图边界');
      return;
    }

    // 根据当前模式决定添加到哪一层
    const layerMode = core.mode;
    let addedObj;
    const objData = {
      asset: assetId,
      x: gx,
      y: gy,
      gridW,
      gridH,
      name: assetMeta.name || assetId,
      description: assetMeta.description || '',
      tags: [...(assetMeta.tags || [])],
      properties: {
        walkable: assetMeta.walkable ?? false,
        interaction: null,
      },
    };

    if (layerMode === MODE.EDIT_DECORATION) {
      addedObj = mapStore.addDecoration(objData);
    } else if (layerMode === MODE.EDIT_STRUCTURE) {
      addedObj = mapStore.addStructure({ ...objData, layers: { body: assetId }, door: null, interiorId: null });
    } else {
      addedObj = mapStore.addObject(objData);
    }

    // Undo 命令
    const command = {
      desc: `放置物件: ${addedObj.name} (${gx},${gy})`,
      do() {
        if (layerMode === MODE.EDIT_DECORATION) mapStore.addDecoration({ ...objData, id: addedObj.id });
        else if (layerMode === MODE.EDIT_STRUCTURE) mapStore.addStructure({ ...objData, id: addedObj.id });
        else mapStore.addObject({ ...objData, id: addedObj.id });
      },
      undo() {
        if (layerMode === MODE.EDIT_DECORATION) mapStore.removeDecoration(addedObj.id);
        else if (layerMode === MODE.EDIT_STRUCTURE) mapStore.removeStructure(addedObj.id);
        else mapStore.removeObject(addedObj.id);
      },
    };
    core.history.push(command);
    core.bus.emit('map:changed', { source: 'edit' });
    core.logger.action(`放置物件: ${addedObj.name} 在 (${gx},${gy})`);

    // 选中新放置的物件
    _selectedObjId = addedObj.id;
    core.bus.emit('object:selected', addedObj);
  }

  function _commitObjectDrag() {
    if (!_draggingObj || !_dragStartGrid) {
      _draggingObj = null;
      _dragStartGrid = null;
      _canvas.style.cursor = 'crosshair';
      return;
    }

    const obj = _draggingObj;
    const newX = obj._previewX ?? obj.x;
    const newY = obj._previewY ?? obj.y;
    const oldX = _dragStartGrid.x;
    const oldY = _dragStartGrid.y;

    // 清除预览位置
    delete obj._previewX;
    delete obj._previewY;
    _draggingObj = null;
    _dragStartGrid = null;
    _canvas.style.cursor = 'crosshair';

    // 无变化
    if (newX === oldX && newY === oldY) return;

    // 边界检查
    const gw = obj.gridW || 1;
    const gh = obj.gridH || 1;
    if (newX < 0 || newX + gw > GRID_W || newY < 0 || newY + gh > GRID_H) {
      core.logger.warn('物件超出地图边界，移动取消');
      return;
    }

    // 执行移动
    obj.x = newX;
    obj.y = newY;

    const command = {
      desc: `移动物件: ${obj.name} (${oldX},${oldY})→(${newX},${newY})`,
      do() { obj.x = newX; obj.y = newY; },
      undo() { obj.x = oldX; obj.y = oldY; },
    };
    core.history.push(command);
    core.bus.emit('map:changed', { source: 'edit' });
    core.logger.action(`移动物件: ${obj.name} → (${newX},${newY})`);
  }

  function _deleteSelectedObject() {
    if (!_selectedObjId) return;

    const obj = mapStore.state.objects.find(o => o.id === _selectedObjId) ||
                mapStore.state.decorations.find(o => o.id === _selectedObjId) ||
                mapStore.state.structures.find(o => o.id === _selectedObjId);
    if (!obj) return;

    // 判断在哪一层
    let layer;
    if (mapStore.state.decorations.includes(obj)) layer = 'decoration';
    else if (mapStore.state.structures.includes(obj)) layer = 'structure';
    else layer = 'object';

    const removedObj = { ...obj };
    if (layer === 'decoration') mapStore.removeDecoration(obj.id);
    else if (layer === 'structure') mapStore.removeStructure(obj.id);
    else mapStore.removeObject(obj.id);

    const command = {
      desc: `删除物件: ${obj.name}`,
      do() {
        if (layer === 'decoration') mapStore.removeDecoration(removedObj.id);
        else if (layer === 'structure') mapStore.removeStructure(removedObj.id);
        else mapStore.removeObject(removedObj.id);
      },
      undo() {
        if (layer === 'decoration') mapStore.addDecoration(removedObj);
        else if (layer === 'structure') mapStore.addStructure(removedObj);
        else mapStore.addObject(removedObj);
      },
    };
    core.history.push(command);
    core.bus.emit('map:changed', { source: 'edit' });
    core.logger.action(`删除物件: ${removedObj.name}`);
    _selectedObjId = null;
    core.bus.emit('object:selected', null);
  }

  // ═══════════════════════════════════════════════════════
  // 渲染循环
  // ═══════════════════════════════════════════════════════

  function renderFrame(timestamp) {
    if (!_ctx || !_canvas) return;

    const rect = _canvas.parentElement?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return;
    const cw = rect.width;
    const ch = rect.height;

    const dpr = window.devicePixelRatio || 1;
    if (Math.abs(_canvas.width - cw * dpr) > 1) {
      _canvas.width = cw * dpr;
      _canvas.height = ch * dpr;
      _ctx = _canvas.getContext('2d');
      _ctx.scale(dpr, dpr);
      _canvas._cssW = cw;
      _canvas._cssH = ch;
    }

    renderer.render(_ctx, cw, ch, mapStore, assetLibrary, {
      showGrid: core.showGrid,
      showCollision: core.showCollision,
      hoverTile: _hoverTile,
      selection: _selection,
      selectedObjId: _selectedObjId,
      layoutPreview: _layoutPreview,
      mode: core.mode,
      timestamp,
    });
  }

  function renderFrameWithCharacter(timestamp, character, collisionGrid, interactionHint = null) {
    if (!_ctx || !_canvas) return;

    const rect = _canvas.parentElement?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return;
    const cw = rect.width;
    const ch = rect.height;

    const dpr = window.devicePixelRatio || 1;
    if (Math.abs(_canvas.width - cw * dpr) > 1) {
      _canvas.width = cw * dpr;
      _canvas.height = ch * dpr;
      _ctx = _canvas.getContext('2d');
      _ctx.scale(dpr, dpr);
      _canvas._cssW = cw;
      _canvas._cssH = ch;
    }

    renderer.render(_ctx, cw, ch, mapStore, assetLibrary, {
      showGrid: core.showGrid,
      showCollision: core.showCollision,
      hoverTile: _hoverTile,
      selection: _selection,
      selectedObjId: _selectedObjId,
      mode: core.mode,
      character,
      collisionGrid,
      interactionHint,
      timestamp,
    });
  }

  // 监听外部删除请求
  core.bus.on('object:delete', ({ id }) => {
    _selectedObjId = id;
    _deleteSelectedObject();
  });

  function renderFrameInterior(timestamp, character, interiorData, interactionHint = null) {
    if (!_ctx || !_canvas) return;
    const rect = _canvas.parentElement?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return;
    const cw = rect.width;
    const ch = rect.height;

    const dpr = window.devicePixelRatio || 1;
    if (Math.abs(_canvas.width - cw * dpr) > 1) {
      _canvas.width = cw * dpr;
      _canvas.height = ch * dpr;
      _ctx = _canvas.getContext('2d');
      _ctx.scale(dpr, dpr);
      _canvas._cssW = cw;
      _canvas._cssH = ch;
    }

    renderer.render(_ctx, cw, ch, mapStore, assetLibrary, {
      showGrid: core.showGrid,
      hoverTile: _hoverTile,
      mode: core.mode,
      character,
      interiorData,
      interactionHint,
      timestamp,
    });
  }

  return {
    build,
    renderFrame,
    renderFrameWithCharacter,
    renderFrameInterior,
    setLayoutPreview(data) { _layoutPreview = data; },
    get canvas() { return _canvas; },
    get selection() { return _selection; },
    clearSelection() { _selection = null; },
  };
}
