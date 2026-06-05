/**
 * MapGenerator — AI 图像/文本生成引擎（工厂模式）
 *
 * 职责：
 *   1. AI API 基础设施（配置加载、图像/文本请求）
 *   2. 利用 Prompts 模块构建请求并解析响应
 *   3. 图层生成：建筑层、物件层、背景层、室内层
 *   4. Tilemap 布局生成
 *   5. 预制体名称识别
 */

/**
 * 创建 MapGenerator 实例
 * @param {{ Prompts: object }} deps - 依赖注入（Prompts 模块）
 */
export function createMapGenerator(deps) {
  const { Prompts } = deps;

  return {
    // 配置
    loadAIConfig,
    // API 调用
    callImageAPI,
    callTextOnlyAPI,
    callVisionTextAPI,
    // 场景生成
    generateBuildingLayer,
    generateBuildingLayerWithConstraint,
    extractObjects,
    extractBackground,
    // 室内
    generateInteriorFullscene,
    extractInteriorObjects,
    extractInteriorBackground,
    // Tileset
    generateThemeTileset,
    generateCategoryTiles,
    // Tilemap
    generateTilemap,
    generateTilemapFromReference,
    // 完整地面图
    generateFullGroundImage,
    // 物件放置规划
    planObjectPlacement,
    // 物件名称识别
    identifyPrefabNames,
    // 保存
    saveLayer,
    // 主题判断（透传 Prompts）
    isDefaultTheme: Prompts.isDefaultTheme,
  };

  // ══════════════════════════════════════════════════════════════
  // AI 配置加载
  // ══════════════════════════════════════════════════════════════

  async function loadAIConfig() {
    // ══════════════════════════════════════════════════════════════
    // 【注意】AI API 配置已移除，请自行接入 AI 服务
    // 需要填写：apiBase（如 https://your-api.com/api）、imageGenModel、textModel 等
    // ══════════════════════════════════════════════════════════════
    throw new Error('【请自行配置 AI API】请在 loadAIConfig() 中填写你的 apiBase 和模型信息。');
  }

  // ══════════════════════════════════════════════════════════════
  // API 调用（已移除，需自行接入 AI 服务）
  // ══════════════════════════════════════════════════════════════

  async function callImageAPI(promptText, refImgBase64, onLog) {
    throw new Error('【请自行配置 AI API】callImageAPI() 需要接入你自己的 AI 图像生成服务（如 OpenAI DALL-E、Stability AI、Gemini 等）。');
  }

  async function callTextOnlyAPI(promptText, onLog) {
    throw new Error('【请自行配置 AI API】callTextOnlyAPI() 需要接入你自己的 AI 文本服务（如 OpenAI GPT、Claude、Gemini 等）。');
  }

  async function callVisionTextAPI(promptText, imageBase64, onLog) {
    throw new Error('【请自行配置 AI API】callVisionTextAPI() 需要接入你自己的 AI 多模态服务（如 GPT-4V、Gemini Pro Vision 等）。');
  }

  // ══════════════════════════════════════════════════════════════
  // 场景层生成
  // ══════════════════════════════════════════════════════════════

  async function generateBuildingLayer(desc, onLog) {
    const b64 = await callImageAPI(Prompts.buildTileModeScenePrompt(desc), null, onLog);
    return `data:image/png;base64,${b64}`;
  }

  async function generateBuildingLayerWithConstraint(desc, constraintDataUrl, neighborDirs, onLog) {
    const prompt = Prompts.buildTileModeScenePromptWithConstraint(desc, neighborDirs);
    const refB64 = _dataUrlToB64(constraintDataUrl);
    const b64 = await callImageAPI(prompt, refB64, onLog);
    return `data:image/png;base64,${b64}`;
  }

  async function extractObjects(desc, fullSceneDataUrl, onLog) {
    const refB64 = _dataUrlToB64(fullSceneDataUrl);
    const b64 = await callImageAPI(Prompts.buildObjectExtractPrompt(desc), refB64, onLog);
    return `data:image/png;base64,${b64}`;
  }

  async function extractBackground(desc, fullSceneDataUrl, onLog) {
    const refB64 = _dataUrlToB64(fullSceneDataUrl);
    const b64 = await callImageAPI(Prompts.buildBackgroundExtractPrompt(desc), refB64, onLog);
    return `data:image/png;base64,${b64}`;
  }

  // ══════════════════════════════════════════════════════════════
  // 室内生成
  // ══════════════════════════════════════════════════════════════

  async function generateInteriorFullscene(desc, onLog) {
    const b64 = await callImageAPI(Prompts.buildInteriorPrompt(desc), null, onLog);
    return `data:image/png;base64,${b64}`;
  }

  async function extractInteriorObjects(fullsceneDataUrl, onLog) {
    const refB64 = _dataUrlToB64(fullsceneDataUrl);
    const b64 = await callImageAPI(Prompts.buildInteriorObjectPrompt(), refB64, onLog);
    return `data:image/png;base64,${b64}`;
  }

  async function extractInteriorBackground(fullsceneDataUrl, onLog) {
    const refB64 = _dataUrlToB64(fullsceneDataUrl);
    const b64 = await callImageAPI(Prompts.buildInteriorBackgroundPrompt(), refB64, onLog);
    return `data:image/png;base64,${b64}`;
  }

  // ══════════════════════════════════════════════════════════════
  // Tileset 生成
  // ══════════════════════════════════════════════════════════════

  async function generateThemeTileset(desc, refImgBase64, onLog) {
    const prompt = Prompts.buildTilesetPrompt(desc);
    const b64 = await callImageAPI(prompt, refImgBase64, onLog);
    return `data:image/png;base64,${b64}`;
  }

  /**
   * 分类生成瓦片：4 次 AI 图片调用，每次生成一类（4张变体）
   */
  async function generateCategoryTiles(sceneDesc, onLog) {
    if (onLog) onLog(`📝 生成瓦片描述...`);
    const descs = await _generateTileDescriptions(sceneDesc, onLog);
    if (onLog) onLog(`📝 地面: ${descs.ground}`);
    if (onLog) onLog(`📝 路面: ${descs.path}`);

    const categories = [
      { key: 'ground', desc: descs.ground, label: '地面' },
      { key: 'decor', desc: descs.decor, label: '装饰' },
      { key: 'path', desc: descs.path, label: '路面' },
      { key: 'sidewalk', desc: descs.sidewalk, label: '人行道' },
    ];

    const result = { ground: [], decor: [], path: [], sidewalk: [] };

    for (const cat of categories) {
      if (onLog) onLog(`🎨 生成${cat.label}瓦片...`);
      try {
        const prompt = Prompts.buildSingleCategoryTilePrompt(cat.desc, cat.label);
        const b64 = await callImageAPI(prompt, null, onLog);
        const dataUrl = `data:image/png;base64,${b64}`;

        // 保存中间产物（供调试查看）
        try {
          const fs = window.__TAURI__?.fs;
          if (fs?.writeFile && fs?.mkdir) {
            const tilesDir = `characters/_game-assets/_tilesets/debug_tiles`;
            await fs.mkdir(tilesDir, { baseDir: 11, recursive: true });
            const bin = atob(b64); const bytes = new Uint8Array(bin.length);
            for (let j = 0; j < bin.length; j++) bytes[j] = bin.charCodeAt(j);
            await fs.writeFile(`${tilesDir}/${cat.key}_raw.png`, bytes, { baseDir: 11 });
            if (onLog) onLog(`💾 已保存: debug_tiles/${cat.key}_raw.png`);
          }
        } catch (_) {}

        const img = await new Promise((res, rej) => {
          const i = new Image(); i.onload = () => res(i); i.onerror = rej;
          i.src = dataUrl;
        });
        const srcW = img.naturalWidth || img.width;
        const srcH = img.naturalHeight || img.height;

        const halfW = Math.floor(srcW / 2);
        const halfH = Math.floor(srcH / 2);
        for (let row = 0; row < 2; row++) {
          for (let col = 0; col < 2; col++) {
            const c = document.createElement('canvas');
            c.width = 32; c.height = 32;
            const ctx = c.getContext('2d');
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(img, col * halfW, row * halfH, halfW, halfH, 0, 0, 32, 32);
            result[cat.key].push(c);
          }
        }
        if (onLog) onLog(`✅ ${cat.label}瓦片就绪 (4张, 原图${srcW}×${srcH})`);
      } catch (e) {
        if (onLog) onLog(`⚠️ ${cat.label}瓦片失败: ${e.message}`);
      }
    }

    return result;
  }

  async function _generateTileDescriptions(sceneDesc, onLog) {
    const prompt = Prompts.buildTileDescriptionPrompt(sceneDesc);
    try {
      const text = await callTextOnlyAPI(prompt, onLog);
      const lines = text.split(/\r?\n/).map(l => l.trim()).filter(l => l.length > 3 && l.length < 100);
      if (lines.length >= 4) {
        return { ground: lines[0], decor: lines[1], path: lines[2], sidewalk: lines[3] };
      }
    } catch (e) {
      if (onLog) onLog(`⚠️ 瓦片描述生成失败，使用默认: ${e.message}`);
    }
    return {
      ground: `${sceneDesc} themed ground surface tile`,
      decor: `${sceneDesc} ground with cracks and small debris details`,
      path: `dark colored main road with lane markings, very different from ground`,
      sidewalk: `${sceneDesc} pedestrian sidewalk paving`,
    };
  }

  // ══════════════════════════════════════════════════════════════
  // AI Tilemap 生成
  // ══════════════════════════════════════════════════════════════

  /**
   * 调用 AI 生成 tilemap 布局（低分辨率 18×12，渲染时放大到 90×60）
   */
  async function generateTilemap(sceneDesc, cols = 90, rows = 60, onLog) {
    const SCALE = 5;
    const smallCols = Math.ceil(cols / SCALE);
    const smallRows = Math.ceil(rows / SCALE);
    const prompt = Prompts.buildTilemapPrompt(sceneDesc, smallCols, smallRows);
    if (onLog) onLog(`🗺️ AI 设计地面布局 (${smallCols}×${smallRows} → 放大到 ${cols}×${rows})...`);

    const text = await callTextOnlyAPI(prompt, onLog);
    const smallGrid = _parseTilemapResponse(text, smallCols, smallRows);

    const grid = _expandGrid(smallGrid, smallCols, smallRows, cols, rows, SCALE);

    if (onLog) {
      const pCount = grid.join('').split('').filter(c => c === 'P').length;
      const total = cols * rows;
      onLog(`✅ AI tilemap 就绪：路面占比 ${(pCount / total * 100).toFixed(1)}%`);
    }
    return grid;
  }

  /**
   * LLM 看参考图生成 tilemap 布局
   */
  async function generateTilemapFromReference(sceneDesc, refImageB64, cols = 90, rows = 60, onLog) {
    const SCALE = 5;
    const smallCols = Math.ceil(cols / SCALE);
    const smallRows = Math.ceil(rows / SCALE);
    const prompt = Prompts.buildTilemapFromReferencePrompt(sceneDesc, !!refImageB64, smallCols, smallRows);

    if (onLog) onLog(`🗺️ LLM 分析参考图生成布局 (${smallCols}×${smallRows})...`);

    let text;
    if (refImageB64) {
      text = await callVisionTextAPI(prompt, refImageB64, onLog);
    } else {
      text = await callTextOnlyAPI(prompt, onLog);
    }

    const smallGrid = _parseTilemapResponse(text, smallCols, smallRows);
    const grid = _expandGrid(smallGrid, smallCols, smallRows, cols, rows, SCALE);

    if (onLog) {
      const pCount = grid.join('').split('').filter(c => c === 'P').length;
      const total = cols * rows;
      onLog(`✅ tilemap 就绪：路面占比 ${(pCount / total * 100).toFixed(1)}%`);
    }
    return grid;
  }

  // ══════════════════════════════════════════════════════════════
  // 完整地面图 + 物件放置
  // ══════════════════════════════════════════════════════════════

  async function generateFullGroundImage(sceneDesc, tilemapGrid, onLog) {
    let roadDesc = '';
    if (tilemapGrid && tilemapGrid.length > 0) {
      const rows = tilemapGrid.length;
      const cols = tilemapGrid[0]?.length || 0;
      const hasHRoad = tilemapGrid.some(row => row.includes('PP'));
      const hasVRoad = tilemapGrid.some((row, i) => {
        if (i >= rows - 1) return false;
        const nextRow = tilemapGrid[i + 1];
        for (let x = 0; x < cols; x++) {
          if (row[x] === 'P' && nextRow[x] === 'P') return true;
        }
        return false;
      });
      if (hasHRoad && hasVRoad) roadDesc = 'Include a cross-shaped road network (horizontal + vertical main roads meeting at a central intersection).';
      else if (hasHRoad) roadDesc = 'Include a horizontal main road running across the middle of the map.';
      else if (hasVRoad) roadDesc = 'Include a vertical main road running through the center.';
      else roadDesc = 'Include a simple road network connecting different areas.';
    }

    const prompt = Prompts.buildFullGroundImagePrompt(sceneDesc, roadDesc);
    if (onLog) onLog(`🗺️ AI 生成完整地面图（${sceneDesc}）...`);
    const b64 = await callImageAPI(prompt, null, onLog);
    return `data:image/png;base64,${b64}`;
  }

  async function planObjectPlacement(groundImageB64, prefabList, mapW, mapH, onLog) {
    const THUMB_W = 720, THUMB_H = 480;
    const scaleX = mapW / THUMB_W, scaleY = mapH / THUMB_H;

    const objListStr = prefabList.map((p, i) =>
      `#${i}: ${p.name || p.type} (${Math.round(p.width / scaleX)}×${Math.round(p.height / scaleY)}px, type=${p.type})`
    ).join('\n');

    const prompt = Prompts.buildObjectPlacementPrompt(objListStr, THUMB_W, THUMB_H);
    if (onLog) onLog(`📐 AI 规划物件位置...`);
    const text = await callVisionTextAPI(prompt, groundImageB64, onLog);

    const jsonMatch = text.match(/\[[\s\S]*\]/);
    if (!jsonMatch) throw new Error('AI 未返回有效 JSON 数组');

    const placements = JSON.parse(jsonMatch[0]);
    if (!Array.isArray(placements)) throw new Error('解析结果非数组');

    const valid = placements
      .filter(p =>
        typeof p.idx === 'number' && p.idx >= 0 && p.idx < prefabList.length &&
        typeof p.x === 'number' && typeof p.y === 'number' &&
        p.x >= 0 && p.x < THUMB_W && p.y >= 0 && p.y < THUMB_H
      )
      .map(p => ({ idx: p.idx, x: Math.round(p.x * scaleX), y: Math.round(p.y * scaleY) }));

    if (onLog) onLog(`✅ AI 规划了 ${valid.length} 个物件位置`);
    return valid;
  }

  // ══════════════════════════════════════════════════════════════
  // 预制体名称识别
  // ══════════════════════════════════════════════════════════════

  async function identifyPrefabNames(prefabs, sceneDesc, onLog) {
    if (!prefabs || prefabs.length === 0) return [];

    // 绘制编号网格图
    const CELL_SIZE = 128;
    const PADDING = 8;
    const LABEL_H = 20;
    const cols = Math.min(prefabs.length, 5);
    const rows = Math.ceil(prefabs.length / cols);
    const gridW = cols * (CELL_SIZE + PADDING) + PADDING;
    const gridH = rows * (CELL_SIZE + LABEL_H + PADDING) + PADDING;

    const gridCanvas = document.createElement('canvas');
    gridCanvas.width = gridW;
    gridCanvas.height = gridH;
    const ctx = gridCanvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, gridW, gridH);

    for (let i = 0; i < prefabs.length; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const cx = PADDING + col * (CELL_SIZE + PADDING);
      const cy = PADDING + row * (CELL_SIZE + LABEL_H + PADDING);

      ctx.fillStyle = '#333333';
      ctx.font = 'bold 14px sans-serif';
      ctx.fillText(`#${i + 1}`, cx + 4, cy + 14);

      const src = prefabs[i].canvas;
      const sw = src.width, sh = src.height;
      const scale = Math.min(CELL_SIZE / sw, CELL_SIZE / sh, 1);
      const dw = sw * scale, dh = sh * scale;
      const dx = cx + (CELL_SIZE - dw) / 2;
      const dy = cy + LABEL_H + (CELL_SIZE - dh) / 2;

      ctx.fillStyle = '#f0f0f0';
      ctx.fillRect(cx, cy + LABEL_H, CELL_SIZE, CELL_SIZE);
      ctx.drawImage(src, 0, 0, sw, sh, dx, dy, dw, dh);
    }

    const gridB64 = gridCanvas.toDataURL('image/png').replace(/^data:image\/\w+;base64,/, '');
    const prompt = Prompts.buildPrefabNamePrompt(sceneDesc, prefabs.length);

    if (onLog) onLog(`🔍 AI 识别 ${prefabs.length} 个物件名称...`);

    try {
      const text = await callVisionTextAPI(prompt, gridB64, onLog);
      const jsonMatch = text.match(/\[[\s\S]*?\]/);
      if (!jsonMatch) {
        if (onLog) onLog(`⚠️ AI 返回格式异常，使用默认名称`);
        return [];
      }
      const names = JSON.parse(jsonMatch[0]);
      if (!Array.isArray(names) || names.length === 0) return [];
      if (onLog) onLog(`✅ AI 识别完成：${names.slice(0, 5).join('、')}${names.length > 5 ? '...' : ''}`);
      return names.map(n => (typeof n === 'string' ? n.trim() : ''));
    } catch (e) {
      if (onLog) onLog(`⚠️ AI 物件识别失败: ${e.message}，将使用默认名称`);
      return [];
    }
  }

  // ══════════════════════════════════════════════════════════════
  // 保存
  // ══════════════════════════════════════════════════════════════

  async function saveLayer(worldId, layerName, dataUrl) {
    try {
      const fs = window.__TAURI__?.fs; if (!fs?.writeFile || !fs?.mkdir) return;
      const dir = `characters/_game-assets/${worldId}`;
      await fs.mkdir(dir, { baseDir: 11, recursive: true });
      const b64 = _dataUrlToB64(dataUrl); const bin = atob(b64);
      const bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      await fs.writeFile(`${dir}/${layerName}.png`, bytes, { baseDir: 11 });
    } catch (e) { console.warn('[MapGen] saveLayer failed:', e); }
  }

  // ══════════════════════════════════════════════════════════════
  // 内部工具
  // ══════════════════════════════════════════════════════════════

  function _parseTilemapResponse(text, cols, rows) {
    const allChars = text.toUpperCase().replace(/[^GDPES]/g, '');
    const total = cols * rows;

    if (allChars.length >= total * 0.7) {
      const grid = [];
      for (let i = 0; i < rows; i++) {
        const start = i * cols;
        let line = allChars.slice(start, start + cols);
        while (line.length < cols) line += 'G';
        grid.push(line);
      }
      return grid;
    }

    const lines = text.split(/\r?\n/)
      .map(l => l.trim().toUpperCase())
      .filter(l => l.length >= cols * 0.5 && /^[GDPES]+$/.test(l));

    if (lines.length >= rows * 0.5) {
      const grid = [];
      for (let i = 0; i < rows; i++) {
        let line = lines[i] || lines[lines.length - 1] || 'G'.repeat(cols);
        if (line.length > cols) line = line.slice(0, cols);
        while (line.length < cols) line += 'G';
        grid.push(line);
      }
      return grid;
    }

    throw new Error(`AI 返回内容不足: 期望 ${total} 个有效字符，得到 ${allChars.length} 个`);
  }

  function _expandGrid(smallGrid, smallCols, smallRows, cols, rows, scale) {
    const grid = [];
    for (let sy = 0; sy < smallRows; sy++) {
      const row = smallGrid[sy];
      for (let dy = 0; dy < scale && grid.length < rows; dy++) {
        let expandedLine = '';
        for (let sx = 0; sx < smallCols; sx++) {
          expandedLine += (row[sx] || 'G').repeat(scale);
        }
        grid.push(expandedLine.slice(0, cols));
      }
    }
    while (grid.length < rows) grid.push('G'.repeat(cols));
    return grid;
  }
}

