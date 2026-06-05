/**
 * placement.js — 物件放置引擎
 *
 * 从 chunk-manager.js 提取的语义布局撒点逻辑。
 * 所有函数接受显式参数，无闭包依赖。
 */

export const SUBTYPE_NAMES = {
  building: '建筑',
  tree: '树',
  stump: '灌木',
  flower: '花坛',
  rock: '石头',
  well: '水井',
  lamp: '路灯',
  fence: '栅栏',
  barrel: '木桶',
  hay: '干草堆',
  chest: '宝箱',
  crate: '板条箱',
  cart: '推车',
  sign: '路牌',
  wall_decor: '墙饰',
  furniture: '家具',
  prop: '物件',
};

/** 简单的种子随机数生成器（mulberry32） */
export function seededRng(seed) {
  let s = seed >>> 0;
  return () => {
    s += 0x6d2b79f5;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 0xffffffff;
  };
}

/** 碰撞检测：矩形与已占用列表 */
export function hasOverlap(occupied, x, y, w, h, gap) {
  for (const [ox, oy, ow, oh] of occupied) {
    if (x < ox + ow + gap && x + w + gap > ox && y < oy + oh + gap && y + h + gap > oy) return true;
  }
  return false;
}

/** 填充碰撞网格 */
export function fillCollision(collision, localX, localY, pw, ph, type, chunkGW, chunkGH, tileSize) {
  const collisionRatio = type === 'building' ? 0.5 : 0.3;
  const cy0 = Math.max(0, Math.floor((localY + ph * (1 - collisionRatio)) / tileSize));
  const cy1 = Math.min(chunkGH - 1, Math.floor((localY + ph) / tileSize));
  const cx0 = Math.max(0, Math.floor(localX / tileSize));
  const cx1 = Math.min(chunkGW - 1, Math.floor((localX + pw) / tileSize));
  for (let cy = cy0; cy <= cy1; cy++)
    for (let cx = cx0; cx <= cx1; cx++)
      collision[cy * chunkGW + cx] = 1;
}

/** 创建放置物件的数据对象 */
export function makePlacedObj(prefab, worldX, worldY, idx, nameCounters) {
  const [, , pw, ph] = prefab.bbox;
  const subtype = prefab.subtype || prefab.type || 'prop';
  const baseLabel = prefab.aiName || SUBTYPE_NAMES[subtype] || subtype;
  nameCounters[baseLabel] = (nameCounters[baseLabel] || 0) + 1;
  const name = `${baseLabel}${nameCounters[baseLabel]}`;
  return {
    id: `prefab_${idx}_${worldX | 0}_${worldY | 0}`,
    name,
    bbox: [worldX, worldY, pw, ph],
    sortY: worldY + ph * 0.85,
    type: prefab.type,
    subtype,
    aiName: prefab.aiName || '',
    _sliceCanvas: prefab.canvas,
  };
}

/**
 * 语义布局引擎：按 subtype 分区域放置预制体
 *
 * 布局规则：
 *   building → 中心区，彼此间距 > 300px
 *   tree     → 四角边缘区，3-5棵一组
 *   rock     → 全图随机，1大+1-2小成堆
 *   well     → 建筑旁 150-280px
 *   lamp     → 路段旁 ±60px，每 220px 一盏
 *   fence    → 建筑旁成排
 *   flower   → 建筑周围 200px 内
 *   barrel   → 建筑旁 100-180px
 *   prop     → 中心区随机填充
 *
 * @param {object} opts
 * @param {number} opts.totalW - 地图总宽
 * @param {number} opts.totalH - 地图总高
 * @param {number} opts.chunkW - 单区块宽
 * @param {number} opts.chunkH - 单区块高
 * @param {number} opts.tileSeed - 随机种子
 * @param {object} opts.prefabPool - { buildings: [], props: [] }
 * @param {string[]|null} opts.tilemapGrid - tilemap 字符矩阵
 * @param {Array} opts.roadSegments - 旧式路段列表
 * @param {function|null} opts.isOnRoadFn - 像素检测函数
 * @param {Array} opts.roadEdgePositions - 路边坐标列表
 * @param {object} opts.nameCounters - 语义名称计数器（引用传入，会被修改）
 */
