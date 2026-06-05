/**
 * ui/panel-left.js — 左侧素材面板
 *
 * 职责：
 *   1. 素材分类浏览（缩略图网格）
 *   2. 搜索过滤
 *   3. 工具选择（画笔/填充/橡皮/选区/吸管）
 *   4. [+导入] [+AI生成] 入口
 */

// 工具常量（与 editor-core.js TOOL 保持同步）
const TOOL = {
  BRUSH: 'brush',
  FILL: 'fill',
  TILE_FILL: 'tile_fill',
  ERASER: 'eraser',
  SELECT: 'select',
  EYEDROPPER: 'eyedropper',
  MOVE: 'move',
};

export function createPanelLeft(container, core, assetLibrary) {
  let _selectedCategory = null;
  let _searchQuery = '';
  let _el = null;

  function build() {
    _el = document.createElement('div');
    Object.assign(_el.style, {
      width: '220px',
      flexShrink: '0',
      display: 'flex',
      flexDirection: 'column',
      borderRight: '1px solid rgba(170,220,190,0.25)',
      background: 'rgba(255,255,255,0.5)',
      overflow: 'hidden',
      fontFamily: "'Microsoft YaHei', sans-serif",
      fontSize: '12px',
    });

    _el.innerHTML = `
      <div style="padding:8px;border-bottom:1px solid rgba(170,220,190,0.2);">
        <div style="font-weight:600;color:#5a7a6a;margin-bottom:6px;">🧱 工具</div>
        <div id="pal-tools" style="display:flex;gap:3px;flex-wrap:wrap;"></div>
      </div>
      <div style="padding:8px;border-bottom:1px solid rgba(170,220,190,0.2);">
        <input id="pal-search" type="text" placeholder="🔍 搜索素材..."
          style="width:100%;box-sizing:border-box;padding:5px 8px;border:1px solid rgba(170,220,190,0.3);border-radius:6px;font-size:11px;outline:none;background:rgba(255,255,255,0.8);">
      </div>
      <div id="pal-categories" style="padding:6px 8px;border-bottom:1px solid rgba(170,220,190,0.2);display:flex;gap:3px;flex-wrap:wrap;"></div>
      <div id="pal-assets" style="flex:1;overflow-y:auto;padding:6px;"></div>
      <div style="padding:8px;border-top:1px solid rgba(170,220,190,0.2);display:flex;gap:4px;">
        <button id="pal-import-btn" style="flex:1;padding:5px;font-size:11px;cursor:pointer;border:1px solid rgba(170,220,190,0.3);border-radius:4px;background:rgba(170,220,190,0.1);color:#5a7a6a;">+ 导入</button>
        <button id="pal-ai-btn" style="flex:1;padding:5px;font-size:11px;cursor:pointer;border:1px solid rgba(180,160,255,0.3);border-radius:4px;background:rgba(180,160,255,0.1);color:#7a5ab5;">+ AI生成</button>
      </div>
    `;

    container.appendChild(_el);

    // ── 绑定事件（只绑定一次，使用事件委托） ──
    _el.querySelector('#pal-search').addEventListener('input', (e) => {
      _searchQuery = e.target.value.trim();
      _renderAssets();
    });

    _el.querySelector('#pal-ai-btn').addEventListener('click', () => {
      core.bus.emit('ui:open_ai_generate');
    });

    _el.querySelector('#pal-import-btn').addEventListener('click', () => {
      core.bus.emit('ui:open_import');
    });

    // 工具按钮 — 事件委托到容器（只绑一次）
    _el.querySelector('#pal-tools').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tool]');
      if (!btn) return;
      core.setTool(btn.dataset.tool);
      _updateToolHighlight();
    });

    // 分类按钮 — 事件委托
    _el.querySelector('#pal-categories').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cat]');
      if (!btn) return;
      _selectedCategory = btn.dataset.cat === 'all' ? null : btn.dataset.cat;
      _updateCategoryHighlight();
      _renderAssets();
    });

    // 素材列表 — 左键选择
    _el.querySelector('#pal-assets').addEventListener('click', (e) => {
      const item = e.target.closest('[data-asset]');
      if (!item) return;
      core.setSelectedAsset(item.dataset.asset);
      _updateAssetHighlight();
    });

    // 素材列表 — 右键删除
    _el.querySelector('#pal-assets').addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const item = e.target.closest('[data-asset]');
      if (!item) return;
      const assetId = item.dataset.asset;
      const meta = assetLibrary.getAsset(assetId);
      if (!meta) return;
      // 内置素材不能删
      if (meta.source === 'tx_tileset_grass') {
        core.logger.warn('内置素材不可删除');
        return;
      }
      // 延迟确认（避免 confirm 阻塞时其他事件干扰）
      setTimeout(() => {
        if (confirm(`删除素材 "${meta.name}"？\n此操作不可撤销。`)) {
          assetLibrary.deleteAsset(assetId);
          core.logger.action(`🗑️ 删除素材: ${meta.name}`);
          _renderAssets();
        }
      }, 50);
    });

    // 监听外部事件（只注册一次）
    core.bus.on('tool:changed', () => _updateToolHighlight());
    core.bus.on('asset:selected', () => _updateAssetHighlight());
    core.bus.on('mode:changed', () => {
      _renderTools();
      _renderAssets();
    });

    // 初始渲染
    _renderTools();
    refresh();
  }

  // ══════════════════════════════════════
  // 渲染函数（只更新innerHTML，不绑事件）
  // ══════════════════════════════════════

  function _renderTools() {
    const toolsEl = _el.querySelector('#pal-tools');
    const isObjMode = core.mode === 'edit_object' || core.mode === 'edit_decoration' || core.mode === 'edit_structure';

    const tools = isObjMode ? [
      { id: TOOL.BRUSH, icon: '📌', label: '放置' },
      { id: TOOL.MOVE, icon: '✋', label: '移动' },
      { id: TOOL.ERASER, icon: '🧹', label: '删除' },
    ] : [
      { id: TOOL.BRUSH, icon: '✏️', label: '画笔' },
      { id: TOOL.FILL, icon: '🪣', label: '填充' },
      { id: TOOL.TILE_FILL, icon: '🎨', label: '铺设' },
      { id: TOOL.ERASER, icon: '🧹', label: '橡皮' },
      { id: TOOL.SELECT, icon: '⬜', label: '选区' },
      { id: TOOL.EYEDROPPER, icon: '💉', label: '吸管' },
    ];

    toolsEl.innerHTML = tools.map(t => `
      <button data-tool="${t.id}" title="${t.label}"
        style="padding:4px 8px;font-size:14px;cursor:pointer;border:1px solid rgba(170,220,190,0.3);border-radius:4px;background:${t.id === core.tool ? 'rgba(100,180,140,0.3)' : 'rgba(255,255,255,0.5)'};">
        ${t.icon}
      </button>
    `).join('');
  }

  function _updateToolHighlight() {
    const toolsEl = _el.querySelector('#pal-tools');
    toolsEl.querySelectorAll('[data-tool]').forEach(btn => {
      btn.style.background = btn.dataset.tool === core.tool
        ? 'rgba(100,180,140,0.3)' : 'rgba(255,255,255,0.5)';
    });
  }

  function _renderCategories() {
    const catEl = _el.querySelector('#pal-categories');
    const categories = assetLibrary.getCategories();

    catEl.innerHTML = [
      `<button data-cat="all" style="padding:3px 8px;font-size:10px;cursor:pointer;border:1px solid rgba(170,220,190,0.3);border-radius:4px;background:${!_selectedCategory ? 'rgba(100,180,140,0.3)' : 'rgba(255,255,255,0.5)'};">全部</button>`,
      ...categories.map(cat => `
        <button data-cat="${cat}" style="padding:3px 8px;font-size:10px;cursor:pointer;border:1px solid rgba(170,220,190,0.3);border-radius:4px;background:${_selectedCategory === cat ? 'rgba(100,180,140,0.3)' : 'rgba(255,255,255,0.5)'};">
          ${_getCategoryLabel(cat)}
        </button>
      `),
    ].join('');
  }

  function _updateCategoryHighlight() {
    const catEl = _el.querySelector('#pal-categories');
    catEl.querySelectorAll('[data-cat]').forEach(btn => {
      const isActive = _selectedCategory ? btn.dataset.cat === _selectedCategory : btn.dataset.cat === 'all';
      btn.style.background = isActive ? 'rgba(100,180,140,0.3)' : 'rgba(255,255,255,0.5)';
    });
  }

  function _renderAssets() {
    const assetsEl = _el.querySelector('#pal-assets');
    const isObjMode = core.mode === 'edit_object' || core.mode === 'edit_decoration' || core.mode === 'edit_structure';
    let assets;

    if (_searchQuery) {
      assets = assetLibrary.search(_searchQuery);
    } else if (_selectedCategory) {
      const ids = assetLibrary.getByCategory(_selectedCategory);
      assets = ids.map(id => assetLibrary.getAsset(id)).filter(Boolean);
    } else {
      assets = Object.values(assetLibrary.getManifest());
    }

    if (assets.length === 0) {
      assetsEl.innerHTML = '<div style="padding:16px;text-align:center;color:#8a9a8a;font-size:11px;">暂无素材</div>';
      return;
    }

    if (isObjMode) {
      // 物件模式 — 列表展示（名称+缩略图+尺寸）
      assetsEl.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:4px;">
          ${assets.map(a => `
            <div data-asset="${a.id}" title="${a.name}\n${a.tags.join(', ')}"
              style="display:flex;align-items:center;gap:6px;padding:4px 6px;border:1.5px solid ${a.id === core.selectedAsset ? '#6a9a7a' : 'rgba(170,220,190,0.15)'};border-radius:5px;cursor:pointer;background:${a.id === core.selectedAsset ? 'rgba(100,180,140,0.1)' : 'transparent'};">
              <canvas data-thumb="${a.id}" width="32" height="32" style="image-rendering:pixelated;width:28px;height:28px;flex-shrink:0;border-radius:3px;background:rgba(0,0,0,0.1);"></canvas>
              <div style="overflow:hidden;flex:1;min-width:0;">
                <div style="font-size:11px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${a.name}</div>
                <div style="font-size:9px;color:#8a9a8a;">${a.gridSize[0]}×${a.gridSize[1]} ${a.walkable ? '可走' : '阻挡'}</div>
              </div>
            </div>
          `).join('')}
        </div>
      `;
    } else {
      // 地面模式 — 网格展示
      assetsEl.innerHTML = `
        <div style="display:grid;grid-template-columns:repeat(auto-fill, minmax(38px, 1fr));gap:3px;">
          ${assets.map(a => `
            <div data-asset="${a.id}" title="${a.name}\n${a.tags.join(', ')}"
              style="width:38px;height:38px;border:2px solid ${a.id === core.selectedAsset ? '#6a9a7a' : 'rgba(170,220,190,0.2)'};border-radius:4px;cursor:pointer;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,0.1);overflow:hidden;">
              <canvas data-thumb="${a.id}" width="32" height="32" style="image-rendering:pixelated;width:32px;height:32px;"></canvas>
            </div>
          `).join('')}
        </div>
      `;
    }

    // 绘制缩略图
    for (const a of assets) {
      const canvas = assetsEl.querySelector(`canvas[data-thumb="${a.id}"]`);
      if (!canvas) continue;
      const thumb = assetLibrary.getThumbnail(a.id);
      if (thumb) {
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(thumb, 0, 0, 32, 32);
      }
    }
  }

  function _updateAssetHighlight() {
    const assetsEl = _el.querySelector('#pal-assets');
    assetsEl.querySelectorAll('[data-asset]').forEach(item => {
      item.style.borderColor = item.dataset.asset === core.selectedAsset
        ? '#6a9a7a' : 'rgba(170,220,190,0.2)';
    });
  }

  function _getCategoryLabel(cat) {
    const labels = {
      terrain: '🟩地形',
      nature: '🌿自然',
      building: '🏠建筑',
      prop: '📦物件',
      water: '💧水系',
      other: '🔧其他',
    };
    return labels[cat] || cat;
  }

  function refresh() {
    _renderCategories();
    _renderAssets();
  }

  return {
    build,
    refresh,
    get element() { return _el; },
  };
}
