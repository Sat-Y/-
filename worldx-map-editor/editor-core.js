/**
 * editor-core.js — 瓦片地图编辑器主控
 *
 * 职责：
 *   1. 模式状态机（编辑层切换 / 走动测试 / 室内）
 *   2. 事件总线（pub/sub 解耦模块通信）
 *   3. Undo/Redo 历史栈（Command pattern）
 *   4. 协调 UI ↔ MapStore ↔ Renderer 数据流
 */

// ═══════════════════════════════════════════════════════
// 常量
// ═══════════════════════════════════════════════════════

export const TILE_SIZE = 32;
export const GRID_W = 480;
export const GRID_H = 270;
export const MAP_PX_W = GRID_W * TILE_SIZE; // 15360
export const MAP_PX_H = GRID_H * TILE_SIZE; // 8640

export const MODE = {
  EDIT_GROUND: 'edit_ground',
  EDIT_DECORATION: 'edit_decoration',
  EDIT_OBJECT: 'edit_object',
  EDIT_STRUCTURE: 'edit_structure',
  WALK_TEST: 'walk_test',
  EDIT_INTERIOR: 'edit_interior',
};

export const TOOL = {
  BRUSH: 'brush',
  FILL: 'fill',
  ERASER: 'eraser',
  SELECT: 'select',
  EYEDROPPER: 'eyedropper',
  MOVE: 'move',
};

// ═══════════════════════════════════════════════════════
// 事件总线
// ═══════════════════════════════════════════════════════

export function createEventBus() {
  const listeners = {};

  return {
    on(event, fn) {
      if (!listeners[event]) listeners[event] = [];
      listeners[event].push(fn);
      return () => this.off(event, fn);
    },
    off(event, fn) {
      if (!listeners[event]) return;
      listeners[event] = listeners[event].filter(f => f !== fn);
    },
    emit(event, ...args) {
      if (!listeners[event]) return;
      for (const fn of listeners[event]) {
        try { fn(...args); } catch (e) { console.error(`[EventBus] ${event}:`, e); }
      }
    },
    clear() {
      for (const key of Object.keys(listeners)) delete listeners[key];
    },
  };
}

// ═══════════════════════════════════════════════════════
// Undo/Redo 历史管理
// ═══════════════════════════════════════════════════════

export function createHistory(maxSize = 200) {
  const stack = [];
  let index = -1;

  return {
    /** 推入一个操作 { do(), undo(), desc } */
    push(command) {
      // 丢弃 redo 分支
      stack.length = index + 1;
      stack.push(command);
      if (stack.length > maxSize) {
        stack.shift();
      } else {
        index++;
      }
    },
    undo() {
      if (index < 0) return null;
      const cmd = stack[index];
      cmd.undo();
      index--;
      return cmd;
    },
    redo() {
      if (index >= stack.length - 1) return null;
      index++;
      const cmd = stack[index];
      cmd.do();
      return cmd;
    },
    canUndo() { return index >= 0; },
    canRedo() { return index < stack.length - 1; },
    clear() { stack.length = 0; index = -1; },
    get length() { return stack.length; },
    get current() { return index; },
  };
}

// ═══════════════════════════════════════════════════════
// 调试日志
// ═══════════════════════════════════════════════════════

export function createLogger(maxLines = 150) {
  const lines = [];
  let onUpdate = null;

  function log(msg, category = 'info') {
    const ts = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    const entry = { ts, msg, category };
    lines.push(entry);
    if (lines.length > maxLines) lines.shift();
    if (onUpdate) onUpdate(lines);
  }

  return {
    log,
    info: (msg) => log(msg, 'info'),
    warn: (msg) => log(msg, 'warn'),
    error: (msg) => log(msg, 'error'),
    action: (msg) => log(msg, 'action'),
    ai: (msg) => log(msg, 'ai'),
    get lines() { return lines; },
    clear() { lines.length = 0; if (onUpdate) onUpdate(lines); },
    setUpdateHandler(fn) { onUpdate = fn; },
  };
}

// ═══════════════════════════════════════════════════════
// 编辑器主控
// ═══════════════════════════════════════════════════════

export function createEditorCore() {
  const bus = createEventBus();
  const history = createHistory();
  const logger = createLogger();

  let currentMode = MODE.EDIT_GROUND;
  let currentTool = TOOL.BRUSH;
  let selectedAssetId = null;
  let showGrid = true;
  let showCollision = false;

  const core = {
    bus,
    history,
    logger,

    // ── 模式管理 ──
    get mode() { return currentMode; },
    setMode(mode) {
      const prev = currentMode;
      currentMode = mode;
      bus.emit('mode:changed', { mode, prev });
      logger.info(`切换模式: ${mode}`);
    },

    // ── 工具管理 ──
    get tool() { return currentTool; },
    setTool(tool) {
      currentTool = tool;
      bus.emit('tool:changed', { tool });
    },

    // ── 选中素材 ──
    get selectedAsset() { return selectedAssetId; },
    setSelectedAsset(assetId) {
      selectedAssetId = assetId;
      bus.emit('asset:selected', { assetId });
    },

    // ── 显示选项 ──
    get showGrid() { return showGrid; },
    toggleGrid() { showGrid = !showGrid; bus.emit('display:changed'); return showGrid; },
    get showCollision() { return showCollision; },
    toggleCollision() { showCollision = !showCollision; bus.emit('display:changed'); return showCollision; },

    // ── Undo/Redo 快捷操作 ──
    undo() {
      const cmd = history.undo();
      if (cmd) {
        bus.emit('map:changed', { source: 'undo' });
        logger.action(`撤销: ${cmd.desc || '操作'}`);
      }
      return cmd;
    },
    redo() {
      const cmd = history.redo();
      if (cmd) {
        bus.emit('map:changed', { source: 'redo' });
        logger.action(`重做: ${cmd.desc || '操作'}`);
      }
      return cmd;
    },

    // ── 执行带历史的操作 ──
    execute(command) {
      command.do();
      history.push(command);
      bus.emit('map:changed', { source: 'edit' });
    },
  };

  return core;
}
