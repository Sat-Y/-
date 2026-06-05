/**
 * WorldX Map Editor — 主业务逻辑
 *
 * 三层架构：
 *   底层：瓦片平铺（本地素材，即时生成）
 *   建筑层：AI 生成（白底，纯色背景易抠）
 *   组件层：从建筑层 BFS 抠取，bbox + 碰撞标记
 *
 * 操作流程：
 *   1. 「铺满全图」→ 9个区块瓦片底层就绪
 *   2. 点击迷雾区块 / 「生成建筑+组件」→ AI建筑图 + 自动抠取组件 + 碰撞
 *   3. 点击已有区块 → confirm 重新生成
 */

const FONT = "'Microsoft YaHei', 'PingFang SC', sans-serif";
const C = {
  title: '#5a7a6a', section: '#6a9a7a', text: '#4a5a4a', muted: '#8a9a8a',
  accent: '#6a9a7a',
  cardBg: 'rgba(255,255,255,0.7)', cardBdr: 'rgba(170,220,190,0.2)',
  btnBg: 'rgba(170,220,190,0.1)', btnBdr: 'rgba(170,220,190,0.25)', btnClr: '#5a7a6a',
  inputBg: 'rgba(255,255,255,0.8)', inputBdr: 'rgba(170,220,190,0.35)',
};

const CHUNK_W = 960, CHUNK_H = 640;
const COL_TILE = 8, COL_GW = 120, COL_GH = 80;
const MAX_COLS = 3, MAX_ROWS = 3;

