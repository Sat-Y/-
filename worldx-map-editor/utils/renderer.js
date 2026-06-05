/**
 * Renderer — Canvas 渲染引擎（3×3 区块 + 摄像机跟随 + 深度遮挡 + Y-Sort）
 *
 * 三层架构：
 *   底层：groundCanvas（瓦片平铺）
 *   建筑层：buildingCanvas（AI生成，白底透明）
 *   组件层：objects（BFS切割，Y-Sort遮挡 + 碰撞）
 */

// 常量（与 chunk-manager.js 保持一致）
const CHUNK_W = 960, CHUNK_H = 640;
const COL_TILE = 8, COL_CHUNK_GW = 120, COL_CHUNK_GH = 80;

const FONT = "'Microsoft YaHei', 'PingFang SC', sans-serif";

let _charBaseSize = 36;

/**
 * 主渲染函数
 */
export function render(ctx, cw, ch, state, character, timestamp, viewport, chunkManager) {
  _charBaseSize = state.charSize || 36;
  ctx.clearRect(0, 0, cw, ch);
  ctx.fillStyle = '#f5faf7';
  ctx.fillRect(0, 0, cw, ch);

  // ── 室内模式 ──
  if (state.interior) {
    return _renderInterior(ctx, cw, ch, state, character, timestamp);
  }

  if (chunkManager) {
    return _renderChunked(ctx, cw, ch, state, character, timestamp, viewport, chunkManager);
  }
  ctx.font = `14px ${FONT}`;
  ctx.fillStyle = '#8a9a8a';
  ctx.textAlign = 'center';
  ctx.fillText('请先初始化区块', cw / 2, ch / 2);
  return { scale: 1, ox: 0, oy: 0 };
}