// ══════════════════════════════════════════════════════════════
// 静态工具（模块级，不依赖实例）
// ══════════════════════════════════════════════════════════════

function _getInvoke() { const t = window.__TAURI__; if (!t?.core?.invoke) throw new Error('Tauri not available'); return t.core.invoke.bind(t.core); }
function _dataUrlToB64(u) { if (!u) return null; if (!u.includes(',') && /^[A-Za-z0-9+/=]+$/.test(u)) return u; return u.replace(/^data:image\/\w+;base64,/, ''); }

function _extractImage(data) {
  const c = data.content;
  if (Array.isArray(c)) { for (const p of c) { if (!p || typeof p !== 'object') continue; if (p.venus_multimodal_url?.url) return _dataUrlToB64(p.venus_multimodal_url.url); if (p.type === 'image_url') { const u = p.image_url?.url || p.image_url; if (typeof u === 'string' && u.includes('base64')) return _dataUrlToB64(u); } const d = p.inlineData || p.inline_data; if (d?.data) return d.data; } }
  if (typeof c === 'string' && c.length > 0) { const m = c.match(/data:image\/\w+;base64,([A-Za-z0-9+/=]+)/); if (m) return m[1]; }
  if (Array.isArray(data.images) && data.images.length > 0) { const i = data.images[0]; const u = typeof i === 'string' ? i : (i?.url || i?.image_url?.url || ''); if (u) return _dataUrlToB64(u); }
  if (data.data?.images?.[0]?.url) return _dataUrlToB64(data.data.images[0].url);
  throw new Error('AI 响应中未找到图片');
}

