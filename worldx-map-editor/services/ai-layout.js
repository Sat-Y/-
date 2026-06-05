/**
 * services/ai-layout.js — AI 布局服务（分区+本地算法填充）
 *
 * AI 只返回分区定义（zones + paths + landmarks）
 * 本地算法负责：地面填充、边缘过渡、路径铺设、物件散布
 */

const TILE_SIZE = 32;
const GRID_W = 480;
const GRID_H = 270;

export function createAILayout() {
  let _mapGenerator = null;

  function init(mapGenerator) {
    _mapGenerator = mapGenerator;
  }

  /**
   * 生成布局方案（不直接应用，返回方案供预览/确认）
   */
  async function generateLayout(description, assetLibrary, options = {}, onLog) {
    if (!_mapGenerator) throw new Error('AI Layout not initialized');

    const { region } = options;
    const rx1 = region ? region[0] : 0;
    const ry1 = region ? region[1] : 0;
    const rx2 = region ? region[2] : GRID_W - 1;
    const ry2 = region ? region[3] : GRID_H - 1;
    const regionW = rx2 - rx1 + 1;
    const regionH = ry2 - ry1 + 1;

    const prompt = _buildLayoutPrompt(description, regionW, regionH);

    if (onLog) onLog(`🗺️ AI规划分区: "${description}" (${regionW}×${regionH})...`);

    let text;
    try {
      text = await _callWithRetry(() => _callTextLLM(prompt, onLog), onLog);
    } catch (e) {
      throw new Error(`LLM调用失败: ${e?.message || String(e)}`);
    }

    if (onLog) onLog(`📋 解析AI分区方案...`);
    if (onLog) onLog(`📝 AI原始返回:\n${text}`);

    // 解析AI返回的分区JSON
    const zoneData = _parseZoneJSON(text);
    if (onLog) onLog(`✅ 分区: ${zoneData.zones.length}个区域, ${zoneData.paths.length}条路径, ${zoneData.landmarks.length}个地标`);

    // 用本地算法将分区转换为具体的 ground + objects（含 4.4 建筑 + 4.5 散布）
    const plan = await _zonesToPlan(zoneData, assetLibrary, rx1, ry1, rx2, ry2, onLog, description);
    if (onLog) onLog(`🎨 算法填充完成: ${plan.ground.length}区域, ${plan.objects.length}物件`);

    return plan;
  }

  /**
   * 将布局方案应用到 mapStore（保持接口不变）
   */
  function applyLayout(plan, mapStore, onLog, assetLibrary) {
    let tilesPlaced = 0;
    let objectsPlaced = 0;

    // 应用地面颜色填充
    for (const fill of plan.ground) {
      const { color, x1, y1, x2, y2, tag } = fill;
      if (!color) continue;
      let count = 0;

      for (let y = y1; y <= y2 && y < GRID_H; y++) {
        for (let x = x1; x <= x2 && x < GRID_W; x++) {
          if (x < 0 || y < 0) continue;
          mapStore.setGroundBase(x, y, color);
          count++;
        }
      }
      tilesPlaced += count;
    }

    // 应用物件放置
    for (const obj of plan.objects) {
      // 优先使用对象自带的 walkable（散布算法已计算），否则按 tag 推断
      const walkable = obj.walkable !== undefined
        ? obj.walkable
        : (obj.properties?.walkable !== undefined ? obj.properties.walkable : false);
      const added = mapStore.addObject({
        asset: obj.assetId,
        x: obj.x,
        y: obj.y,
        gridW: obj.gridW || 1,
        gridH: obj.gridH || 1,
        name: obj.name || obj.assetId,
        description: obj.description || '',
        tags: obj.tags || [],
        properties: { ...(obj.properties || {}), walkable },
      });
      if (added) objectsPlaced++;
    }

    return { tilesPlaced, objectsPlaced };
  }

  // ═══════════════════════════════════════════════════════
  // Prompt
  // ═══════════════════════════════════════════════════════

  function _buildLayoutPrompt(description, width, height) {
    return `You are a 2D RPG world zone planner. Given a scene description, output a simple zone layout for a ${width}x${height} tile grid.

## RULES
- "zones": large rectangular areas. Always start with a base layer (grass covering the whole map), then add detail zones on top.
  - Types: grass, forest, water, sand, town, farmland, dark
  - Water can be rectangular (lake) OR path-based (river): use "path" field with control points + "width"
  - Forest zones will be auto-filled with trees by the engine
  - Town zones get stone/dirt ground
- "paths": road connections as sequences of [x,y] points. The engine interpolates between points.
  - Types: road
  - Roads should connect all buildings/landmarks
  - Use 3-6 control points for natural curves
- "landmarks": important named features placed at exact positions
  - Types: building, rock, bridge, bush
  - Buildings should be near roads and clustered (village feel)
  - Bridges belong where roads cross water
  - Place 3-8 landmarks total

## COORDINATE SYSTEM
- Grid is ${width} wide (x: 0 to ${width - 1}) and ${height} tall (y: 0 to ${height - 1})
- Top-left is (0,0)

## IMPORTANT
- Zones OVERLAP: base grass first, then forest/water/town overlay parts of it
- Rivers: use "path" with 4-6 points to create curves (NOT rectangles)
- Roads: connect settlement areas, use gentle curves (not straight lines)
- Keep JSON compact. No explanations.

## EXAMPLE (adapt to actual request):
{"zones":[{"type":"grass","region":[0,0,${width - 1},${height - 1}]},{"type":"forest","region":[0,0,25,20]},{"type":"water","path":[[0,40],[20,38],[50,42],[${width - 1},39]],"width":4},{"type":"town","region":[30,15,55,35]}],"paths":[{"type":"road","points":[[42,0],[42,15],[45,25],[42,35],[42,${height - 1}]],"width":2},{"type":"road","points":[[30,25],[42,25],[55,25]],"width":2}],"landmarks":[{"type":"building","pos":[35,18],"name":"Inn"},{"type":"building","pos":[48,20],"name":"Shop"},{"type":"building","pos":[38,30],"name":"Smith"},{"type":"bridge","pos":[42,40],"name":"Stone Bridge"},{"type":"rock","pos":[8,42],"name":"Mossy Rock"}]}

## YOUR TASK
Design zones for: "${description}"
Return ONLY the JSON object.`;
  }

  // ═══════════════════════════════════════════════════════
  // 解析AI返回的分区JSON
  // ═══════════════════════════════════════════════════════

  function _parseZoneJSON(text) {
    let json;
    try {
      json = JSON.parse(text);
    } catch (_) {
      let cleaned = text;
      cleaned = cleaned.replace(/```json\s*/gi, '').replace(/```\s*/g, '');
      cleaned = cleaned.replace(/^\s*\/\/.*$/gm, '');
      cleaned = cleaned.replace(/,\s*([\]}])/g, '$1');

      const match = cleaned.match(/\{[\s\S]*\}/);
      if (!match) throw new Error('AI未返回有效JSON');
      try {
        json = JSON.parse(match[0]);
      } catch (e2) {
        let fixedStr = match[0];
        fixedStr = fixedStr.replace(/'/g, '"');
        fixedStr = fixedStr.replace(/,\s*([\]}])/g, '$1');
        fixedStr = fixedStr.replace(/\}\s*\{/g, '},{');
        try {
          json = JSON.parse(fixedStr);
        } catch (e3) {
          throw new Error(`JSON解析失败: ${e3.message}\n片段: ${match[0].slice(0, 300)}`);
        }
      }
    }

    return {
      zones: Array.isArray(json.zones) ? json.zones : [],
      paths: Array.isArray(json.paths) ? json.paths : [],
      landmarks: Array.isArray(json.landmarks) ? json.landmarks : [],
    };
  }

  // ═══════════════════════════════════════════════════════
  // 分区 → 具体 plan（核心算法引擎）
  // ═══════════════════════════════════════════════════════

  async function _zonesToPlan(zoneData, assetLibrary, rx1, ry1, rx2, ry2, onLog, description = '') {
    const manifest = assetLibrary.getManifest();

    // 分类素材
    const tilesByTag = _categorizeTiles(manifest);
    const propsByTag = _categorizeProps(manifest);

    // 获取 auto-tile 集合（按地形类型）
    const autoTileSets = {
      grass: assetLibrary.getAutoTileSet('ts_grass'),
      sand: assetLibrary.getAutoTileSet('ts_sand'),
      stone: assetLibrary.getAutoTileSet('ts_stone'),
      dark: assetLibrary.getAutoTileSet('ts_dark'),
      water_edge: assetLibrary.getAutoTileSet('ts_water_edge'),
    };

    const groundFills = [];
    const objects = [];
    const occupiedSet = new Set();

    // ── 第1步：按层序铺地面（带 Auto-Tile）──
    for (const zone of zoneData.zones) {
      if (zone.path) {
        // 路径型区域（河流）
        const riverFills = _generateRiverFills(zone, tilesByTag, rx1, ry1, rx2, ry2);
        groundFills.push(...riverFills);
      } else if (zone.region) {
        // 矩形区域：用 auto-tile 生成边角+悬崖
        const [zx1, zy1, zx2, zy2] = zone.region;
        const clampedX1 = Math.max(rx1, zx1);
        const clampedY1 = Math.max(ry1, zy1);
        const clampedX2 = Math.min(rx2, zx2);
        const clampedY2 = Math.min(ry2, zy2);

        if (clampedX1 > clampedX2 || clampedY1 > clampedY2) continue;

        // 判断是否为全图基底层（全图覆盖时不需要边角）
        const isFullCoverage = (clampedX1 === rx1 && clampedY1 === ry1 &&
                                clampedX2 === rx2 && clampedY2 === ry2);

        if (isFullCoverage) {
          // 全图基底：用中心瓦片填满即可
          const fallbackTile = _pickTileForZone(zone.type, tilesByTag);
          if (fallbackTile) {
            groundFills.push({
              assetId: fallbackTile, tag: zone.type,
              x1: clampedX1, y1: clampedY1, x2: clampedX2, y2: clampedY2,
              skipMap: null,
            });
          }
        } else {
          // 局部区域：用 auto-tile 生成边角+悬崖
          const autoSet = _getAutoSetForZone(zone.type, autoTileSets);
          const fallbackTile = _pickTileForZone(zone.type, tilesByTag);
          if (!fallbackTile && !autoSet) continue;

          const zoneFills = _generateAutoTileFills(
            zone.type, clampedX1, clampedY1, clampedX2, clampedY2,
            autoSet, fallbackTile, rx1, ry1, rx2, ry2
          );
          groundFills.push(...zoneFills);
        }
      }
    }

    // ── 第2步：路径铺设 ──
    for (const path of zoneData.paths) {
      if (!path.points || path.points.length < 2) continue;
      const pathFills = _generatePathFills(path, tilesByTag, rx1, ry1, rx2, ry2);
      groundFills.push(...pathFills);
    }

    // ── 第3步：Phase 4.4 — 建筑放置（合并 LLM landmarks + 单独 LLM 调用）──
    // 优先使用 zoneData.landmarks（已在分区LLM中返回）
    for (const lm of (zoneData.landmarks || [])) {
      const placed = _placeLandmark(lm, propsByTag, manifest, occupiedSet);
      if (placed) {
        objects.push(placed);
      }
    }

    // 在 town 类型 zone 中再额外调用 4.4 LLM 补充建筑
    try {
      const townZones = (zoneData.zones || [])
        .filter(z => z.region && (z.type === 'town' || z.type === 'plaza'))
        .map(z => ({
          x1: Math.max(rx1, z.region[0]),
          y1: Math.max(ry1, z.region[1]),
          x2: Math.min(rx2, z.region[2]),
          y2: Math.min(ry2, z.region[3]),
        }))
        .filter(z => z.x2 > z.x1 + 4 && z.y2 > z.y1 + 4);

      if (townZones.length > 0 && description) {
        const buildings = await generateBuildingPlacements(townZones, description, onLog);
        const placed = _placeBuildings(buildings, propsByTag, manifest, occupiedSet, onLog);
        objects.push(...placed);
        if (onLog) onLog(`  🏘️ 建筑已放置: ${placed.length}/${buildings.length}`);
      }
    } catch (e) {
      if (onLog) onLog(`  ⚠️ 4.4 失败: ${e?.message}`);
    }

    // ── 第4步：Phase 4.5 — 物件散布（LLM 规则）──
    try {
      const zoneTypeSet = new Set();
      for (const z of zoneData.zones) {
        if (z.type && !['water','lake','road','bridge','sand','path'].includes(z.type)) {
          zoneTypeSet.add(z.type);
        }
      }
      const zoneTypes = [...zoneTypeSet];
      if (zoneTypes.length > 0 && description) {
        const rules = await generateScatterRules(zoneTypes, description, onLog);
        const terrainTypeGrid = _buildTerrainGridFromZones(zoneData);
        const scattered = _applyScatterRules(terrainTypeGrid, rules, propsByTag, manifest, occupiedSet, onLog);
        objects.push(...scattered);
      }
    } catch (e) {
      if (onLog) onLog(`  ⚠️ 4.5 失败: ${e?.message}`);
    }

    if (onLog) onLog(`  📊 处理: ${zoneData.zones.length}分区, ${zoneData.paths.length}路径, ${objects.length}物件`);

    return { ground: groundFills, objects };
  }

  /**
   * 为区域选择 auto-tile 集合
   */
  function _getAutoSetForZone(zoneType, autoTileSets) {
    const t = (zoneType || '').toLowerCase();
    if (t === 'grass') return autoTileSets.grass;
    if (t === 'forest' || t === 'dark') return autoTileSets.dark;
    if (t === 'sand' || t === 'beach') return autoTileSets.sand;
    if (t === 'town' || t === 'road' || t === 'path') return autoTileSets.stone;
    if (t === 'water') return autoTileSets.water_edge;
    if (t === 'farmland') return autoTileSets.dark;
    return autoTileSets.grass;
  }

  /**
   * Auto-Tile 填充算法
   * 将一个矩形区域分解为：表面（边角+中心）+ 悬崖面（下方层高）
   * 返回多个 fill 对象
   */
  function _generateAutoTileFills(zoneType, x1, y1, x2, y2, autoSet, fallbackTile, rx1, ry1, rx2, ry2) {
    const fills = [];
    const w = x2 - x1 + 1;
    const h = y2 - y1 + 1;

    // 如果没有 auto-tile 集合，退回到单瓦片填充
    if (!autoSet || Object.keys(autoSet).length < 3) {
      const isNatural = zoneType !== 'grass' && zoneType !== 'town';
      const skipMap = isNatural ? _generateEdgeSkipMap(x1, y1, x2, y2) : null;
      fills.push({ assetId: fallbackTile, tag: zoneType, x1, y1, x2, y2, skipMap });
      return fills;
    }

    // Auto-tile: 获取各角色瓦片ID
    const center = autoSet['surface_c'] || fallbackTile;
    const top = autoSet['surface_t'] || center;
    const bottom = autoSet['surface_b'] || center;
    const left = autoSet['surface_l'] || center;
    const right = autoSet['surface_r'] || center;
    const tl = autoSet['surface_tl'] || top;
    const tr = autoSet['surface_tr'] || top;
    const bl = autoSet['surface_bl'] || bottom;
    const br = autoSet['surface_br'] || bottom;

    // 悬崖面瓦片
    const cliffTop = autoSet['cliff_t'] || null;
    const cliffCenter = autoSet['cliff_c'] || null;
    const cliffBottom = autoSet['cliff_b'] || null;
    const cliffL = autoSet['cliff_l'] || cliffCenter;
    const cliffR = autoSet['cliff_r'] || cliffCenter;
    const cliffTL = autoSet['cliff_tl'] || cliffTop;
    const cliffTR = autoSet['cliff_tr'] || cliffTop;
    const cliffBL = autoSet['cliff_bl'] || cliffBottom;
    const cliffBR = autoSet['cliff_br'] || cliffBottom;

    // 逐格构建 tileMap（每格一个assetId）
    const tileMap = new Map(); // "x,y" → assetId

    for (let y = y1; y <= y2; y++) {
      for (let x = x1; x <= x2; x++) {
        const atTop = (y === y1);
        const atBottom = (y === y2);
        const atLeft = (x === x1);
        const atRight = (x === x2);

        let tile;
        if (atTop && atLeft) tile = tl;
        else if (atTop && atRight) tile = tr;
        else if (atBottom && atLeft) tile = bl;
        else if (atBottom && atRight) tile = br;
        else if (atTop) tile = top;
        else if (atBottom) tile = bottom;
        else if (atLeft) tile = left;
        else if (atRight) tile = right;
        else tile = center;

        tileMap.set(`${x},${y}`, tile);
      }
    }

    // 按 assetId 分组，生成 fills
    // 为了简化：中心区域可以合并为一个大fill，边缘逐格
    // 中心区域 fill（如果足够大）
    if (w > 2 && h > 2) {
      fills.push({
        assetId: center,
        tag: zoneType,
        x1: x1 + 1,
        y1: y1 + 1,
        x2: x2 - 1,
        y2: y2 - 1,
        skipMap: null,
      });
    }

    // 边缘 fills（逐格，用 1×1 的fill）
    for (let y = y1; y <= y2; y++) {
      for (let x = x1; x <= x2; x++) {
        // 跳过中心区域（已由上面的大fill覆盖）
        if (x > x1 && x < x2 && y > y1 && y < y2) continue;

        const tile = tileMap.get(`${x},${y}`);
        if (tile) {
          fills.push({
            assetId: tile,
            tag: zoneType,
            x1: x, y1: y, x2: x, y2: y,
            skipMap: null,
          });
        }
      }
    }

    // ── 悬崖面：在表面下方添加 2-3 行石壁瓦片（制造层高效果）──
    if (cliffTop && zoneType !== 'water' && zoneType !== 'grass') {
      const cliffRows = 2; // 悬崖高度 2 格
      const cliffY1 = y2 + 1;
      const cliffY2 = Math.min(ry2, y2 + cliffRows);

      if (cliffY1 <= ry2) {
        for (let y = cliffY1; y <= cliffY2; y++) {
          for (let x = x1; x <= x2; x++) {
            const atLeft = (x === x1);
            const atRight = (x === x2);
            const isFirstRow = (y === cliffY1);
            const isLastRow = (y === cliffY2);

            let tile;
            if (isFirstRow) {
              // 悬崖顶行
              if (atLeft) tile = cliffTL;
              else if (atRight) tile = cliffTR;
              else tile = cliffTop;
            } else if (isLastRow) {
              // 悬崖底行
              if (atLeft) tile = cliffBL;
              else if (atRight) tile = cliffBR;
              else tile = cliffBottom;
            } else {
              // 悬崖中间
              if (atLeft) tile = cliffL;
              else if (atRight) tile = cliffR;
              else tile = cliffCenter;
            }

            if (tile) {
              fills.push({
                assetId: tile,
                tag: 'cliff',
                x1: x, y1: y, x2: x, y2: y,
                skipMap: null,
              });
            }
          }
        }
      }
    }

    return fills;
  }

  // ═══════════════════════════════════════════════════════
  // 素材分类
  // ═══════════════════════════════════════════════════════

  function _categorizeTiles(manifest) {
    const result = { grass: [], sand: [], stone: [], dark: [], water: [], path: [] };
    for (const [id, meta] of Object.entries(manifest)) {
      if (meta.gridSize[0] !== 1 || meta.gridSize[1] !== 1) continue;
      const tags = meta.tags || [];
      // 优先收集中心瓦片（autotileRole === 'surface_c'）在前面
      const isCenter = meta.autotileRole === 'surface_c';
      if (tags.includes('water') || tags.includes('river')) {
        isCenter ? result.water.unshift(id) : result.water.push(id);
      } else if (tags.includes('path') || tags.includes('stone')) {
        isCenter ? result.path.unshift(id) : result.path.push(id);
        isCenter ? result.stone.unshift(id) : result.stone.push(id);
      } else if (tags.includes('sand')) {
        isCenter ? result.sand.unshift(id) : result.sand.push(id);
      } else if (tags.includes('dark')) {
        isCenter ? result.dark.unshift(id) : result.dark.push(id);
      } else if (tags.includes('grass')) {
        isCenter ? result.grass.unshift(id) : result.grass.push(id);
      }
    }
    return result;
  }

  function _categorizeProps(manifest) {
    const result = { tree: [], bush: [], rock: [], building: [], bridge: [], flower: [], stump: [], grass: [] };
    // 散布白名单：草丛 + AI 生成的自然物件
    const SCATTER_WHITELIST = new Set([
      '_ninja_grass_tuft',
    ]);
    // 判断是否允许进入散布池
    function _isAllowed(id, meta) {
      const tags = meta.tags || [];
      if (SCATTER_WHITELIST.has(id)) return true;
      // AI 生成的树/灌木/石头（外观与 LLM 描述一致，可信度更高）
      if (id.startsWith('ai_')) {
        if (tags.includes('tree') || tags.includes('rock') || tags.includes('bush') || tags.includes('flower')) {
          return true;
        }
      }
      return false;
    }

    for (const [id, meta] of Object.entries(manifest)) {
      const tags = meta.tags || [];
      // 跳过纯地形瓦片
      if (tags.includes('terrain')) continue;
      if (meta.category === 'terrain') continue;
      // 跳过特殊小道具（路灯、招牌、栅栏等不应被算法散布）
      if (tags.includes('lamp') || tags.includes('sign') || tags.includes('fence')) continue;
      // 白名单 + AI 树过滤
      if (!_isAllowed(id, meta)) continue;

      // 草丛（含 grass 标签的 decor）独立成 grass 池，避免和 flower 混淆
      if (tags.includes('grass') && tags.includes('decor')) {
        result.grass.push(id);
      }
      else if (tags.includes('tree')) result.tree.push(id);
      else if (tags.includes('bush')) result.bush.push(id);
      else if (tags.includes('rock')) result.rock.push(id);
      else if (tags.includes('flower')) result.flower.push(id);
      else if (tags.includes('stump')) result.stump.push(id);
      else if (tags.includes('building')) result.building.push(id);
      else if (tags.includes('bridge')) result.bridge.push(id);
    }
    return result;
  }

  /**
   * 真实世界尺寸（1 格 = 1m, 角色身高 1.7 格）— 保持原生宽高比避免像素扭曲
   * @returns {[number, number]} [gridW, gridH]
   */
  function _realisticSize(propTag, meta) {
    const t = (propTag || '').toLowerCase();
    const nativeW = meta?.gridSize?.[0] || 1;
    const nativeH = meta?.gridSize?.[1] || 1;

    // 按 tag 决定目标"最大边"，再按原生宽高比缩放（保持艺术风格）
    function _scaleToTargetMax(targetMax) {
      const m = Math.max(nativeW, nativeH);
      if (m <= 0) return [1, 1];
      const s = targetMax / m;
      return [
        Math.max(1, Math.round(nativeW * s)),
        Math.max(1, Math.round(nativeH * s)),
      ];
    }

    switch (t) {
      case 'tree': {
        // 大树（原生 3+ 格）→ 目标最大边 5m；普通树 → 4m
        const isBig = nativeW >= 3 || nativeH >= 3;
        return _scaleToTargetMax(isBig ? 5 : 4);
      }
      case 'rock': {
        // 采石场要求"大小不一"：根据原生尺寸+随机权重分 1/2/3m 三档
        const native = Math.max(nativeW, nativeH);
        if (native >= 3) return _scaleToTargetMax(3);
        if (native >= 2) {
          // 大石头：60% 保持 2m，40% 放大到 3m
          return _scaleToTargetMax(Math.random() < 0.4 ? 3 : 2);
        }
        // 小石头：60% 保持 1m，30% 放大到 2m，10% 放大到 3m（巨石）
        const r = Math.random();
        if (r < 0.6) return _scaleToTargetMax(1);
        if (r < 0.9) return _scaleToTargetMax(2);
        return _scaleToTargetMax(3);
      }
      case 'bush':
      case 'flower':
      case 'stump':
        return [1, 1];      // 小物件统一 1m
      default:
        return [nativeW, nativeH];
    }
  }

  /**
   * 判断小物件是否可通行（不参与碰撞）
   * 1×1 灌木、花、草丛、树桩、小石头全部可通行
   */
  function _isSmallWalkable(propTag, gridW, gridH) {
    const t = (propTag || '').toLowerCase();
    // 始终可通行：花、树桩、草丛
    if (t === 'flower' || t === 'stump' || t === 'grass') return true;
    // 1×1 时可通行：灌木、小石头
    if ((t === 'bush' || t === 'rock') && gridW === 1 && gridH === 1) return true;
    return false;
  }

  /**
   * 散布密度噪声（多频率叠加 → 创造自然的疏密簇集）
   * @returns {number} 0~1，越大越倾向放置
   */
  function _placementNoise(x, y) {
    function _h(ix, iy) {
      let n = ix * 374761393 + iy * 668265263;
      n = (n ^ (n >> 13)) * 1274126177;
      return ((n ^ (n >> 16)) >>> 0) / 4294967296;
    }
    // 三尺度叠加：大尺度（区域级疏密）+ 中尺度（簇集）+ 小尺度（局部抖动）
    const big   = _h(Math.floor(x / 28), Math.floor(y / 28));
    const mid   = _h(Math.floor(x / 12), Math.floor(y / 12));
    const small = _h(Math.floor(x / 5),  Math.floor(y / 5));
    return big * 0.55 + mid * 0.30 + small * 0.15;
  }

  // ═══════════════════════════════════════════════════════
  // 地面填充工具
  // ═══════════════════════════════════════════════════════

  function _pickTileForZone(zoneType, tilesByTag) {
    const t = (zoneType || '').toLowerCase();
    if (t === 'forest' || t === 'dark') {
      return tilesByTag.dark[0] || tilesByTag.grass[0] || null;
    }
    if (t === 'shrub') {
      return tilesByTag.dark[0] || tilesByTag.grass[0] || null;
    }
    if (t === 'water' || t === 'river' || t === 'lake') {
      return tilesByTag.water[0] || null;
    }
    if (t === 'sand' || t === 'beach') {
      return tilesByTag.sand[0] || null;
    }
    if (t === 'road' || t === 'bridge' || t === 'town' || t === 'plaza' || t === 'town_ground') {
      // 优先用TX石板路瓦片（灰色方砖），而非Tiny Swords平台瓦片
      return tilesByTag.path.find(id => id.startsWith('tx_tileset_grass'))
        || tilesByTag.path[0] || tilesByTag.stone[0] || null;
    }
    if (t === 'path') {
      return tilesByTag.sand[0] || tilesByTag.path[0] || null;
    }
    if (t === 'farmland') {
      return tilesByTag.sand[0] || tilesByTag.dark[0] || null;
    }
    if (t === 'pasture') {
      return tilesByTag.grass[0] || null;
    }
    if (t === 'rock') {
      return tilesByTag.stone[0] || tilesByTag.dark[0] || null;
    }
    if (t === 'dark_camp') {
      return tilesByTag.dark[0] || null;
    }
    // 默认=草地
    return tilesByTag.grass[0] || null;
  }

  /**
   * 生成边缘跳过地图（使自然区域边界不规则）
   */
  function _generateEdgeSkipMap(x1, y1, x2, y2) {
    const skipMap = new Set();
    for (let y = y1; y <= y2; y++) {
      for (let x = x1; x <= x2; x++) {
        const distToEdge = Math.min(x - x1, x2 - x, y - y1, y2 - y);
        if (distToEdge <= 2) {
          const skipChance = distToEdge === 0 ? 0.5 : distToEdge === 1 ? 0.25 : 0.1;
          if (Math.random() < skipChance) {
            skipMap.add(`${x},${y}`);
          }
        }
      }
    }
    return skipMap;
  }

  // ═══════════════════════════════════════════════════════
  // 路径铺设（Bresenham线性插值）
  // ═══════════════════════════════════════════════════════

  function _generatePathFills(pathDef, tilesByTag, rx1, ry1, rx2, ry2) {
    const fills = [];
    const points = pathDef.points;
    const width = pathDef.width || 2;
    const halfW = Math.floor(width / 2);
    const tileId = _pickTileForZone(pathDef.type || 'road', tilesByTag);
    if (!tileId) return fills;

    // 线性插值所有相邻点对，收集路径上所有格子
    const pathTiles = new Set();

    for (let i = 0; i < points.length - 1; i++) {
      const [ax, ay] = points[i];
      const [bx, by] = points[i + 1];
      const tilesOnSegment = _bresenhamLine(ax, ay, bx, by);

      for (const [tx, ty] of tilesOnSegment) {
        // 根据宽度向两侧扩展
        for (let dy = -halfW; dy <= halfW; dy++) {
          for (let dx = -halfW; dx <= halfW; dx++) {
            const fx = tx + dx;
            const fy = ty + dy;
            if (fx >= rx1 && fx <= rx2 && fy >= ry1 && fy <= ry2) {
              pathTiles.add(`${fx},${fy}`);
            }
          }
        }
      }
    }

    // 找路径的包围盒，生成一个fill区域（带skipMap排除非路径格子）
    let minX = rx2, maxX = rx1, minY = ry2, maxY = ry1;
    for (const key of pathTiles) {
      const [x, y] = key.split(',').map(Number);
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }

    // 生成跳过非路径格子的skipMap
    const skipMap = new Set();
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        if (!pathTiles.has(`${x},${y}`)) {
          skipMap.add(`${x},${y}`);
        }
      }
    }

    fills.push({
      assetId: tileId,
      tag: pathDef.type || 'road',
      x1: minX,
      y1: minY,
      x2: maxX,
      y2: maxY,
      skipMap,
    });

    return fills;
  }

  /**
   * Bresenham直线算法：返回从(x0,y0)到(x1,y1)的所有格子坐标
   */
  function _bresenhamLine(x0, y0, x1, y1) {
    const points = [];
    let dx = Math.abs(x1 - x0);
    let dy = Math.abs(y1 - y0);
    let sx = x0 < x1 ? 1 : -1;
    let sy = y0 < y1 ? 1 : -1;
    let err = dx - dy;

    let cx = x0, cy = y0;
    while (true) {
      points.push([cx, cy]);
      if (cx === x1 && cy === y1) break;
      let e2 = 2 * err;
      if (e2 > -dy) { err -= dy; cx += sx; }
      if (e2 < dx) { err += dx; cy += sy; }
    }
    return points;
  }

  // ═══════════════════════════════════════════════════════
  // 河流曲线生成
  // ═══════════════════════════════════════════════════════

  function _generateRiverFills(zone, tilesByTag, rx1, ry1, rx2, ry2) {
    const fills = [];
    const points = zone.path;
    const width = zone.width || 4;
    const halfW = Math.floor(width / 2);

    const waterTile = tilesByTag.water[0];
    const sandTile = tilesByTag.sand[0];
    if (!waterTile) return fills;

    // 用线性插值获取河流中心线
    const riverCore = new Set();
    const riverBank = new Set();

    for (let i = 0; i < points.length - 1; i++) {
      const [ax, ay] = points[i];
      const [bx, by] = points[i + 1];
      const linePoints = _bresenhamLine(
        Math.round(ax), Math.round(ay),
        Math.round(bx), Math.round(by)
      );

      for (const [tx, ty] of linePoints) {
        // 河流核心（水）
        for (let dy = -halfW + 1; dy < halfW; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const fx = tx + dx;
            const fy = ty + dy;
            if (fx >= rx1 && fx <= rx2 && fy >= ry1 && fy <= ry2) {
              riverCore.add(`${fx},${fy}`);
            }
          }
        }
        // 河岸（沙地过渡）
        for (let dy = -halfW - 1; dy <= halfW + 1; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const fx = tx + dx;
            const fy = ty + dy;
            const key = `${fx},${fy}`;
            if (fx >= rx1 && fx <= rx2 && fy >= ry1 && fy <= ry2) {
              if (!riverCore.has(key)) {
                riverBank.add(key);
              }
            }
          }
        }
      }
    }

    // 河岸沙地fill
    if (sandTile && riverBank.size > 0) {
      const bankFill = _setToFill(riverBank, sandTile, 'sand', rx1, ry1, rx2, ry2);
      if (bankFill) fills.push(bankFill);
    }

    // 河流水面fill
    if (riverCore.size > 0) {
      const waterFill = _setToFill(riverCore, waterTile, 'water', rx1, ry1, rx2, ry2);
      if (waterFill) fills.push(waterFill);
    }

    return fills;
  }

  /**
   * 将一组格子坐标转化为单个fill对象（包围盒 + skipMap）
   */
  function _setToFill(tileSet, assetId, tag, rx1, ry1, rx2, ry2) {
    let minX = rx2, maxX = rx1, minY = ry2, maxY = ry1;
    for (const key of tileSet) {
      const [x, y] = key.split(',').map(Number);
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    if (minX > maxX || minY > maxY) return null;

    const skipMap = new Set();
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        if (!tileSet.has(`${x},${y}`)) {
          skipMap.add(`${x},${y}`);
        }
      }
    }

    return { assetId, tag, x1: minX, y1: minY, x2: maxX, y2: maxY, skipMap };
  }

  // ═══════════════════════════════════════════════════════
  // 物件散布算法
  // ═══════════════════════════════════════════════════════

  function _scatterZoneObjects(zoneType, x1, y1, x2, y2, propsByTag, manifest, occupiedSet) {
    const objects = [];
    const t = (zoneType || '').toLowerCase();

    // 散布参数表
    const scatterRules = {
      forest: [
        { propTag: 'tree', spacing: 5, skipRate: 0.15, jitter: 1 },
        { propTag: 'bush', spacing: 9, skipRate: 0.5, jitter: 2 },
      ],
      grass: [
        { propTag: 'bush', spacing: 12, skipRate: 0.7, jitter: 2 },
      ],
      farmland: [
        { propTag: 'bush', spacing: 8, skipRate: 0.4, jitter: 1 },
      ],
    };

    const rules = scatterRules[t];
    if (!rules) return objects;

    for (const rule of rules) {
      const propIds = propsByTag[rule.propTag] || [];
      if (propIds.length === 0) continue;

      for (let gy = y1 + 2; gy < y2 - 1; gy += rule.spacing) {
        for (let gx = x1 + 1; gx < x2 - 1; gx += rule.spacing) {
          // 跳过概率
          if (Math.random() < rule.skipRate) continue;

          // 网格+抖动
          const offsetX = Math.floor(Math.random() * (rule.jitter * 2 + 1)) - rule.jitter;
          const offsetY = Math.floor(Math.random() * (rule.jitter * 2 + 1)) - rule.jitter;
          const px = Math.max(x1, Math.min(x2 - 2, gx + offsetX));
          const py = Math.max(y1, Math.min(y2 - 2, gy + offsetY));

          // 边缘稀疏化：靠近区域边缘的物件额外30%跳过
          const distToEdge = Math.min(px - x1, x2 - px, py - y1, y2 - py);
          if (distToEdge <= 2 && Math.random() < 0.3) continue;

          // 检查是否已占用
          const posKey = `${px},${py}`;
          if (occupiedSet.has(posKey)) continue;

          // 选择随机素材
          const propId = propIds[Math.floor(Math.random() * propIds.length)];
          const meta = manifest[propId];
          const gw = meta?.gridSize?.[0] || 2;
          const gh = meta?.gridSize?.[1] || 2;

          // 标记占用区域
          for (let dy = 0; dy < gh; dy++) {
            for (let dx = 0; dx < gw; dx++) {
              occupiedSet.add(`${px + dx},${py + dy}`);
            }
          }

          objects.push({
            assetId: propId,
            x: px,
            y: py,
            gridW: gw,
            gridH: gh,
            name: meta?.name || rule.propTag,
            description: '',
            tags: [rule.propTag, 'nature'],
          });
        }
      }
    }

    return objects;
  }

  // ═══════════════════════════════════════════════════════
  // 地标放置
  // ═══════════════════════════════════════════════════════

  function _placeLandmark(landmark, propsByTag, manifest, occupiedSet) {
    const { type, pos, name } = landmark;
    if (!pos || pos.length < 2) return null;

    const [px, py] = pos;
    if (px < 0 || px >= GRID_W || py < 0 || py >= GRID_H) return null;

    const t = (type || '').toLowerCase();
    const propIds = propsByTag[t] || propsByTag['building'] || [];
    if (propIds.length === 0) return null;

    // 选一个素材（对建筑轮换使用不同变体）
    const propId = propIds[Math.floor(Math.random() * propIds.length)];
    const meta = manifest[propId];
    const gw = meta?.gridSize?.[0] || 2;
    const gh = meta?.gridSize?.[1] || 2;

    // 检查是否重叠
    const posKey = `${px},${py}`;
    if (occupiedSet.has(posKey)) return null;

    // 标记占用
    for (let dy = 0; dy < gh; dy++) {
      for (let dx = 0; dx < gw; dx++) {
        occupiedSet.add(`${px + dx},${py + dy}`);
      }
    }

    return {
      assetId: propId,
      x: px,
      y: py,
      gridW: gw,
      gridH: gh,
      name: name || type,
      description: '',
      tags: [t, 'landmark'],
    };
  }

  // ═══════════════════════════════════════════════════════
  // Phase 4.4: AI 建筑放置
  // ═══════════════════════════════════════════════════════

  /**
   * 调用 LLM 生成建筑放置方案
   * @param {Array<{x1,y1,x2,y2}>} townZones - 城镇区域（瓦片坐标，480×270 空间）
   * @param {string} description - 场景描述
   * @returns {Promise<Array>} 建筑清单
   */
  async function generateBuildingPlacements(townZones, description, onLog) {
    if (!_mapGenerator) throw new Error('AI Layout not initialized');
    if (!townZones || townZones.length === 0) {
      if (onLog) onLog('  ⚠️ 未检测到城镇区域，跳过 4.4 建筑放置');
      return [];
    }

    const prompt = _buildBuildingPrompt(townZones, description);
    if (onLog) onLog(`🏘️ [4.4] AI规划建筑 (${townZones.length}个城镇区域)...`);

    let text;
    try {
      text = await _callWithRetry(() => _callTextLLM(prompt, onLog), onLog);
    } catch (e) {
      if (onLog) onLog(`  ⚠️ 4.4 LLM调用失败: ${e?.message}`);
      return [];
    }

    const data = _parseBuildingJSON(text);
    if (onLog) onLog(`✅ [4.4] 建筑清单: ${data.buildings.length} 栋`);
    return data.buildings;
  }

  function _buildBuildingPrompt(townZones, description) {
    const zonesStr = townZones.map((z, i) =>
      `Town${i + 1}: x=[${z.x1}-${z.x2}], y=[${z.y1}-${z.y2}], size=${z.x2 - z.x1 + 1}×${z.y2 - z.y1 + 1}`
    ).join('\n');

    return `You are a 2D RPG town architect. Plan building placements within town zones.

## TOWN ZONES (in 480×270 tile grid)
${zonesStr}

## SCENE
"${description}"

## BUILDING TYPES
- inn (旅馆): traveler rest, large 4×4
- shop (商店): general goods, 3×3
- smithy (铁匠铺): weapons, 3×3
- house (民宅): regular dwelling, 3×3
- temple (神殿): religious, 4×4
- tavern (酒馆): drinking spot, 4×3
- market (集市): trading post, 4×4
- guild (公会): adventurer hub, 4×4
- watchtower (瞭望塔): defense, 2×2
- mayor_house (镇长屋): governance, 4×3

## OUTPUT JSON
{
  "buildings": [
    { "name": "Silver Inn", "type": "inn", "x": 240, "y": 130, "size": [4,4], "orientation": "south" }
  ]
}

## RULES
- (x, y) = top-left tile of building (must be inside the town zone bounds)
- size = [width, height] in tiles
- orientation: door faces "north" / "south" / "east" / "west" (use "south" for most)
- Place 4-10 buildings per town zone
- Leave at least 1 tile gap between buildings
- Keep buildings inside town bounds (x+w-1 ≤ x2, y+h-1 ≤ y2)
- Cluster around plazas, line up along streets
- Mix types: at least 1 inn, 1 shop, 2-4 houses

Return ONLY the JSON object.`;
  }

  function _parseBuildingJSON(text) {
    let json;
    try { json = JSON.parse(text); }
    catch (_) {
      let cleaned = text.replace(/```json\s*/gi, '').replace(/```\s*/g, '');
      cleaned = cleaned.replace(/^\s*\/\/.*$/gm, '').replace(/,\s*([\]}])/g, '$1');
      const match = cleaned.match(/\{[\s\S]*\}/);
      if (!match) return { buildings: [] };
      try { json = JSON.parse(match[0]); }
      catch (_) {
        let fixed = match[0].replace(/'/g, '"').replace(/,\s*([\]}])/g, '$1');
        try { json = JSON.parse(fixed); } catch (_) { return { buildings: [] }; }
      }
    }
    return { buildings: Array.isArray(json.buildings) ? json.buildings : [] };
  }

  /**
   * 将 LLM 返回的建筑清单转化为可放置的物件
   */
  function _placeBuildings(buildings, propsByTag, manifest, occupiedSet, onLog) {
    const objects = [];
    const buildingIds = propsByTag.building || [];
    if (buildingIds.length === 0) {
      if (onLog) onLog('  ⚠️ 素材库无建筑物件，跳过放置');
      return objects;
    }

    // 按 type 关键字优先匹配素材
    function _pickByType(type) {
      const t = (type || '').toLowerCase();
      if (t) {
        const matched = buildingIds.filter(id => {
          const meta = manifest[id];
          const haystack = `${id} ${(meta?.name || '').toLowerCase()} ${(meta?.tags || []).join(' ')}`.toLowerCase();
          return haystack.includes(t);
        });
        if (matched.length > 0) return matched[Math.floor(Math.random() * matched.length)];
      }
      return buildingIds[Math.floor(Math.random() * buildingIds.length)];
    }

    let skipped = 0;
    for (const b of buildings) {
      if (typeof b.x !== 'number' || typeof b.y !== 'number') { skipped++; continue; }
      if (b.x < 0 || b.x >= GRID_W || b.y < 0 || b.y >= GRID_H) { skipped++; continue; }

      const propId = _pickByType(b.type);
      const meta = manifest[propId];
      const gw = meta?.gridSize?.[0] || (Array.isArray(b.size) ? b.size[0] : 3);
      const gh = meta?.gridSize?.[1] || (Array.isArray(b.size) ? b.size[1] : 3);

      // 检查空间是否可用（含 1 格 buffer）
      let blocked = false;
      for (let dy = 0; dy < gh && !blocked; dy++) {
        for (let dx = 0; dx < gw && !blocked; dx++) {
          const px = b.x + dx, py = b.y + dy;
          if (px >= GRID_W || py >= GRID_H) { blocked = true; break; }
          if (occupiedSet.has(`${px},${py}`)) blocked = true;
        }
      }
      if (blocked) { skipped++; continue; }

      // 标记占用 + 周围 1 格 buffer
      for (let dy = -1; dy <= gh; dy++) {
        for (let dx = -1; dx <= gw; dx++) {
          occupiedSet.add(`${b.x + dx},${b.y + dy}`);
        }
      }

      objects.push({
        assetId: propId,
        x: b.x, y: b.y,
        gridW: gw, gridH: gh,
        name: b.name || b.type || 'Building',
        description: '',
        tags: ['building', 'landmark', b.type || 'house'],
        properties: { walkable: false, orientation: b.orientation || 'south' },
      });
    }
    if (onLog && skipped > 0) onLog(`  ⚠️ ${skipped} 栋建筑因空间冲突未放置`);
    return objects;
  }

  /**
   * 从低分辨率 (96×54) 布局图中提取连通的城镇区域
   * 返回坐标已放大到 480×270 瓦片空间
   */
  function _extractTownZones(terrainGrid, scale = UPSCALE_FACTOR) {
    const h = terrainGrid.length;
    const w = terrainGrid[0].length;
    const visited = Array.from({ length: h }, () => new Array(w).fill(false));
    const TOWN_TYPES = new Set(['town', 'town_ground', 'plaza']);
    const zones = [];

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (visited[y][x] || !TOWN_TYPES.has(terrainGrid[y][x])) continue;
        const queue = [[x, y]];
        let minX = x, maxX = x, minY = y, maxY = y, count = 0;
        while (queue.length) {
          const [cx, cy] = queue.shift();
          if (cx < 0 || cx >= w || cy < 0 || cy >= h) continue;
          if (visited[cy][cx] || !TOWN_TYPES.has(terrainGrid[cy][cx])) continue;
          visited[cy][cx] = true;
          count++;
          if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
          queue.push([cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]);
        }
        if (count >= 3) {
          zones.push({
            x1: minX * scale,
            y1: minY * scale,
            x2: (maxX + 1) * scale - 1,
            y2: (maxY + 1) * scale - 1,
            area: count * scale * scale,
          });
        }
      }
    }
    return zones;
  }

  // ═══════════════════════════════════════════════════════
  // Phase 4.5: AI 物件散布规则
  // ═══════════════════════════════════════════════════════

  /**
   * 调用 LLM 为各区域类型生成物件散布规则
   * @param {string[]} zoneTypes - 地图上出现的区域类型列表
   * @param {string} description - 场景描述
   * @returns {Promise<Object>} 规则字典 { zoneType: [ {prop, per100, minSpacing} ] }
   */
  async function generateScatterRules(zoneTypes, description, onLog) {
    if (!_mapGenerator) throw new Error('AI Layout not initialized');
    if (!zoneTypes || zoneTypes.length === 0) return {};

    const prompt = _buildScatterPrompt(zoneTypes, description);
    if (onLog) onLog(`🌲 [4.5] AI规划散布规则 (${zoneTypes.length}种区域)...`);

    let text;
    try {
      text = await _callWithRetry(() => _callTextLLM(prompt, onLog), onLog);
    } catch (e) {
      if (onLog) onLog(`  ⚠️ 4.5 LLM调用失败: ${e?.message}，使用默认规则`);
      return _defaultScatterRules();
    }

    const rules = _parseScatterJSON(text);
    if (onLog) onLog(`✅ [4.5] 散布规则: ${Object.keys(rules).length} 种区域`);
    return rules;
  }

  function _buildScatterPrompt(zoneTypes, description) {
    return `You are a 2D RPG world decorator. Generate object scattering rules for each terrain zone type.

## SCALE REFERENCE (IMPORTANT)
- 1 tile = 1 meter in-world (player character is ~1.7 tiles tall)
- Tree footprint: 3×4 tiles (3m wide, 4m tall) — large trees take 4×5
- Bush: 1×1 (small undergrowth, ~1m)
- Rock: 1-2 tiles (small stones / boulders)
- A "100 tile patch" = 10m × 10m square in real world

## DENSITY PHILOSOPHY (READ CAREFULLY)
- The engine applies a NOISE GATE that rejects ~50% of candidate cells
  → Specify "intended" density as if every cell could be placed; engine handles natural sparsity
- Distribution will form natural clusters automatically (groves, clearings)
- AVOID over-decoration: empty space is essential for navigability + visibility
- Total scene should feel like a real outdoor environment, NOT a dense carpet
- Open grasslands should LOOK MOSTLY EMPTY with rare flowers/bushes

## ZONE TYPES PRESENT IN MAP
${zoneTypes.map(t => `- ${t}`).join('\n')}

## SCENE
"${description}"

## AVAILABLE PROP TAGS
- tree: large trees (3×4 tiles) — only forest/shrub
- bush: small bushes (1×1 tile, walkable)
- rock: rocks/boulders (1-3 tiles, varied sizes for quarry zones)
- grass: grass tufts (1×1, walkable, plain green) — preferred for grass/farmland/pasture
- flower: colorful flower clusters (1×1, walkable, vibrant) — for forest/shrub accents only
- stump: tree stumps (1×1, walkable)

## OUTPUT JSON FORMAT
{
  "rules": {
    "forest":   [ {"prop":"tree","per100":[1,1.5],"minSpacing":2,"noiseThreshold":0}, {"prop":"bush","per100":[1,1.8],"minSpacing":2,"noiseThreshold":0}, {"prop":"grass","per100":[0.8,1.5],"minSpacing":2,"noiseThreshold":0} ],
    "grass":    [ {"prop":"grass","per100":[1.5,2.5],"minSpacing":2,"noiseThreshold":0} ],
    "shrub":    [ {"prop":"bush","per100":[2,3.5],"minSpacing":1}, {"prop":"grass","per100":[1,2],"minSpacing":2} ],
    "farmland": [ {"prop":"grass","per100":[0.5,1],"minSpacing":3,"noiseThreshold":0} ],
    "pasture":  [ {"prop":"grass","per100":[0.6,1.2],"minSpacing":3,"noiseThreshold":0} ],
    "rock":     [ {"prop":"rock","per100":[1.5,2.5],"minSpacing":3,"noiseThreshold":0.5} ]
  }
}

## DENSITY RANGES (STRICT — reflect zone semantics)
- forest: tree 1-1.5 + bush 1-1.8 + grass 0.8-1.5 → "noiseThreshold":0 (uniform, ~15-22% canopy)
- shrub: bush 2-3.5 + tree 0.3-0.5 + grass 1-2
- grass (open meadow): grass ONLY, 1.5-2.5 (mostly grass tufts, no flowers/bushes)
- farmland: grass ONLY, 0.5-1 (sparse)
- pasture: grass ONLY, 0.6-1.2
- rock: rock ONLY, 3-5
- IMPORTANT: For grass/farmland/pasture zones, USE "grass" prop, NOT "flower"

## NOISE THRESHOLD (NEW FIELD)
- "noiseThreshold": 0 → disable noise gating (uniform dense fill, classic algorithm)
- "noiseThreshold": 0.4 → default (creates clusters/clearings, ~50% acceptance)
- Use 0 for: forest, rock area (you want SATURATED coverage)
- Use 0.4 (or omit) for: grass/farmland/pasture (natural variation)

## ZONE INTENT
- forest → fill it up densely (uniform), use noiseThreshold:0
- grass → mostly walkable, occasional flower bunches and bushes (with default noise)
- rock → pure stone, NO bushes/flowers/trees, use noiseThreshold:0
- All other natural zones → small decoration (flower/grass tuft) is welcome

## SPACING (minSpacing)
- Trees (3×4 footprint): 1-2 (clusters together) or 4+ (lone trees)
- Bushes: 1-2 in dense zones, 3-4 in sparse zones
- Rocks: 1-2

## RULES
- "per100": [min, max] — fractional values OK (0.1, 0.5, 1.5)
- "minSpacing": minimum tile gap between same prop (BBox edge to edge)
- Provide rules for EVERY zone type listed above (use empty array [] if zone should be empty)
- DO NOT scatter on: water, lake, road, town, plaza, town_ground, bridge, sand, path

Return ONLY the JSON object.`;
  }

  function _parseScatterJSON(text) {
    let json;
    try { json = JSON.parse(text); }
    catch (_) {
      let cleaned = text.replace(/```json\s*/gi, '').replace(/```\s*/g, '');
      cleaned = cleaned.replace(/^\s*\/\/.*$/gm, '').replace(/,\s*([\]}])/g, '$1');
      const match = cleaned.match(/\{[\s\S]*\}/);
      if (!match) return _defaultScatterRules();
      try { json = JSON.parse(match[0]); }
      catch (_) {
        let fixed = match[0].replace(/'/g, '"').replace(/,\s*([\]}])/g, '$1');
        try { json = JSON.parse(fixed); } catch (_) { return _defaultScatterRules(); }
      }
    }
    return (json.rules && typeof json.rules === 'object') ? json.rules : _defaultScatterRules();
  }

  function _defaultScatterRules() {
    // 当前散布池来源：
    //   tree   ← AI 生成（ai_一棵大树_*，3×5 尺寸）
    //   bush   ← AI 生成（ai_小灌木_*）
    //   flower ← AI 生成（ai_装饰花丛_*）
    //   grass  ← _ninja_grass_tuft (1×1 草丛)
    //   rock   ← AI 生成石头堆
    return {
      forest: [
        { prop: 'tree',   per100: [1, 1.5],   minSpacing: 2, noiseThreshold: 0 },   // 中等密度
        { prop: 'bush',   per100: [1, 1.8],   minSpacing: 2, noiseThreshold: 0 },
        { prop: 'grass',  per100: [0.8, 1.5], minSpacing: 2, noiseThreshold: 0 },
      ],
      shrub: [
        { prop: 'bush',   per100: [2, 3.5],   minSpacing: 1 },
        { prop: 'tree',   per100: [0.3, 0.5], minSpacing: 4 },
        { prop: 'grass',  per100: [1, 2],     minSpacing: 2 },
      ],
      // 草地：均匀散铺草丛（noiseThreshold=0 不形成簇集）
      grass: [
        { prop: 'grass', per100: [1.5, 2.5], minSpacing: 2, noiseThreshold: 0 },
      ],
      // 农田：均匀稀疏散铺
      farmland: [
        { prop: 'grass', per100: [0.5, 1], minSpacing: 3, noiseThreshold: 0 },
      ],
      // 牧场：均匀散铺
      pasture: [
        { prop: 'grass', per100: [0.6, 1.2], minSpacing: 3, noiseThreshold: 0 },
      ],
      rock: [
        // 采石场：低密度 + 大间距 + 强噪声门控 → 簇集分布，自然留出"路"的感觉
        { prop: 'rock', per100: [1.5, 2.5], minSpacing: 3, noiseThreshold: 0.5 },
      ],
    };
  }

  /**
   * 应用散布规则到 480×270 地形类型网格
   * @param {string[][]} terrainTypeGrid - 480×270 类型网格
   * @param {object} rules - LLM 返回的散布规则
   * @param {object} propsByTag - 已分类的素材
   * @param {object} manifest - 完整素材清单
   * @param {Set} occupiedSet - 已占用格子坐标 "x,y"
   */
  function _applyScatterRules(terrainTypeGrid, rules, propsByTag, manifest, occupiedSet, onLog) {
    const objects = [];
    const SKIP_ZONES = new Set(['water','lake','road','town','plaza','town_ground','bridge','sand','path']);

    // 各 tag 自己的占用集（用于同类装饰物之间的间距）
    const tagOccupied = {};

    // 按类型聚类格子
    const cellsByType = {};
    const gh = terrainTypeGrid.length;
    const gw = terrainTypeGrid[0]?.length || 0;
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        const t = terrainTypeGrid[y][x];
        if (SKIP_ZONES.has(t)) continue;
        if (!cellsByType[t]) cellsByType[t] = [];
        cellsByType[t].push([x, y]);
      }
    }

    let totalPlaced = 0;
    let totalWalkable = 0;
    for (const [zoneType, cells] of Object.entries(cellsByType)) {
      const zoneRules = rules[zoneType];
      if (!Array.isArray(zoneRules) || zoneRules.length === 0) continue;

      for (const rule of zoneRules) {
        const propTag = rule.prop;
        const propIds = propsByTag[propTag] || [];
        if (propIds.length === 0) continue;

        // per100 解析（单值或 [min,max]）
        let perMin, perMax;
        if (Array.isArray(rule.per100)) {
          perMin = Number(rule.per100[0]) || 0;
          perMax = Number(rule.per100[1]) || perMin;
        } else {
          perMin = perMax = Number(rule.per100) || 0;
        }
        const density = perMin + Math.random() * Math.max(0, perMax - perMin);
        const targetCount = Math.floor(cells.length * density / 100);
        if (targetCount <= 0) continue;

        const minSpacing = Math.max(0, Math.floor(Number(rule.minSpacing) || 1));

        // Fisher-Yates 洗牌（候选顺序）
        const shuffled = cells.slice();
        for (let i = shuffled.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
        }

        if (!tagOccupied[propTag]) tagOccupied[propTag] = new Set();
        const tagSet = tagOccupied[propTag];

        let placed = 0;
        // 噪声门控阈值：可在规则里覆盖（forest 设 0 → 不门控，恢复均匀分布）
        const noiseThreshold = rule.noiseThreshold !== undefined
          ? Number(rule.noiseThreshold)
          : 0.4;

        for (const [x, y] of shuffled) {
          if (placed >= targetCount) break;

          const propId = propIds[Math.floor(Math.random() * propIds.length)];
          const meta = manifest[propId];
          // 真实尺寸（覆盖原生 gridSize）
          const [pgw, pgh] = _realisticSize(propTag, meta);

          if (x + pgw > GRID_W || y + pgh > GRID_H) continue;

          // 噪声门控：低噪声区域跳过 → 形成自然的疏密
          if (noiseThreshold > 0) {
            const noiseVal = _placementNoise(x, y);
            if (noiseVal < noiseThreshold) continue;
          }

          // 是否可通行（小物件免碰撞）
          const walkable = _isSmallWalkable(propTag, pgw, pgh);

          // 检查阻挡占用（只检查与"实体阻挡物"的重叠 — walkable 物件不会进入 occupiedSet）
          let blocked = false;
          for (let dy = 0; dy < pgh && !blocked; dy++) {
            for (let dx = 0; dx < pgw && !blocked; dx++) {
              if (occupiedSet.has(`${x + dx},${y + dy}`)) blocked = true;
            }
          }
          if (blocked) continue;

          // 同类间距检查（防止小物件互相重叠或挤在一起）
          if (minSpacing > 0) {
            for (let dy = -minSpacing; dy < pgh + minSpacing && !blocked; dy++) {
              for (let dx = -minSpacing; dx < pgw + minSpacing && !blocked; dx++) {
                if (tagSet.has(`${x + dx},${y + dy}`)) blocked = true;
              }
            }
            if (blocked) continue;
          }

          // 标记同类占用（同类自己之间保持间距）
          for (let dy = 0; dy < pgh; dy++) {
            for (let dx = 0; dx < pgw; dx++) {
              tagSet.add(`${x + dx},${y + dy}`);
            }
          }

          // 阻挡物件还要标记到全局 occupiedSet（其它物件不能与之重叠）
          if (!walkable) {
            for (let dy = 0; dy < pgh; dy++) {
              for (let dx = 0; dx < pgw; dx++) {
                occupiedSet.add(`${x + dx},${y + dy}`);
              }
            }
          }

          objects.push({
            assetId: propId,
            x, y,
            gridW: pgw, gridH: pgh,
            name: meta?.name || propTag,
            description: '',
            tags: [propTag, 'scattered', zoneType],
            walkable,                     // 给 caller 用
            properties: { walkable },     // 直接给 mapStore 碰撞读取
          });
          placed++;
          if (walkable) totalWalkable++;
        }

        totalPlaced += placed;
      }
    }

    if (onLog) onLog(`  🌿 物件散布: ${totalPlaced} 个（其中 ${totalWalkable} 个可通行）`);
    return objects;
  }

  /**
   * 96×54 低分辨率地形 → 放大为 480×270 类型网格
   */
  function _upscaleTerrainTypeGrid(terrainGrid) {
    const grid = [];
    for (let ly = 0; ly < LAYOUT_IMG_H; ly++) {
      for (let dy = 0; dy < UPSCALE_FACTOR; dy++) {
        const row = [];
        for (let lx = 0; lx < LAYOUT_IMG_W; lx++) {
          const type = terrainGrid[ly][lx];
          for (let dx = 0; dx < UPSCALE_FACTOR; dx++) {
            row.push(type);
          }
        }
        grid.push(row);
      }
    }
    return grid;
  }

  /**
   * 从文本模式 zones[] 构建 480×270 类型网格（用于统一散布算法）
   */
  function _buildTerrainGridFromZones(zoneData) {
    const grid = Array.from({ length: GRID_H }, () => new Array(GRID_W).fill('grass'));
    for (const zone of zoneData.zones) {
      if (!zone.region) continue;
      const [x1, y1, x2, y2] = zone.region;
      const cx1 = Math.max(0, x1), cy1 = Math.max(0, y1);
      const cx2 = Math.min(GRID_W - 1, x2), cy2 = Math.min(GRID_H - 1, y2);
      for (let y = cy1; y <= cy2; y++) {
        for (let x = cx1; x <= cx2; x++) {
          grid[y][x] = zone.type;
        }
      }
    }
    return grid;
  }

  // ═══════════════════════════════════════════════════════
  // 从当前地图反推地形类型（基于 groundBase 颜色）
  // ═══════════════════════════════════════════════════════

  let _colorToTypeCache = null;
  function _getColorToTypeMap() {
    if (_colorToTypeCache) return _colorToTypeCache;
    const map = {};
    for (const [type, color] of Object.entries(TERRAIN_COLORS)) {
      map[color.toLowerCase()] = type;
    }
    _colorToTypeCache = map;
    return map;
  }

  /**
   * 从 mapStore 反推 480×270 地形类型网格
   * @returns {string[][]} 类型网格（'unknown' = 未识别色）
   */
  function _buildTerrainGridFromMap(mapStore) {
    const colorToType = _getColorToTypeMap();
    const grid = [];
    for (let y = 0; y < GRID_H; y++) {
      const row = [];
      for (let x = 0; x < GRID_W; x++) {
        const color = mapStore.getGroundBase(x, y);
        const key = (color || '').toLowerCase();
        row.push(colorToType[key] || 'unknown');
      }
      grid.push(row);
    }
    return grid;
  }

  /**
   * 从 mapStore 已有物件构建占用集合（避免散布与现有物件冲突）
   */
  function _buildOccupiedFromMap(mapStore) {
    const occupied = new Set();
    const allObjects = [
      ...(mapStore.state?.objects || []),
      ...(mapStore.state?.structures || []),
      ...(mapStore.state?.decorations || []),
    ];
    for (const obj of allObjects) {
      const gw = obj.gridW || 1;
      const gh = obj.gridH || 1;
      for (let dy = -1; dy <= gh; dy++) {
        for (let dx = -1; dx <= gw; dx++) {
          occupied.add(`${obj.x + dx},${obj.y + dy}`);
        }
      }
    }
    return occupied;
  }

  /**
   * 公开 API：分析当前地图 → 生成布局预览数据（用于"显示布局"按钮）
   * @returns {{ ground: Array, objects: Array, labels: Array, hasZones: boolean }}
   */
  function buildZonePreviewFromMap(mapStore) {
    const grid = _buildTerrainGridFromMap(mapStore);

    // 逐行 RLE 合并地面 fills
    const fills = [];
    for (let y = 0; y < GRID_H; y++) {
      let runStart = 0;
      let runType = grid[y][0];
      for (let x = 1; x <= GRID_W; x++) {
        const curType = x < GRID_W ? grid[y][x] : null;
        if (curType !== runType) {
          if (runType && runType !== 'unknown') {
            fills.push({
              tag: runType,
              assetId: runType,
              color: TERRAIN_COLORS[runType] || '#888',
              x1: runStart, y1: y, x2: x - 1, y2: y,
            });
          }
          runStart = x;
          runType = curType;
        }
      }
    }

    // BFS 聚类 → 大区域标签
    const labels = [];
    const visited = Array.from({ length: GRID_H }, () => new Array(GRID_W).fill(false));
    for (let y = 0; y < GRID_H; y++) {
      for (let x = 0; x < GRID_W; x++) {
        if (visited[y][x]) continue;
        const t = grid[y][x];
        if (!t || t === 'unknown') { visited[y][x] = true; continue; }
        const queue = [[x, y]];
        let minX = x, maxX = x, minY = y, maxY = y, count = 0;
        while (queue.length) {
          const [cx, cy] = queue.shift();
          if (cx < 0 || cx >= GRID_W || cy < 0 || cy >= GRID_H) continue;
          if (visited[cy][cx] || grid[cy][cx] !== t) continue;
          visited[cy][cx] = true;
          count++;
          if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
          queue.push([cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]);
        }
        if (count >= 30) {
          labels.push({
            type: t,
            cx: Math.floor((minX + maxX) / 2),
            cy: Math.floor((minY + maxY) / 2),
            count,
          });
        }
      }
    }

    return {
      ground: fills,
      objects: [],
      labels,
      hasZones: fills.length > 0,
    };
  }

  /**
   * 公开 API：分析当前地图 → 调用 LLM 散布规则 → 直接返回可放置的物件
   * 用于"铺设组件"按钮（不需先经过 AI 布局对话框）
   * @param {object} options - { description, useDefaultRules }
   * @returns {Promise<Array>} 物件列表（可逐个调用 mapStore.addObject）
   */
  async function scatterFromMap(mapStore, assetLibrary, options = {}, onLog) {
    const { description = '', useDefaultRules = false } = options;

    if (onLog) onLog('🔍 分析当前地图地形...');
    const terrainTypeGrid = _buildTerrainGridFromMap(mapStore);

    // 统计
    const stats = {};
    for (const row of terrainTypeGrid) {
      for (const t of row) stats[t] = (stats[t] || 0) + 1;
    }
    const knownStats = Object.entries(stats).filter(([k]) => k !== 'unknown');
    if (onLog) {
      const statStr = knownStats.map(([k, v]) => `${k}:${v}`).join(', ');
      onLog(`📊 地形分布: ${statStr || '(未识别地形)'}`);
    }
    if (knownStats.length === 0) {
      throw new Error('未识别到可散布的地形（地图为空或颜色不在 TERRAIN_COLORS 中）');
    }

    // 获取规则
    let rules;
    if (useDefaultRules || !description) {
      if (onLog) onLog('📋 使用默认散布规则');
      rules = _defaultScatterRules();
    } else {
      const zoneTypes = Object.keys(stats).filter(t =>
        t !== 'unknown' && !['water', 'lake', 'road', 'bridge', 'sand', 'path'].includes(t)
      );
      rules = await generateScatterRules(zoneTypes, description, onLog);
    }

    // 应用
    const manifest = assetLibrary.getManifest();
    const propsByTag = _categorizeProps(manifest);
    const occupiedSet = _buildOccupiedFromMap(mapStore);
    const scattered = _applyScatterRules(terrainTypeGrid, rules, propsByTag, manifest, occupiedSet, onLog);

    return scattered;
  }

  // ═══════════════════════════════════════════════════════
  // LLM 调用
  // ═══════════════════════════════════════════════════════

  async function _callTextLLM(promptText, onLog) {
    // ══════════════════════════════════════════════════════════════
    // 【注意】AI API 调用已移除，请自行接入 AI 文本服务
    // 需要自行实现：POST {apiBase}/api/chat，请求体 { model, message: [{type:'text',text:...}] }
    // ══════════════════════════════════════════════════════════════
    throw new Error('【请自行配置 AI API】_callTextLLM() 需要接入你自己的 AI 文本服务（如 OpenAI GPT、Claude、Gemini 等）。');
  }

  // ═══════════════════════════════════════════════════════
  // 重试工具
  // ═══════════════════════════════════════════════════════

  async function _callWithRetry(fn, onLog, maxRetries = 3) {
    const delays = [5000, 15000, 30000];
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        return await fn();
      } catch (e) {
        const msg = e?.message || String(e);
        if (msg.includes('429') && attempt < maxRetries) {
          const delay = delays[attempt];
          if (onLog) onLog(`⚠️ API限流(429)，${delay / 1000}秒后重试 [${attempt + 1}/${maxRetries}]...`);
          await new Promise(r => setTimeout(r, delay));
          continue;
        }
        throw e;
      }
    }
  }

  // ═══════════════════════════════════════════════════════
  // 低分辨率布局图模式（生图模型 → 色块图 → 解析）
  // ═══════════════════════════════════════════════════════

  const LAYOUT_IMG_W = 96;
  const LAYOUT_IMG_H = 54;
  const UPSCALE_FACTOR = 5; // 96×5=480, 54×5=270

  // 颜色 → 地形映射表（15种，含过渡地形+功能区）
  const COLOR_TERRAIN_MAP = [
    { color: [34, 139, 34],   name: 'grass',      hex: '#228B22' },  // 绿色 = 草地(野外)
    { color: [0, 100, 0],     name: 'forest',     hex: '#006400' },  // 暗绿 = 森林
    { color: [85, 107, 47],   name: 'shrub',      hex: '#556B2F' },  // 橄榄 = 灌木过渡
    { color: [65, 105, 225],  name: 'water',      hex: '#4169E1' },  // 蓝色 = 河流
    { color: [30, 144, 255],  name: 'lake',       hex: '#1E90FF' },  // 亮蓝 = 湖泊
    { color: [194, 178, 128], name: 'sand',       hex: '#C2B280' },  // 沙色 = 沙岸(水陆过渡)
    { color: [128, 128, 128], name: 'road',       hex: '#808080' },  // 灰色 = 主路
    { color: [160, 82, 45],   name: 'path',       hex: '#A0522D' },  // 赭色 = 小径/土路
    { color: [105, 105, 105], name: 'bridge',     hex: '#696969' },  // 深灰 = 桥
    { color: [139, 90, 43],   name: 'town',       hex: '#8B5A2B' },  // 棕色 = 建筑
    { color: [210, 105, 30],  name: 'plaza',      hex: '#D2691E' },  // 橙棕 = 广场
    { color: [222, 184, 135], name: 'town_ground',hex: '#DEB887' },  // 米色 = 城镇地面
    { color: [154, 205, 50],  name: 'farmland',   hex: '#9ACD32' },  // 黄绿 = 农田
    { color: [240, 230, 140], name: 'pasture',    hex: '#F0E68C' },  // 淡黄 = 牧场
    { color: [119, 136, 153], name: 'rock',       hex: '#778899' },  // 石板灰 = 岩石/矿区
    { color: [75, 0, 130],    name: 'dark_camp',  hex: '#4B0082' },  // 暗紫 = 敌营/暗域
  ];

  /**
   * 生成低分辨率布局图（不解析，只返回 base64 供预览）
   * @returns {{ base64: string, preview: Canvas }}
   */
  async function generateLayoutImage(description, onLog) {
    if (!_mapGenerator) throw new Error('AI Layout not initialized');

    const prompt = _buildImageLayoutPrompt(description);
    if (onLog) onLog(`🖼️ AI生成布局图: "${description}" (${LAYOUT_IMG_W}×${LAYOUT_IMG_H})...`);

    let base64;
    try {
      base64 = await _callWithRetry(
        () => _mapGenerator.callImageAPI(prompt, null, onLog),
        onLog
      );
    } catch (e) {
      throw new Error(`生图API失败: ${e?.message || String(e)}`);
    }

    if (!base64 || base64.length < 50) {
      throw new Error('API返回的图片数据无效');
    }

    if (onLog) onLog(`📦 收到布局图 (${(base64.length / 1024).toFixed(0)}KB)`);

    // 生成预览 Canvas（放大到 384×216 便于显示）
    const img = await _base64ToImage(base64);
    const previewCanvas = document.createElement('canvas');
    previewCanvas.width = LAYOUT_IMG_W * 4;  // 384
    previewCanvas.height = LAYOUT_IMG_H * 4; // 216
    const pCtx = previewCanvas.getContext('2d');
    pCtx.imageSmoothingEnabled = false;
    pCtx.drawImage(img, 0, 0, previewCanvas.width, previewCanvas.height);

    return { base64, previewCanvas, rawImage: img };
  }

  /**
   * 将已生成的布局图解析并转换为瓦片地图方案
   * @param {string} base64 - 之前 generateLayoutImage 返回的 base64
   * @param {object} assetLibrary
   * @param {Function} onLog
   * @returns {{ ground, objects }} — 与 generateLayout 相同格式
   */
  async function applyLayoutImage(base64, assetLibrary, onLog, options = {}) {
    const { description = '', enableBuildings = true, enableScatter = true } = options;
    if (onLog) onLog(`🔍 解析布局图...`);

    // Step 1: 解析像素 → 96×54 地形网格
    const terrainGrid = await _parseLayoutImage(base64, onLog);

    // 统计各地形类型
    const stats = {};
    for (const row of terrainGrid) {
      for (const t of row) {
        stats[t] = (stats[t] || 0) + 1;
      }
    }
    if (onLog) {
      const statStr = Object.entries(stats).map(([k, v]) => `${k}:${v}`).join(', ');
      onLog(`📊 地形分布: ${statStr}`);
    }

    // Step 2: 放大到 480×270 → 生成 ground fills
    if (onLog) onLog(`🔄 放大 ${LAYOUT_IMG_W}×${LAYOUT_IMG_H} → ${GRID_W}×${GRID_H}...`);
    const plan = await _upscaleToplan(terrainGrid, assetLibrary, onLog);

    // Step 3: Phase 4.4 + 4.5（基于放大后的地形网格执行）
    const manifest = assetLibrary.getManifest();
    const propsByTag = _categorizeProps(manifest);
    const occupiedSet = new Set();
    const terrainTypeGrid = _upscaleTerrainTypeGrid(terrainGrid);

    // ── Phase 4.4: 建筑放置 ──
    if (enableBuildings) {
      try {
        const townZones = _extractTownZones(terrainGrid);
        if (townZones.length > 0) {
          const buildings = await generateBuildingPlacements(townZones, description, onLog);
          const placed = _placeBuildings(buildings, propsByTag, manifest, occupiedSet, onLog);
          plan.objects.push(...placed);
          if (onLog) onLog(`  🏘️ 建筑已放置: ${placed.length}/${buildings.length}`);
        } else {
          if (onLog) onLog('  ⚠️ 未检测到城镇区域，跳过 4.4');
        }
      } catch (e) {
        if (onLog) onLog(`  ⚠️ 4.4 失败: ${e?.message}`);
      }
    }

    // ── Phase 4.5: 物件散布 ──
    if (enableScatter) {
      try {
        const zoneTypes = Object.keys(stats).filter(t => {
          // 只为可散布的地形请求规则
          return !['water','lake','road','bridge','sand','path'].includes(t);
        });
        const rules = await generateScatterRules(zoneTypes, description, onLog);
        const scattered = _applyScatterRules(terrainTypeGrid, rules, propsByTag, manifest, occupiedSet, onLog);
        plan.objects.push(...scattered);
      } catch (e) {
        if (onLog) onLog(`  ⚠️ 4.5 失败: ${e?.message}`);
      }
    }

    if (onLog) onLog(`✅ 布局图应用完成: ${plan.ground.length}区域, ${plan.objects.length}物件`);
    return plan;
  }

  // ─── 布局图 Prompt ───

  function _buildImageLayoutPrompt(description) {
    return `Generate a top-down terrain map as a flat-colored pixel image, exactly ${LAYOUT_IMG_W}x${LAYOUT_IMG_H} pixels.

## COLOR PALETTE (use ONLY these 16 colors, no others)
- #228B22 = grassland (wild open areas, default fill)
- #006400 = forest (dense trees, large masses)
- #556B2F = shrubland (thin transition strip between grass and forest)
- #4169E1 = river (flowing water, 2-4px wide, curves naturally)
- #1E90FF = lake (still water body, 6-10px)
- #C2B280 = sand/shore (1px border around ALL water edges)
- #808080 = main road (1-2px, connects town to destinations)
- #A0522D = dirt path (branches off main road to POIs)
- #696969 = bridge (where road/path crosses water)
- #8B5A2B = buildings (town structures, clustered)
- #D2691E = plaza (open paved center of town)
- #DEB887 = town ground (paved streets between buildings, NOT grass)
- #9ACD32 = farmland (crop fields, organized patches)
- #F0E68C = pasture/ranch (animal grazing area, fenced feel)
- #778899 = rocky/mine (exposed stone, mineral deposits)
- #4B0082 = dark camp (enemy/bandit territory, ominous)

## MAP DESIGN RULES

### Town Structure (IMPORTANT)
1. ONE main town, center or slightly off-center
2. Town interior: buildings(#8B5A2B) + plaza(#D2691E) + town_ground(#DEB887)
3. Town ground (#DEB887) fills ALL space between buildings (NOT green grass!)
4. Plaza is the open center area of town (3-5px)
5. Town total area: about 10-15px diameter

### Transition Layers (NEVER skip a layer)
- Town ground -> Farmland -> Grassland -> Shrub -> Forest
- Any land -> Sand(1px) -> Water
- Grassland -> Shrub(1-2px) -> Forest

### Roads Must Have Destinations
6. Every road/path MUST lead to a meaningful point of interest:
   - Main road: town to map edges (implies travel to other regions)
   - Path to lake/river shore (fishing spot)
   - Path to pasture/ranch (animal area)
   - Path to rocky/mine area (resources)
   - Path NEAR dark camp (but not directly inside - dangerous approach)
7. NO dead-end roads pointing at empty forest
8. Bridge (#696969) where any road crosses water

### Points of Interest (include at least 4)
- Lake with sandy shore (southeast or southwest)
- Pasture/ranch near farmland (fenced animal area, 5-8px)
- Rocky mine area at one map edge (4-6px cluster)
- Dark enemy camp in remote corner (4-6px, away from town)
- Optional: isolated cabin (1-2px building in wilderness)

### Water Features
9. ONE river: enters from one map edge, curves across map
10. River 2-4px wide with NATURAL CURVES
11. Optional lake connected to river (6-10px)
12. ALL water has 1px sand (#C2B280) shore border

### Nature
13. Forest in 2-3 large masses at map edges (not tiny scattered dots)
14. Shrub (#556B2F) always between grass and forest (1-2px strip)
15. Forest edges = irregular organic shapes

### Proportions
- Grassland: 30-40%
- Forest+Shrub: 25-35%
- Farmland+Pasture: 8-12%
- Water+Sand: 5-10%
- Town(buildings+plaza+ground): 4-7%
- Road+Path+Bridge: 3-5%
- Rock+DarkCamp: 3-5%

## ABSOLUTE RULES (MOST IMPORTANT - READ CAREFULLY)
- Fill ENTIRE ${LAYOUT_IMG_W}x${LAYOUT_IMG_H} canvas, NO empty/black/white pixels
- EACH PIXEL must be ONE SINGLE FLAT COLOR from the 16-color palette
- ZERO details inside zones: no textures, no patterns, no stripes, no dots, no hatching
- ZERO gradients or color blending between zones
- ZERO anti-aliasing on edges - hard pixel boundaries only
- NO drawing of individual buildings, trees, fences, or any objects
- Each zone is a SOLID BLOCK of one color, like a flood-fill
- Think of this as a SIMPLIFIED ZONING MAP, not a game screenshot
- The output should look like colored rectangles and blobs, nothing more
- Each pixel = 5x5 game tiles

## SCENE
"${description}"

Output ONLY the ${LAYOUT_IMG_W}x${LAYOUT_IMG_H} pixel PNG image. Ultra simple flat colors only.`;
  }

  // ─── 图片解析 ───

  async function _parseLayoutImage(base64, onLog) {
    const img = await _base64ToImage(base64);
    const canvas = document.createElement('canvas');
    canvas.width = LAYOUT_IMG_W;
    canvas.height = LAYOUT_IMG_H;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    // 强制缩放到目标尺寸（AI可能返回不同分辨率）
    ctx.drawImage(img, 0, 0, LAYOUT_IMG_W, LAYOUT_IMG_H);

    const imageData = ctx.getImageData(0, 0, LAYOUT_IMG_W, LAYOUT_IMG_H);
    const pixels = imageData.data;

    const terrainGrid = [];
    for (let y = 0; y < LAYOUT_IMG_H; y++) {
      const row = [];
      for (let x = 0; x < LAYOUT_IMG_W; x++) {
        const idx = (y * LAYOUT_IMG_W + x) * 4;
        const r = pixels[idx], g = pixels[idx + 1], b = pixels[idx + 2];
        row.push(_matchColor(r, g, b));
      }
      terrainGrid.push(row);
    }
    // 去除 gemini 图片边界处的抗锯齿渐变色（只删完全孤立且不是路/桥的像素）
    _removeAntiAlias(terrainGrid);
    return terrainGrid;
  }

  function _matchColor(r, g, b) {
    let bestDist = Infinity, bestTerrain = 'grass';
    for (const entry of COLOR_TERRAIN_MAP) {
      const [er, eg, eb] = entry.color;
      const dist = (r - er) ** 2 + (g - eg) ** 2 + (b - eb) ** 2;
      if (dist < bestDist) {
        bestDist = dist;
        bestTerrain = entry.name;
      }
    }
    return bestTerrain;
  }

  /**
   * 去抗锯齿：只清除完全孤立的渐变像素
   * 保护窄条地形（路/河/桥）不被删除
   */
  function _removeAntiAlias(terrainGrid) {
    const h = terrainGrid.length;
    const w = terrainGrid[0].length;
    // 这些类型是窄条，绝对不删
    const PROTECTED = new Set(['road', 'path', 'bridge', 'water', 'lake']);

    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const me = terrainGrid[y][x];
        if (PROTECTED.has(me)) continue; // 路/水永远不删

        const neighbors = [
          terrainGrid[y - 1][x],
          terrainGrid[y + 1][x],
          terrainGrid[y][x - 1],
          terrainGrid[y][x + 1],
        ];
        const sameCount = neighbors.filter(n => n === me).length;
        if (sameCount === 0) {
          // 完全孤立 → 替换为邻居众数
          const counts = {};
          for (const n of neighbors) {
            counts[n] = (counts[n] || 0) + 1;
          }
          let maxCount = 0, majority = me;
          for (const [type, cnt] of Object.entries(counts)) {
            if (cnt > maxCount) { maxCount = cnt; majority = type; }
          }
          terrainGrid[y][x] = majority;
        }
      }
    }
  }

  // ─── 放大 + 全局Auto-Tile + 转换为 plan ───

  // 瓦片组：同组内不做边缘，只有跨组才做边缘
  function _getTerrainGroup(terrainType) {
    switch (terrainType) {
      case 'grass': case 'farmland': case 'pasture': case 'shrub':
        return 'grass';
      case 'road': case 'town': case 'plaza': case 'town_ground': case 'bridge': case 'rock': case 'path':
        return 'stone';
      case 'forest': case 'dark_camp':
        return 'dark';
      case 'sand':
        return 'sand';
      case 'water': case 'lake':
        return 'water';
      default:
        return 'grass';
    }
  }

  // 层级优先级（数字大=海拔高，高的底边会产生悬崖）
  // 森林最高 → 草地 → 矿场/石头 → 沙/水最低
  const GROUP_LEVEL = { water: 0, sand: 1, stone: 1, grass: 2, dark: 3 };

  // 每种地形的渲染颜色（纯色方案 — 全部地面用颜色填充）
  const TERRAIN_COLORS = {
    grass:       '#5fa844',  // 鲜绿
    farmland:    '#c8a850',  // 麦黄
    pasture:     '#b8c848',  // 黄绿
    shrub:       '#3d7a35',  // 暗绿
    forest:      '#2d5a28',  // 深绿
    dark_camp:   '#3a1a4a',  // 暗紫
    water:       '#4a9be8',  // 亮蓝
    lake:        '#3a7bc8',  // 深蓝
    sand:        '#e8c878',  // 暖沙
    path:        '#a08050',  // 土棕
    road:        '#888888',  // 灰色
    bridge:      '#706050',  // 深灰棕
    town:        '#8b5a2b',  // 棕色
    plaza:       '#d4a060',  // 橙棕
    town_ground: '#c4a882',  // 米色
    rock:        '#7a7a6a',  // 灰褐
  };

  // ─── 放大 + 边界噪声 + 纯色fills ───

  async function _upscaleToplan(terrainGrid, assetLibrary, onLog) {
    const objects = [];

    // ── Step 1: 放大 96×54 → 480×270 terrainTypeGrid ──
    if (onLog) onLog('  🔄 放大地形网格...');
    const terrainTypeGrid = [];
    for (let ly = 0; ly < LAYOUT_IMG_H; ly++) {
      for (let dy = 0; dy < UPSCALE_FACTOR; dy++) {
        const row = [];
        for (let lx = 0; lx < LAYOUT_IMG_W; lx++) {
          const type = terrainGrid[ly][lx];
          for (let dx = 0; dx < UPSCALE_FACTOR; dx++) {
            row.push(type);
          }
        }
        terrainTypeGrid.push(row);
      }
    }

    // ── Step 2: 转换为纯色 fills（逐行RLE合并）──
    if (onLog) onLog('  📦 合并生成fills...');
    const groundFills = [];
    for (let y = 0; y < GRID_H; y++) {
      let runStart = 0;
      let runTag = terrainTypeGrid[y][0];
      let runColor = TERRAIN_COLORS[runTag] || '#333333';

      for (let x = 1; x <= GRID_W; x++) {
        const curTag = x < GRID_W ? terrainTypeGrid[y][x] : null;
        const curColor = curTag ? (TERRAIN_COLORS[curTag] || '#333333') : null;

        if (curColor !== runColor) {
          groundFills.push({
            color: runColor,
            tag: runTag,
            x1: runStart, y1: y, x2: x - 1, y2: y,
          });
          runStart = x;
          runTag = curTag;
          runColor = curColor;
        }
      }
    }

    if (onLog) onLog(`  📊 地面fills: ${groundFills.length}`);
    return { ground: groundFills, objects };
  }

  // ── 边界噪声：让区域过渡变得有机自然 ──

  function _addBoundaryNoise(grid, iterations) {
    const h = grid.length;
    const w = grid[0].length;

    // 不参与噪声膨胀的地形类型（窄条状，不应扩散）
    const NO_EXPAND = new Set(['road', 'path', 'bridge', 'town', 'town_ground', 'plaza']);

    // 平滑2D噪声（基于坐标hash + 双线性插值）
    function _hash2(x, y) {
      let n = x * 374761393 + y * 668265263;
      n = (n ^ (n >> 13)) * 1274126177;
      return ((n ^ (n >> 16)) >>> 0) / 4294967296; // 0~1
    }
    function _smoothNoise(x, y, freq) {
      const fx = x / freq, fy = y / freq;
      const ix = Math.floor(fx), iy = Math.floor(fy);
      const dx = fx - ix, dy = fy - iy;
      // smoothstep
      const sx = dx * dx * (3 - 2 * dx);
      const sy = dy * dy * (3 - 2 * dy);
      const v00 = _hash2(ix, iy), v10 = _hash2(ix + 1, iy);
      const v01 = _hash2(ix, iy + 1), v11 = _hash2(ix + 1, iy + 1);
      const top = v00 + (v10 - v00) * sx;
      const bot = v01 + (v11 - v01) * sx;
      return top + (bot - top) * sy; // 0~1
    }

    // 多次迭代膨胀
    for (let iter = 0; iter < iterations; iter++) {
      const threshold = 0.45 + iter * 0.05; // 每轮阈值递增（越后面越不容易膨胀）
      const freq = 8 + iter * 2; // 噪声频率

      // 找边界格子（和不同GROUP相邻的格子）
      const changes = []; // [x, y, newType]

      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const myType = grid[y][x];
          const myGroup = _getTerrainGroup(myType);

          // 检查4方向邻居
          const neighbors = [
            grid[y - 1][x], grid[y + 1][x],
            grid[y][x - 1], grid[y][x + 1],
          ];

          for (const nType of neighbors) {
            const nGroup = _getTerrainGroup(nType);
            if (nGroup !== myGroup && !NO_EXPAND.has(nType) && !NO_EXPAND.has(myType)) {
              // 这是一个边界格子 — 用噪声决定是否膨胀到邻居类型
              const n = _smoothNoise(x + iter * 100, y + iter * 100, freq);
              if (n > threshold) {
                changes.push([x, y, nType]);
              }
              break;
            }
          }
        }
      }

      // 应用变更
      for (const [x, y, newType] of changes) {
        grid[y][x] = newType;
      }
    }
  }

  /**
   * 从低分辨率地形网格中提取大区域（用于物件散布）
   */
  function _extractZonesFromGrid(terrainGrid) {
    const zones = {};
    for (let y = 0; y < LAYOUT_IMG_H; y++) {
      for (let x = 0; x < LAYOUT_IMG_W; x++) {
        const t = terrainGrid[y][x];
        if (t === 'grass' || t === 'road') continue;
        if (!zones[t]) {
          zones[t] = { type: t, x1: x, y1: y, x2: x, y2: y };
        } else {
          zones[t].x1 = Math.min(zones[t].x1, x);
          zones[t].y1 = Math.min(zones[t].y1, y);
          zones[t].x2 = Math.max(zones[t].x2, x);
          zones[t].y2 = Math.max(zones[t].y2, y);
        }
      }
    }
    return Object.values(zones);
  }

  // ─── base64 → Image 工具 ───

  async function _base64ToImage(base64) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('图片加载失败'));
      if (base64.startsWith('data:')) {
        img.src = base64;
      } else {
        img.src = `data:image/png;base64,${base64}`;
      }
    });
  }

  return {
    init,
    generateLayout,
    generateLayoutImage,
    applyLayoutImage,
    applyLayout,
    // Phase 4.4 / 4.5 单独可调用的 API
    generateBuildingPlacements,
    generateScatterRules,
    // 工具栏：从当前地图分析 / 散布
    buildZonePreviewFromMap,
    scatterFromMap,
  };
}