// ══════════════════════════════════════════════════════════════
// 区块模式渲染
// ══════════════════════════════════════════════════════════════
function _renderChunked(ctx, cw, ch, state, character, timestamp, viewport, cm) {
  const vp = viewport || { panX: 0, panY: 0, zoom: 1 };

  // 摄像机跟随角色（带边界钳制，防止露出世界外的白边）
  let camX = 1 * CHUNK_W + CHUNK_W / 2;
  let camY = 1 * CHUNK_H + CHUNK_H / 2;
  if (character) {
    camX = character.x;
    camY = character.y;
  }

  // 世界活动范围（动态，基于已加载区块）
  const bounds = cm.getActiveBounds(); // [minX, minY, maxX, maxY]
  const worldW = bounds[2] - bounds[0] || CHUNK_W * 3;
  const worldH = bounds[3] - bounds[1] || CHUNK_H * 3;

  // scale 以活动区域为基准
  const scale = Math.min(cw / worldW, ch / worldH);
  const zoom = vp.zoom;
  const totalScale = scale * zoom;

  // 视口在世界坐标中的半宽/半高
  const halfVW = cw / 2 / totalScale;
  const halfVH = ch / 2 / totalScale;

  // 摄像机硬钳制到活跃区域（不露白边）
  camX = Math.max(bounds[0] + halfVW, Math.min(bounds[2] - halfVW, camX));
  camY = Math.max(bounds[1] + halfVH, Math.min(bounds[3] - halfVH, camY));

  // 手动平移时额外钳制 pan 偏移
  if (vp.panX !== 0 || vp.panY !== 0) {
    const baseCamX = character ? character.x : (bounds[0] + worldW / 2);
    const baseCamY = character ? character.y : (bounds[1] + worldH / 2);
    const baseOffX = cw / 2 - baseCamX * totalScale;
    const baseOffY = ch / 2 - baseCamY * totalScale;
    const maxPanX = Math.max(0, -baseOffX);
    const minPanX = Math.min(0, cw - worldW * totalScale - baseOffX);
    const maxPanY = Math.max(0, -baseOffY);
    const minPanY = Math.min(0, ch - worldH * totalScale - baseOffY);
    vp.panX = Math.max(minPanX, Math.min(maxPanX, vp.panX));
    vp.panY = Math.max(minPanY, Math.min(maxPanY, vp.panY));
  }

  const offsetX = cw / 2 - camX * totalScale + (vp.panX || 0);
  const offsetY = ch / 2 - camY * totalScale + (vp.panY || 0);

  // 可见世界坐标范围
  const visMinX = (0 - offsetX) / totalScale;
  const visMinY = (0 - offsetY) / totalScale;
  const visMaxX = (cw - offsetX) / totalScale;
  const visMaxY = (ch - offsetY) / totalScale;

  ctx.save();
  ctx.translate(offsetX, offsetY);
  ctx.scale(totalScale, totalScale);

  // 活跃区域底色（避免白边）
  ctx.fillStyle = '#3a5a30';
  ctx.fillRect(bounds[0], bounds[1], worldW, worldH);

  // ── 绘制所有已加载区块（动态，不限 3×3） ──
  const grid = cm.getGrid();
  for (const key of Object.keys(grid)) {
      const chunk = grid[key];
      if (!chunk) continue;
      const col = chunk.col, row = chunk.row;
      const wx = col * CHUNK_W;
      const wy = row * CHUNK_H;
      if (wx + CHUNK_W < visMinX || wx > visMaxX || wy + CHUNK_H < visMinY || wy > visMaxY) continue;

      if (chunk?.status === 'ready' && chunk.groundCanvas) {
        ctx.drawImage(chunk.groundCanvas, wx, wy, CHUNK_W, CHUNK_H);
        // 石板路层（叠在草地上方，建筑下方）
        if (chunk.pathCanvas) {
          ctx.drawImage(chunk.pathCanvas, wx, wy, CHUNK_W, CHUNK_H);
        }
        // 建筑层（去物件后的背景：建筑壳+地板+石路）整张叠在瓦片上
        if (chunk.structureCanvas) {
          ctx.drawImage(chunk.structureCanvas, wx, wy, CHUNK_W, CHUNK_H);
        }
      } else if (chunk?.status === 'generating') {
        _drawGeneratingChunk(ctx, wx, wy, timestamp);
      } else {
        // 检查是否有相邻 ready 区块（决定能否拓展）
        const canExpand = cm.getNeighborDirs(col, row).length > 0;
        _drawFog(ctx, wx, wy, timestamp, canExpand);
      }
  }

  // ── 接地阴影 ──
  _drawGroundShadowsChunked(ctx, cm, state, character, visMinX, visMinY, visMaxX, visMaxY);

  // ── 深度排序渲染 ──
  _renderDepthSortedChunked(ctx, cm, state, character, timestamp, visMinX, visMinY, visMaxX, visMaxY);

  // ── 碰撞格可视化 ──
  if (state.showCollision) {
    _drawCollisionChunked(ctx, cm, visMinX, visMinY, visMaxX, visMaxY);
  }

  // ── bbox ──
  if (state.showBboxes) {
    _drawBboxesChunked(ctx, cm, state, visMinX, visMinY, visMaxX, visMaxY);
  }

  // ── 隐形墙边界 ──
  _drawInvisibleWallIndicators(ctx, cm, visMinX, visMinY, visMaxX, visMaxY, timestamp);

  // ── 建筑门口交互提示 [E] ──
  if (state.nearBuilding) {
    _drawInteractHint(ctx, state.nearBuilding, totalScale, offsetX, offsetY);
  }

  ctx.restore();

  // ── HUD ──
  _drawHUD(ctx, cw, ch, character, cm, zoom);

  return { scale, ox: offsetX, oy: offsetY, totalScale, camX, camY };
}

// ── 迷雾区块 ──
function _drawFog(ctx, wx, wy, ts, canExpand) {
  ctx.fillStyle = 'rgba(35,45,40,0.65)';
  ctx.fillRect(wx, wy, CHUNK_W, CHUNK_H);

  // 网格线
  ctx.strokeStyle = 'rgba(100,140,120,0.15)';
  ctx.lineWidth = 1;
  ctx.strokeRect(wx, wy, CHUNK_W, CHUNK_H);

  const pulse = 0.3 + Math.sin(ts / 1500) * 0.15;
  ctx.textAlign = 'center';

  if (canExpand) {
    // 可拓展 → 显示点击提示
    ctx.fillStyle = `rgba(150,220,180,${pulse + 0.2})`;
    ctx.font = `28px ${FONT}`;
    ctx.fillText('➕', wx + CHUNK_W / 2, wy + CHUNK_H / 2 - 8);
    ctx.font = `12px ${FONT}`;
    ctx.fillStyle = `rgba(180,230,200,${pulse + 0.1})`;
    ctx.fillText('点击生成', wx + CHUNK_W / 2, wy + CHUNK_H / 2 + 22);
  } else {
    // 不可拓展（无相邻 ready 区块）
    ctx.fillStyle = `rgba(140,160,150,${pulse})`;
    ctx.font = `22px ${FONT}`;
    ctx.fillText('🌫️', wx + CHUNK_W / 2, wy + CHUNK_H / 2 - 4);
    ctx.font = `10px ${FONT}`;
    ctx.fillStyle = `rgba(140,160,150,${pulse})`;
    ctx.fillText('需相邻区块', wx + CHUNK_W / 2, wy + CHUNK_H / 2 + 22);
  }
}