export function createEditor(deps) {
  const { desk, ImageProcessor, MapGenerator, Renderer, ChunkManager, TilesetLoader, Placement } = deps;

  const MAPS_DIR = 'characters/_game-assets/_big_maps';
  const state = {
    worldId: null,
    objects: [],
    collision: null,
    showCollision: false,
    showBboxes: false,
    selectedObjId: null,
    charSize: 36,
    editingCollision: false,
    tileSeed: 42,
  };

  const viewport = { panX: 0, panY: 0, zoom: 1, isPanning: false, lastMx: 0, lastMy: 0 };

  let character = null;
  const keys = {};
  let _animFrame = null;
  let _renderInfo = null;
  let _panel = null;
  let _els = {};
  let _chunkMgr = null;
  const _expandingChunks = new Set(); // 无限扩展：防重复触发

  const _debugLog = [];
  function _log(msg) {
    const ts = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    _debugLog.push(`[${ts}] ${msg}`);
    if (_debugLog.length > 80) _debugLog.shift();
    if (_els.debug) { _els.debug.textContent = _debugLog.join('\n'); _els.debug.scrollTop = _els.debug.scrollHeight; }
  }

  return { open, stop };

  // ══════════════════════════════════════════════════════════════
  // 生命周期
  // ══════════════════════════════════════════════════════════════

  function open() {
    stop();
    _debugLog.length = 0;
    _chunkMgr = ChunkManager.createChunkManager({ ImageProcessor, MapGenerator, TilesetLoader, Placement });
    _panel = desk.ui.createPanel({
      title: '🗺️ WorldX 地图编辑器',
      width: 1800, height: 1280,
      cssNamespace: 'worldx-map-editor',
      onClose: () => stop(),
    });
    const el = _applyTheme(_panel);
    _buildUI(el);
    _startLoop();
    _loadSelects();
    _panel.open();
    _log('地图编辑器已打开');
  }

  function stop() {
    if (_animFrame) { cancelAnimationFrame(_animFrame); _animFrame = null; }
    window.removeEventListener('keydown', _onKeyDown);
    window.removeEventListener('keyup', _onKeyUp);
    _panel = null; _els = {}; _chunkMgr = null;
    Object.keys(keys).forEach(k => { keys[k] = false; });
    viewport.panX = 0; viewport.panY = 0; viewport.zoom = 1; viewport.isPanning = false;
  }

  // ══════════════════════════════════════════════════════════════
  // UI 构建
  // ══════════════════════════════════════════════════════════════

  function _applyTheme(panel) {
    const el = panel.contentElement;
    const container = el.parentElement;
    if (container) {
      Object.assign(container.style, {
        background: 'linear-gradient(145deg, rgba(245,255,250,0.97), rgba(235,250,240,0.97))',
        border: '2px solid rgba(170,220,190,0.4)', borderRadius: '24px',
        boxShadow: '0 8px 40px rgba(130,200,160,0.3), 0 2px 8px rgba(0,0,0,0.06)',
      });
      const titleBar = container.querySelector('.desk-panel-titlebar');
      if (titleBar) {
        Object.assign(titleBar.style, { background: 'linear-gradient(90deg, rgba(170,220,190,0.15), rgba(200,235,210,0.12))', borderBottom: '1px solid rgba(170,220,190,0.2)' });
        const t = titleBar.querySelector('.desk-panel-title'); if (t) Object.assign(t.style, { color: C.title, fontFamily: FONT });
        const cb = titleBar.querySelector('.desk-panel-close');
        if (cb) Object.assign(cb.style, { width: '28px', height: '28px', borderRadius: '50%', background: 'rgba(220,80,80,0.15)', color: '#c44', border: '1.5px solid rgba(220,80,80,0.3)', fontSize: '16px', fontWeight: '700', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' });
      }
    }
    Object.assign(el.style, { padding: '0', fontFamily: FONT, color: C.text, overflow: 'hidden', display: 'flex', flexDirection: 'column', height: '100%' });
    el.innerHTML = '';
    return el;
  }

  function _buildUI(el) {
    const _sel  = (id, w) => `<select id="${id}" style="background:${C.inputBg};border:1.5px solid ${C.inputBdr};border-radius:8px;color:${C.text};padding:6px 10px;font-size:12px;font-family:${FONT};min-width:${w}px;outline:none;"></select>`;
    const _btn  = (id, icon, label, bg, clr, bdr) => `<button id="${id}" style="background:${bg};color:${clr};border:1.5px solid ${bdr};border-radius:8px;padding:6px 14px;font-size:12px;cursor:pointer;font-family:${FONT};font-weight:600;white-space:nowrap;" onmouseover="this.style.opacity='0.8'" onmouseout="this.style.opacity='1'">${icon} ${label}</button>`;
    const _input = (id, ph, w) => `<input id="${id}" type="text" placeholder="${ph}" style="background:${C.inputBg};border:1.5px solid ${C.inputBdr};border-radius:8px;color:${C.text};padding:6px 10px;font-size:12px;font-family:${FONT};outline:none;width:${w}px;">`;
    const _chk  = (id, label) => `<label style="font-size:11px;color:${C.muted};display:flex;align-items:center;gap:3px;cursor:pointer;"><input type="checkbox" id="${id}"> ${label}</label>`;

    // ── 工具栏（行1）──
    const toolbar = document.createElement('div');
    Object.assign(toolbar.style, { display: 'flex', gap: '8px', padding: '10px 16px', flexWrap: 'wrap', alignItems: 'center', borderBottom: `1px solid ${C.cardBdr}` });
    toolbar.innerHTML = [
      _sel('me-world-select', 110),
      _btn('me-load-btn', '📂', '加载', C.btnBg, C.btnClr, C.btnBdr),
      _btn('me-clear-btn', '🗑', '清空', 'rgba(220,120,120,0.1)', '#8a4a4a', 'rgba(220,120,120,0.25)'),
      _btn('me-export-btn', '💾', '导出', 'rgba(170,220,190,0.15)', C.accent, 'rgba(170,220,190,0.35)'),
      _btn('me-edit-collision', '✏️', '编辑碰撞', 'rgba(255,100,100,0.1)', '#a44', 'rgba(255,100,100,0.25)'),
      '<span style="flex:1;"></span>',
      _chk('me-show-collision', '碰撞'),
      _chk('me-show-bbox', 'bbox'),
      `<span style="font-size:11px;color:${C.muted};">角色:</span>`,
      _sel('me-char-select', 90),
      `<span style="font-size:11px;color:${C.muted};margin-left:6px;">大小:</span>`,
      `<input id="me-char-size" type="range" min="16" max="96" value="36" style="width:70px;height:14px;cursor:pointer;accent-color:${C.accent};">`,
      `<span id="me-char-size-val" style="font-size:10px;color:${C.muted};min-width:22px;">36</span>`,
    ].join('');
    el.appendChild(toolbar);

    // ── 生成栏（行2）──
    const genBar = document.createElement('div');
    Object.assign(genBar.style, { display: 'flex', gap: '8px', padding: '8px 16px', alignItems: 'center', borderBottom: `1px solid ${C.cardBdr}`, flexWrap: 'wrap' });
    genBar.innerHTML = [
      `<span style="font-size:12px;color:${C.section};font-weight:600;flex-shrink:0;">🗺️ 生成:</span>`,
      _input('me-scene-desc', '场景描述（村庄、酒馆、树林...）', 200),
      _input('me-world-id', '世界ID', 100),
      _btn('me-gen-ground', '🧱', '铺满全图', 'rgba(255,200,80,0.15)', '#8a6a20', 'rgba(255,200,80,0.35)'),
      `<span style="font-size:11px;color:${C.muted};">种子:</span>`,
      `<input id="me-tile-seed" type="number" value="42" min="0" max="99999" style="background:${C.inputBg};border:1.5px solid rgba(255,200,100,0.4);border-radius:8px;color:${C.text};padding:4px 8px;font-size:12px;font-family:${FONT};outline:none;width:70px;">`,
      _btn('me-gen-prefabs', '🏭', '生产素材库', 'rgba(200,160,255,0.15)', '#8a5ab5', 'rgba(200,160,255,0.35)'),
      _btn('me-gen-building', '🗺️', '铺满地图', 'rgba(120,180,255,0.15)', '#4a7ab5', 'rgba(120,180,255,0.35)'),
      _btn('me-regen-interiors', '🏠', '重新生成室内', 'rgba(255,160,100,0.15)', '#8a5030', 'rgba(255,160,100,0.35)'),
      _btn('me-reset-world', '🔄', '重置世界', 'rgba(255,80,80,0.15)', '#aa3030', 'rgba(255,80,80,0.35)'),
      `<span id="me-prefab-count" style="font-size:11px;color:${C.muted};">素材库: 建筑0 物件0</span>`,
    ].join('');
    el.appendChild(genBar);

    // ── 状态栏 ──
    const statusBar = document.createElement('div');
    statusBar.id = 'me-status';
    Object.assign(statusBar.style, { padding: '4px 16px', fontSize: '12px', color: C.muted, borderBottom: `1px solid ${C.cardBdr}`, flexShrink: '0', minHeight: '22px' });
    statusBar.textContent = '① 铺满全图（瓦片底层）  ② 生产素材库（可多次）  ③ 铺满地图（一键完成）';
    el.appendChild(statusBar);

    // ── Canvas + 调试面板 ──
    const mainRow = document.createElement('div');
    Object.assign(mainRow.style, { flex: '1', display: 'flex', overflow: 'hidden' });

    const canvasWrap = document.createElement('div');
    Object.assign(canvasWrap.style, { flex: '1', overflow: 'hidden', position: 'relative', background: 'rgba(245,250,247,1)' });
    const canvas = document.createElement('canvas');
    canvas.id = 'me-canvas';
    canvas.width = CHUNK_W; canvas.height = CHUNK_H;
    Object.assign(canvas.style, { width: '100%', height: '100%', objectFit: 'contain', imageRendering: 'pixelated', cursor: 'crosshair' });
    canvasWrap.appendChild(canvas);
    mainRow.appendChild(canvasWrap);

    // ── 调试面板 ──
    const debugPanel = document.createElement('div');
    Object.assign(debugPanel.style, { width: '220px', flexShrink: '0', borderLeft: `1px solid ${C.cardBdr}`, display: 'flex', flexDirection: 'column', background: 'rgba(255,255,255,0.4)', fontFamily: FONT, overflow: 'hidden' });
    debugPanel.innerHTML = [
      `<div style="padding:4px 8px;border-bottom:1px solid ${C.cardBdr};font-weight:600;color:${C.section};font-size:11px;">📋 调试日志</div>`,
      `<pre id="me-debug" style="margin:0;padding:6px 8px;white-space:pre-wrap;word-break:break-all;font-size:9px;flex:1;overflow-y:auto;background:transparent;line-height:1.5;">-</pre>`,
    ].join('');
    mainRow.appendChild(debugPanel);
    el.appendChild(mainRow);

    // ── DOM 引用 ──
    _els = {
      worldSelect: toolbar.querySelector('#me-world-select'),
      charSelect:  toolbar.querySelector('#me-char-select'),
      canvas, status: statusBar,
      debug: debugPanel.querySelector('#me-debug'),
      sceneDesc: genBar.querySelector('#me-scene-desc'),
      worldId:   genBar.querySelector('#me-world-id'),
      prefabCount: genBar.querySelector('#me-prefab-count'),
    };

    // ── 鼠标交互 ──
    canvas.addEventListener('mousedown', e => {
      if (e.button === 1) { e.preventDefault(); viewport.isPanning = true; viewport.lastMx = e.clientX; viewport.lastMy = e.clientY; canvas.style.cursor = 'grabbing'; }
      if (e.button === 1) return;
      if (state.editingCollision) {
        if (e.button === 0) { _collisionDrawing = true; _paintCollision(e, true); }
        if (e.button === 2) { _collisionErasing = true; _paintCollision(e, false); }
      }
    });
    canvas.addEventListener('mousemove', e => {
      if (viewport.isPanning) { viewport.panX += e.clientX - viewport.lastMx; viewport.panY += e.clientY - viewport.lastMy; viewport.lastMx = e.clientX; viewport.lastMy = e.clientY; }
      if (_collisionDrawing) _paintCollision(e, true);
      if (_collisionErasing) _paintCollision(e, false);
    });
    const _endPan = () => { if (viewport.isPanning) { viewport.isPanning = false; if (_els.canvas) _els.canvas.style.cursor = 'crosshair'; } };
    canvas.addEventListener('mouseup', e => {
      if (e.button === 1) _endPan();
      if (e.button === 0) _collisionDrawing = false;
      if (e.button === 2) _collisionErasing = false;
    });
    canvas.addEventListener('mouseleave', () => { _endPan(); _collisionDrawing = false; _collisionErasing = false; });
    canvas.addEventListener('auxclick', e => { if (e.button === 1) e.preventDefault(); });
    canvas.addEventListener('wheel', e => {
      e.preventDefault();
      const oldZoom = viewport.zoom;
      const zoomFactor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      viewport.zoom = Math.max(0.2, Math.min(10, oldZoom * zoomFactor));
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left, my = e.clientY - rect.top;
      viewport.panX = mx - (mx - viewport.panX) * (viewport.zoom / oldZoom);
      viewport.panY = my - (my - viewport.panY) * (viewport.zoom / oldZoom);
    }, { passive: false });
    canvas.addEventListener('contextmenu', e => e.preventDefault());
    canvas.onclick = e => _onCanvasClick(e);

    // ── 碰撞编辑状态 ──
    let _collisionDrawing = false, _collisionErasing = false;

    // ── 事件绑定 ──
    toolbar.querySelector('#me-load-btn').onclick = () => _loadWorld();
    toolbar.querySelector('#me-clear-btn').onclick = () => _clearCanvas();
    toolbar.querySelector('#me-export-btn').onclick = () => _exportMap();

    const editCollBtn = toolbar.querySelector('#me-edit-collision');
    editCollBtn.onclick = () => {
      state.editingCollision = !state.editingCollision;
      if (state.editingCollision) {
        state.showCollision = true;
        editCollBtn.style.background = 'rgba(255,100,100,0.35)';
        editCollBtn.textContent = '✏️ 编辑中...';
        _setStatus('碰撞编辑模式：左键添加，右键删除');
      } else {
        editCollBtn.style.background = 'rgba(255,100,100,0.1)';
        editCollBtn.textContent = '✏️ 编辑碰撞';
        _setStatus('退出碰撞编辑');
      }
    };
    toolbar.querySelector('#me-show-collision').onchange = e => { state.showCollision = e.target.checked; };
    toolbar.querySelector('#me-show-bbox').onchange = e => { state.showBboxes = e.target.checked; };
    _els.charSelect.onchange = e => _loadCharacter(e.target.value);
    const charSizeSlider = toolbar.querySelector('#me-char-size');
    const charSizeVal    = toolbar.querySelector('#me-char-size-val');
    charSizeSlider.oninput = e => { state.charSize = parseInt(e.target.value, 10); charSizeVal.textContent = state.charSize; };

    genBar.querySelector('#me-gen-ground').onclick = () => _genAllTileGrounds();
    genBar.querySelector('#me-gen-prefabs').onclick = () => _genPrefabLibrary();
    genBar.querySelector('#me-gen-building').onclick = () => _genBuildingForTarget();
    genBar.querySelector('#me-regen-interiors').onclick = () => _regenInteriors();
    genBar.querySelector('#me-reset-world').onclick = () => _resetWorld();
    genBar.querySelector('#me-tile-seed').oninput = e => { const v = parseInt(e.target.value, 10); if (!isNaN(v)) state.tileSeed = v; };

    window.addEventListener('keydown', _onKeyDown);
    window.addEventListener('keyup', _onKeyUp);
    window.addEventListener('error', ev => _log(`❌ JS错误: ${ev.message}`));
    window.addEventListener('unhandledrejection', ev => _log(`❌ Promise: ${ev.reason?.message || ev.reason}`));
  }

  // ══════════════════════════════════════════════════════════════
  // 渲染循环
  // ══════════════════════════════════════════════════════════════

  function _startLoop() {
    let last = 0;
    const loop = (now) => {
      const dt = last ? Math.min((now - last) / 1000, 0.05) : 0;
      last = now;
      _updateCharacter(dt);
      const canvas = _els.canvas;
      if (canvas) {
        const ctx = canvas.getContext('2d');
        const rect = canvas.getBoundingClientRect();
        const dpr = window.devicePixelRatio || 1;
        const targetW = Math.round(rect.width * dpr);
        const targetH = Math.round(rect.height * dpr);
        if (targetW > 0 && targetH > 0 && (canvas.width !== targetW || canvas.height !== targetH)) {
          canvas.width = targetW; canvas.height = targetH;
        }
        if (canvas.width > 0 && canvas.height > 0) {
          _renderInfo = Renderer.render(ctx, canvas.width, canvas.height, state, character, now, viewport, _chunkMgr);
        }
      }
      _animFrame = requestAnimationFrame(loop);
    };
    _animFrame = requestAnimationFrame(loop);
  }

  // ══════════════════════════════════════════════════════════════
  // 角色控制
  // ══════════════════════════════════════════════════════════════

  function _onKeyDown(e) {
    if (!e.key) return;
    const k = e.key.toLowerCase();
    if ('wasd'.includes(k) || ['arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) { keys[k] = true; e.preventDefault(); }
    if (k === 'e') { e.preventDefault(); _onInteract(); }
  }
  function _onKeyUp(e) { if (e.key) keys[e.key.toLowerCase()] = false; }

  function _updateCharacter(dt) {
    if (!character) return;
    let dx = 0, dy = 0;
    if (keys['w'] || keys['arrowup'])    dy = -1;
    if (keys['s'] || keys['arrowdown'])  dy =  1;
    if (keys['a'] || keys['arrowleft'])  dx = -1;
    if (keys['d'] || keys['arrowright']) dx =  1;
    character.moving = dx !== 0 || dy !== 0;
    if (Math.abs(dx) > Math.abs(dy)) character.facing = dx > 0 ? 'right' : 'left';
    else if (dy !== 0) character.facing = dy > 0 ? 'down' : 'up';

    // ── 室内移动（独立坐标系，范围 640×480）──
    if (state.interior) {
      const INTERIOR_W = 640, INTERIOR_H = 480;
      if (!('charX' in state.interior)) {
        state.interior.charX = INTERIOR_W / 2;
        state.interior.charY = INTERIOR_H - 60;
      }
      if (character.moving) {
        const len = Math.hypot(dx, dy) || 1;
        const step = 140 * dt;
        const meta = state.interior.meta;
        const newX = state.interior.charX + (dx / len) * step;
        const newY = state.interior.charY + (dy / len) * step;
        const _blocked = (x, y) => {
          if (!meta?.collision) return false;
          const gx = Math.floor(x / meta.tileSize);
          const gy = Math.floor(y / meta.tileSize);
          if (gx < 0 || gy < 0 || gx >= meta.gridW || gy >= meta.gridH) return true;
          return meta.collision[gy * meta.gridW + gx] === 1;
        };
        state.interior.charX = _blocked(newX, state.interior.charY) ? state.interior.charX
          : Math.max(20, Math.min(INTERIOR_W - 20, newX));
        state.interior.charY = _blocked(state.interior.charX, newY) ? state.interior.charY
          : Math.max(40, Math.min(INTERIOR_H - 10, newY));
      }
      return;
    }

    // ── 室外移动 ──
    if (!character.moving) {
      // 检测靠近建筑（即使静止也要检测）
      _checkNearBuilding();
      return;
    }
    const len = Math.hypot(dx, dy) || 1;
    const step = 140 * dt;
    const CHAR_R = 10;
    const moveX = (dx / len) * step;
    const moveY = (dy / len) * step;

    const testX = character.x + moveX;
    if (_chunkMgr.isInvisibleWall(testX, character.y) || _checkChunkedCollision(testX, character.y, CHAR_R)) {
      character.x = character.x;
    } else {
      character.x = testX;
    }
    const testY = character.y + moveY;
    if (_chunkMgr.isInvisibleWall(character.x, testY) || _checkChunkedCollision(character.x, testY, CHAR_R)) {
      character.y = character.y;
    } else {
      character.y = testY;
    }
    // 角色限制在已加载区域内（隐形墙机制已处理）
    if (character.x < 16) character.x = 16;
    if (character.y < 16) character.y = 16;

    // ── 窗口加载：检测角色是否接近当前活跃区域的边缘，按需扩展 ──
    _checkEdgeExpansion();
    _checkNearBuilding();
  }

  /**
   * 窗口加载模式：只允许向初始 3×3 外扩展最多 1 格（最大 5×5）
   * 同一时间最多 1 个区块在生成中
   */
  function _checkEdgeExpansion() {
    if (!character || !_chunkMgr?.generateChunkOnDemand) return;
    if (_expandingChunks.size >= 1) return;

    const charCol = Math.floor(character.x / CHUNK_W);
    const charRow = Math.floor(character.y / CHUNK_H);

    // 限制：初始 0-2，向外最多扩展 1 格 → col/row 范围 -1 到 3
    const MAX_EXPAND = 3; // 最大 col/row
    const MIN_EXPAND = 0; // 最小 col/row（暂不支持负坐标区块，避免路径问题）

    // 只检查角色当前区块和直接相邻 4 方向
    const checks = [
      [charCol, charRow],
      [charCol + 1, charRow],
      [charCol - 1, charRow],
      [charCol, charRow + 1],
      [charCol, charRow - 1],
    ];

    for (const [c, r] of checks) {
      if (c < MIN_EXPAND || r < MIN_EXPAND || c > MAX_EXPAND || r > MAX_EXPAND) continue;
      const key = `${c}_${r}`;
      const chunk = _chunkMgr.getChunk(c, r);
      if (chunk && (chunk.status === 'ready' || chunk.status === 'generating')) continue;
      if (_expandingChunks.has(key)) continue;

      _expandingChunks.add(key);
      _log(`🌍 加载区块 [${c},${r}]...`);
      _chunkMgr.generateChunkOnDemand(c, r, _log).then(() => {
        _expandingChunks.delete(key);
      }).catch(e => {
        // 失败后不从 set 中删除，避免无限重试
        _log(`⚠️ [${c},${r}] 失败: ${e.message}`);
      });
      return; // 一帧只触发一个
    }
  }

  function _checkNearBuilding() {
    const INTERACT_DIST = 80;
    let nearBld = null;
    for (const obj of _chunkMgr.getGlobalObjects()) {
      // 只对真正的建筑触发进入，排除树/灌木/干草等被误判为 building 的大型物件
      if (obj.type !== 'building') continue;
      if (obj.subtype && obj.subtype !== 'building') continue;
      const [bx, by, bw, bh] = obj.bbox;
      const doorX = bx + bw / 2;
      const doorY = by + bh;
      const ddx = character.x - doorX, ddy = character.y - doorY;
      if (Math.abs(ddx) < INTERACT_DIST && Math.abs(ddy) < INTERACT_DIST) {
        nearBld = obj; break;
      }
    }
    state.nearBuilding = nearBld || null;
  }

  function _checkChunkedCollision(cx, cy, r) {
    if (!_chunkMgr) return false;
    const checkPoints = [[cx, cy], [cx - r, cy], [cx + r, cy], [cx, cy - r * 0.5], [cx - r * 0.7, cy - r * 0.3], [cx + r * 0.7, cy - r * 0.3]];
    for (const [px, py] of checkPoints) {
      const col = Math.floor(px / CHUNK_W), row = Math.floor(py / CHUNK_H);
      const chunk = _chunkMgr.getChunk(col, row);
      if (!chunk || chunk.status !== 'ready' || !chunk.collision) continue;
      const gx = Math.floor((px - col * CHUNK_W) / COL_TILE);
      const gy = Math.floor((py - row * CHUNK_H) / COL_TILE);
      if (gx < 0 || gx >= COL_GW || gy < 0 || gy >= COL_GH) continue;
      if (chunk.collision[gy * COL_GW + gx] === 1) return true;
    }
    return false;
  }

  // ══════════════════════════════════════════════════════════════
  // E 键交互：进入/离开建筑
  // ══════════════════════════════════════════════════════════════

  async function _onInteract() {
    if (!character) return;

    // 室内 → 离开
    if (state.interior) {
      state.interior = null;
      state.nearBuilding = null;
      _setStatus('✅ 已回到室外');
      return;
    }

    // 室外 → 靠近建筑门口时进入
    if (!state.nearBuilding) return;
    const bld = state.nearBuilding;

    // 检查室内是否已生成（文件是否存在）
    if (!bld.interiorFile) {
      _setStatus(`⚠️ 该建筑暂无室内（需先点「铺满地图」生成）`);
      return;
    }
    const invoke = window.__TAURI__?.core?.invoke?.bind(window.__TAURI__.core);
    if (invoke) {
      try { await invoke('read_asset_binary', { path: bld.interiorFile }); }
      catch { _setStatus(`⏳ 室内正在后台生成中，请稍候...`); return; }
    }

    _setStatus(`🏠 进入 ${bld.name || '建筑'}...`);

    // 先进入（显示加载中），角色初始在门口底部中心
    state.interior = { canvas: null, objects: [], buildingName: bld.name || '建筑', charX: 320, charY: 420 };

    // 后台加载三层数据：背景层 + 物件层（带切片）+ meta（碰撞）
    try {
      const invoke = window.__TAURI__?.core?.invoke?.bind(window.__TAURI__.core);
      if (!invoke) throw new Error('Tauri invoke 不可用');

      const loadImg = async (path) => {
        const bytes = await invoke('read_asset_binary', { path });
        const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
        const url = URL.createObjectURL(blob);
        const img = await _loadImage(url);
        URL.revokeObjectURL(url);
        const c = document.createElement('canvas');
        c.width = img.naturalWidth || img.width;
        c.height = img.naturalHeight || img.height;
        c.getContext('2d').drawImage(img, 0, 0);
        return c;
      };

      // 1. 背景层（地板+墙）
      if (bld.interiorFile) {
        try {
          state.interior.canvas = await loadImg(bld.interiorFile);
        } catch { _log(`⚠️ 室内背景未就绪，等待后台生成`); }
      }

      // 2. 物件层（洋红底 → 去背 → BFS切割）
      if (bld.interiorObjFile) {
        try {
          const objCanvas = await loadImg(bld.interiorObjFile);
          const dataUrl = objCanvas.toDataURL('image/png');
          const result = await ImageProcessor.process(dataUrl, { minSize: 20 });
          // ImageProcessor.sliceObjects 返回的 bbox 是 MAP_W=960, MAP_H=640 坐标系
          // 需要缩放到室内 640×480 坐标系
          const sx = 640 / 960;
          const sy = 480 / 640;
          state.interior.objects = result.objects.map(o => ({
            ...o,
            bbox: [o.bbox[0] * sx, o.bbox[1] * sy, o.bbox[2] * sx, o.bbox[3] * sy],
            sortY: o.sortY * sy,
          }));
        } catch (e) { _log(`⚠️ 室内物件加载失败: ${e.message}`); }
      }

      // 3. 碰撞 meta（如果没有 meta 文件，生成默认墙碰撞）
      if (bld.interiorMetaFile) {
        try {
          const metaText = await invoke('read_asset_file', { path: bld.interiorMetaFile });
          state.interior.meta = JSON.parse(metaText);
        } catch {
          // meta 还没生成，用默认四周墙碰撞
          _log(`⚠️ 室内meta未就绪，使用默认墙碰撞`);
          const GW = 80, GH = 60;
          const collision = new Array(GW * GH).fill(0);
          for (let gx = 0; gx < GW; gx++)
            for (let gy = 0; gy < 8; gy++) collision[gy * GW + gx] = 1;
          for (let gy = 0; gy < GH; gy++) {
            collision[gy * GW + 0] = 1; collision[gy * GW + 1] = 1;
            collision[gy * GW + GW - 1] = 1; collision[gy * GW + GW - 2] = 1;
          }
          state.interior.meta = { gridW: GW, gridH: GH, tileSize: 8, collision };
        }
      } else {
        // 无 meta 路径也给默认碰撞
        const GW = 80, GH = 60;
        const collision = new Array(GW * GH).fill(0);
        for (let gx = 0; gx < GW; gx++)
          for (let gy = 0; gy < 8; gy++) collision[gy * GW + gx] = 1;
        for (let gy = 0; gy < GH; gy++) {
          collision[gy * GW + 0] = 1; collision[gy * GW + 1] = 1;
          collision[gy * GW + GW - 1] = 1; collision[gy * GW + GW - 2] = 1;
        }
        state.interior.meta = { gridW: GW, gridH: GH, tileSize: 8, collision };
      }

      _setStatus(`✅ 已进入 ${bld.name || '建筑'}，按 E 离开`);
    } catch (e) {
      _setStatus(`❌ 室内加载失败: ${e.message}`);
      _log(`❌ 室内加载: ${e.message}`);
    }
  }

  // ══════════════════════════════════════════════════════════════
  // 生成操作
  // ══════════════════════════════════════════════════════════════

  async function _genAllTileGrounds() {
    if (!TilesetLoader) { _setStatus('⚠️ TilesetLoader 未加载'); return; }
    const wid = _getWorldId();
    if (!_chunkMgr.getWorldId()) {
      const desc = _els.sceneDesc?.value.trim() || 'world';
      _chunkMgr.init(desc, wid);
      state.worldId = wid;
    }
    _chunkMgr.setTileSeed(state.tileSeed);
    _log(`铺满全图 seed=${state.tileSeed}`);
    try {
      const t0 = Date.now();
      await _chunkMgr.generateAllTileGrounds(state.tileSeed, msg => { _setStatus(msg); _log(msg); });
      if (!character && _els.charSelect?.value) await _loadCharacter(_els.charSelect.value);
      if (character) { character.x = 1 * CHUNK_W + CHUNK_W / 2; character.y = 1 * CHUNK_H + CHUNK_H / 2; }
      _log(`✅ 底层完成 耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      _setStatus(`✅ 瓦片底层已铺满（seed=${state.tileSeed}）— 请「生产素材库」后再生成区块`);
    } catch (e) {
      _setStatus(`❌ 底层生成失败: ${e.message}`);
      _log(`❌ ${e.message}`);
    }
  }

  // 手动点「生成建筑+组件」按钮：对角色所在区块操作
  async function _genPrefabLibrary() {
    const desc = _els.sceneDesc?.value.trim();
    if (!desc) { _setStatus('⚠️ 请先输入场景描述'); return; }
    if (!_chunkMgr.getWorldId()) {
      const wid = _getWorldId();
      _chunkMgr.init(desc, wid);
      state.worldId = wid;
    }
    _log(`生产素材库 desc="${desc}"`);
    try {
      const t0 = Date.now();
      const result = await _chunkMgr.generatePrefabLibrary(desc, msg => { _setStatus(msg); _log(msg); });
      _updatePrefabCount();
      _log(`✅ 素材库生产完成 耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s 新增建筑${result.buildings} 物件${result.props}`);
    } catch (e) {
      _setStatus(`❌ 素材库生产失败: ${e.message}`);
      _log(`❌ ${e.message}`);
    }
  }

  function _updatePrefabCount() {
    const pool = _chunkMgr?.getPrefabPool?.();
    if (_els.prefabCount && pool) {
      _els.prefabCount.textContent = `素材库: 建筑${pool.buildings.length} 物件${pool.props.length}`;
    }
  }

  async function _genBuildingForTarget() {
    const pool = _chunkMgr?.getPrefabPool?.();
    if (!pool || (pool.buildings.length === 0 && pool.props.length === 0)) {
      _setStatus('⚠️ 素材库为空，请先点「生产素材库」'); return;
    }
    if (!_chunkMgr.getWorldId()) {
      const desc = _els.sceneDesc?.value.trim() || 'world';
      const wid = _getWorldId();
      _chunkMgr.init(desc, wid);
      state.worldId = wid;
    }
    _log(`铺满地图（全局撒点）`);
    try {
      const t0 = Date.now();
      const total = await _chunkMgr.generateFullMap(msg => { _setStatus(msg); _log(msg); });
      _log(`✅ 铺满完成 ${total} 个物件 耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    } catch (e) {
      _setStatus(`❌ 铺满失败: ${e.message}`);
      _log(`❌ ${e.message}`);
    }
  }

  /**
   * 重置世界：删除当前世界所有区块文件，重新开始
   */
  async function _resetWorld() {
    const wid = _chunkMgr?.getWorldId?.();
    if (!wid) { _setStatus('⚠️ 请先选择世界'); return; }
    if (!confirm(`确定重置世界 "${wid}" 吗？\n将删除所有区块数据（保留预制体素材库），需要重新「铺满全图」+「铺满地图」。`)) return;

    const fs = window.__TAURI__?.fs;
    const invoke = window.__TAURI__?.core?.invoke?.bind(window.__TAURI__.core);
    if (!fs || !invoke) { _setStatus('⚠️ 文件系统不可用'); return; }

    _log(`🔄 重置世界 ${wid}...`);
    const dir = `characters/_game-assets/_big_maps/${wid}`;

    // 删除所有 chunk 文件和 tilemap/map_data
    try {
      const filesToDelete = [
        'tilemap.json', 'map_data.json', 'map_meta.json',
      ];
      // 删除已知文件
      for (const f of filesToDelete) {
        try { await fs.remove(`${dir}/${f}`, { baseDir: 11 }); } catch {}
      }
      // 删除所有 chunk_* 文件
      try {
        const entries = await fs.readDir(dir, { baseDir: 11 });
        for (const entry of entries) {
          if (entry.name?.startsWith('chunk_')) {
            try { await fs.remove(`${dir}/${entry.name}`, { baseDir: 11 }); } catch {}
          }
        }
      } catch {}
      // 删除 interiors 目录
      try { await fs.removeDir(`${dir}/interiors`, { baseDir: 11, recursive: true }); } catch {}
    } catch (e) {
      _log(`⚠️ 删除文件失败: ${e.message}`);
    }

    // 重建 ChunkManager
    _chunkMgr = ChunkManager.createChunkManager({ ImageProcessor, MapGenerator, TilesetLoader, Placement });
    _chunkMgr.init(_els.sceneDesc?.value || '', wid);
    _chunkMgr.setTileSeed(state.tileSeed);
    // 重新加载预制体池（保留）
    await _chunkMgr.loadPrefabPool?.();
    _expandingChunks.clear();

    if (character) { character.x = CHUNK_W * 1.5; character.y = CHUNK_H * 1.5; }
    _setStatus(`✅ 世界 "${wid}" 已重置，请重新「铺满全图」→「铺满地图」`);
    _log(`✅ 重置完成`);
    _updatePrefabCount();
  }

  async function _regenInteriors() {
    const wid = _chunkMgr?.getWorldId?.();
    if (!wid) { _setStatus('⚠️ 请先铺满地图'); return; }
    const fs = window.__TAURI__?.fs;
    if (!fs) { _setStatus('⚠️ 文件系统不可用'); return; }
  const interiorDir = `characters/_game-assets/_big_maps/${wid}/interiors`;
    _setStatus('🗑 清除旧室内文件...');
    _log('重新生成室内：清除旧文件');
    try {
      const entries = await fs.readDir(interiorDir, { baseDir: 11 }).catch(() => []);
      for (const entry of entries) {
        const name = entry.name || '';
        if (name.endsWith('_bg.png') || name.endsWith('_obj.png') || name.endsWith('_meta.json')) {
          await fs.remove(`${interiorDir}/${name}`, { baseDir: 11 }).catch(() => {});
        }
      }
      _log(`已清除 ${entries.length} 个旧室内文件`);
    } catch (e) {
      _log(`⚠️ 清除失败（可忽略）: ${e.message}`);
    }
    // 直接触发室内后台生成（不重新撒点，使用当前已有建筑）
    _setStatus('🏠 启动后台室内生成...');
    _chunkMgr.regenerateInteriors(msg => { _setStatus(msg); _log(msg); });
    _log('✅ 室内后台生成已启动');
  }

  // 统一的区块生成入口（纯代码撒点，不需要 desc 参数）
  async function _triggerBuildingGenerate(col, row) {
    _log(`生成区块 [${col},${row}]`);
    try {
      const t0 = Date.now();
      await _chunkMgr.generateTileModeBuilding(col, row, msg => { _setStatus(msg); _log(msg); });
      _log(`✅ 区块 [${col},${row}] 完成 耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    } catch (e) {
      _setStatus(`❌ 区块 [${col},${row}] 失败: ${e.message}`);
      _log(`❌ [${col},${row}] ${e.message}`);
    }
  }

  // ══════════════════════════════════════════════════════════════
  // Canvas 点击
  // ══════════════════════════════════════════════════════════════

  function _onCanvasClick(e) {
    if (!_els.canvas || !_renderInfo || e.button !== 0 || state.editingCollision) return;
    const [mx, my] = _canvasToWorld(e);
    const col = Math.floor(mx / CHUNK_W), row = Math.floor(my / CHUNK_H);
    if (col < 0 || row < 0) return; // 只防止负坐标，不限制上界

    // canvas 点击只做角色传送，地图生成通过工具栏按钮操作
    if (character) { character.x = mx; character.y = my; }
  }

  // ══════════════════════════════════════════════════════════════
  // 碰撞编辑
  // ══════════════════════════════════════════════════════════════

  function _paintCollision(e, add) {
    if (!state.editingCollision || !_els.canvas || !_renderInfo) return;
    const [mx, my] = _canvasToWorld(e);
    const col = Math.floor(mx / CHUNK_W), row = Math.floor(my / CHUNK_H);
    const chunk = _chunkMgr.getChunk(col, row);
    if (!chunk || chunk.status !== 'ready') return;
    if (!chunk.collision) chunk.collision = new Array(COL_GW * COL_GH).fill(0);
    const gx = Math.floor((mx - col * CHUNK_W) / COL_TILE);
    const gy = Math.floor((my - row * CHUNK_H) / COL_TILE);
    if (gx >= 0 && gx < COL_GW && gy >= 0 && gy < COL_GH) {
      chunk.collision[gy * COL_GW + gx] = add ? 1 : 0;
    }
  }

  // ══════════════════════════════════════════════════════════════
  // 加载 / 保存 / 导出
  // ══════════════════════════════════════════════════════════════

  async function _loadSelects() {
    const debugLines = [];
    try {
      const fs = window.__TAURI__?.fs;
      const invoke = window.__TAURI__?.core?.invoke?.bind(window.__TAURI__.core);
      if (!fs?.readDir || !invoke) { _log('❌ Tauri fs/invoke 不可用'); return; }

      const worldSel = _els.worldSelect;
      if (worldSel) {
        await fs.mkdir(MAPS_DIR, { baseDir: 11, recursive: true }).catch(() => {});
        const opts = [];
        const mapEntries = await fs.readDir(MAPS_DIR, { baseDir: 11 }).catch(() => []);
        for (const entry of mapEntries) {
          const name = entry.name || '';
          if (!name || name.startsWith('.')) continue;
          try {
            await invoke('read_asset_file', { path: `${MAPS_DIR}/${name}/map_meta.json` });
            opts.push(`<option value="${name}">${name}</option>`);
            debugLines.push(`✅ ${name}`);
          } catch { debugLines.push(`⬜ ${name} (无meta)`); }
        }
        worldSel.innerHTML = opts.join('') || '<option value="">无可用地图</option>';
        debugLines.push(`地图总计: ${opts.length}`);
      }

      const charSel = _els.charSelect;
      if (charSel) {
        const opts = ['<option value="">无</option>'];
        const entries = await fs.readDir('characters/_game-assets', { baseDir: 11 }).catch(() => []);
        for (const entry of entries) {
          const name = entry.name || '';
          if (!name || name.startsWith('_') || name.startsWith('.')) continue;
          try {
            const t = await invoke('read_asset_file', { path: `characters/_game-assets/${name}/metadata.json` });
            const m = JSON.parse(t);
            if (m.frameWidth) opts.push(`<option value="${name}">${m.name || name}</option>`);
          } catch {}
        }
        charSel.innerHTML = opts.join('');
        debugLines.push(`角色总计: ${opts.length - 1}`);
      }
    } catch (err) { debugLines.push(`❌ ${err.message}`); }
    for (const l of debugLines) _log(l);
  }

  function _clearCanvas() {
    state.worldId = null;
    state.objects = []; state.collision = null; state.selectedObjId = null;
    character = null;
    viewport.panX = 0; viewport.panY = 0; viewport.zoom = 1;
    _chunkMgr = ChunkManager.createChunkManager({ ImageProcessor, MapGenerator, TilesetLoader, Placement });
    _setStatus('画布已清空');
    _log('画布已清空');
  }

  async function _loadWorld() {
    const worldId = _els.worldSelect?.value;
    if (!worldId) return;
    _setStatus('加载中...');
    _log(`加载世界: ${worldId}`);
    // 切换世界时始终重建 ChunkManager，避免旧世界状态（路网/物件等）残留
    _chunkMgr = ChunkManager.createChunkManager({ ImageProcessor, MapGenerator, TilesetLoader, Placement });
    const success = await _chunkMgr.loadMeta(worldId);
    if (!success) { _setStatus('❌ 加载 map_meta.json 失败'); return; }
    state.worldId = worldId;
    if (_els.sceneDesc) _els.sceneDesc.value = _chunkMgr.getScene() || '';
    if (_els.worldId) _els.worldId.value = worldId;

    const grid = _chunkMgr.getGrid();
    let loaded = 0;
    for (const key of Object.keys(grid)) {
      const chunk = grid[key];
      if (chunk.status === 'ready') {
        if (await _chunkMgr.loadChunkImages(chunk.col, chunk.row)) loaded++;
      }
    }
    if (character) { character.x = 1 * CHUNK_W + CHUNK_W / 2; character.y = 1 * CHUNK_H + CHUNK_H / 2; }
    _setStatus(`✅ 地图已加载，${loaded} 个区块就绪`);
    _log(`加载完成: ${loaded} 个区块`);
    _updatePrefabCount();  // 更新素材库显示（loadMeta 时已自动加载 prefabPool）
  }

  async function _exportMap() {
    try { await _chunkMgr.exportMapData(); _setStatus('✅ map_data.json 已导出'); }
    catch (e) { _setStatus(`❌ ${e.message}`); }
  }

  async function _loadCharacter(charId) {
    if (!charId) { character = null; return; }
    _setStatus(`加载角色 ${charId}...`);
    try {
      const invoke = window.__TAURI__?.core?.invoke?.bind(window.__TAURI__.core);
      const metaText = await invoke('read_asset_file', { path: `characters/_game-assets/${charId}/metadata.json` });
      const meta = JSON.parse(metaText);
      const bytes = await invoke('read_asset_binary', { path: `characters/_game-assets/${charId}/spritesheet.png` });
      const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
      const dataUrl = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
      const img = await _loadImage(dataUrl);
      const spriteCanvas = document.createElement('canvas');
      spriteCanvas.width = img.naturalWidth || img.width; spriteCanvas.height = img.naturalHeight || img.height;
      spriteCanvas.getContext('2d').drawImage(img, 0, 0);
      character = { x: 1 * CHUNK_W + CHUNK_W / 2, y: 1 * CHUNK_H + CHUNK_H / 2, spritesheet: spriteCanvas, meta, frameW: meta.frameWidth, frameH: meta.frameHeight, facing: 'down', moving: false };
      _setStatus('✅ 角色已加载，WASD 移动');
    } catch (e) { _setStatus(`❌ 角色加载失败: ${e.message}`); }
  }

  // ══════════════════════════════════════════════════════════════
  // 工具函数
  // ══════════════════════════════════════════════════════════════

  function _getTargetChunk() {
    if (character) {
      const col = Math.floor(character.x / CHUNK_W);
      const row = Math.floor(character.y / CHUNK_H);
      return [Math.max(0, col), Math.max(0, row)];
    }
    return [1, 1];
  }

  function _getWorldId() {
    let id = _els.worldId?.value.trim();
    if (!id) {
      id = (_els.sceneDesc?.value.trim() || `map_${Date.now()}`).replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]/g, '_').slice(0, 30);
      if (_els.worldId) _els.worldId.value = id;
    }
    return id;
  }

  function _canvasToWorld(e) {
    const canvas = _els.canvas;
    const rect = canvas.getBoundingClientRect();
    const pixelX = (e.clientX - rect.left) * (canvas.width / rect.width);
    const pixelY = (e.clientY - rect.top) * (canvas.height / rect.height);
    if (_renderInfo?.totalScale) {
      return [(pixelX - _renderInfo.ox) / _renderInfo.totalScale, (pixelY - _renderInfo.oy) / _renderInfo.totalScale];
    }
    const { scale, ox, oy } = _renderInfo || { scale: 1, ox: 0, oy: 0 };
    return [((pixelX - viewport.panX) / viewport.zoom - ox) / scale, ((pixelY - viewport.panY) / viewport.zoom - oy) / scale];
  }

  function _setStatus(msg) { if (_els.status) _els.status.textContent = msg; }
  function _loadImage(src) { return new Promise((res, rej) => { const img = new Image(); img.onload = () => res(img); img.onerror = () => rej(new Error('图片加载失败')); img.src = src; }); }
}
