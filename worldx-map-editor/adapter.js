/**
 * WorldX Tile Map Editor — Gen2 Adapter (重构版入口)
 *
 * 职责：
 *   1. 注册菜单项和命令
 *   2. 加载所有模块（editor-core, engine/*, ui/*, services/*）
 *   3. 组装编辑器并启动
 */

const PLUGIN_DIR = 'plugins/worldx-map-editor';
const MAPS_DIR = 'characters/_game-assets/_tile_maps';
const disposables = [];
let editorInstance = null;

export function activate(desk) {
  if (desk.menu) {
    disposables.push(desk.menu.addItem({
      label: '🗺️ 瓦片地图编辑器',
      section: 'desk',
      order: 55,
      onClick: () => launchEditor(desk),
    }));
  }
  if (desk.command) {
    disposables.push(desk.command.register({
      name: 'tile-editor',
      description: '打开 WorldX 瓦片地图编辑器',
      usage: '/tile-editor',
      handler: () => launchEditor(desk),
    }));
  }
}

export function deactivate() {
  editorInstance?.stop?.();
  editorInstance = null;
  for (const d of disposables) d.dispose();
  disposables.length = 0;
}

async function launchEditor(desk) {
  try {
    editorInstance?.stop?.();
    editorInstance = null;

    const t = window.__TAURI__;
    if (!t?.core?.invoke) throw new Error('Tauri runtime not available');
    const invoke = t.core.invoke.bind(t.core);
    const fs = t.fs;

    // ── 加载所有模块 ──
    const moduleFiles = [
      'editor-core.js',
      'engine/map-store.js',
      'engine/renderer.js',
      'engine/walk-test.js',
      'services/asset-library.js',
      'services/ai-generate.js',
      'services/ai-layout.js',
      'services/interior-gen.js',
      'ui/panel-left.js',
      'ui/panel-right.js',
      'ui/panel-canvas.js',
    ];

    const jsTexts = await Promise.all(
      moduleFiles.map(f => invoke('read_asset_file', { path: `${PLUGIN_DIR}/${f}` }))
    );

    // 额外加载 map-generator + prompts + image-processor（复用已有的API引擎）
    const mgJs = await invoke('read_asset_file', { path: `${PLUGIN_DIR}/utils/map-generator.js` });
    jsTexts.push(mgJs);
    const promptsJs = await invoke('read_asset_file', { path: `${PLUGIN_DIR}/utils/prompts.js` });
    jsTexts.push(promptsJs);
    const ipJs = await invoke('read_asset_file', { path: `${PLUGIN_DIR}/utils/image-processor.js` });
    jsTexts.push(ipJs);

    const loadModule = async (jsText) => {
      const blob = new Blob([jsText], { type: 'application/javascript' });
      const url = URL.createObjectURL(blob);
      try {
        return await import(/* @vite-ignore */ url);
      } finally {
        URL.revokeObjectURL(url);
      }
    };

    const modules = await Promise.all(jsTexts.map(loadModule));
    const [coreMod, mapStoreMod, rendererMod, walkTestMod, assetLibMod, aiGenMod, aiLayoutMod, interiorGenMod, panelLeftMod, panelRightMod, panelCanvasMod, mapGenMod, promptsMod, imageProcessorMod] = modules;

    // ── 组装编辑器 ──
    editorInstance = createTileEditor({
      desk, invoke, fs,
      coreMod, mapStoreMod, rendererMod, walkTestMod,
      assetLibMod, aiGenMod, aiLayoutMod, interiorGenMod, mapGenMod, promptsMod, imageProcessorMod,
      panelLeftMod, panelRightMod, panelCanvasMod,
    });

    editorInstance.open();
  } catch (e) {
    console.error('[TileEditor] Failed to launch:', e);
    const pets = desk.pet?.list() || [];
    if (pets.length > 0 && desk.bubble) {
      desk.bubble.show(pets[0].id, { text: `地图编辑器启动失败: ${e.message}`, duration: 5000 });
    }
  }
}

// ═══════════════════════════════════════════════════════════
// 编辑器主体
// ═══════════════════════════════════════════════════════════