// ── 正在生成 ──
function _drawGeneratingChunk(ctx, wx, wy, ts) {
  ctx.fillStyle = 'rgba(30,40,35,0.5)';
  ctx.fillRect(wx, wy, CHUNK_W, CHUNK_H);
  const pulse = 0.4 + Math.sin(ts / 400) * 0.3;
  ctx.strokeStyle = `rgba(100,200,150,${pulse})`;
  ctx.lineWidth = 3;
  ctx.strokeRect(wx + 4, wy + 4, CHUNK_W - 8, CHUNK_H - 8);
  ctx.lineWidth = 1;
  ctx.fillStyle = `rgba(150,230,180,${0.6 + Math.sin(ts / 600) * 0.3})`;
  ctx.font = `14px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.fillText('🎨 AI 生成中...', wx + CHUNK_W / 2, wy + CHUNK_H / 2);
  // 进度动画
  const barW = 200, barH = 6;
  const bx = wx + (CHUNK_W - barW) / 2;
  const by = wy + CHUNK_H / 2 + 20;
  ctx.fillStyle = 'rgba(100,200,150,0.2)';
  ctx.fillRect(bx, by, barW, barH);
  ctx.fillStyle = 'rgba(100,200,150,0.6)';
  ctx.fillRect(bx, by, ((ts / 50) % barW), barH);
}

// ── 隐形墙边界 ──
function _drawInvisibleWallIndicators(ctx, cm, visMinX, visMinY, visMaxX, visMaxY, ts) {
  const grid = cm.getGrid();
  const pulse = 0.2 + Math.sin(ts / 800) * 0.15;

  for (const key of Object.keys(grid)) {
    const chunk = grid[key];
    if (chunk.status !== 'ready') continue;
    const wx = chunk.col * CHUNK_W;
    const wy = chunk.row * CHUNK_H;
    if (wx + CHUNK_W < visMinX || wx > visMaxX || wy + CHUNK_H < visMinY || wy > visMaxY) continue;

    const dirs = [
      { dc: 1, dr: 0, x: wx + CHUNK_W - 2, y: wy, w: 4, h: CHUNK_H },
      { dc: -1, dr: 0, x: wx - 2, y: wy, w: 4, h: CHUNK_H },
      { dc: 0, dr: 1, x: wx, y: wy + CHUNK_H - 2, w: CHUNK_W, h: 4 },
      { dc: 0, dr: -1, x: wx, y: wy - 2, w: CHUNK_W, h: 4 },
    ];
    for (const { dc, dr, x, y, w, h } of dirs) {
      const nc = chunk.col + dc, nr = chunk.row + dr;
      if (!grid[cm.chunkKey(nc, nr)] || grid[cm.chunkKey(nc, nr)]?.status !== 'ready') {
        // 地图绝对边界
        ctx.fillStyle = `rgba(60,50,50,${0.5 + pulse})`;
        ctx.fillRect(x, y, w, h);
      } else {
        const neighbor = grid[cm.chunkKey(nc, nr)];
        if (!neighbor || neighbor.status !== 'ready') {
          ctx.fillStyle = `rgba(180,210,240,${pulse})`;
          ctx.fillRect(x, y, w, h);
        }
      }
    }
  }
}

// ── 接地阴影 ──
function _drawGroundShadowsChunked(ctx, cm, state, character, visMinX, visMinY, visMaxX, visMaxY) {
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.25)';
  ctx.filter = 'blur(3px)';

  for (const obj of cm.getGlobalObjects()) {
    const [bx, by, bw, bh] = obj.bbox;
    if (bx + bw < visMinX || bx > visMaxX || by + bh < visMinY || by > visMaxY) continue;
    const cx = bx + bw / 2, cy = by + bh - 2;
    ctx.beginPath();
    ctx.ellipse(cx, cy, bw * 0.38, Math.max(3, bh * 0.06), 0, 0, Math.PI * 2);
    ctx.fill();
  }

  if (character) {
    const totalH = (cm.getActiveBounds()[3] - cm.getActiveBounds()[1]) || CHUNK_H * 3;
    const depthT = Math.max(0, Math.min(1, character.y / totalH));
    const depthScale = 0.88 + depthT * 0.12;
    const sz = _charBaseSize * depthScale;
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.beginPath();
    ctx.ellipse(character.x, character.y - 4, sz * 0.22, sz * 0.07, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

// ── 深度排序 ──
function _renderDepthSortedChunked(ctx, cm, state, character, timestamp, visMinX, visMinY, visMaxX, visMaxY) {
  const sortables = [];

  for (const obj of cm.getGlobalObjects()) {
    if (!obj._sliceCanvas) continue;
    const [bx, by, bw, bh] = obj.bbox;
    if (bx + bw < visMinX || bx > visMaxX || by + bh < visMinY || by > visMaxY) continue;
    sortables.push({ sortY: obj.sortY, type: 'object', data: obj });
  }

  if (character) {
    sortables.push({ sortY: character.y, type: 'char', data: character });
  }

  sortables.sort((a, b) => a.sortY - b.sortY);

  for (const item of sortables) {
    if (item.type === 'char') {
      _drawCharacter(ctx, item.data, timestamp);
    } else {
      const obj = item.data;
      const [bx, by, bw, bh] = obj.bbox;
      ctx.drawImage(obj._sliceCanvas, bx, by, bw, bh);
    }
  }
}

// ── 碰撞可视化 ──
function _drawCollisionChunked(ctx, cm, visMinX, visMinY, visMaxX, visMaxY) {
  const grid = cm.getGrid();
  ctx.globalAlpha = 0.6;
  for (const key of Object.keys(grid)) {
    const chunk = grid[key];
    if (chunk.status !== 'ready' || !chunk.collision) continue;
    const wx = chunk.col * CHUNK_W;
    const wy = chunk.row * CHUNK_H;
    if (wx + CHUNK_W < visMinX || wx > visMaxX || wy + CHUNK_H < visMinY || wy > visMaxY) continue;

    for (let y = 0; y < COL_CHUNK_GH; y++) {
      for (let x = 0; x < COL_CHUNK_GW; x++) {
        if (chunk.collision[y * COL_CHUNK_GW + x]) {
          const px = wx + x * COL_TILE;
          const py = wy + y * COL_TILE;
          if (px + COL_TILE < visMinX || px > visMaxX || py + COL_TILE < visMinY || py > visMaxY) continue;
          ctx.fillStyle = 'rgba(255,50,50,0.22)';
          ctx.fillRect(px, py, COL_TILE, COL_TILE);
          ctx.strokeStyle = 'rgba(255,50,50,0.4)';
          ctx.lineWidth = 0.3;
          ctx.strokeRect(px, py, COL_TILE, COL_TILE);
        }
      }
    }
  }
  ctx.globalAlpha = 1;
}

// ── bbox ──
function _drawBboxesChunked(ctx, cm, state, visMinX, visMinY, visMaxX, visMaxY) {
  const allObjects = cm.getGlobalObjects();
  for (const obj of allObjects) {
    const [bx, by, bw, bh] = obj.bbox;
    if (bx + bw < visMinX || bx > visMaxX || by + bh < visMinY || by > visMaxY) continue;
    const sel = obj.id === state.selectedObjId;
    const isWall = obj.type === 'wall';
    ctx.strokeStyle = sel ? '#fff' : isWall ? 'rgba(255,160,80,0.7)' : obj.type === 'wall_decor' ? 'rgba(100,200,255,0.7)' : 'rgba(50,255,100,0.7)';
    ctx.lineWidth = sel ? 2 : 1;
    ctx.setLineDash(sel ? [] : [4, 3]);
    ctx.strokeRect(bx, by, bw, bh);
    ctx.setLineDash([]);
    ctx.strokeStyle = 'rgba(255,200,0,0.5)';
    ctx.lineWidth = 0.5;
    ctx.setLineDash([2, 2]);
    ctx.beginPath(); ctx.moveTo(bx, obj.sortY); ctx.lineTo(bx + bw, obj.sortY); ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = `10px ${FONT}`;
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.textAlign = 'left';
    ctx.fillText(`${obj.name} Y:${Math.round(obj.sortY)}`, bx + 2, by - 3);
  }
}

// ── HUD ──
function _drawHUD(ctx, cw, ch, character, cm, zoom) {
  ctx.font = `12px ${FONT}`;
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.fillRect(0, ch - 24, cw, 24);
  ctx.fillStyle = '#e8ecff';
  ctx.textAlign = 'left';
  const zoomPct = Math.round((zoom || 1) * 100);
  const allObj = cm.getGlobalObjects();
  const objCount = allObj.filter(o => o.type !== 'wall').length;
  const wallCount = allObj.filter(o => o.type === 'wall').length;
  const readyChunks = Object.values(cm.getGrid()).filter(c => c.status === 'ready').length;
  if (character) {
    const [col, row] = cm.worldToChunk(character.x, character.y);
    ctx.fillText(`📍 x:${Math.round(character.x)} y:${Math.round(character.y)} [${col},${row}]  │  区块:${readyChunks}/9  物件:${objCount} 墙:${wallCount}  │  ${zoomPct}%  │  WASD移动 点击迷雾拓展`, 8, ch - 7);
  } else {
    ctx.fillText(`区块:${readyChunks}/9  物件:${objCount} 墙:${wallCount}  │  ${zoomPct}%  │  点击迷雾区块生成 / 滚轮缩放`, 8, ch - 7);
  }
}

// ── 角色绘制 ──
function _drawCharacter(ctx, c, ts) {
  if (!c.spritesheet) return;
  const meta = c.meta, cols = meta.columns || 6;
  let animName = c.moving
    ? (c.facing === 'left' || c.facing === 'right' ? 'walk-left' : c.facing === 'up' ? 'walk-up' : 'walk-down')
    : (c.facing === 'up' ? 'idle-back' : c.facing === 'left' || c.facing === 'right' ? 'idle-left' : 'idle-front');
  const anim = meta.animations?.[animName];
  let fi = 0;
  if (anim) {
    if ('frame' in anim) fi = anim.frame;
    else if ('start' in anim) fi = anim.start + Math.floor((ts / (1000 / (anim.frameRate || 8))) % (anim.end - anim.start + 1));
  }
  const col = fi % cols, row = Math.floor(fi / cols), sz = _charBaseSize;
  const totalH = CHUNK_H * 3; // 深度缩放参考值（不需要精确）
  const depthT = Math.max(0, Math.min(1, c.y / totalH));
  const depthScale = 0.88 + depthT * 0.12;

  if (c.facing === 'right') {
    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.scale(-depthScale, depthScale);
    ctx.drawImage(c.spritesheet, col * c.frameW, row * c.frameH, c.frameW, c.frameH, -sz / 2, -sz, sz, sz);
    ctx.restore();
  } else {
    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.scale(depthScale, depthScale);
    ctx.drawImage(c.spritesheet, col * c.frameW, row * c.frameH, c.frameW, c.frameH, -sz / 2, -sz, sz, sz);
    ctx.restore();
  }
}

// ── 建筑门口交互提示（在世界坐标系内绘制，已在 ctx.save/translate/scale 内） ──
function _drawInteractHint(ctx, building, totalScale, offsetX, offsetY) {
  const [bx, by, bw] = building.bbox;
  // 门口世界坐标：建筑底部中心偏上
  const doorWX = bx + bw / 2;
  const doorWY = by + building.bbox[3] - 10;
  // 转为 canvas 像素坐标
  const sx = doorWX * totalScale + offsetX;
  const sy = (doorWY - 48) * totalScale + offsetY; // 悬浮在门口上方

  ctx.save();
  ctx.resetTransform(); // 切回屏幕坐标绘制 HUD 气泡
  const pulse = 0.85 + Math.sin(Date.now() / 400) * 0.15;
  const boxW = 82, boxH = 28, r = 8;
  const bxPos = sx - boxW / 2, byPos = sy - boxH / 2;
  ctx.globalAlpha = pulse;
  ctx.fillStyle = 'rgba(20,20,30,0.82)';
  ctx.beginPath();
  ctx.roundRect(bxPos, byPos, boxW, boxH, r);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,220,80,0.9)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.font = `bold 13px ${FONT}`;
  ctx.fillStyle = '#ffe050';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('[E] 进入', sx, sy);
  ctx.textBaseline = 'alphabetic';
  ctx.restore();
}

// ══════════════════════════════════════════════════════════════
// 室内渲染
// ══════════════════════════════════════════════════════════════
function _renderInterior(ctx, cw, ch, state, character, timestamp) {
  const interior = state.interior;
  const IW = 640, IH = 480;

  ctx.fillStyle = '#1a1a2e';
  ctx.fillRect(0, 0, cw, ch);

  const scale = Math.min(cw / IW, ch / IH) * 0.95;
  const ox = (cw - IW * scale) / 2;
  const oy = (ch - IH * scale) / 2;

  ctx.save();
  ctx.translate(ox, oy);
  ctx.scale(scale, scale);

  if (!interior.canvas) {
    ctx.fillStyle = '#2a2a3e';
    ctx.fillRect(0, 0, IW, IH);
    ctx.fillStyle = 'rgba(200,200,255,0.7)';
    ctx.font = `20px ${FONT}`; ctx.textAlign = 'center';
    ctx.fillText('室内加载中...', IW / 2, IH / 2);
    ctx.restore();
    return { scale: 1, ox: 0, oy: 0, totalScale: scale, interior: true };
  }

  // ── 第1层：背景（地板+墙）──
  ctx.drawImage(interior.canvas, 0, 0, IW, IH);

  // ── 第2层：Y-Sort（物件 + 角色）──
  const charX = interior.charX ?? IW / 2;
  const charY = interior.charY ?? (IH - 60);
  const sortables = [];
  for (const obj of (interior.objects || [])) {
    if (!obj._sliceCanvas) continue;
    sortables.push({ sortY: obj.sortY, type: 'obj', data: obj });
  }
  if (character) sortables.push({ sortY: charY, type: 'char' });
  sortables.sort((a, b) => a.sortY - b.sortY);
  for (const item of sortables) {
    if (item.type === 'char') {
      _drawCharacterAt(ctx, character, charX, charY, timestamp);
    } else {
      const obj = item.data;
      const [bx, by, bw, bh] = obj.bbox;
      ctx.drawImage(obj._sliceCanvas, bx, by, bw, bh);
    }
  }

  // ── 出口提示 ──
  const nearExit = charY > IH - 100;
  ctx.save();
  const pulse = 0.85 + Math.sin(timestamp / 400) * 0.15;
  const hintW = 100, hintH = 26;
  const hx = IW / 2 - hintW / 2, hy = IH - 22;
  ctx.globalAlpha = nearExit ? pulse : 0.4;
  ctx.fillStyle = 'rgba(20,20,30,0.82)';
  ctx.beginPath(); ctx.roundRect(hx, hy, hintW, hintH, 6); ctx.fill();
  ctx.strokeStyle = nearExit ? 'rgba(150,220,180,0.9)' : 'rgba(150,220,180,0.4)';
  ctx.lineWidth = 1.5; ctx.stroke();
  ctx.globalAlpha = nearExit ? 1 : 0.5;
  ctx.font = `bold 12px ${FONT}`; ctx.fillStyle = nearExit ? '#90e0b0' : '#607060';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('[E] 离开', IW / 2, hy + hintH / 2);
  ctx.textBaseline = 'alphabetic';
  ctx.restore();

  ctx.restore();

  ctx.font = `14px ${FONT}`; ctx.fillStyle = 'rgba(255,255,255,0.7)';
  ctx.textAlign = 'center';
  ctx.fillText(interior.buildingName || '建筑内部', cw / 2, 28);

  return { scale: 1, ox: 0, oy: 0, totalScale: scale, interior: true };
}

// 室内角色绘制（支持移动动画和朝向）
function _drawCharacterAt(ctx, c, x, y, ts) {
  if (!c.spritesheet) return;
  const meta = c.meta, cols = meta.columns || 6;
  let animName = c.moving
    ? (c.facing === 'left' || c.facing === 'right' ? 'walk-left' : c.facing === 'up' ? 'walk-up' : 'walk-down')
    : (c.facing === 'up' ? 'idle-back' : c.facing === 'left' || c.facing === 'right' ? 'idle-left' : 'idle-front');
  const anim = meta.animations?.[animName];
  let fi = 0;
  if (anim) {
    if ('frame' in anim) fi = anim.frame;
    else if ('start' in anim) fi = anim.start + Math.floor((ts / (1000 / (anim.frameRate || 8))) % (anim.end - anim.start + 1));
  }
  const col = fi % cols, row = Math.floor(fi / cols);
  const sz = _charBaseSize;
  if (c.facing === 'right') {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(-1, 1);
    ctx.drawImage(c.spritesheet, col * c.frameW, row * c.frameH, c.frameW, c.frameH, -sz / 2, -sz, sz, sz);
    ctx.restore();
  } else {
    ctx.drawImage(c.spritesheet, col * c.frameW, row * c.frameH, c.frameW, c.frameH, x - sz / 2, y - sz, sz, sz);
  }
}