function _extractText(data) {
  const c = data.content;
  if (typeof c === 'string' && c.length > 0) return c;
  if (Array.isArray(c)) {
    for (const p of c) {
      if (!p || typeof p !== 'object') continue;
      if (p.type === 'text' && p.text) return p.text;
    }
    for (const p of c) {
      if (typeof p === 'string') return p;
    }
  }
  if (data.message?.content) return data.message.content;
  if (data.choices?.[0]?.message?.content) return data.choices[0].message.content;
  throw new Error('AI 响应中未找到文本');
}

// ══════════════════════════════════════════════════════════════
// 兼容旧 adapter：如果直接作为模块使用（非工厂模式），
// 导出一个内置 Prompts 的默认实例
// ══════════════════════════════════════════════════════════════

// 内置最小 Prompts fallback（旧 adapter 不加载 prompts.js）
const _fallbackPrompts = {
  isDefaultTheme: (desc) => !desc,
  buildTileModeScenePrompt: (desc) => `Create a top-down RPG pixel art asset sheet for theme "${desc}". Canvas 960x640, pure white #FFFFFF background, isolated buildings and objects.`,
  buildTileModeScenePromptWithConstraint: (desc) => `Create a top-down RPG pixel art asset sheet for theme "${desc}". Canvas 960x640, pure white background.`,
  buildObjectExtractPrompt: () => `Extract freestanding furniture from the scene, keep at original positions, replace background with #FF00FF magenta.`,
  buildBackgroundExtractPrompt: () => `Remove furniture, keep walls and floor. Canvas 960x640.`,
  buildInteriorPrompt: (desc) => `Create a top-down RPG pixel art interior scene for "${desc}". Canvas 640x480.`,
  buildInteriorObjectPrompt: () => `Extract furniture at original positions. Background = #FF00FF. Canvas 640x480.`,
  buildInteriorBackgroundPrompt: () => `Remove furniture, fill with floor texture. Canvas 640x480.`,
  buildTilesetPrompt: (desc) => `Create a 256x256 pixel art tileset for "${desc}" theme. 8x8 grid of 32x32 seamless tiles.`,
  buildSingleCategoryTilePrompt: (desc, cat) => `Generate 128x128 pixel image, 2x2 grid of 64x64 ${cat} tiles: ${desc}`,
  buildTileDescriptionPrompt: (desc) => `Describe 4 tile types for "${desc}": ground, decor, path, sidewalk. One line each.`,
  buildTilemapPrompt: (desc, cols, rows) => `Generate ${cols}x${rows} tilemap for "${desc}". G=ground D=decor P=road E=edge. Return ${cols*rows} chars, single line.`,
  buildTilemapFromReferencePrompt: (desc, hasRef, cols, rows) => `Design ${cols}x${rows} tilemap for "${desc}". G=ground D=decor P=road E=edge. Return ${cols*rows} chars.`,
  buildFullGroundImagePrompt: (desc, roadDesc) => `Create top-down ground map for "${desc}". ${roadDesc}`,
  buildObjectPlacementPrompt: (objList, w, h) => `Place objects on ${w}x${h} map. ${objList}. Return JSON: [{"idx":0,"x":100,"y":200}]`,
  buildPrefabNamePrompt: (desc, count) => `识别${count}个像素物件名称。返回JSON数组：["名称1","名称2",...]`,
};