function createTileEditor(deps) {
  const { desk, invoke, fs, coreMod, mapStoreMod, rendererMod, walkTestMod, assetLibMod, aiGenMod, aiLayoutMod, interiorGenMod, mapGenMod, promptsMod, imageProcessorMod, panelLeftMod, panelRightMod, panelCanvasMod } = deps;

  const FONT = "'Microsoft YaHei', 'PingFang SC', sans-serif";

  // 从描述/提示词中提取简短的物件类型名（避免长 prompt 直接当 name）
  const ASSET_TYPE_KEYWORDS = [
    { match: ['栅栏', '篱笆', 'fence', 'palisade'], name: '栅栏' },
    { match: ['桥', 'bridge'], name: '桥' },
    { match: ['路灯', '油灯', '灯笼', 'lamp', 'lantern', 'streetlight'], name: '路灯' },
    { match: ['招牌', '路牌', '指示牌', 'sign', 'signpost'], name: '招牌' },
    { match: ['水井', 'well'], name: '水井' },
    { match: ['门', 'door', 'gate'], name: '门' },
    { match: ['塔', 'tower', 'turret'], name: '塔' },
    { match: ['城堡', 'castle'], name: '城堡' },
    { match: ['房屋', '房子', '小屋', 'house', 'cottage', 'cabin'], name: '房屋' },
    { match: ['神殿', '教堂', 'temple', 'church', 'shrine'], name: '神殿' },
    { match: ['商店', 'shop', 'store'], name: '商店' },
    { match: ['酒馆', '客栈', '旅馆', 'inn', 'tavern'], name: '客栈' },
    { match: ['铁匠', 'smithy', 'forge'], name: '铁匠铺' },
    { match: ['碑', '石碑', 'monument', 'gravestone', 'tombstone'], name: '石碑' },
    { match: ['宝箱', 'chest'], name: '宝箱' },
    { match: ['桶', 'barrel'], name: '木桶' },
    { match: ['箱', 'crate', 'box'], name: '木箱' },
    { match: ['树桩', 'stump'], name: '树桩' },
    { match: ['蘑菇', 'mushroom'], name: '蘑菇' },
    { match: ['仙人掌', 'cactus'], name: '仙人掌' },
    { match: ['花丛', 'flower bed'], name: '花丛' },
    { match: ['花', 'flower'], name: '花' },
    { match: ['草丛', 'grass tuft'], name: '草丛' },
    { match: ['草', 'grass'], name: '草丛' },
    { match: ['灌木', 'bush', 'shrub'], name: '灌木' },
    { match: ['岩石', '巨石', 'boulder'], name: '巨石' },
    { match: ['石头', '石块', 'rock', 'stone'], name: '石头' },
    { match: ['松树', 'pine'], name: '松树' },
    { match: ['橡树', 'oak'], name: '橡树' },
    { match: ['樱花', 'sakura', 'cherry blossom'], name: '樱花树' },
    { match: ['枫树', 'maple'], name: '枫树' },
    { match: ['大树', '老树'], name: '大树' },
    { match: ['小树', '幼树'], name: '小树' },
    { match: ['树', 'tree'], name: '树' },
  ];

  /**
   * 从用户输入的描述（中文/英文/混合提示词）中提取一个简短的物件类型名
   * @param {string} desc - 完整描述
   * @returns {string} 简短类型名（如 "树"、"栅栏"、"石头"）
   */
  function _extractAssetTypeName(desc) {
    if (!desc) return '物件';
    const lower = desc.toLowerCase();
    for (const entry of ASSET_TYPE_KEYWORDS) {
      for (const kw of entry.match) {
        if (lower.includes(kw.toLowerCase())) return entry.name;
      }
    }
    // 没匹配到关键字 → 取前 8 个字符（去除特殊符号）
    const trimmed = desc.replace(/[^一-龥a-zA-Z0-9]/g, '').slice(0, 8);
    return trimmed || '物件';
  }

  let _panel = null;
  let _animFrame = null;
  let _lastTime = 0;

  // 室内状态
  let _currentInteriorId = null;
  let _interiorReturnPos = null;

  // AI布局预览状态（通过 panelCanvas.setLayoutPreview 设置）
  // 上次AI布局使用的场景描述（供"铺设组件"按钮复用）
  let _pendingDescGlobal = '';

  // 创建核心实例
  const core = coreMod.createEditorCore();
  const mapStore = mapStoreMod.createMapStore();
  const renderer = rendererMod.createRenderer();
  const walkTest = walkTestMod.createWalkTest();
  const assetLibrary = assetLibMod.createAssetLibrary();
  const aiGenerator = aiGenMod.createAIGenerator();
  const aiLayout = aiLayoutMod.createAILayout();
  const interiorGen = interiorGenMod.createInteriorGen();

  // 创建 MapGenerator 实例（API引擎），注入完整 Prompts 模块（含 buildInteriorPrompt 等）
  const mapGenerator = mapGenMod.createMapGenerator
    ? mapGenMod.createMapGenerator({ Prompts: promptsMod })
    : mapGenMod; // fallback: 直接使用默认导出

  // ImageProcessor 是模块级导出（无工厂），整个模块直接当对象用
  const imageProcessor = imageProcessorMod;

  // UI 面板实例（延迟到open时创建）
  let panelLeft, panelRight, panelCanvas;

  function open() {
    stop();
    assetLibrary.init(invoke, fs);
    aiGenerator.init(mapGenerator);
    aiLayout.init(mapGenerator);
    interiorGen.init({
      mapGenerator,
      imageProcessor,
      fs,
      invoke,
      onLog: (msg) => core.logger.info(msg),
    });

    // 创建面板窗口
    _panel = desk.ui.createPanel({
      title: '🗺️ WorldX 瓦片地图编辑器',
      width: 1700, height: 1000,
      cssNamespace: 'worldx-tile-editor',
      onClose: () => stop(),
    });

    const el = _panel.contentElement;
    _applyTheme(el);
    _buildUI(el);
    _panel.open();

    // 加载默认素材
    _initAssets();
  }

  function stop() {
    if (_animFrame) { cancelAnimationFrame(_animFrame); _animFrame = null; }
    walkTest.stop();
    core.bus.clear();
    _panel = null;
  }

  // ── 主题 ──

  function _applyTheme(el) {
    const container = el.parentElement;
    if (container) {
      Object.assign(container.style, {
        background: 'linear-gradient(145deg, rgba(240,248,245,0.98), rgba(230,245,238,0.98))',
        border: '2px solid rgba(170,220,190,0.4)',
        borderRadius: '16px',
        boxShadow: '0 8px 40px rgba(130,200,160,0.2)',
      });
      const titleBar = container.querySelector('.desk-panel-titlebar');
      if (titleBar) {
        Object.assign(titleBar.style, { background: 'rgba(170,220,190,0.1)', borderBottom: '1px solid rgba(170,220,190,0.2)' });
        const t = titleBar.querySelector('.desk-panel-title');
        if (t) Object.assign(t.style, { color: '#5a7a6a', fontFamily: FONT, fontWeight: '600' });
      }
    }
    Object.assign(el.style, {
      padding: '0', fontFamily: FONT, color: '#4a5a4a',
      overflow: 'hidden', display: 'flex', flexDirection: 'column', height: '100%',
    });
    el.innerHTML = '';
  }

  // ── UI 构建 ──

  function _buildUI(el) {
    // 工具栏
    const toolbar = document.createElement('div');
    Object.assign(toolbar.style, {
      display: 'flex', gap: '6px', padding: '8px 12px',
      alignItems: 'center', borderBottom: '1px solid rgba(170,220,190,0.2)',
      flexWrap: 'wrap', background: 'rgba(255,255,255,0.3)',
    });
    toolbar.innerHTML = `
      <div style="display:flex;gap:3px;">
        <button data-mode="edit_ground" class="tb-mode" style="padding:5px 10px;font-size:11px;cursor:pointer;border:1px solid rgba(170,220,190,0.3);border-radius:5px;background:rgba(100,180,140,0.2);font-weight:600;">🟩 地面</button>
        <button data-mode="edit_decoration" class="tb-mode" style="padding:5px 10px;font-size:11px;cursor:pointer;border:1px solid rgba(170,220,190,0.3);border-radius:5px;background:rgba(255,255,255,0.5);">🌸 装饰</button>
        <button data-mode="edit_object" class="tb-mode" style="padding:5px 10px;font-size:11px;cursor:pointer;border:1px solid rgba(170,220,190,0.3);border-radius:5px;background:rgba(255,255,255,0.5);">🌳 物件</button>
        <button data-mode="edit_structure" class="tb-mode" style="padding:5px 10px;font-size:11px;cursor:pointer;border:1px solid rgba(170,220,190,0.3);border-radius:5px;background:rgba(255,255,255,0.5);">🏠 建筑</button>
      </div>
      <span style="width:1px;height:20px;background:rgba(170,220,190,0.3);margin:0 4px;"></span>
      <button id="tb-walk-test" style="padding:5px 10px;font-size:11px;cursor:pointer;border:1px solid rgba(100,160,220,0.3);border-radius:5px;background:rgba(100,160,220,0.1);color:#4a7ab5;">🏃 走动测试</button>
      <button id="tb-game-view" style="padding:5px 10px;font-size:11px;cursor:pointer;border:1px solid rgba(220,100,160,0.3);border-radius:5px;background:rgba(220,100,160,0.1);color:#a04a7a;">🎮 游戏视角</button>
      <span style="flex:1;"></span>
      <label style="font-size:11px;color:#8a9a8a;display:flex;align-items:center;gap:3px;cursor:pointer;">
        <input type="checkbox" id="tb-grid" checked> 网格
      </label>
      <label style="font-size:11px;color:#8a9a8a;display:flex;align-items:center;gap:3px;cursor:pointer;">
        <input type="checkbox" id="tb-collision"> 碰撞
      </label>
      <span style="width:1px;height:20px;background:rgba(170,220,190,0.3);margin:0 4px;"></span>
      <button id="tb-show-zones" style="padding:5px 10px;font-size:11px;cursor:pointer;border:1px solid rgba(255,180,80,0.4);border-radius:5px;background:rgba(255,200,80,0.1);color:#a06a20;">🗺️ 显示布局</button>
      <button id="tb-scatter" style="padding:5px 10px;font-size:11px;cursor:pointer;border:1px solid rgba(80,180,100,0.4);border-radius:5px;background:rgba(80,200,100,0.1);color:#2a7a3a;">🌳 铺设组件</button>
      <button id="tb-gen-interior" style="padding:5px 10px;font-size:11px;cursor:pointer;border:1px solid rgba(220,140,80,0.4);border-radius:5px;background:rgba(220,140,80,0.1);color:#a06030;">🏠 生成室内</button>
      <button id="tb-ai-layout" style="padding:5px 10px;font-size:11px;cursor:pointer;border:1px solid rgba(180,140,255,0.4);border-radius:5px;background:rgba(180,140,255,0.1);color:#7a5ab5;font-weight:600;">🤖 AI布局</button>
      <button id="tb-save" style="padding:5px 10px;font-size:11px;cursor:pointer;border:1px solid rgba(100,180,140,0.3);border-radius:5px;background:rgba(100,180,140,0.1);color:#5a7a6a;font-weight:600;">💾 保存</button>
      <button id="tb-load" style="padding:5px 10px;font-size:11px;cursor:pointer;border:1px solid rgba(170,220,190,0.3);border-radius:5px;background:rgba(255,255,255,0.5);">📂 加载</button>
      <button id="tb-reset-cam" style="padding:5px 10px;font-size:11px;cursor:pointer;border:1px solid rgba(170,220,190,0.3);border-radius:5px;background:rgba(255,255,255,0.5);">🔄 复位</button>
    `;
    el.appendChild(toolbar);

    // 主体三栏
    const mainRow = document.createElement('div');
    Object.assign(mainRow.style, { flex: '1', display: 'flex', overflow: 'hidden' });

    // 左面板
    panelLeft = panelLeftMod.createPanelLeft(mainRow, core, assetLibrary);
    panelLeft.build();

    // 中央画布
    panelCanvas = panelCanvasMod.createPanelCanvas(mainRow, core, mapStore, renderer, assetLibrary);
    panelCanvas.build();

    // 右面板
    panelRight = panelRightMod.createPanelRight(mainRow, core, mapStore, assetLibrary);
    panelRight.build();

    el.appendChild(mainRow);

    // ── 事件绑定 ──
    _bindToolbarEvents(toolbar, el);
    _startRenderLoop();

    // AI 生成对话框
    core.bus.on('ui:open_ai_generate', () => _showAIGenerateDialog(el));
  }

  function _bindToolbarEvents(toolbar, el) {
    // 模式切换
    toolbar.querySelectorAll('[data-mode]').forEach(btn => {
      btn.addEventListener('click', () => {
        core.setMode(btn.dataset.mode);
        // 切换到物件模式时默认选 brush（放置工具）
        core.setTool(coreMod.TOOL.BRUSH);
        _updateModeButtons(toolbar);
        // 退出走动测试
        if (walkTest.active) {
          walkTest.stop();
          core.logger.info('退出走动测试');
        }
      });
    });

    // 走动测试
    toolbar.querySelector('#tb-walk-test').addEventListener('click', () => {
      if (walkTest.active) {
        walkTest.stop();
        _resetGameView();
        core.setMode(coreMod.MODE.EDIT_GROUND);
        _updateModeButtons(toolbar);
        core.logger.info('退出走动测试');
      } else {
        core.setMode(coreMod.MODE.WALK_TEST);
        const grid = mapStore.computeCollisionGrid();
        walkTest.start(grid);
        walkTest.setEscapeHandler(() => {
          walkTest.stop();
          _resetGameView();
          core.setMode(coreMod.MODE.EDIT_GROUND);
          _updateModeButtons(toolbar);
          core.logger.info('退出走动测试');
        });
        renderer.setCamera(walkTest.character.x, walkTest.character.y);
        _updateModeButtons(toolbar);
        core.logger.info('进入走动测试 (WASD移动, E交互, ESC退出)');
      }
    });

    // 游戏视角辅助：复位按钮 + 解锁 zoom
    function _resetGameView() {
      if (renderer.setZoomLocked) renderer.setZoomLocked(false);
      const gv = toolbar.querySelector('#tb-game-view');
      if (gv) {
        gv.style.background = 'rgba(220,100,160,0.1)';
        gv.style.fontWeight = '400';
        gv.textContent = '🎮 游戏视角';
      }
    }

    // 游戏视角：锁定相机缩放为 175%（接近真实游戏可视范围），
    // 自动启动走动测试（如未开启），方便玩家代入式预览。
    const gameViewBtn = toolbar.querySelector('#tb-game-view');
    if (gameViewBtn) {
      gameViewBtn.addEventListener('click', () => {
        if (renderer.isZoomLocked && renderer.isZoomLocked()) {
          // 退出游戏视角
          _resetGameView();
          core.logger.info('退出游戏视角，相机缩放已解锁');
        } else {
          // 进入游戏视角：先确保走动测试已激活
          if (!walkTest.active) {
            core.setMode(coreMod.MODE.WALK_TEST);
            const grid = mapStore.computeCollisionGrid();
            walkTest.start(grid);
            walkTest.setEscapeHandler(() => {
              walkTest.stop();
              _resetGameView();
              core.setMode(coreMod.MODE.EDIT_GROUND);
              _updateModeButtons(toolbar);
            });
            _updateModeButtons(toolbar);
          }
          renderer.setZoom(1.75);
          renderer.setZoomLocked(true);
          renderer.setCamera(walkTest.character.x, walkTest.character.y);
          gameViewBtn.style.background = 'rgba(220,100,160,0.35)';
          gameViewBtn.style.fontWeight = '600';
          gameViewBtn.textContent = '🎮 退出游戏视角';
          core.logger.info('🎮 进入游戏视角 (缩放 175% · 锁定相机)');
        }
      });
    }

    // 网格/碰撞开关
    toolbar.querySelector('#tb-grid').addEventListener('change', () => core.toggleGrid());
    toolbar.querySelector('#tb-collision').addEventListener('change', () => core.toggleCollision());

    // 保存/加载/AI布局
    toolbar.querySelector('#tb-save').addEventListener('click', () => _saveMap());
    toolbar.querySelector('#tb-load').addEventListener('click', () => _loadMap());
    toolbar.querySelector('#tb-ai-layout').addEventListener('click', () => _showAILayoutDialog(el));

    // 显示布局：toggle 区域信息覆盖
    let _zonesVisible = false;
    const showZonesBtn = toolbar.querySelector('#tb-show-zones');
    showZonesBtn.addEventListener('click', () => {
      if (_zonesVisible) {
        // 关闭
        panelCanvas.setLayoutPreview(null);
        showZonesBtn.style.background = 'rgba(255,200,80,0.1)';
        showZonesBtn.style.color = '#a06a20';
        showZonesBtn.textContent = '🗺️ 显示布局';
        _zonesVisible = false;
        core.logger.info('已关闭区域显示');
      } else {
        // 开启
        try {
          const preview = aiLayout.buildZonePreviewFromMap(mapStore);
          if (!preview.hasZones) {
            core.logger.warn('当前地图为空或无法识别地形');
            return;
          }
          preview.hint = `🗺️ 区域布局 — ${preview.labels.length} 个区域 (再次点击关闭)`;
          panelCanvas.setLayoutPreview(preview);
          showZonesBtn.style.background = 'rgba(255,180,80,0.4)';
          showZonesBtn.style.color = '#fff';
          showZonesBtn.textContent = '🗺️ 隐藏布局';
          _zonesVisible = true;
          core.logger.info(`显示区域布局：${preview.labels.length} 个识别区域`);
        } catch (e) {
          core.logger.error(`显示布局失败: ${e?.message || String(e)}`);
        }
      }
    });

    // 铺设组件：自动按地形散布物件
    const scatterBtn = toolbar.querySelector('#tb-scatter');
    scatterBtn.addEventListener('click', async () => {
      if (scatterBtn.dataset.busy === '1') return;
      scatterBtn.dataset.busy = '1';
      const originalText = scatterBtn.textContent;
      scatterBtn.textContent = '⏳ 铺设中...';
      scatterBtn.style.opacity = '0.6';

      const onLog = (msg) => core.logger.ai(msg);
      try {
        // 优先复用 AI 布局对话框中保存的描述
        const desc = _pendingDescGlobal || '';
        const useDefault = !desc;  // 没有描述时直接用默认规则（更快）

        if (useDefault) {
          core.logger.info('🌳 开始铺设组件 (使用默认散布规则)');
        } else {
          core.logger.info(`🌳 开始铺设组件 (基于场景: "${desc}")`);
        }

        // 清除之前散布生成的物件（保留手动放的）— 重新铺设时避免累积
        const existingObjs = mapStore.state.objects.slice();
        let cleared = 0;
        for (const o of existingObjs) {
          if (Array.isArray(o.tags) && o.tags.includes('scattered')) {
            mapStore.removeObject(o.id);
            cleared++;
          }
        }
        if (cleared > 0) onLog(`🧹 清除上一轮散布: ${cleared} 个`);

        const objects = await aiLayout.scatterFromMap(mapStore, assetLibrary, {
          description: desc,
          useDefaultRules: useDefault,
        }, onLog);

        // 应用到 mapStore
        let placed = 0;
        for (const obj of objects) {
          const walkable = obj.walkable !== undefined
            ? obj.walkable
            : (obj.properties?.walkable !== undefined ? obj.properties.walkable : false);
          const added = mapStore.addObject({
            asset: obj.assetId,
            x: obj.x, y: obj.y,
            gridW: obj.gridW || 1,
            gridH: obj.gridH || 1,
            name: obj.name || obj.assetId,
            description: obj.description || '',
            tags: obj.tags || [],
            properties: { ...(obj.properties || {}), walkable },
          });
          if (added) placed++;
        }

        core.bus.emit('map:changed', { source: 'scatter' });
        core.logger.info(`✅ 已铺设 ${placed} 个组件 (清除${cleared}个旧的)`);
      } catch (e) {
        core.logger.error(`铺设失败: ${e?.message || String(e)}`);
      } finally {
        scatterBtn.dataset.busy = '0';
        scatterBtn.textContent = originalText;
        scatterBtn.style.opacity = '1';
      }
    });

    // 生成室内：扫描地图所有 building.asset，按 asset 共享缓存，加进队列
    const genInteriorBtn = toolbar.querySelector('#tb-gen-interior');
    if (genInteriorBtn) {
      genInteriorBtn.addEventListener('click', async () => {
        if (genInteriorBtn.dataset.busy === '1') return;
        genInteriorBtn.dataset.busy = '1';
        const originalText = genInteriorBtn.textContent;
        genInteriorBtn.textContent = '🏠 扫描中...';
        genInteriorBtn.style.opacity = '0.6';
        try {
          const sceneTheme = _pendingDescGlobal || 'cozy wooden interior, warm pixel art';
          interiorGen.clearFailed(); // 重置失败标记，允许重试
          core.logger.info(`🏠 开始扫描地图建筑 (theme="${sceneTheme}")...`);
          const r = await interiorGen.scanAndEnqueue(mapStore, sceneTheme);
          core.logger.info(
            `📊 扫描结果: 总建筑款式=${r.totalAssets}, 已缓存=${r.cached}, 加入队列=${r.enqueued}`
          );
          if (r.enqueued === 0 && r.totalAssets === 0) {
            core.logger.warn('地图上没有 building 标签的物件');
          } else if (r.enqueued === 0) {
            core.logger.info('✅ 所有建筑室内都已就绪');
          } else {
            core.logger.info(`⏳ 队列处理中（每个 ~30s + 1.5s 间隔），可在调试栏跟进进度`);
          }
        } catch (e) {
          core.logger.error(`扫描失败: ${e?.message || String(e)}`);
        } finally {
          genInteriorBtn.dataset.busy = '0';
          genInteriorBtn.textContent = originalText;
          genInteriorBtn.style.opacity = '1';
        }
      });
    }

    // 复位相机
    toolbar.querySelector('#tb-reset-cam').addEventListener('click', () => {
      renderer.resetCamera();
      core.logger.info('相机复位');
    });

    // 模式变化监听
    core.bus.on('mode:changed', () => _updateModeButtons(toolbar));
  }

  function _updateModeButtons(toolbar) {
    toolbar.querySelectorAll('[data-mode]').forEach(btn => {
      const isActive = btn.dataset.mode === core.mode;
      btn.style.background = isActive ? 'rgba(100,180,140,0.2)' : 'rgba(255,255,255,0.5)';
      btn.style.fontWeight = isActive ? '600' : '400';
    });
    const walkBtn = toolbar.querySelector('#tb-walk-test');
    if (walkBtn) {
      walkBtn.style.background = walkTest.active ? 'rgba(100,160,220,0.3)' : 'rgba(100,160,220,0.1)';
    }
  }

  // ── 渲染循环 ──

  function _startRenderLoop() {
    function loop(timestamp) {
      _animFrame = requestAnimationFrame(loop);

      if (walkTest.active) {
        const dt = _lastTime ? Math.min((timestamp - _lastTime) / 1000, 0.05) : 0;
        _lastTime = timestamp;
        walkTest.update(dt);

        // 室内模式
        if (_currentInteriorId) {
          const interior = mapStore.getInterior(_currentInteriorId);
          if (interior) {
            // 检测角色是否站在门口区域（横向 ±1 格、纵向覆盖门和门下方一格）
            const charGX = Math.floor(walkTest.character.x / 32);
            const charGY = Math.floor(walkTest.character.y / 32);
            const dx = interior.door.x;
            const dy = interior.door.y;
            const nearDoor =
              charGX >= dx - 1 && charGX <= dx + 1 &&
              charGY >= dy - 1 && charGY <= dy + 1;

            const hint = nearDoor ? { text: '按 E 离开' } : null;
            panelCanvas.renderFrameInterior(timestamp, walkTest.character, interior, hint);

            // 在门口按 E 退出
            if (nearDoor && walkTest.consumeEKey()) {
              _exitInterior();
            }
          }
        } else {
          // 世界模式
          renderer.setCamera(walkTest.character.x, walkTest.character.y);
          const grid = mapStore.computeCollisionGrid();

          // 查询附近可交互对象（不消费按键），用于渲染提示气泡
          const nearby = walkTest.getNearbyInteraction(mapStore);
          let hint = null;
          let buildingReady = false;
          if (nearby) {
            if (nearby.type === 'enter_building') {
              const asset = nearby.building?.asset;
              buildingReady = asset ? interiorGen.isReadySync(asset) : false;
              hint = buildingReady
                ? { text: '按 E 进入' }
                : { text: '室内生成中... ⏳' };
            } else if (nearby.type === 'interact') {
              hint = { text: '按 E 互动' };
            }
          }

          panelCanvas.renderFrameWithCharacter(timestamp, walkTest.character, grid, hint);

          // E键交互检测（消费按键）
          const interaction = walkTest.checkInteraction(mapStore);
          if (interaction && interaction.type === 'enter_building') {
            // 仅当室内已就绪时才进入；否则忽略按键（提示已显示）
            if (buildingReady) {
              _enterInterior(interaction.building);
            }
          } else if (interaction) {
            core.logger.info(`交互: ${interaction.type} → ${interaction.object?.name || ''}`);
          }
        }
      } else if (_currentInteriorId) {
        // 编辑器模式下的室内渲染
        const interior = mapStore.getInterior(_currentInteriorId);
        if (interior) {
          panelCanvas.renderFrameInterior(timestamp, null, interior);
        }
      } else {
        panelCanvas.renderFrame(timestamp);
      }
    }
    _animFrame = requestAnimationFrame(loop);
  }

  // ── 素材加载 ──

  async function _initAssets() {
    try {
      // 加载 Ninja Adventure 物件素材（树/石/建筑）
      core.logger.info('加载 Ninja Adventure 素材包...');
      const ninjaCount = await assetLibrary.loadNinjaAdventurePack();
      core.logger.info(`✅ Ninja Adventure: ${ninjaCount} 个素材`);

      // 加载之前保存的AI生成素材
      const savedCount = await assetLibrary.loadSavedAssets();
      if (savedCount > 0) {
        core.logger.info(`✅ 恢复已保存素材: ${savedCount} 个`);
      }

      panelLeft.refresh();

      // 自动选择第一个瓦片
      const allTiles = assetLibrary.getAllTileAssets();
      if (allTiles.length > 0) {
        core.setSelectedAsset(allTiles[0].id);
      }

      // 尝试自动加载上次保存的地图
      await _tryAutoLoad();
    } catch (e) {
      core.logger.error(`加载素材失败: ${e?.message || String(e)}`);
    }
  }

  // ── 室内进入/退出 ──

  async function _enterInterior(building) {
    if (!building) return;

    // 优先使用 AI 生成的室内（按 building.asset 共享）
    let aiInterior = null;
    if (building.asset) {
      try {
        aiInterior = await interiorGen.getInterior(building.asset);
      } catch (_) { aiInterior = null; }
    }

    // interiorId：AI 室内按 asset 共享同一个 id；否则按 building.id
    const interiorId = aiInterior
      ? `ai_interior_${building.asset}`
      : (building.interiorId || `interior_${building.id}`);

    let interior = mapStore.getInterior(interiorId);
    if (!interior) {
      const gw = aiInterior?.meta?.gridW || 20;
      const gh = aiInterior?.meta?.gridH || 15;
      interior = mapStore.createInterior(interiorId, gw, gh);
      // 注入 AI 生成数据
      if (aiInterior) {
        interior.bgCanvas = aiInterior.bgCanvas;
        interior.objCanvas = aiInterior.objCanvas;
        interior.furnitureBboxes = aiInterior.meta.objects || [];
        interior.aiCollision = aiInterior.meta.collision || null;
        if (aiInterior.meta.door) interior.door = aiInterior.meta.door;
        core.logger.info(`🏠 加载 AI 室内: ${interiorId} (${interior.furnitureBboxes.length} 件家具)`);
      } else {
        core.logger.info(`🏠 创建空室内: ${interiorId} (${gw}×${gh})`);
      }
      building.interiorId = interiorId;
    }

    // 保存返回位置
    _interiorReturnPos = { x: walkTest.character.x, y: walkTest.character.y };
    _currentInteriorId = interiorId;

    // 设置角色位置到门口上方 2 格（避免 spawn 在门外/墙上）
    const startX = interior.door.x * 32 + 16;
    const startY = (interior.door.y - 2) * 32 + 16;
    walkTest.setPosition(startX, startY);
    // 更新碰撞边界为室内大小
    walkTest.setInteriorBounds(interior.gridW * 32, interior.gridH * 32);
    // 注入室内碰撞网格
    if (interior.aiCollision) {
      walkTest.setInteriorCollisionGrid(interior.aiCollision, interior.gridW, interior.gridH);
    } else {
      walkTest.clearInteriorCollisionGrid();
    }

    core.logger.info(`🚪 进入室内: ${building.name || interiorId}`);
  }

  function _exitInterior() {
    if (!_currentInteriorId) return;
    core.logger.info(`🚪 退出室内，返回世界`);
    _currentInteriorId = null;

    // 恢复位置
    if (_interiorReturnPos) {
      walkTest.setPosition(_interiorReturnPos.x, _interiorReturnPos.y);
      _interiorReturnPos = null;
    }
    // 恢复世界碰撞边界
    walkTest.setInteriorBounds(null, null);
    walkTest.clearInteriorCollisionGrid();
    renderer.setCamera(walkTest.character.x, walkTest.character.y);
  }

  // ── AI 素材生成对话框 ──

  function _showAIGenerateDialog(parentEl) {
    // 如果已有对话框则关闭
    const existing = parentEl.querySelector('#ai-gen-dialog');
    if (existing) { existing.remove(); return; }

    const dialog = document.createElement('div');
    dialog.id = 'ai-gen-dialog';
    Object.assign(dialog.style, {
      position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%,-50%)',
      width: '420px', maxHeight: '90vh',
      background: 'rgba(250,255,252,0.98)',
      border: '2px solid rgba(170,220,190,0.5)', borderRadius: '12px',
      boxShadow: '0 12px 40px rgba(0,0,0,0.15)', zIndex: '1000',
      fontFamily: FONT, padding: '0',
      display: 'flex', flexDirection: 'column',
      overflow: 'hidden',
    });

    dialog.innerHTML = `
      <div style="padding:12px 16px;background:rgba(170,220,190,0.1);border-bottom:1px solid rgba(170,220,190,0.2);display:flex;align-items:center;justify-content:space-between;flex-shrink:0;">
        <span style="font-weight:600;color:#5a7a6a;">🤖 AI 素材生成</span>
        <button id="ai-gen-close" style="width:24px;height:24px;border:none;background:rgba(220,80,80,0.1);border-radius:50%;cursor:pointer;font-size:14px;color:#a44;">✕</button>
      </div>
      <div style="padding:16px;overflow-y:auto;flex:1;min-height:0;">
        <div style="margin-bottom:12px;">
          <label style="font-size:11px;color:#5a7a6a;font-weight:600;">生成类型</label>
          <div style="display:flex;gap:6px;margin-top:4px;">
            <button id="ai-type-pack" class="ai-type-btn" style="flex:1;padding:8px;font-size:11px;cursor:pointer;border:1.5px solid #6a9a7a;border-radius:6px;background:rgba(100,180,140,0.15);color:#4a7a5a;font-weight:600;">📦 一键一套</button>
            <button id="ai-type-tileset" class="ai-type-btn" style="flex:1;padding:8px;font-size:11px;cursor:pointer;border:1.5px solid rgba(170,220,190,0.3);border-radius:6px;background:rgba(255,255,255,0.5);color:#5a7a6a;">🧱 瓦片组</button>
            <button id="ai-type-prop" class="ai-type-btn" style="flex:1;padding:8px;font-size:11px;cursor:pointer;border:1.5px solid rgba(170,220,190,0.3);border-radius:6px;background:rgba(255,255,255,0.5);color:#5a7a6a;">🌳 单体物件</button>
          </div>
        </div>
        <div style="margin-bottom:12px;">
          <label style="font-size:11px;color:#5a7a6a;font-weight:600;">描述</label>
          <textarea id="ai-gen-desc" rows="3" placeholder="描述你想要的素材...\n例: 秋天的森林地面瓦片 / 一棵开花的樱花树"
            style="width:100%;box-sizing:border-box;margin-top:4px;padding:8px;border:1.5px solid rgba(170,220,190,0.3);border-radius:6px;font-size:12px;font-family:${FONT};resize:vertical;outline:none;"></textarea>
        </div>
        <div id="ai-gen-size-row" style="margin-bottom:12px;display:none;">
          <label style="font-size:11px;color:#5a7a6a;font-weight:600;">预估尺寸 (px)</label>
          <div style="display:flex;gap:8px;margin-top:4px;">
            <input id="ai-gen-w" type="number" value="64" min="32" max="256" style="width:70px;padding:4px 8px;border:1px solid rgba(170,220,190,0.3);border-radius:4px;font-size:12px;">
            <span style="color:#8a9a8a;">×</span>
            <input id="ai-gen-h" type="number" value="96" min="32" max="256" style="width:70px;padding:4px 8px;border:1px solid rgba(170,220,190,0.3);border-radius:4px;font-size:12px;">
          </div>
        </div>
        <div id="ai-gen-tags-row" style="margin-bottom:12px;">
          <label style="font-size:11px;color:#5a7a6a;font-weight:600;">标签 (逗号分隔)</label>
          <input id="ai-gen-tags" type="text" value="terrain, ground" placeholder="nature, tree, blocking"
            style="width:100%;box-sizing:border-box;margin-top:4px;padding:6px 8px;border:1px solid rgba(170,220,190,0.3);border-radius:4px;font-size:12px;">
        </div>
        <div style="margin-bottom:12px;">
          <label style="font-size:11px;color:#5a7a6a;font-weight:600;display:flex;align-items:center;gap:4px;">
            <input id="ai-gen-walkable" type="checkbox" checked> 可通行
          </label>
        </div>
        <div id="ai-gen-scale-row" style="margin-bottom:12px;display:none;">
          <label style="font-size:11px;color:#5a7a6a;font-weight:600;">缩放比例</label>
          <div style="display:flex;align-items:center;gap:8px;margin-top:4px;">
            <input id="ai-gen-scale" type="range" min="10" max="200" value="100" style="flex:1;height:14px;cursor:pointer;accent-color:#6a9a7a;">
            <span id="ai-gen-scale-val" style="font-size:12px;color:#5a7a6a;min-width:40px;">100%</span>
          </div>
          <div id="ai-gen-scale-info" style="font-size:10px;color:#8a9a8a;margin-top:2px;"></div>
        </div>
        <div id="ai-gen-status" style="min-height:36px;padding:8px;background:rgba(0,0,0,0.03);border-radius:6px;font-size:11px;color:#8a9a8a;margin-bottom:12px;display:none;"></div>
        <div id="ai-gen-preview" style="display:none;margin-bottom:12px;text-align:center;">
          <canvas id="ai-gen-preview-canvas" style="image-rendering:pixelated;border:1px solid rgba(170,220,190,0.3);border-radius:4px;max-width:100%;max-height:280px;object-fit:contain;"></canvas>
        </div>
      </div>
      <div style="padding:12px 16px;border-top:1px solid rgba(170,220,190,0.2);background:rgba(250,255,252,0.98);display:flex;gap:8px;justify-content:flex-end;flex-shrink:0;">
        <button id="ai-gen-btn" style="padding:8px 20px;font-size:12px;cursor:pointer;border:1.5px solid #6a9a7a;border-radius:6px;background:rgba(100,180,140,0.2);color:#4a7a5a;font-weight:600;">⚡ 生成</button>
        <button id="ai-gen-save-btn" style="padding:8px 20px;font-size:12px;cursor:pointer;border:1.5px solid rgba(170,220,190,0.3);border-radius:6px;background:rgba(255,255,255,0.5);color:#5a7a6a;display:none;">💾 入库</button>
      </div>
    `;

    parentEl.style.position = 'relative';
    parentEl.appendChild(dialog);

    // 状态
    let genType = 'pack'; // 'pack' | 'tileset' | 'prop'
    let genResult = null;

    function _setActiveType(type) {
      genType = type;
      const allBtns = ['ai-type-pack', 'ai-type-tileset', 'ai-type-prop'];
      for (const btnId of allBtns) {
        const btn = dialog.querySelector(`#${btnId}`);
        if (!btn) continue;
        const isActive = btnId === `ai-type-${type}`;
        btn.style.borderColor = isActive ? '#6a9a7a' : 'rgba(170,220,190,0.3)';
        btn.style.background = isActive ? 'rgba(100,180,140,0.15)' : 'rgba(255,255,255,0.5)';
        btn.style.fontWeight = isActive ? '600' : '400';
      }
      dialog.querySelector('#ai-gen-size-row').style.display = type === 'prop' ? 'block' : 'none';
      // 更新占位提示
      const descEl = dialog.querySelector('#ai-gen-desc');
      if (type === 'pack') descEl.placeholder = '输入主题（如: 星露谷小镇、暗黑森林、海边渔村）';
      else if (type === 'tileset') descEl.placeholder = '描述地面类型（如: 秋天落叶地面、雪地）';
      else descEl.placeholder = '描述单个物件（如: 一棵秋天的枫树）';
    }

    // 类型切换
    dialog.querySelector('#ai-type-pack').addEventListener('click', () => _setActiveType('pack'));
    dialog.querySelector('#ai-type-tileset').addEventListener('click', () => _setActiveType('tileset'));
    dialog.querySelector('#ai-type-prop').addEventListener('click', () => _setActiveType('prop'));

    // 等比例计算预览画布显示尺寸（防止 max-height 拉变形）
    function _fitPreview(previewCanvas, w, h, maxW = 380, maxH = 280) {
      const aspect = w / h;
      // 优先按 2x 缩放
      let dw = w * 2, dh = h * 2;
      if (dw > maxW) { dw = maxW; dh = dw / aspect; }
      if (dh > maxH) { dh = maxH; dw = dh * aspect; }
      previewCanvas.style.width = `${Math.round(dw)}px`;
      previewCanvas.style.height = `${Math.round(dh)}px`;
    }

    // 关闭
    dialog.querySelector('#ai-gen-close').addEventListener('click', () => dialog.remove());

    // 缩放滑块
    dialog.querySelector('#ai-gen-scale').addEventListener('input', (e) => {
      const pct = parseInt(e.target.value);
      dialog.querySelector('#ai-gen-scale-val').textContent = `${pct}%`;
      if (genResult && genResult.canvas) {
        const nw = Math.round(genResult.width * pct / 100);
        const nh = Math.round(genResult.height * pct / 100);
        dialog.querySelector('#ai-gen-scale-info').textContent =
          `原始: ${genResult.width}×${genResult.height}px → 缩放后: ${nw}×${nh}px (${Math.ceil(nw/32)}×${Math.ceil(nh/32)}格)`;
        // 实时更新预览
        const previewCanvas = dialog.querySelector('#ai-gen-preview-canvas');
        const scaled = aiGenerator.scaleCanvasRatio(genResult.canvas, pct / 100);
        previewCanvas.width = scaled.width;
        previewCanvas.height = scaled.height;
        _fitPreview(previewCanvas, scaled.width, scaled.height);
        const pctx = previewCanvas.getContext('2d');
        pctx.imageSmoothingEnabled = false;
        pctx.drawImage(scaled, 0, 0);
      }
    });

    // 生成
    dialog.querySelector('#ai-gen-btn').addEventListener('click', async () => {
      const desc = dialog.querySelector('#ai-gen-desc').value.trim();
      if (!desc) { core.logger.warn('请输入素材描述'); return; }

      const statusEl = dialog.querySelector('#ai-gen-status');
      const previewEl = dialog.querySelector('#ai-gen-preview');
      const saveBtn = dialog.querySelector('#ai-gen-save-btn');
      statusEl.style.display = 'block';
      previewEl.style.display = 'none';
      saveBtn.style.display = 'none';
      genResult = null;

      const onLog = (msg) => {
        statusEl.textContent = msg;
        core.logger.ai(msg);
      };

      try {
        if (genType === 'pack') {
          // ── 一键生成一套 ──
          const onProgress = (current, total, item) => {
            statusEl.textContent = `⏳ [${current}/${total}] ${item}...`;
          };
          genResult = await aiGenerator.generatePack(desc, onLog, onProgress);
          // 自动入库物件
          let propCount = 0;
          for (const prop of genResult.props) {
            const propId = 'ai_' + prop.name.replace(/[^a-zA-Z0-9_一-龥]/g, '_').slice(0, 25) + '_' + Date.now().toString(36).slice(-3);
            assetLibrary.addPropAsset(propId, prop.canvas, {
              source: 'ai_pack', category: 'prop',
              name: prop.name, tags: prop.tags, walkable: prop.walkable,
            });
            propCount++;
          }
          panelLeft.refresh();
          statusEl.textContent = `🎉 一套物件已入库! ${propCount}个物件`;
          core.logger.info(`📦 一套物件入库完成: ${propCount}个`);

        } else if (genType === 'tileset') {
          genResult = await aiGenerator.generateTileset(desc, 'stardew_valley', onLog);
          const previewCanvas = dialog.querySelector('#ai-gen-preview-canvas');
          previewCanvas.width = genResult.sourceCanvas.width;
          previewCanvas.height = genResult.sourceCanvas.height;
          _fitPreview(previewCanvas, genResult.sourceCanvas.width, genResult.sourceCanvas.height);
          const pctx = previewCanvas.getContext('2d');
          pctx.imageSmoothingEnabled = false;
          pctx.drawImage(genResult.sourceCanvas, 0, 0);
          previewEl.style.display = 'block';
          statusEl.textContent = `✅ 生成 ${genResult.tiles.length} 个瓦片，点击"入库"保存到素材库`;
          saveBtn.style.display = 'inline-block';

        } else {
          const w = parseInt(dialog.querySelector('#ai-gen-w').value) || 64;
          const h = parseInt(dialog.querySelector('#ai-gen-h').value) || 96;
          genResult = await aiGenerator.generateProp(desc, { estimatedSize: [w, h] }, onLog);
          const previewCanvas = dialog.querySelector('#ai-gen-preview-canvas');
          previewCanvas.width = genResult.canvas.width;
          previewCanvas.height = genResult.canvas.height;
          _fitPreview(previewCanvas, genResult.canvas.width, genResult.canvas.height);
          const pctx = previewCanvas.getContext('2d');
          pctx.imageSmoothingEnabled = false;
          pctx.drawImage(genResult.canvas, 0, 0);
          previewEl.style.display = 'block';
          statusEl.textContent = `✅ 生成物件 ${genResult.width}×${genResult.height}px，调整缩放后点击"入库"`;
          saveBtn.style.display = 'inline-block';
          // 显示缩放控件
          const scaleRow = dialog.querySelector('#ai-gen-scale-row');
          const scaleSlider = dialog.querySelector('#ai-gen-scale');
          const scaleVal = dialog.querySelector('#ai-gen-scale-val');
          const scaleInfo = dialog.querySelector('#ai-gen-scale-info');
          scaleRow.style.display = 'block';
          scaleSlider.value = '100';
          scaleVal.textContent = '100%';
          scaleInfo.textContent = `当前: ${genResult.width}×${genResult.height}px → ${Math.ceil(genResult.width/32)}×${Math.ceil(genResult.height/32)}格`;
          // 根据 maxDim + 保持比例的 fit 算法预估实际入库后格子数
          const previewType = _extractAssetTypeName(desc);
          const maxDim = (() => {
            if (/(栅栏|fence|路灯|lamp|招牌|sign|碑|树桩|stump|蘑菇|mushroom|仙人掌|cactus)/i.test(previewType)) return 3;
            if (/(树|tree|花|flower|草|grass|灌木|bush|石头|岩石|rock|stone)/i.test(previewType)) return 5;
            if (/(房屋|house|城堡|castle|塔|tower|神殿|temple|商店|shop|铁匠|smithy|客栈|inn)/i.test(previewType)) return 8;
            return 6;
          })();
          const aspect = genResult.width / genResult.height;
          let baseGW = Math.max(1, Math.round(genResult.width / 32));
          let baseGH = Math.max(1, Math.round(genResult.height / 32));
          if (baseGW > maxDim || baseGH > maxDim) {
            if (baseGW >= baseGH) { baseGW = maxDim; baseGH = Math.max(1, Math.round(maxDim / aspect)); }
            else { baseGH = maxDim; baseGW = Math.max(1, Math.round(maxDim * aspect)); }
          }
          let bestGW = baseGW, bestGH = baseGH;
          let bestDist = Math.abs(Math.log(aspect / (bestGW / bestGH)));
          for (let dw = -1; dw <= 1; dw++) {
            for (let dh = -1; dh <= 1; dh++) {
              const gw = Math.max(1, Math.min(maxDim, baseGW + dw));
              const gh = Math.max(1, Math.min(maxDim, baseGH + dh));
              const dist = Math.abs(Math.log(aspect / (gw / gh)));
              if (dist < bestDist) { bestGW = gw; bestGH = gh; bestDist = dist; }
            }
          }
          scaleInfo.textContent = `${genResult.width}×${genResult.height}px → 入库为 ${previewType} ${bestGW}×${bestGH}格 (上限${maxDim}格, 等比缩放)`;
        }
      } catch (e) {
        statusEl.textContent = `❌ 生成失败: ${e?.message || String(e)}`;
        core.logger.error(`AI生成失败: ${e?.message || String(e)}`);
      }
    });

    // 入库
    dialog.querySelector('#ai-gen-save-btn').addEventListener('click', () => {
      if (!genResult) return;

      const desc = dialog.querySelector('#ai-gen-desc').value.trim();
      const tags = dialog.querySelector('#ai-gen-tags').value.split(',').map(t => t.trim()).filter(Boolean);
      const walkable = dialog.querySelector('#ai-gen-walkable').checked;

      if (genType === 'tileset') {
        // 批量入库瓦片
        const typeName = _extractAssetTypeName(desc);
        const sourceName = 'ai_' + typeName + '_' + Date.now().toString(36).slice(-4);
        let count = 0;
        for (let i = 0; i < genResult.tiles.length; i++) {
          const tile = genResult.tiles[i];
          const meta = genResult.meta[i];
          const assetId = `${sourceName}_r${meta.row}c${meta.col}`;
          assetLibrary.addPropAsset(assetId, tile, {
            source: sourceName,
            category: 'terrain',
            name: `${typeName}_${meta.row}_${meta.col}`,
            description: desc,
            tags: [...tags],
            walkable,
          });
          count++;
        }
        core.logger.info(`💾 入库 ${count} 个瓦片 (${typeName})`);
      } else {
        // 入库单体物件（应用缩放）
        const scalePct = parseInt(dialog.querySelector('#ai-gen-scale')?.value || '100');
        let finalCanvas = genResult.canvas;
        if (scalePct !== 100) {
          finalCanvas = aiGenerator.scaleCanvasRatio(genResult.canvas, scalePct / 100);
        }
        // 从提示词提取简短类型名（树/栅栏/石头等），避免 name 为长 prompt
        const typeName = _extractAssetTypeName(desc);
        const assetId = 'ai_' + typeName + '_' + Date.now().toString(36).slice(-5);
        assetLibrary.addPropAsset(assetId, finalCanvas, {
          source: 'ai_generated',
          category: 'prop',
          name: typeName,            // 显示用的简短名称
          description: desc,         // 完整提示词存入 description 字段
          tags: [...tags],
          walkable,
        });
        core.logger.info(`💾 入库物件: ${typeName} (${finalCanvas.width}×${finalCanvas.height}px, 缩放${scalePct}%)`);
      }

      panelLeft.refresh();
      dialog.querySelector('#ai-gen-status').textContent = '✅ 已入库！可在左侧素材面板中找到';
      dialog.querySelector('#ai-gen-save-btn').style.display = 'none';
    });
  }

  // ── AI 布局对话框 ──

  function _showAILayoutDialog(parentEl) {
    // 不再用浮动弹窗，直接替换右侧面板内容
    const rpEl = panelRight.element;
    if (!rpEl) return;

    // 检查是否已经在显示AI布局（点击则切换回属性面板）
    if (rpEl.querySelector('#ai-layout-panel')) {
      _hideAILayoutPanel();
      return;
    }

    // 隐藏原始内容（不删除，方便恢复）
    for (const child of rpEl.children) {
      child.style.display = 'none';
    }

    // 创建AI布局覆盖面板
    const aiPanel = document.createElement('div');
    aiPanel.id = 'ai-layout-panel';
    Object.assign(aiPanel.style, { display:'flex', flexDirection:'column', height:'100%', overflow:'hidden' });

    aiPanel.innerHTML = `
        <div style="padding:8px 10px;font-weight:600;color:#5a5ab5;border-bottom:1px solid rgba(140,160,255,0.2);display:flex;align-items:center;justify-content:space-between;">
          <span>🤖 AI 布局</span>
          <button id="ai-layout-close" style="font-size:12px;padding:2px 8px;cursor:pointer;border:1px solid rgba(200,100,100,0.3);border-radius:3px;background:rgba(200,100,100,0.1);color:#8a4a4a;">返回</button>
        </div>
        <div style="flex:1;overflow-y:auto;padding:10px;">
          <div style="margin-bottom:10px;">
            <label style="font-size:11px;color:#5a5ab5;font-weight:600;">场景描述</label>
            <textarea id="ai-layout-desc" rows="3" placeholder="中央是小镇广场，有3-4栋房子。北边是森林，南边有河..."
              style="width:100%;box-sizing:border-box;margin-top:4px;padding:6px;border:1.5px solid rgba(140,160,255,0.3);border-radius:6px;font-size:11px;font-family:${FONT};resize:vertical;outline:none;"></textarea>
          </div>
          <div style="margin-bottom:10px;font-size:10px;color:#6a6a9a;padding:6px;background:rgba(140,160,255,0.05);border-radius:4px;">
            🗺️ 地图: 480×270格 | 低分辨率图: 96×54px (×5放大)
          </div>
          <div id="ai-layout-status" style="min-height:28px;padding:6px;background:rgba(0,0,0,0.03);border-radius:4px;font-size:10px;color:#8a9a8a;margin-bottom:10px;display:none;"></div>
          <div id="ai-layout-preview-img" style="display:none;margin-bottom:10px;text-align:center;border:1px solid rgba(140,160,255,0.2);border-radius:6px;padding:4px;background:#fafafa;">
          </div>
          <div style="display:flex;flex-direction:column;gap:6px;">
            <button id="ai-layout-load-btn" style="padding:7px;font-size:11px;cursor:pointer;border:1.5px solid #8a6ab5;border-radius:6px;background:rgba(160,120,255,0.12);color:#6a4a9a;font-weight:600;">📂 加载已有布局图</button>
            <button id="ai-layout-img-btn" style="padding:7px;font-size:11px;cursor:pointer;border:1.5px solid #5a5ab5;border-radius:6px;background:rgba(140,160,255,0.12);color:#5a5ab5;font-weight:600;">🖼️ 生成布局图 (生图模型)</button>
            <button id="ai-layout-btn" style="padding:7px;font-size:11px;cursor:pointer;border:1.5px solid rgba(100,100,180,0.4);border-radius:6px;background:rgba(140,160,255,0.05);color:#7a7aaa;font-size:10px;">⚡ 文本模式 (JSON分区)</button>
            <button id="ai-layout-apply" style="padding:7px;font-size:11px;cursor:pointer;border:1.5px solid #2a8a2a;border-radius:6px;background:rgba(80,200,80,0.12);color:#2a7a2a;font-weight:600;display:none;">✅ 确认应用到地图</button>
            <button id="ai-layout-cancel" style="padding:7px;font-size:11px;cursor:pointer;border:1.5px solid rgba(200,100,100,0.3);border-radius:6px;background:rgba(200,100,100,0.06);color:#8a4a4a;display:none;">✕ 取消</button>
          </div>
        </div>
    `;

    rpEl.appendChild(aiPanel);

    // 返回按钮
    rpEl.querySelector('#ai-layout-close').addEventListener('click', () => _hideAILayoutPanel());

    // 生成预览
    let _pendingPlan = null;
    let _pendingBase64 = null;
    let _pendingDesc = '';

    // ── 加载已有布局图（从磁盘读取 layout_preview.png）──
    rpEl.querySelector('#ai-layout-load-btn').addEventListener('click', async () => {
      const statusEl = rpEl.querySelector('#ai-layout-status');
      const applyBtn = rpEl.querySelector('#ai-layout-apply');
      const cancelBtn = rpEl.querySelector('#ai-layout-cancel');
      const previewEl = rpEl.querySelector('#ai-layout-preview-img');
      statusEl.style.display = 'block';
      statusEl.textContent = '📂 加载布局图...';
      applyBtn.style.display = 'none';
      cancelBtn.style.display = 'none';
      _pendingPlan = null;
      _pendingBase64 = null;

      try {
        const bytes = await fs.readFile(`${MAPS_DIR}/layout_preview.png`, { baseDir: 11 });
        const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
        const url = URL.createObjectURL(blob);
        const img = await new Promise((res, rej) => {
          const i = new Image();
          i.onload = () => res(i);
          i.onerror = () => rej(new Error('图片加载失败'));
          i.src = url;
        });
        URL.revokeObjectURL(url);

        // 转为 base64
        const tmpCanvas = document.createElement('canvas');
        tmpCanvas.width = img.width;
        tmpCanvas.height = img.height;
        const tmpCtx = tmpCanvas.getContext('2d');
        tmpCtx.drawImage(img, 0, 0);
        _pendingBase64 = tmpCanvas.toDataURL('image/png').replace(/^data:image\/\w+;base64,/, '');

        // 显示预览
        const previewCanvas = document.createElement('canvas');
        previewCanvas.width = img.width;
        previewCanvas.height = img.height;
        const pCtx = previewCanvas.getContext('2d');
        pCtx.imageSmoothingEnabled = false;
        pCtx.drawImage(img, 0, 0);
        previewCanvas.style.cssText = 'width:100%;max-width:220px;height:auto;image-rendering:pixelated;border-radius:4px;';

        previewEl.style.display = 'block';
        previewEl.innerHTML = '';
        previewEl.appendChild(previewCanvas);

        statusEl.textContent = '👁️ 已加载布局图，确认后应用到地图';
        applyBtn.style.display = 'block';
        cancelBtn.style.display = 'block';
        core.logger.info('📂 已加载 layout_preview.png');
      } catch (e) {
        statusEl.textContent = `❌ 加载失败: ${e?.message || '文件不存在'}`;
        core.logger.error(`加载布局图失败: ${e?.message}`);
      }
    });

    // ── 图像模式：生成低分辨率布局图 ──
    rpEl.querySelector('#ai-layout-img-btn').addEventListener('click', async () => {
      const desc = rpEl.querySelector('#ai-layout-desc').value.trim();
      if (!desc) { core.logger.warn('请输入场景描述'); return; }

      const statusEl = rpEl.querySelector('#ai-layout-status');
      const applyBtn = rpEl.querySelector('#ai-layout-apply');
      const cancelBtn = rpEl.querySelector('#ai-layout-cancel');
      const previewEl = rpEl.querySelector('#ai-layout-preview-img');
      statusEl.style.display = 'block';
      statusEl.textContent = '⏳ 生图模型生成布局图中...';
      applyBtn.style.display = 'none';
      cancelBtn.style.display = 'none';
      previewEl.style.display = 'none';
      _pendingPlan = null;
      _pendingBase64 = null;

      const onLog = (msg) => {
        statusEl.textContent = msg;
        core.logger.ai(msg);
      };

      try {
        const result = await aiLayout.generateLayoutImage(desc, onLog);
        _pendingBase64 = result.base64;
        _pendingDesc = desc;
        _pendingDescGlobal = desc;

        // 显示预览图
        previewEl.style.display = 'block';
        previewEl.innerHTML = '';
        result.previewCanvas.style.cssText = 'width:100%;max-width:220px;height:auto;image-rendering:pixelated;border-radius:4px;';
        previewEl.appendChild(result.previewCanvas);

        // 保存到磁盘
        try {
          const pngData = result.previewCanvas.toDataURL('image/png').replace(/^data:image\/\w+;base64,/, '');
          const bin = atob(pngData);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          await fs.mkdir(MAPS_DIR, { baseDir: 11, recursive: true });
          await fs.writeFile(`${MAPS_DIR}/layout_preview.png`, bytes, { baseDir: 11 });
          onLog('💾 已保存 layout_preview.png');
        } catch (e) {
          onLog(`⚠️ 保存失败: ${e?.message}`);
        }

        statusEl.textContent = '👁️ 布局图已生成，确认后应用到地图';
        applyBtn.style.display = 'block';
        cancelBtn.style.display = 'block';
      } catch (e) {
        statusEl.textContent = `❌ ${e?.message || String(e)}`;
        core.logger.error(`AI布局图失败: ${e?.message || String(e)}`);
      }
    });

    // ── 文本模式（JSON分区，保留原有逻辑）──
    rpEl.querySelector('#ai-layout-btn').addEventListener('click', async () => {
      const desc = rpEl.querySelector('#ai-layout-desc').value.trim();
      if (!desc) { core.logger.warn('请输入场景描述'); return; }

      const statusEl = rpEl.querySelector('#ai-layout-status');
      const applyBtn = rpEl.querySelector('#ai-layout-apply');
      const cancelBtn = rpEl.querySelector('#ai-layout-cancel');
      statusEl.style.display = 'block';
      statusEl.textContent = '⏳ AI文本规划中...';
      applyBtn.style.display = 'none';
      cancelBtn.style.display = 'none';
      _pendingPlan = null;
      _pendingBase64 = null;
      panelCanvas.setLayoutPreview(null);

      const onLog = (msg) => {
        statusEl.textContent = msg;
        core.logger.ai(msg);
      };

      try {
        const plan = await aiLayout.generateLayout(desc, assetLibrary, {}, onLog);
        _pendingPlan = plan;
        _pendingDescGlobal = desc;
        panelCanvas.setLayoutPreview(plan);
        statusEl.textContent = `👁️ 预览: ${plan.ground.length}区域 + ${plan.objects.length}物件`;
        applyBtn.style.display = 'block';
        cancelBtn.style.display = 'block';
      } catch (e) {
        statusEl.textContent = `❌ ${e?.message || String(e)}`;
        core.logger.error(`AI布局失败: ${e?.message || String(e)}`);
      }
    });

    // 确认应用（支持图像模式和文本模式）
    rpEl.querySelector('#ai-layout-apply').addEventListener('click', async () => {
      const statusEl = rpEl.querySelector('#ai-layout-status');
      const onLog = (msg) => {
        statusEl.textContent = msg;
        core.logger.ai(msg);
      };

      try {
        let plan;
        if (_pendingBase64) {
          // 图像模式：解析布局图 → 生成 plan → 应用（含 4.4 建筑 + 4.5 散布）
          statusEl.textContent = '⏳ 正在解析布局图并生成地图...';
          plan = await aiLayout.applyLayoutImage(_pendingBase64, assetLibrary, onLog, {
            description: _pendingDesc,
          });
        } else if (_pendingPlan) {
          // 文本模式：直接使用已生成的 plan
          plan = _pendingPlan;
        } else {
          return;
        }

        // 清空现有地图（移除旧的物件和瓦片）
        mapStore.reset();
        const result = aiLayout.applyLayout(plan, mapStore, onLog, assetLibrary);
        core.bus.emit('map:changed', { source: 'ai-layout' });
        core.logger.info(`🗺️ 已应用: ${result.tilesPlaced}格地面 + ${result.objectsPlaced}物件`);
        statusEl.textContent = `🎉 完成! ${result.tilesPlaced}格 + ${result.objectsPlaced}物件`;
        _pendingPlan = null;
        _pendingBase64 = null;
        panelCanvas.setLayoutPreview(null);
        rpEl.querySelector('#ai-layout-apply').style.display = 'none';
        rpEl.querySelector('#ai-layout-cancel').style.display = 'none';
      } catch (e) {
        statusEl.textContent = `❌ 应用失败: ${e?.message || String(e)}`;
        core.logger.error(`应用布局失败: ${e?.message || String(e)}`);
      }
    });

    // 取消预览
    rpEl.querySelector('#ai-layout-cancel').addEventListener('click', () => {
      _pendingPlan = null;
      _pendingBase64 = null;
      panelCanvas.setLayoutPreview(null);
      rpEl.querySelector('#ai-layout-apply').style.display = 'none';
      rpEl.querySelector('#ai-layout-cancel').style.display = 'none';
      rpEl.querySelector('#ai-layout-preview-img').style.display = 'none';
      rpEl.querySelector('#ai-layout-status').textContent = '已取消。';
    });

    function _hideAILayoutPanel() {
      panelCanvas.setLayoutPreview(null);
      // 移除AI布局覆盖面板
      const aiPanel = rpEl.querySelector('#ai-layout-panel');
      if (aiPanel) aiPanel.remove();
      // 恢复原始子元素可见性
      for (const child of rpEl.children) {
        child.style.display = '';
      }
    }
  }

  // ── 保存/加载 ──

  // 固定地图文件名（单地图模式，不再每次生成新ID）
  const MAP_FILE = `${MAPS_DIR}/current_map.json`;

  async function _saveMap() {
    try {
      const json = mapStore.toJSON();
      const jsonStr = JSON.stringify(json, null, 2);
      const bytes = new TextEncoder().encode(jsonStr);

      await fs.mkdir(MAPS_DIR, { baseDir: 11, recursive: true });
      await fs.writeFile(MAP_FILE, bytes, { baseDir: 11 });

      core.logger.info(`💾 已保存: ${MAP_FILE} (${(bytes.length / 1024).toFixed(1)}KB)`);
    } catch (e) {
      core.logger.error(`保存失败: ${e?.message || String(e)}`);
    }
  }

  async function _loadMap() {
    try {
      core.logger.info(`加载地图: ${MAP_FILE}...`);

      // 尝试多种方式读取（兼容不同Tauri版本）
      let text;
      try {
        // 方式1: fs.readFile (Tauri v2 plugin-fs)
        const bytes = await fs.readFile(MAP_FILE, { baseDir: 11 });
        text = new TextDecoder().decode(new Uint8Array(bytes));
      } catch (_) {
        // 方式2: fs.readTextFile (某些Tauri版本)
        if (fs.readTextFile) {
          text = await fs.readTextFile(MAP_FILE, { baseDir: 11 });
        } else {
          throw _;
        }
      }

      const json = JSON.parse(text);
      mapStore.fromJSON(json);
      core.history.clear();
      panelLeft.refresh();
      renderer.resetCamera();

      core.logger.info(`✅ 加载完成: ${mapStore.meta.name} (${json.objects?.length || 0}物件)`);
    } catch (e) {
      const msg = e?.message || String(e);
      if (msg.includes('not found') || msg.includes('No such') || msg === 'undefined' || msg.includes('os error')) {
        core.logger.warn('没有已保存的地图，请先保存当前编辑');
      } else {
        core.logger.error(`加载失败: ${msg}`);
      }
    }
  }

  // 启动时自动尝试加载上次保存的地图
  async function _tryAutoLoad() {
    try {
      const bytes = await fs.readFile(MAP_FILE, { baseDir: 11 });
      const text = new TextDecoder().decode(new Uint8Array(bytes));
      const json = JSON.parse(text);
      mapStore.fromJSON(json);
      renderer.resetCamera();
      core.logger.info(`✅ 自动加载上次保存的地图: ${mapStore.meta.name}`);
      // 预热室内缓存：让磁盘上已生成的室内自动加载到内存（不入队、不调 AI）
      try {
        const r = await interiorGen.preloadCache(mapStore);
        if (r.cached > 0) {
          core.logger.info(`🏠 已加载 ${r.cached}/${r.totalAssets} 款建筑的室内缓存`);
        }
        if (r.missing.length > 0) {
          core.logger.warn(`⚠️ ${r.missing.length} 款建筑还未生成室内（点 🏠 生成室内 按钮）`);
        }
      } catch (_) {}
    } catch (_) {
      // 文件不存在，正常现象，使用空白地图
      core.logger.info('新建空白地图 (90×60)');
    }
  }

  return { open, stop };
}