export function placeGlobal(opts) {
  const {
    totalW, totalH, chunkW, chunkH, tileSeed,
    prefabPool, tilemapGrid, roadSegments,
    isOnRoadFn, roadEdgePositions: inputEdgePos,
    nameCounters,
  } = opts;

  const TILE = 32;
  const rng = seededRng(tileSeed);
  const occupied = [];
  const objects = [];

  const MARGIN = 80;

  // ── 全局 POI 密度系统：生成 5-8 个"兴趣点"，影响物件分布密度 ──
  const pois = [];
  const numPois = 5 + Math.floor(rng() * 4); // 5-8
  for (let i = 0; i < numPois; i++) {
    pois.push({
      x: MARGIN + rng() * (totalW - MARGIN * 2),
      y: MARGIN + rng() * (totalH - MARGIN * 2),
      radius: 300 + rng() * 400, // 影响范围 300-700px
      strength: 0.8 + rng() * 1.4, // 密度倍率 0.8-2.2
    });
  }
  /** 返回 (x,y) 处的密度倍率，用于调节物件数量 */
  const _densityAt = (x, y) => {
    let d = 0.4; // 基础低密度（远离 POI 的区域更稀疏）
    for (const poi of pois) {
      const dist = Math.hypot(x - poi.x, y - poi.y);
      if (dist < poi.radius) {
        d += poi.strength * (1 - dist / poi.radius);
      }
    }
    return Math.min(d, 2.5);
  };

  // 路段区域加入 occupied（防止物件放在路面上）
  if (tilemapGrid && tilemapGrid.length > 0) {
    const mapCols = tilemapGrid[0].length;
    const mapRows = tilemapGrid.length;
    for (let y = 0; y < mapRows; y++) {
      let runStart = -1;
      for (let x = 0; x <= mapCols; x++) {
        const ch = x < mapCols ? tilemapGrid[y][x] : 'G';
        if (ch === 'P') {
          if (runStart < 0) runStart = x;
        } else {
          if (runStart >= 0) {
            occupied.push([runStart * TILE, y * TILE, (x - runStart) * TILE, TILE]);
            runStart = -1;
          }
        }
      }
    }
  } else if (roadSegments?.length) {
    for (const seg of roadSegments) {
      const hw = (seg.width || 48) / 2 + 20;
      const minX = Math.min(seg.x1, seg.x2) - hw;
      const minY = Math.min(seg.y1, seg.y2) - hw;
      const rw = Math.abs(seg.x2 - seg.x1) + hw * 2;
      const rh = Math.abs(seg.y2 - seg.y1) + hw * 2;
      occupied.push([minX, minY, rw, rh]);
    }
  }

  // 按 subtype 分组
  const bySubtype = {};
  for (const p of prefabPool.buildings) {
    (bySubtype['building'] ||= []).push(p);
  }
  for (const p of prefabPool.props) {
    const st = p.subtype || 'prop';
    (bySubtype[st] ||= []).push(p);
  }

  const _pick = (arr) => arr[Math.floor(rng() * arr.length)];
  const _try = (attempts, rangeFn, pw, ph, gap, onPlace) => {
    for (let i = 0; i < attempts; i++) {
      const [wx, wy] = rangeFn();
      if (wx < MARGIN || wy < MARGIN || wx + pw > totalW - MARGIN || wy + ph > totalH - MARGIN) continue;
      const chunkCol = Math.floor(wx / chunkW);
      const chunkRow = Math.floor(wy / chunkH);
      if (wx + pw > (chunkCol + 1) * chunkW) continue;
      if (wy + ph > (chunkRow + 1) * chunkH) continue;
      if (isOnRoadFn && isOnRoadFn(wx, wy, pw, ph)) continue;
      if (hasOverlap(occupied, wx, wy, pw, ph, gap)) continue;
      occupied.push([wx, wy, pw, ph]);
      onPlace(wx, wy);
      return true;
    }
    return false;
  };

  // ── 路边位置收集 ──
  const roadEdgePositions = (inputEdgePos && inputEdgePos.length > 0) ? inputEdgePos : [];
  if (roadEdgePositions.length === 0 && tilemapGrid && tilemapGrid.length > 0) {
    const mapCols = tilemapGrid[0].length;
    const mapRows = tilemapGrid.length;
    for (let y = 0; y < mapRows; y++) {
      for (let x = 0; x < mapCols; x++) {
        const ch = tilemapGrid[y][x];
        if (ch === 'S' || ch === 'E') {
          roadEdgePositions.push([x * TILE + TILE / 2, y * TILE + TILE / 2]);
        }
      }
    }
  }
  const allSegments = roadSegments || [];

  // ══════════════════════════════════════════════════════════════════
  // ── 1. 建筑：路边优先 + 随机间距 ──
  // ══════════════════════════════════════════════════════════════════
  const buildingPool = bySubtype['building'] || [];
  const placedBuildings = [];
  // 每种建筑放 2-3 次，上限 6
  const numBuildings = Math.min(
    buildingPool.length > 0 ? buildingPool.length * (2 + Math.floor(rng() * 2)) : 0,
    6
  );

  for (let i = 0; i < numBuildings; i++) {
    const p = buildingPool[i % buildingPool.length];
    const [, , pw, ph] = p.bbox;
    const gap = 100 + Math.floor(rng() * 150); // 随机间距 100-250px
    let placed = false;

    // 策略 A (80%): 路边偏移放置
    if (!placed && roadEdgePositions.length > 0 && rng() < 0.8) {
      const shuffledEdges = [...roadEdgePositions].sort(() => rng() - 0.5);
      for (let a = 0; a < Math.min(shuffledEdges.length, 60) && !placed; a++) {
        const [ex, ey] = shuffledEdges[a];
        const offset = 60 + rng() * 140; // 60-200px 偏移
        const angle = rng() * Math.PI * 2;
        const wx = ex + Math.cos(angle) * offset - pw / 2;
        const wy = ey + Math.sin(angle) * offset - ph / 2;
        if (wx < MARGIN || wy < MARGIN || wx + pw > totalW - MARGIN || wy + ph > totalH - MARGIN) continue;
        const chunkCol = Math.floor(wx / chunkW);
        const chunkRow = Math.floor(wy / chunkH);
        if (wx + pw > (chunkCol + 1) * chunkW) continue;
        if (wy + ph > (chunkRow + 1) * chunkH) continue;
        if (isOnRoadFn && isOnRoadFn(wx, wy, pw, ph)) continue;
        if (hasOverlap(occupied, wx, wy, pw, ph, gap)) continue;
        occupied.push([wx, wy, pw, ph]);
        objects.push(makePlacedObj(p, wx, wy, objects.length, nameCounters));
        placedBuildings.push([wx, wy, pw, ph]);
        placed = true;
      }
    }

    // 策略 B: tilemap G/D 区域随机
    if (!placed && tilemapGrid && tilemapGrid.length > 0) {
      const mapCols = tilemapGrid[0].length;
      const mapRows = tilemapGrid.length;
      const pwTiles = Math.ceil(pw / TILE);
      const phTiles = Math.ceil(ph / TILE);
      for (let attempt = 0; attempt < 80 && !placed; attempt++) {
        const gx = Math.floor(rng() * (mapCols - pwTiles - 2)) + 1;
        const gy = Math.floor(rng() * (mapRows - phTiles - 2)) + 1;
        let allClear = true;
        for (let dy = 0; dy < phTiles && allClear; dy++) {
          for (let dx = 0; dx < pwTiles && allClear; dx++) {
            const ch = tilemapGrid[gy + dy]?.[gx + dx] || 'G';
            if (ch !== 'G' && ch !== 'D') allClear = false;
          }
        }
        if (!allClear) continue;
        const wx = gx * TILE, wy = gy * TILE;
        const chunkCol = Math.floor(wx / chunkW);
        const chunkRow = Math.floor(wy / chunkH);
        if (wx + pw > (chunkCol + 1) * chunkW) continue;
        if (wy + ph > (chunkRow + 1) * chunkH) continue;
        if (hasOverlap(occupied, wx, wy, pw, ph, gap)) continue;
        occupied.push([wx, wy, pw, ph]);
        objects.push(makePlacedObj(p, wx, wy, objects.length, nameCounters));
        placedBuildings.push([wx, wy, pw, ph]);
        placed = true;
      }
    }

    // 策略 C: 全图随机（最终回退）
    if (!placed) {
      _try(80, () => [
        MARGIN + rng() * (totalW - pw - MARGIN * 2),
        MARGIN + rng() * (totalH - ph - MARGIN * 2),
      ], pw, ph, gap, (wx, wy) => {
        objects.push(makePlacedObj(p, wx, wy, objects.length, nameCounters));
        placedBuildings.push([wx, wy, pw, ph]);
      });
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // ── 2. 树：森林中心点 + 散布孤树 ──
  // ══════════════════════════════════════════════════════════════════
  const treePool = bySubtype['tree'] || [];
  if (treePool.length > 0) {
    // 生成 6-10 个"森林中心"
    const numForests = 6 + Math.floor(rng() * 5);
    const forestCenters = [];
    for (let f = 0; f < numForests; f++) {
      forestCenters.push({
        x: MARGIN + rng() * (totalW - MARGIN * 2),
        y: MARGIN + rng() * (totalH - MARGIN * 2),
      });
    }

    // 每个森林中心：4-8 棵树紧密聚集在 50-120px 范围内
    for (const center of forestCenters) {
      const clusterSize = 4 + Math.floor(rng() * 5); // 4-8
      const clusterRadius = 50 + rng() * 70; // 50-120px
      for (let t = 0; t < clusterSize; t++) {
        const tp = _pick(treePool);
        const [, , tpw, tph] = tp.bbox;

        // 15% 概率完全随机放置（stray 树）
        if (rng() < 0.15) {
          _try(15, () => [
            MARGIN + rng() * (totalW - tpw - MARGIN * 2),
            MARGIN + rng() * (totalH - tph - MARGIN * 2),
          ], tpw, tph, 25, (wx, wy) => {
            objects.push(makePlacedObj(tp, wx, wy, objects.length, nameCounters));
          });
        } else {
          // 紧密聚集在中心附近
          _try(20, () => {
            const angle = rng() * Math.PI * 2;
            const dist = rng() * clusterRadius;
            return [
              center.x + Math.cos(angle) * dist - tpw / 2,
              center.y + Math.sin(angle) * dist - tph / 2,
            ];
          }, tpw, tph, 20, (wx, wy) => {
            objects.push(makePlacedObj(tp, wx, wy, objects.length, nameCounters));
          });
        }
      }
    }

    // 额外 5-10 棵孤立散树
    const numLoneTrees = 5 + Math.floor(rng() * 6);
    for (let i = 0; i < numLoneTrees; i++) {
      const tp = _pick(treePool);
      const [, , tpw, tph] = tp.bbox;
      _try(20, () => [
        MARGIN + rng() * (totalW - tpw - MARGIN * 2),
        MARGIN + rng() * (totalH - tph - MARGIN * 2),
      ], tpw, tph, 40, (wx, wy) => {
        objects.push(makePlacedObj(tp, wx, wy, objects.length, nameCounters));
      });
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // ── 3. 石头：成堆，数量受 POI 密度影响 ──
  // ══════════════════════════════════════════════════════════════════
  const rockPool = bySubtype['rock'] || [];
  if (rockPool.length > 0) {
    const baseHeaps = 15 + Math.floor(rng() * 10); // 15-24
    // 在地图中心取一个平均密度来调节总数
    const centerDensity = _densityAt(totalW / 2, totalH / 2);
    const numHeaps = Math.round(baseHeaps * Math.max(0.5, centerDensity));
    for (let h = 0; h < numHeaps; h++) {
      const rp = _pick(rockPool);
      const [, , rpw, rph] = rp.bbox;
      let ax = -1, ay = -1;
      _try(30, () => [
        MARGIN + rng() * (totalW - rpw - MARGIN * 2),
        MARGIN + rng() * (totalH - rph - MARGIN * 2),
      ], rpw, rph, 50, (wx, wy) => {
        objects.push(makePlacedObj(rp, wx, wy, objects.length, nameCounters));
        ax = wx + rpw / 2; ay = wy + rph / 2;
      });
      if (ax < 0) continue;
      // 每堆 1-2 颗小石子伴生
      const extras = 1 + Math.floor(rng() * 2);
      for (let s = 0; s < extras; s++) {
        const sp = _pick(rockPool);
        const [, , spw, sph] = sp.bbox;
        _try(10, () => [ax - 50 + rng() * 100 - spw / 2, ay - 50 + rng() * 100 - sph / 2],
          spw, sph, 20, (wx, wy) => objects.push(makePlacedObj(sp, wx, wy, objects.length, nameCounters)));
      }
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // ── 4. 灯柱：沿路边，间距 140px，上限 45 ──
  // ══════════════════════════════════════════════════════════════════
  const lampPool = bySubtype['lamp'] || [];
  if (lampPool.length > 0) {
    if (roadEdgePositions.length > 0) {
      const spacing = 140;
      const shuffled = [...roadEdgePositions].sort(() => rng() - 0.5);
      const placedLampPositions = [];
      for (const [ex, ey] of shuffled) {
        const tooClose = placedLampPositions.some(([lx, ly]) =>
          Math.abs(ex - lx) < spacing && Math.abs(ey - ly) < spacing);
        if (tooClose) continue;
        const lp = _pick(lampPool);
        const [, , lpw, lph] = lp.bbox;
        const wx = ex - lpw / 2, wy = ey - lph / 2;
        if (wx < MARGIN || wy < MARGIN || wx + lpw > totalW - MARGIN || wy + lph > totalH - MARGIN) continue;
        const chunkCol = Math.floor(wx / chunkW);
        const chunkRow = Math.floor(wy / chunkH);
        if (wx + lpw > (chunkCol + 1) * chunkW) continue;
        if (wy + lph > (chunkRow + 1) * chunkH) continue;
        if (hasOverlap(occupied, wx, wy, lpw, lph, 20)) continue;
        occupied.push([wx, wy, lpw, lph]);
        objects.push(makePlacedObj(lp, wx, wy, objects.length, nameCounters));
        placedLampPositions.push([ex, ey]);
        if (placedLampPositions.length >= 45) break;
      }
    } else if (allSegments.length > 0) {
      for (const seg of allSegments) {
        const segLen = Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1);
        const numLamps = Math.floor(segLen / 220);
        for (let l = 0; l < numLamps; l++) {
          const t = (l + 0.5) / numLamps;
          const mx = seg.x1 + (seg.x2 - seg.x1) * t;
          const my = seg.y1 + (seg.y2 - seg.y1) * t;
          const lp = _pick(lampPool);
          const [, , lpw, lph] = lp.bbox;
          const side = rng() > 0.5 ? 1 : -1;
          const perpX = -(seg.y2 - seg.y1) / (segLen || 1);
          const perpY = (seg.x2 - seg.x1) / (segLen || 1);
          const offset = 40 + rng() * 30;
          const wx = mx + perpX * side * offset - lpw / 2;
          const wy = my + perpY * side * offset - lph / 2;
          if (hasOverlap(occupied, wx, wy, lpw, lph, 30)) continue;
          occupied.push([wx, wy, lpw, lph]);
          objects.push(makePlacedObj(lp, wx, wy, objects.length, nameCounters));
        }
      }
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // ── 5. 井：建筑旁（数量受密度影响）──
  // ══════════════════════════════════════════════════════════════════
  const wellPool = bySubtype['well'] || [];
  if (wellPool.length > 0 && placedBuildings.length > 0) {
    for (const [bx, by, bw, bh] of placedBuildings) {
      const localDensity = _densityAt(bx + bw / 2, by + bh / 2);
      if (rng() > 0.5 * localDensity) continue;
      const wp = _pick(wellPool);
      const [, , wpw, wph] = wp.bbox;
      _try(20, () => {
        const angle = rng() * Math.PI * 2;
        const dist = 150 + rng() * 130;
        return [bx + bw / 2 + Math.cos(angle) * dist - wpw / 2, by + bh / 2 + Math.sin(angle) * dist - wph / 2];
      }, wpw, wph, 40, (wx, wy) => objects.push(makePlacedObj(wp, wx, wy, objects.length, nameCounters)));
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // ── 6. 栅栏：建筑周围（数量受密度影响）──
  // ══════════════════════════════════════════════════════════════════
  const fencePool = bySubtype['fence'] || [];
  if (fencePool.length > 0 && placedBuildings.length > 0) {
    for (const [bx, by, bw, bh] of placedBuildings) {
      const localDensity = _densityAt(bx + bw / 2, by + bh / 2);
      const numFences = Math.round((3 + Math.floor(rng() * 5)) * localDensity);
      for (let f = 0; f < numFences; f++) {
        const fp = _pick(fencePool);
        const [, , fpw, fph] = fp.bbox;
        const side = Math.floor(rng() * 4);
        let wx, wy;
        if (side === 0) { wx = bx - fpw - 20 + rng() * 40; wy = by + rng() * bh; }
        else if (side === 1) { wx = bx + bw - 20 + rng() * 40; wy = by + rng() * bh; }
        else if (side === 2) { wx = bx + rng() * bw; wy = by - fph - 20 + rng() * 40; }
        else { wx = bx + rng() * bw; wy = by + bh - 20 + rng() * 40; }
        if (hasOverlap(occupied, wx, wy, fpw, fph, 20)) continue;
        occupied.push([wx, wy, fpw, fph]);
        objects.push(makePlacedObj(fp, wx, wy, objects.length, nameCounters));
      }
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // ── 7. 花丛：建筑周围（数量受密度影响）──
  // ══════════════════════════════════════════════════════════════════
  const flowerPool = bySubtype['flower'] || [];
  if (flowerPool.length > 0 && placedBuildings.length > 0) {
    for (const [bx, by, bw, bh] of placedBuildings) {
      const localDensity = _densityAt(bx + bw / 2, by + bh / 2);
      const numFlowers = Math.round((3 + Math.floor(rng() * 5)) * localDensity);
      for (let f = 0; f < numFlowers; f++) {
        const fp = _pick(flowerPool);
        const [, , fpw, fph] = fp.bbox;
        _try(15, () => {
          const angle = rng() * Math.PI * 2;
          const dist = 60 + rng() * 140;
          return [bx + bw / 2 + Math.cos(angle) * dist - fpw / 2, by + bh / 2 + Math.sin(angle) * dist - fph / 2];
        }, fpw, fph, 20, (wx, wy) => objects.push(makePlacedObj(fp, wx, wy, objects.length, nameCounters)));
      }
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // ── 8. 桶：建筑旁（数量受密度影响）──
  // ══════════════════════════════════════════════════════════════════
  const barrelPool = bySubtype['barrel'] || [];
  if (barrelPool.length > 0 && placedBuildings.length > 0) {
    for (const [bx, by, bw, bh] of placedBuildings) {
      const localDensity = _densityAt(bx + bw / 2, by + bh / 2);
      const numBarrels = Math.max(1, Math.round(1 * localDensity));
      for (let b = 0; b < numBarrels; b++) {
        const bp = _pick(barrelPool);
        const [, , bpw, bph] = bp.bbox;
        _try(15, () => {
          const angle = rng() * Math.PI * 2;
          const dist = 80 + rng() * 80;
          return [bx + bw / 2 + Math.cos(angle) * dist - bpw / 2, by + bh / 2 + Math.sin(angle) * dist - bph / 2];
        }, bpw, bph, 20, (wx, wy) => objects.push(makePlacedObj(bp, wx, wy, objects.length, nameCounters)));
      }
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // ── 9. 木箱：（数量受密度影响）──
  // ══════════════════════════════════════════════════════════════════
  const cratePool = bySubtype['crate'] || [];
  if (cratePool.length > 0) {
    const baseCrates = 4 + Math.floor(rng() * 6);
    const numCrates = Math.round(baseCrates * _densityAt(totalW / 2, totalH / 2));
    for (let i = 0; i < numCrates; i++) {
      const cp = _pick(cratePool);
      const [, , cpw, cph] = cp.bbox;
      const nearBld = placedBuildings.length > 0 && rng() < 0.6;
      if (nearBld) {
        const [bx, by, bw, bh] = placedBuildings[Math.floor(rng() * placedBuildings.length)];
        _try(15, () => {
          const angle = rng() * Math.PI * 2;
          const dist = 50 + rng() * 120;
          return [bx + bw / 2 + Math.cos(angle) * dist - cpw / 2, by + bh / 2 + Math.sin(angle) * dist - cph / 2];
        }, cpw, cph, 20, (wx, wy) => objects.push(makePlacedObj(cp, wx, wy, objects.length, nameCounters)));
      } else {
        _try(15, () => [MARGIN + rng() * (totalW - cpw - MARGIN * 2), MARGIN + rng() * (totalH - cph - MARGIN * 2)],
          cpw, cph, 25, (wx, wy) => objects.push(makePlacedObj(cp, wx, wy, objects.length, nameCounters)));
      }
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // ── 10. 宝箱：建筑旁（数量受密度影响）──
  // ══════════════════════════════════════════════════════════════════
  const chestPool = bySubtype['chest'] || [];
  if (chestPool.length > 0 && placedBuildings.length > 0) {
    for (const [bx, by, bw, bh] of placedBuildings) {
      const localDensity = _densityAt(bx + bw / 2, by + bh / 2);
      if (rng() > 0.6 * localDensity) continue;
      const cp = _pick(chestPool);
      const [, , cpw, cph] = cp.bbox;
      _try(15, () => {
        const angle = rng() * Math.PI * 2;
        const dist = 60 + rng() * 100;
        return [bx + bw / 2 + Math.cos(angle) * dist - cpw / 2, by + bh / 2 + Math.sin(angle) * dist - cph / 2];
      }, cpw, cph, 25, (wx, wy) => objects.push(makePlacedObj(cp, wx, wy, objects.length, nameCounters)));
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // ── 11. 路牌：（数量受密度影响）──
  // ══════════════════════════════════════════════════════════════════
  const signPool = bySubtype['sign'] || [];
  if (signPool.length > 0) {
    const baseSigns = 2 + Math.floor(rng() * 3);
    const numSigns = Math.round(baseSigns * _densityAt(totalW / 2, totalH / 2));
    for (let i = 0; i < numSigns; i++) {
      const sp = _pick(signPool);
      const [, , spw, sph] = sp.bbox;
      if (roadEdgePositions.length > 0 && rng() < 0.7) {
        const [ex, ey] = roadEdgePositions[Math.floor(rng() * roadEdgePositions.length)];
        const wx = ex - spw / 2 + (rng() - 0.5) * 30;
        const wy = ey - sph / 2 + (rng() - 0.5) * 30;
        if (!hasOverlap(occupied, wx, wy, spw, sph, 20)) {
          const chunkCol = Math.floor(wx / chunkW);
          const chunkRow = Math.floor(wy / chunkH);
          if (wx >= MARGIN && wy >= MARGIN && wx + spw <= totalW - MARGIN && wy + sph <= totalH - MARGIN
            && wx + spw <= (chunkCol + 1) * chunkW && wy + sph <= (chunkRow + 1) * chunkH) {
            occupied.push([wx, wy, spw, sph]);
            objects.push(makePlacedObj(sp, wx, wy, objects.length, nameCounters));
          }
        }
      } else if (allSegments.length > 0 && rng() < 0.7) {
        const seg = allSegments[Math.floor(rng() * allSegments.length)];
        const t = rng();
        const mx = seg.x1 + (seg.x2 - seg.x1) * t;
        const my = seg.y1 + (seg.y2 - seg.y1) * t;
        const side = rng() > 0.5 ? 1 : -1;
        const segLen = Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1) || 1;
        const perpX = -(seg.y2 - seg.y1) / segLen;
        const perpY = (seg.x2 - seg.x1) / segLen;
        const offset = 30 + rng() * 30;
        const wx = mx + perpX * side * offset - spw / 2;
        const wy = my + perpY * side * offset - sph / 2;
        if (!hasOverlap(occupied, wx, wy, spw, sph, 20)) {
          occupied.push([wx, wy, spw, sph]);
          objects.push(makePlacedObj(sp, wx, wy, objects.length, nameCounters));
        }
      } else {
        _try(15, () => [MARGIN + rng() * (totalW - spw - MARGIN * 2), MARGIN + rng() * (totalH - sph - MARGIN * 2)],
          spw, sph, 30, (wx, wy) => objects.push(makePlacedObj(sp, wx, wy, objects.length, nameCounters)));
      }
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // ── 12. 推车：（数量受密度影响）──
  // ══════════════════════════════════════════════════════════════════
  const cartPool = bySubtype['cart'] || [];
  if (cartPool.length > 0) {
    const baseCarts = 1 + Math.floor(rng() * 3);
    const numCarts = Math.round(baseCarts * _densityAt(totalW / 2, totalH / 2));
    for (let i = 0; i < numCarts; i++) {
      const cp = _pick(cartPool);
      const [, , cpw, cph] = cp.bbox;
      _try(20, () => [
        MARGIN + rng() * (totalW - cpw - MARGIN * 2),
        MARGIN + rng() * (totalH - cph - MARGIN * 2),
      ], cpw, cph, 40, (wx, wy) => objects.push(makePlacedObj(cp, wx, wy, objects.length, nameCounters)));
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // ── 13. 灌木：（数量受密度影响）──
  // ══════════════════════════════════════════════════════════════════
  const stumpPool = bySubtype['stump'] || [];
  if (stumpPool.length > 0) {
    const baseStumps = 3 + Math.floor(rng() * 5);
    const numStumps = Math.round(baseStumps * _densityAt(totalW / 2, totalH / 2));
    for (let i = 0; i < numStumps; i++) {
      const sp = _pick(stumpPool);
      const [, , spw, sph] = sp.bbox;
      _try(20, () => [MARGIN + rng() * (totalW - spw - MARGIN * 2), MARGIN + rng() * (totalH - sph - MARGIN * 2)],
        spw, sph, 30, (wx, wy) => objects.push(makePlacedObj(sp, wx, wy, objects.length, nameCounters)));
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // ── 14. 干草堆：（数量受密度影响）──
  // ══════════════════════════════════════════════════════════════════
  const hayPool = bySubtype['hay'] || [];
  if (hayPool.length > 0) {
    const baseHay = 2 + Math.floor(rng() * 4);
    const numHay = Math.round(baseHay * _densityAt(totalW / 2, totalH / 2));
    for (let i = 0; i < numHay; i++) {
      const hp = _pick(hayPool);
      const [, , hpw, hph] = hp.bbox;
      _try(20, () => [MARGIN + rng() * (totalW - hpw - MARGIN * 2), MARGIN + rng() * (totalH - hph - MARGIN * 2)],
        hpw, hph, 35, (wx, wy) => objects.push(makePlacedObj(hp, wx, wy, objects.length, nameCounters)));
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // ── 15. 通用 prop：（数量受密度影响）──
  // ══════════════════════════════════════════════════════════════════
  const propPool = bySubtype['prop'] || [];
  if (propPool.length > 0) {
    const baseProps = 20 + Math.floor(rng() * 15);
    const numProps = Math.round(baseProps * _densityAt(totalW / 2, totalH / 2));
    for (let i = 0; i < numProps; i++) {
      const pp = _pick(propPool);
      const [, , ppw, pph] = pp.bbox;
      _try(20, () => [MARGIN + rng() * (totalW - ppw - MARGIN * 2), MARGIN + rng() * (totalH - pph - MARGIN * 2)],
        ppw, pph, 30, (wx, wy) => objects.push(makePlacedObj(pp, wx, wy, objects.length, nameCounters)));
    }
  }

  return objects;
}

/**
 * 单区块撒点（用于逐区块生成模式）
 * @param {object} opts
 * @param {number} opts.col
 * @param {number} opts.row
 * @param {number} opts.chunkW
 * @param {number} opts.chunkH
 * @param {number} opts.chunkGW - 碰撞格宽
 * @param {number} opts.chunkGH - 碰撞格高
 * @param {number} opts.tileSize - 碰撞格像素大小
 * @param {number} opts.tileSeed
 * @param {object} opts.prefabPool
 * @param {object} opts.nameCounters
 */
export function placeChunk(opts) {
  const { col, row, chunkW, chunkH, chunkGW, chunkGH, tileSize, tileSeed, prefabPool, nameCounters } = opts;
  const rng = seededRng(tileSeed + col * 997 + row * 31337);
  const occupied = [];
  const objects = [];
  const collision = new Array(chunkGW * chunkGH).fill(0);
  const MARGIN = 60, GAP = 20;

  const numBuildings = prefabPool.buildings.length > 0
    ? Math.floor(rng() * 2) + (rng() > 0.3 ? 1 : 0) : 0;
  for (let i = 0; i < numBuildings; i++) {
    const prefab = prefabPool.buildings[Math.floor(rng() * prefabPool.buildings.length)];
    const [, , pw, ph] = prefab.bbox;
    for (let attempt = 0; attempt < 20; attempt++) {
      const lx = MARGIN + rng() * (chunkW - pw - MARGIN * 2);
      const ly = MARGIN + rng() * (chunkH - ph - MARGIN * 2);
      if (hasOverlap(occupied, lx, ly, pw, ph, GAP)) continue;
      occupied.push([lx, ly, pw, ph]);
      const obj = makePlacedObj(prefab, col * chunkW + lx, row * chunkH + ly, objects.length, nameCounters);
      objects.push(obj);
      fillCollision(collision, lx, ly, pw, ph, prefab.type, chunkGW, chunkGH, tileSize);
      break;
    }
  }

  const numProps = prefabPool.props.length > 0 ? 3 + Math.floor(rng() * 5) : 0;
  for (let i = 0; i < numProps; i++) {
    const prefab = prefabPool.props[Math.floor(rng() * prefabPool.props.length)];
    const [, , pw, ph] = prefab.bbox;
    for (let attempt = 0; attempt < 25; attempt++) {
      const lx = MARGIN + rng() * (chunkW - pw - MARGIN * 2);
      const ly = MARGIN + rng() * (chunkH - ph - MARGIN * 2);
      if (hasOverlap(occupied, lx, ly, pw, ph, GAP)) continue;
      occupied.push([lx, ly, pw, ph]);
      const obj = makePlacedObj(prefab, col * chunkW + lx, row * chunkH + ly, objects.length, nameCounters);
      objects.push(obj);
      fillCollision(collision, lx, ly, pw, ph, prefab.type, chunkGW, chunkGH, tileSize);
      break;
    }
  }
  return { objects, collision };
}