// 导出默认实例（兼容旧 adapter 直接使用 mgMod.xxx）
const _defaultInstance = createMapGenerator({ Prompts: _fallbackPrompts });
export const loadAIConfig = _defaultInstance.loadAIConfig;
export const callImageAPI = _defaultInstance.callImageAPI;
export const callTextOnlyAPI = _defaultInstance.callTextOnlyAPI;
export const callVisionTextAPI = _defaultInstance.callVisionTextAPI;
export const generateBuildingLayer = _defaultInstance.generateBuildingLayer;
export const generateBuildingLayerWithConstraint = _defaultInstance.generateBuildingLayerWithConstraint;
export const extractObjects = _defaultInstance.extractObjects;
export const extractBackground = _defaultInstance.extractBackground;
export const generateInteriorFullscene = _defaultInstance.generateInteriorFullscene;
export const extractInteriorObjects = _defaultInstance.extractInteriorObjects;
export const extractInteriorBackground = _defaultInstance.extractInteriorBackground;
export const generateThemeTileset = _defaultInstance.generateThemeTileset;
export const generateCategoryTiles = _defaultInstance.generateCategoryTiles;
export const generateTilemap = _defaultInstance.generateTilemap;
export const generateTilemapFromReference = _defaultInstance.generateTilemapFromReference;
export const generateFullGroundImage = _defaultInstance.generateFullGroundImage;
export const planObjectPlacement = _defaultInstance.planObjectPlacement;
export const identifyPrefabNames = _defaultInstance.identifyPrefabNames;
export const saveLayer = _defaultInstance.saveLayer;
export const isDefaultTheme = _defaultInstance.isDefaultTheme;
