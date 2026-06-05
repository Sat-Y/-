/**
 * engine/renderer.js — 瓦片地图渲染引擎
 *
 * 职责：
 *   1. 分层渲染（ground → decoration → objects/structures(Y-sort) → roof）
 *   2. 相机系统（跟随 / 平移 / 缩放）
 *   3. 网格线 + 碰撞可视化 + 悬停高亮
 *   4. 选区可视化
 */

// 常量（与 editor-core.js 保持同步）
const TILE_SIZE = 32;
const GRID_W = 480;
const GRID_H = 270;
const MAP_PX_W = GRID_W * TILE_SIZE; // 15360
const MAP_PX_H = GRID_H * TILE_SIZE; // 8640

export function createRenderer() {
  // 相机状态
  const camera = {
    x: MAP_PX_W / 2,
    y: MAP_PX_H / 2,
    zoom: 1,
    panX: 0,
    panY: 0,
  };

  // 视口信息（每帧计算）
  const viewport = {
    offsetX: 0, offsetY: 0,
    scale: 1,
    visMinX: 0, visMinY: 0, visMaxX: MAP_PX_W, visMaxY: MAP_PX_H,
  };

  // 记录最后一次渲染的 canvas 尺寸（用于鼠标坐标转换）
  let _lastCanvasW = 0;
  let _lastCanvasH = 0;

  // ═══════════════════════════════════════════════════════
  // 主渲染
  // ═══════════════════════════════════════════════════════

  /**
   * @param {CanvasRenderingContext2D} ctx
   * @param {number} canvasW - canvas 像素宽
   * @param {number} canvasH - canvas 像素高
   * @param {object} mapStore
   * @param {object} assetLibrary
   * @param {object} opts - { showGrid, showCollision, hoverTile, selection, mode, character, collisionGrid }
   */
  function render(ctx, canvasW, canvasH, mapStore, assetLibrary, opts = {}) {
    const {
      showGrid = false,
      showCollision = false,
      hoverTile = null,
      selection = null,
      selectedObjId = null,
      mode = 'edit_ground',
      character = null,
      collisionGrid = null,
      timestamp = 0,
      interiorData = null,
      layoutPreview = null,  // AI布局预览数据 { ground:[], objects:[] }
      interactionHint = null, // {text} 或 null，显示在角色头顶
    } = opts;

    // 如果有室内数据，渲染室内模式
    if (interiorData) {
      _renderInterior(ctx, canvasW, canvasH, interiorData, assetLibrary, opts);
      return;
    }

    // 清屏
    ctx.fillStyle = '#2a3a2a';
    ctx.fillRect(0, 0, canvasW, canvasH);

    // 记录尺寸供坐标转换使用
    _lastCanvasW = canvasW;
    _lastCanvasH = canvasH;

    // 计算视口变换
    _computeViewport(canvasW, canvasH);

    ctx.save();
    ctx.translate(viewport.offsetX, viewport.offsetY);
    ctx.scale(viewport.scale, viewport.scale);

    // 计算可见格子范围
    const startCol = Math.max(0, Math.floor(viewport.visMinX / TILE_SIZE));
    const endCol = Math.min(GRID_W, Math.ceil(viewport.visMaxX / TILE_SIZE));
    const startRow = Math.max(0, Math.floor(viewport.visMinY / TILE_SIZE));
    const endRow = Math.min(GRID_H, Math.ceil(viewport.visMaxY / TILE_SIZE));

    // Layer 0: Ground
    _renderGroundLayer(ctx, mapStore, assetLibrary, startCol, endCol, startRow, endRow);

    // Layer 1: Decorations
    _renderDecorations(ctx, mapStore, assetLibrary);

    // Layer 2+3: Objects + Structures (Y-sorted) + Character
    _renderObjectsYSorted(ctx, mapStore, assetLibrary, character, timestamp, interactionHint);

    // 选中物件高亮框
    if (selectedObjId) {
      _renderSelectedObject(ctx, mapStore, selectedObjId);
    }

    // AI布局预览覆盖
    if (layoutPreview) {
      _renderLayoutPreview(ctx, layoutPreview);
    }

    // 网格线
    if (showGrid) {
      _renderGrid(ctx, startCol, endCol, startRow, endRow);
    }

    // 碰撞可视化
    if (showCollision && collisionGrid) {
      _renderCollision(ctx, collisionGrid, startCol, endCol, startRow, endRow);
    }

    // 悬停高亮
    if (hoverTile) {
      _renderHover(ctx, hoverTile);
    }

    // 选区
    if (selection) {
      _renderSelection(ctx, selection);
    }

    ctx.restore();

    // HUD（屏幕空间）
    _renderHUD(ctx, canvasW, canvasH, mapStore, opts);
  }

  // ═══════════════════════════════════════════════════════
  // 相机计算
  // ═══════════════════════════════════════════════════════

  function _computeViewport(canvasW, canvasH) {
    const scale = camera.zoom;
    viewport.scale = scale;

    // 偏移 = canvas中心 - 相机位置*缩放 + 平移
    viewport.offsetX = canvasW / 2 - camera.x * scale + camera.panX;
    viewport.offsetY = canvasH / 2 - camera.y * scale + camera.panY;

    // 可见世界坐标范围
    viewport.visMinX = (0 - viewport.offsetX) / scale;
    viewport.visMinY = (0 - viewport.offsetY) / scale;
    viewport.visMaxX = (canvasW - viewport.offsetX) / scale;
    viewport.visMaxY = (canvasH - viewport.offsetY) / scale;
  }

  // ═══════════════════════════════════════════════════════
  // 分层渲染
  // ═══════════════════════════════════════════════════════

  function _renderGroundLayer(ctx, mapStore, assetLib, startCol, endCol, startRow, endRow) {
    // Layer 0: 纯色底层（行内合并同色格子）
    for (let y = startRow; y < endRow; y++) {
      let runStart = startCol;
      let runColor = mapStore.getGroundBase(runStart, y);

      for (let x = startCol + 1; x <= endCol; x++) {
        const color = x < endCol ? mapStore.getGroundBase(x, y) : null;
        if (color !== runColor) {
          if (runColor) {
            ctx.fillStyle = runColor;
            ctx.fillRect(runStart * TILE_SIZE, y * TILE_SIZE, (x - runStart) * TILE_SIZE, TILE_SIZE);
          } else {
            for (let bx = runStart; bx < x; bx++) {
              const isLight = (bx + y) % 2 === 0;
              ctx.fillStyle = isLight ? '#3a4a3a' : '#354535';
              ctx.fillRect(bx * TILE_SIZE, y * TILE_SIZE, TILE_SIZE, TILE_SIZE);
            }
          }
          runStart = x;
          runColor = color;
        }
      }
    }

    // Layer 1: 瓦片层（铺设瓦片后显示在底色上方）
    for (let y = startRow; y < endRow; y++) {
      for (let x = startCol; x < endCol; x++) {
        const assetId = mapStore.getGroundTile(x, y);
        if (!assetId) continue;
        const thumb = assetLib.getThumbnail(assetId);
        if (thumb) {
          ctx.drawImage(thumb, x * TILE_SIZE, y * TILE_SIZE, TILE_SIZE, TILE_SIZE);
        }
      }
    }
  }

  function _renderDecorations(ctx, mapStore, assetLib) {
    const decos = mapStore.state.decorations;
    for (const deco of decos) {
      const thumb = assetLib.getThumbnail(deco.asset);
      if (!thumb) continue;
      const px = deco.x * TILE_SIZE;
      const py = deco.y * TILE_SIZE;
      // 裁剪不可见的
      if (px + TILE_SIZE < viewport.visMinX || px > viewport.visMaxX) continue;
      if (py + TILE_SIZE < viewport.visMinY || py > viewport.visMaxY) continue;
      ctx.drawImage(thumb, px, py);
    }
  }

  function _renderObjectsYSorted(ctx, mapStore, assetLib, character, timestamp, interactionHint = null) {
    const sortables = [];

    // 收集物件（视口过滤：只处理可见区域内的物件）
    for (const obj of mapStore.state.objects) {
      const scale = (obj.scale || 100) / 100;
      const px = obj.x * TILE_SIZE;
      const py = obj.y * TILE_SIZE;
      const pw = (obj.gridW || 1) * TILE_SIZE * scale;
      const ph = (obj.gridH || 1) * TILE_SIZE * scale;
      // 视口裁剪（提前跳过不可见物件）
      if (px + pw < viewport.visMinX || px > viewport.visMaxX) continue;
      if (py + ph < viewport.visMinY || py > viewport.visMaxY) continue;
      const thumb = assetLib.getThumbnail(obj.asset);
      if (!thumb) continue;
      // 墙状物件（栅栏/招牌等）：用顶端 y 排序 → 先画 → 角色不被遮挡
      // 灯柱：用普通 Y-sort（脚底略上），让角色站灯前可遮住灯柱底部，站灯后被灯柱遮挡（更自然）
      const tags = obj.tags || [];
      const isWall = tags.includes('fence') || tags.includes('wall') ||
                     tags.includes('sign') || tags.includes('post');
      sortables.push({
        type: 'object',
        sortY: isWall ? py : (py + ph * 0.85),
        data: obj,
        canvas: thumb,
        x: px, y: py, w: pw, h: ph,
      });
    }

    // 收集建筑 body（视口过滤）
    for (const bld of mapStore.state.structures) {
      const scale = (bld.scale || 100) / 100;
      const px = bld.x * TILE_SIZE;
      const py = bld.y * TILE_SIZE;
      const pw = (bld.gridW || 1) * TILE_SIZE * scale;
      const ph = (bld.gridH || 1) * TILE_SIZE * scale;
      if (px + pw < viewport.visMinX || px > viewport.visMaxX) continue;
      if (py + ph < viewport.visMinY || py > viewport.visMaxY) continue;
      const thumb = assetLib.getThumbnail(bld.asset);
      if (!thumb) continue;
      sortables.push({
        type: 'structure',
        sortY: py + ph * 0.85,
        data: bld,
        canvas: thumb,
        x: px, y: py, w: pw, h: ph,
      });
    }

    // 收集角色
    if (character) {
      sortables.push({
        type: 'character',
        sortY: character.y,
        data: character,
      });
    }

    // Y-sort
    sortables.sort((a, b) => a.sortY - b.sortY);

    // 渲染
    for (const item of sortables) {
      if (item.type === 'character') {
        _renderCharacter(ctx, item.data, timestamp);
      } else {
        ctx.drawImage(item.canvas, item.x, item.y, item.w, item.h);
      }
    }

    // 交互提示气泡（角色头顶）
    if (character && interactionHint) {
      _renderInteractionHint(ctx, character, interactionHint, timestamp);
    }
  }

  function _renderCharacter(ctx, char, timestamp) {
    const size = char.size || 32;
    const height = Math.round(size * 1.7); // 1.7格高
    ctx.save();
    ctx.translate(char.x, char.y);

    // 角色阴影
    ctx.fillStyle = 'rgba(0,0,0,0.2)';
    ctx.beginPath();
    ctx.ellipse(0, -2, size * 0.4, size * 0.15, 0, 0, Math.PI * 2);
    ctx.fill();

    // 角色身体（蓝色方块 + 走动摆动）
    const bobY = char.moving ? Math.sin((timestamp || 0) * 0.01) * 2 : 0;
    ctx.fillStyle = '#4a90d9';
    ctx.fillRect(-size / 2, -height + bobY, size, height);

    // 头部高亮
    ctx.fillStyle = '#6ab0f0';
    ctx.fillRect(-size / 2 + 4, -height + bobY + 2, size - 8, height * 0.3);

    // 方向指示箭头
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    switch (char.facing) {
      case 'up':    ctx.moveTo(0, -height + 2); ctx.lineTo(-4, -height + 8); ctx.lineTo(4, -height + 8); break;
      case 'down':  ctx.moveTo(0, -2); ctx.lineTo(-4, -8); ctx.lineTo(4, -8); break;
      case 'left':  ctx.moveTo(-size / 2 + 2, -height / 2); ctx.lineTo(-size / 2 + 8, -height / 2 - 4); ctx.lineTo(-size / 2 + 8, -height / 2 + 4); break;
      case 'right': ctx.moveTo(size / 2 - 2, -height / 2); ctx.lineTo(size / 2 - 8, -height / 2 - 4); ctx.lineTo(size / 2 - 8, -height / 2 + 4); break;
    }
    ctx.fill();

    ctx.restore();
  }

  /**
   * 在角色头顶绘制交互提示气泡（如"按 E 进入"）
   * 注意：此函数在主世界变换坐标系下调用，会自动按 viewport 缩放
   */
  function _renderInteractionHint(ctx, char, hint, timestamp) {
    const text = hint.text || '按 E 互动';
    const size = char.size || 32;
    const charHeight = Math.round(size * 1.7);
    // 上下浮动动画
    const bob = Math.sin((timestamp || 0) * 0.005) * 2;
    const cx = char.x;
    const cy = char.y - charHeight - 18 + bob;

    ctx.save();
    // 文字背景气泡
    ctx.font = 'bold 14px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const padX = 8, padY = 4;
    const tw = ctx.measureText(text).width;
    const bw = tw + padX * 2;
    const bh = 22;
    const bx = cx - bw / 2;
    const by = cy - bh / 2;

    // 圆角矩形背景
    ctx.fillStyle = 'rgba(0, 0, 0, 0.78)';
    ctx.strokeStyle = '#ffe066';
    ctx.lineWidth = 1.5;
    const r = 6;
    ctx.beginPath();
    ctx.moveTo(bx + r, by);
    ctx.lineTo(bx + bw - r, by);
    ctx.quadraticCurveTo(bx + bw, by, bx + bw, by + r);
    ctx.lineTo(bx + bw, by + bh - r);
    ctx.quadraticCurveTo(bx + bw, by + bh, bx + bw - r, by + bh);
    // 底部小三角指向角色
    ctx.lineTo(cx + 5, by + bh);
    ctx.lineTo(cx, by + bh + 5);
    ctx.lineTo(cx - 5, by + bh);
    ctx.lineTo(bx + r, by + bh);
    ctx.quadraticCurveTo(bx, by + bh, bx, by + bh - r);
    ctx.lineTo(bx, by + r);
    ctx.quadraticCurveTo(bx, by, bx + r, by);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // 文字
    ctx.fillStyle = '#ffe066';
    ctx.fillText(text, cx, by + bh / 2);
    ctx.restore();
  }

  function _renderGrid(ctx, startCol, endCol, startRow, endRow) {
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 0.5;
    ctx.beginPath();

    // 垂直线
    for (let x = startCol; x <= endCol; x++) {
      const px = x * TILE_SIZE;
      ctx.moveTo(px, startRow * TILE_SIZE);
      ctx.lineTo(px, endRow * TILE_SIZE);
    }
    // 水平线
    for (let y = startRow; y <= endRow; y++) {
      const py = y * TILE_SIZE;
      ctx.moveTo(startCol * TILE_SIZE, py);
      ctx.lineTo(endCol * TILE_SIZE, py);
    }
    ctx.stroke();

    // 区块边界（粗线）
    ctx.strokeStyle = 'rgba(255,200,100,0.25)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let x = 0; x <= 3; x++) {
      const px = x * 30 * TILE_SIZE;
      ctx.moveTo(px, 0);
      ctx.lineTo(px, GRID_H * TILE_SIZE);
    }
    for (let y = 0; y <= 3; y++) {
      const py = y * 20 * TILE_SIZE;
      ctx.moveTo(0, py);
      ctx.lineTo(GRID_W * TILE_SIZE, py);
    }
    ctx.stroke();
  }

  function _renderCollision(ctx, grid, startCol, endCol, startRow, endRow) {
    ctx.fillStyle = 'rgba(255,60,60,0.3)';
    for (let y = startRow; y < endRow; y++) {
      for (let x = startCol; x < endCol; x++) {
        if (grid[y * GRID_W + x]) {
          ctx.fillRect(x * TILE_SIZE + 1, y * TILE_SIZE + 1, TILE_SIZE - 2, TILE_SIZE - 2);
        }
      }
    }
  }

  function _renderHover(ctx, tile) {
    ctx.strokeStyle = 'rgba(100,220,255,0.8)';
    ctx.lineWidth = 2;
    ctx.strokeRect(tile.x * TILE_SIZE, tile.y * TILE_SIZE, TILE_SIZE, TILE_SIZE);
  }

  function _renderSelection(ctx, sel) {
    const x1 = Math.min(sel.x1, sel.x2) * TILE_SIZE;
    const y1 = Math.min(sel.y1, sel.y2) * TILE_SIZE;
    const w = (Math.abs(sel.x2 - sel.x1) + 1) * TILE_SIZE;
    const h = (Math.abs(sel.y2 - sel.y1) + 1) * TILE_SIZE;
    ctx.fillStyle = 'rgba(100,150,255,0.15)';
    ctx.fillRect(x1, y1, w, h);
    ctx.strokeStyle = 'rgba(100,150,255,0.7)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 3]);
    ctx.strokeRect(x1, y1, w, h);
    ctx.setLineDash([]);
  }

  function _renderSelectedObject(ctx, mapStore, objId) {
    // 在所有层中查找选中物件
    const allObjs = [...mapStore.state.objects, ...mapStore.state.decorations, ...mapStore.state.structures];
    const obj = allObjs.find(o => o.id === objId);
    if (!obj) return;

    const scale = (obj.scale || 100) / 100;
    const px = (obj._previewX ?? obj.x) * TILE_SIZE;
    const py = (obj._previewY ?? obj.y) * TILE_SIZE;
    const pw = (obj.gridW || 1) * TILE_SIZE * scale;
    const ph = (obj.gridH || 1) * TILE_SIZE * scale;

    // 选中框（绿色虚线）
    ctx.strokeStyle = 'rgba(80,220,120,0.9)';
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(px - 1, py - 1, pw + 2, ph + 2);
    ctx.setLineDash([]);

    // 物件名称标签
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    const label = obj.name || obj.id;
    ctx.font = '10px monospace';
    const tw = ctx.measureText(label).width;
    ctx.fillRect(px, py - 14, tw + 6, 13);
    ctx.fillStyle = '#8f8';
    ctx.fillText(label, px + 3, py - 4);

    // 拖动时显示半透明预览
    if (obj._previewX !== undefined && obj._previewX !== obj.x) {
      ctx.globalAlpha = 0.4;
      ctx.fillStyle = 'rgba(80,220,120,0.3)';
      ctx.fillRect(px, py, pw, ph);
      ctx.globalAlpha = 1;
    }
  }

  function _renderHUD(ctx, canvasW, canvasH, mapStore, opts) {
    const { hoverTile, mode, character } = opts;
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(0, canvasH - 28, canvasW, 28);
    ctx.fillStyle = '#ddd';
    ctx.font = '12px monospace';

    let info = `模式: ${mode}`;
    if (hoverTile) {
      const tile = mapStore.getGroundTile(hoverTile.x, hoverTile.y);
      info += ` │ 格子: (${hoverTile.x}, ${hoverTile.y}) │ 瓦片: ${tile || '空'}`;
    }
    if (character) {
      info += ` │ 角色: (${Math.round(character.x)}, ${Math.round(character.y)})`;
    }
    info += ` │ 缩放: ${Math.round(camera.zoom * 100)}%`;

    ctx.fillText(info, 8, canvasH - 10);
    ctx.restore();
  }

  // ═══════════════════════════════════════════════════════
  // AI布局预览渲染
  // ═══════════════════════════════════════════════════════

  function _renderLayoutPreview(ctx, preview) {
    // 颜色映射：根据语义标签判断区域颜色
    function _getZoneColor(assetId) {
      const id = (assetId || '').toLowerCase();
      // 精确匹配类型
      if (id === 'water' || id === 'river' || id === 'lake' || id.includes('water')) {
        return 'rgba(50,130,220,0.55)';   // 蓝色 = 水
      }
      if (id === 'forest') return 'rgba(20,80,30,0.55)';      // 深绿 = 森林
      if (id === 'shrub') return 'rgba(60,120,50,0.45)';      // 中绿 = 灌木
      if (id === 'dark' || id === 'cave' || id === 'dark_camp') {
        return 'rgba(75,0,130,0.5)';
      }
      if (id === 'town') return 'rgba(139,90,43,0.55)';       // 棕色 = 城镇建筑
      if (id === 'plaza') return 'rgba(210,105,30,0.55)';     // 橙棕 = 广场
      if (id === 'town_ground') return 'rgba(222,184,135,0.5)';// 米色 = 城镇地面
      if (id === 'farmland') return 'rgba(154,205,50,0.45)';  // 黄绿 = 农田
      if (id === 'pasture') return 'rgba(240,230,140,0.45)';  // 淡黄 = 牧场
      if (id === 'rock') return 'rgba(119,136,153,0.55)';     // 灰石 = 矿区
      if (id === 'road' || id === 'path' || id.includes('stone') || id.includes('path')) {
        return 'rgba(160,160,180,0.55)';
      }
      if (id === 'sand' || id === 'beach' || id === 'desert' || id.includes('sand')) {
        return 'rgba(220,200,80,0.5)';
      }
      if (id === 'grass' || id.includes('grass')) {
        return 'rgba(80,200,100,0.3)';
      }
      return 'rgba(150,150,150,0.3)';
    }

    // 渲染地面区域
    if (preview.ground) {
      const showPerFillLabel = !preview.labels;
      for (const fill of preview.ground) {
        const color = _getZoneColor(fill.tag || fill.assetId);
        const x1 = fill.x1 * TILE_SIZE;
        const y1 = fill.y1 * TILE_SIZE;
        const w = (fill.x2 - fill.x1 + 1) * TILE_SIZE;
        const h = (fill.y2 - fill.y1 + 1) * TILE_SIZE;

        ctx.fillStyle = color;
        ctx.fillRect(x1, y1, w, h);

        // 区域边框（只在大块时画虚线，避免每行RLE出现密集虚线）
        if (showPerFillLabel) {
          ctx.strokeStyle = color.replace('0.4', '0.7').replace('0.25', '0.5');
          ctx.lineWidth = 1.5;
          ctx.setLineDash([4, 2]);
          ctx.strokeRect(x1, y1, w, h);
          ctx.setLineDash([]);

          // 区域标签（旧逻辑，每个 fill 一次）
          const label = fill.tag || (fill.assetId || '').replace('tx_tileset_grass_', '');
          ctx.fillStyle = 'rgba(255,255,255,0.7)';
          ctx.font = '9px monospace';
          ctx.fillText(label, x1 + 3, y1 + 10);
        }
      }
    }

    // 簇心标签（preview.labels 提供时使用，避免逐行重复）
    if (preview.labels && preview.labels.length > 0) {
      for (const lbl of preview.labels) {
        const px = (lbl.cx + 0.5) * TILE_SIZE;
        const py = (lbl.cy + 0.5) * TILE_SIZE;
        const text = lbl.type || '?';
        ctx.font = 'bold 14px sans-serif';
        const tw = ctx.measureText(text).width;

        // 标签背景
        ctx.fillStyle = 'rgba(0,0,0,0.65)';
        ctx.fillRect(px - tw / 2 - 6, py - 11, tw + 12, 22);
        ctx.strokeStyle = 'rgba(255,255,255,0.6)';
        ctx.lineWidth = 1;
        ctx.strokeRect(px - tw / 2 - 6, py - 11, tw + 12, 22);

        // 文字
        ctx.fillStyle = '#ffe066';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, px, py);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
      }
    }

    // 渲染物件位置标记
    if (preview.objects) {
      for (const obj of preview.objects) {
        const px = obj.x * TILE_SIZE;
        const py = obj.y * TILE_SIZE;
        const pw = (obj.gridW || 1) * TILE_SIZE;
        const ph = (obj.gridH || 1) * TILE_SIZE;

        // 物件占位框
        ctx.fillStyle = 'rgba(255,200,50,0.35)';
        ctx.fillRect(px, py, pw, ph);
        ctx.strokeStyle = 'rgba(255,180,0,0.8)';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(px, py, pw, ph);

        // 物件名称
        ctx.fillStyle = 'rgba(0,0,0,0.7)';
        const name = obj.name || obj.assetId || '?';
        const tw = ctx.measureText(name).width;
        ctx.fillRect(px, py - 12, Math.min(tw + 4, pw), 11);
        ctx.fillStyle = '#ff0';
        ctx.font = '8px monospace';
        ctx.fillText(name.slice(0, 12), px + 2, py - 3);
      }
    }

    // 预览提示标签
    const hintText = preview.hint || '⚡ AI布局预览 — 点击对话框"确认应用"或"重新生成"';
    if (hintText) {
      ctx.fillStyle = 'rgba(255,200,0,0.9)';
      ctx.font = 'bold 14px monospace';
      ctx.fillText(hintText, 10, 20);
    }
  }

  // ═══════════════════════════════════════════════════════
  // 室内渲染
  // ═══════════════════════════════════════════════════════

  function _renderInterior(ctx, canvasW, canvasH, interiorData, assetLib, opts) {
    const { showGrid, hoverTile, character, timestamp, interactionHint } = opts;
    const iw = interiorData.gridW;
    const ih = interiorData.gridH;
    const mapPxW = iw * TILE_SIZE;
    const mapPxH = ih * TILE_SIZE;

    // 清屏（深色室内背景）
    ctx.fillStyle = '#1a1a2a';
    ctx.fillRect(0, 0, canvasW, canvasH);

    // 计算缩放使室内地图适配画布（带边距）
    const padding = 20;
    const scale = Math.min((canvasW - padding * 2) / mapPxW, (canvasH - padding * 2) / mapPxH);
    const offsetX = (canvasW - mapPxW * scale) / 2;
    const offsetY = (canvasH - mapPxH * scale) / 2;

    // 保存室内视口信息供坐标转换使用
    _lastCanvasW = canvasW;
    _lastCanvasH = canvasH;
    viewport.scale = scale;
    viewport.offsetX = offsetX;
    viewport.offsetY = offsetY;
    viewport.visMinX = 0;
    viewport.visMinY = 0;
    viewport.visMaxX = mapPxW;
    viewport.visMaxY = mapPxH;

    ctx.save();
    ctx.translate(offsetX, offsetY);
    ctx.scale(scale, scale);

    // 墙壁背景（备用，bgCanvas 缺失时显示）
    ctx.fillStyle = '#3a3a4a';
    ctx.fillRect(-4, -4, mapPxW + 8, mapPxH + 8);
    ctx.fillStyle = '#2a2a3a';
    ctx.fillRect(0, 0, mapPxW, mapPxH);

    // ── AI 生成的双层室内：背景层（地板+墙）──
    if (interiorData.bgCanvas) {
      ctx.drawImage(interiorData.bgCanvas, 0, 0, mapPxW, mapPxH);
    } else {
      // 默认 fallback：木地板纹理 + ground tiles
      for (let y = 0; y < ih; y++) {
        for (let x = 0; x < iw; x++) {
          const assetId = interiorData.ground?.[y]?.[x];
          if (!assetId) {
            const isLight = (x + y) % 2 === 0;
            ctx.fillStyle = isLight ? '#5a4a3a' : '#4a3a2a';
            ctx.fillRect(x * TILE_SIZE, y * TILE_SIZE, TILE_SIZE, TILE_SIZE);
            continue;
          }
          const thumb = assetLib.getThumbnail(assetId);
          if (thumb) {
            ctx.drawImage(thumb, x * TILE_SIZE, y * TILE_SIZE, TILE_SIZE, TILE_SIZE);
          }
        }
      }
    }

    // ── 家具层（Y-sort）──
    const sortables = [];

    // AI 生成的家具：按 meta.objects[].bboxN（归一化）切片，每个家具单独参与 Y-sort
    if (interiorData.objCanvas && Array.isArray(interiorData.furnitureBboxes)) {
      const ow = interiorData.objCanvas.width;
      const oh = interiorData.objCanvas.height;
      for (const f of interiorData.furnitureBboxes) {
        // 兼容：bboxN（归一化）或 bbox（640×480 老格式）
        let n = f.bboxN;
        if (!n && f.bbox) {
          n = [f.bbox[0] / mapPxW, f.bbox[1] / mapPxH, f.bbox[2] / mapPxW, f.bbox[3] / mapPxH];
        }
        if (!n) continue;
        const sx = n[0] * ow, sy = n[1] * oh, sw = n[2] * ow, sh = n[3] * oh;
        const dx = n[0] * mapPxW, dy = n[1] * mapPxH, dw = n[2] * mapPxW, dh = n[3] * mapPxH;
        sortables.push({
          type: 'furniture',
          sortY: dy + dh * 0.85,
          src: { canvas: interiorData.objCanvas, sx, sy, sw, sh },
          dst: { x: dx, y: dy, w: dw, h: dh },
        });
      }
    }

    // 用户手动放置的物件（旧 interior.objects 数组）
    for (const obj of (interiorData.objects || [])) {
      const thumb = assetLib.getThumbnail(obj.asset);
      if (!thumb) continue;
      const sc = (obj.scale || 100) / 100;
      const px = obj.x * TILE_SIZE;
      const py = obj.y * TILE_SIZE;
      const pw = (obj.gridW || 1) * TILE_SIZE * sc;
      const ph = (obj.gridH || 1) * TILE_SIZE * sc;
      sortables.push({
        type: 'tile',
        sortY: py + ph * 0.85,
        canvas: thumb,
        x: px, y: py, w: pw, h: ph,
      });
    }

    if (character) {
      sortables.push({ sortY: character.y, type: 'char', data: character });
    }
    sortables.sort((a, b) => a.sortY - b.sortY);
    for (const item of sortables) {
      if (item.type === 'char') {
        _renderCharacter(ctx, item.data, timestamp);
      } else if (item.type === 'furniture') {
        const s = item.src, d = item.dst;
        ctx.drawImage(s.canvas, s.sx, s.sy, s.sw, s.sh, d.x, d.y, d.w, d.h);
      } else {
        ctx.drawImage(item.canvas, item.x, item.y, item.w, item.h);
      }
    }

    // 门口标记（已隐藏：玩家通过头顶 hint 提示退出）
    // if (interiorData.door) {
    //   const dx = interiorData.door.x * TILE_SIZE;
    //   const dy = interiorData.door.y * TILE_SIZE;
    //   ctx.fillStyle = 'rgba(100,200,255,0.3)';
    //   ctx.fillRect(dx, dy, TILE_SIZE, TILE_SIZE);
    //   ctx.fillStyle = '#8df';
    //   ctx.font = '9px monospace';
    //   ctx.fillText('EXIT', dx + 4, dy + 20);
    // }

    // 网格线
    if (showGrid) {
      ctx.strokeStyle = 'rgba(255,255,255,0.15)';
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      for (let x = 0; x <= iw; x++) { ctx.moveTo(x * TILE_SIZE, 0); ctx.lineTo(x * TILE_SIZE, ih * TILE_SIZE); }
      for (let y = 0; y <= ih; y++) { ctx.moveTo(0, y * TILE_SIZE); ctx.lineTo(iw * TILE_SIZE, y * TILE_SIZE); }
      ctx.stroke();
    }

    // 悬停
    if (hoverTile && hoverTile.x >= 0 && hoverTile.x < iw && hoverTile.y >= 0 && hoverTile.y < ih) {
      ctx.strokeStyle = 'rgba(100,220,255,0.8)';
      ctx.lineWidth = 2;
      ctx.strokeRect(hoverTile.x * TILE_SIZE, hoverTile.y * TILE_SIZE, TILE_SIZE, TILE_SIZE);
    }

    // 交互提示气泡（角色头顶）— 与世界模式共用
    if (character && interactionHint) {
      _renderInteractionHint(ctx, character, interactionHint, timestamp);
    }

    ctx.restore();

    // HUD
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.7)';
    ctx.fillRect(0, 0, canvasW, 24);
    ctx.fillStyle = '#8df';
    ctx.font = '12px monospace';
    ctx.fillText(`🏠 室内编辑: ${interiorData.id || '未命名'} (${iw}×${ih}) │ 在门口按 E 退出`, 8, 16);
    ctx.restore();
  }

  // ═══════════════════════════════════════════════════════
  // 坐标转换
  // ═══════════════════════════════════════════════════════

  /** 屏幕坐标 → 世界坐标 */
  function screenToWorld(screenX, screenY, canvasW, canvasH) {
    // 如果传入了 canvas 尺寸，重新计算 viewport（确保坐标准确）
    if (canvasW && canvasH) {
      _computeViewport(canvasW, canvasH);
    }
    const worldX = (screenX - viewport.offsetX) / viewport.scale;
    const worldY = (screenY - viewport.offsetY) / viewport.scale;
    return { x: worldX, y: worldY };
  }

  /** 屏幕坐标 → 格子坐标 */
  function screenToGrid(screenX, screenY, canvasW, canvasH) {
    const { x, y } = screenToWorld(screenX, screenY, canvasW || _lastCanvasW, canvasH || _lastCanvasH);
    return {
      x: Math.floor(x / TILE_SIZE),
      y: Math.floor(y / TILE_SIZE),
    };
  }

  /** 世界坐标 → 屏幕坐标 */
  function worldToScreen(worldX, worldY) {
    return {
      x: worldX * viewport.scale + viewport.offsetX,
      y: worldY * viewport.scale + viewport.offsetY,
    };
  }

  // ═══════════════════════════════════════════════════════
  // 相机控制
  // ═══════════════════════════════════════════════════════

  function setCamera(x, y) { camera.x = x; camera.y = y; }
  function pan(dx, dy) {
    if (zoomLocked) return;
    camera.panX += dx;
    camera.panY += dy;
  }
  let zoomLocked = false;
  function setZoomLocked(locked) { zoomLocked = !!locked; }
  function isZoomLocked() { return zoomLocked; }
  function setZoom(z) {
    camera.zoom = Math.max(0.05, Math.min(8, z));
    camera.panX = 0;
    camera.panY = 0;
  }
  function zoom(factor, pivotX, pivotY) {
    if (zoomLocked) return;
    const oldZoom = camera.zoom;
    camera.zoom = Math.max(0.05, Math.min(8, camera.zoom * factor));
    // 围绕枢轴点缩放
    camera.panX = pivotX - (pivotX - camera.panX) * (camera.zoom / oldZoom);
    camera.panY = pivotY - (pivotY - camera.panY) * (camera.zoom / oldZoom);
  }
  function resetCamera() {
    camera.x = MAP_PX_W / 2;
    camera.y = MAP_PX_H / 2;
    camera.zoom = 1;
    camera.panX = 0;
    camera.panY = 0;
  }

  // ═══════════════════════════════════════════════════════
  // Public API
  // ═══════════════════════════════════════════════════════

  return {
    render,
    screenToWorld,
    screenToGrid,
    worldToScreen,
    setCamera,
    pan,
    zoom,
    setZoom,
    setZoomLocked,
    isZoomLocked,
    resetCamera,
    get camera() { return camera; },
    get viewport() { return viewport; },
  };
}
