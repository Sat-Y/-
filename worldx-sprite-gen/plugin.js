/**
 * WorldX Sprite Generator — 主业务逻辑
 *
 * 功能：
 *   1. UI 面板：让用户输入角色描述、选择目标角色
 *   2. 调 AI 生成绿幕精灵图
 *   3. 后处理管线（align → chromakey → normalize）
 *   4. 输出 spritesheet.png + metadata.json 到 characters/ 目录
 */

// ── 常量 ──────────────────────────────────────────────────
const FONT = "'Microsoft YaHei', 'PingFang SC', sans-serif";
const C = {
  title: '#5a7a6a', section: '#6a9a7a', text: '#4a5a4a', muted: '#8a9a8a',
  accent: '#6a9a7a',
  cardBg: 'rgba(255,255,255,0.7)', cardBdr: 'rgba(170,220,190,0.2)',
  btnBg: 'rgba(170,220,190,0.1)', btnBdr: 'rgba(170,220,190,0.25)', btnClr: '#5a7a6a',
  inputBg: 'rgba(255,255,255,0.8)', inputBdr: 'rgba(170,220,190,0.35)',
  successBg: 'rgba(120,200,150,0.15)', successClr: '#4a8a5a',
  errorBg: 'rgba(220,120,120,0.15)', errorClr: '#8a4a4a',
  progressBg: 'rgba(170,220,190,0.15)', progressClr: '#5a8a6a',
};

const MAX_RETRIES = 3;
const RETRY_BASE_DELAY_MS = 10000;

/**
 * @param {object} deps - 由 adapter 注入的依赖
 * @param {object} deps.desk - DeskAPI
 * @param {Function} deps.alignGrid
 * @param {Function} deps.removeGreenBackground
 * @param {Function} deps.normalizeFrames
 * @param {Function} deps.buildMetadata
 * @param {string} deps.promptTemplate - generate-sprite.md 内容
 * @param {string} deps.promptTemplate - generate-sprite.md 内容（人形模式）
 * @param {string} deps.promptTemplateFree - generate-sprite-free.md 内容（自由形态）
 * @param {string} deps.referenceImgBase64 - 参考图 base64
 */
export function createPlugin(deps) {
  const { desk, alignGrid, removeGreenBackground, normalizeFrames, buildMetadata,
          promptTemplate, promptTemplateFree, referenceImgBase64 } = deps;

  return { showPanel };

  async function showPanel() {
    if (!desk.ui || !desk.pet) return;

    const panel = desk.ui.createPanel({
      title: '🎨 WorldX 精灵图生成器',
      width: 500,
      height: 520,
      anchorToPet: false,
    });
    const el = applyTheme(panel);
    const content = document.createElement('div');
    Object.assign(content.style, { padding: '16px 24px' });
    el.appendChild(content);

    // ── 角色选择 ────────────────────────────────────────
    const s1 = createSection(content, '🎯 目标角色');
    const charNames = await getCharacterNames(desk);
    const charOptions = [
      { value: '__new__', label: '✨ 新建角色' },
      ...charNames.map(n => ({ value: n, label: n })),
    ];
    const charSelect = createSelect(s1, '角色', charOptions, '__new__');
    const newIdInput = createInput(s1, '新角色 ID', '', '例如: MyCharacter', 'text');

    // 根据选择隐藏/显示新 ID 输入
    const newIdRow = newIdInput.parentElement;
    charSelect.addEventListener('change', () => {
      newIdRow.style.display = charSelect.value === '__new__' ? 'flex' : 'none';
    });

    // ── 角色描述 ────────────────────────────────────────
    const s2 = createSection(content, '✍️ 角色描述');
    const descArea = createTextarea(s2, '外观描述', '例如: 金色短发，橙色忍者服，蓝色头带，蓝色眼睛', 3);
    const roleInput = createInput(s2, '身份/定位', '', '例如: 木叶忍者、中世纪骑士', 'text');
    const ipInput = createInput(s2, 'IP/作品', '', '例如: NARUTO、ONE PIECE（可选）', 'text');

    // 选择已有角色时自动填充描述
    charSelect.addEventListener('change', async () => {
      if (charSelect.value !== '__new__') {
        const info = await getCharacterAppearance(desk, charSelect.value);
        if (info.description) descArea.value = info.description;
        if (info.ip) ipInput.value = info.ip;
        if (info.role) roleInput.value = info.role;
      }
    });

    // ── 模板选择 ──────────────────────────────────────
    const s3 = createSection(content, '📐 模板选择');
    const modeSelect = createSelect(s3, '生成模式', [
      { value: 'humanoid', label: '人形角色 — 参考人形走路动作' },
      { value: 'free', label: '自由形态 — 适合非人形角色（史莱姆、幽灵等）' },
    ], 'humanoid');

    // ── 进度区域 ────────────────────────────────────────
    const progressEl = document.createElement('div');
    Object.assign(progressEl.style, {
      display: 'none', padding: '10px 14px', borderRadius: '10px',
      background: C.progressBg, border: `1px solid ${C.progressClr}30`,
      fontSize: '12px', color: C.progressClr, lineHeight: '1.6',
      marginTop: '12px', whiteSpace: 'pre-line',
    });
    content.appendChild(progressEl);

    // ── 预览区域 ────────────────────────────────────────
    const previewEl = document.createElement('div');
    Object.assign(previewEl.style, {
      display: 'none', marginTop: '12px', textAlign: 'center',
    });
    content.appendChild(previewEl);

    // ── 按钮 ────────────────────────────────────────────
    const btnRow = document.createElement('div');
    Object.assign(btnRow.style, {
      display: 'flex', gap: '10px', marginTop: '14px',
    });
    content.appendChild(btnRow);

    const genBtn = createButton('🚀 开始生成', C.accent, '#fff');
    btnRow.appendChild(genBtn);

    // 状态
    const statusEl = document.createElement('div');
    Object.assign(statusEl.style, {
      display: 'none', padding: '8px 12px', borderRadius: '10px',
      fontSize: '12px', lineHeight: '1.5', marginTop: '8px',
    });
    content.appendChild(statusEl);

    // ── 生成按钮事件 ────────────────────────────────────
    genBtn.addEventListener('click', async () => {
      const description = descArea.value.trim();
      if (!description) {
        showStatus(statusEl, '请填写角色外观描述', C.errorBg, C.errorClr);
        return;
      }

      const charId = charSelect.value === '__new__'
        ? (newIdInput.value.trim() || `char_${Date.now()}`)
        : charSelect.value;

      genBtn.disabled = true;
      genBtn.style.opacity = '0.5';
      progressEl.style.display = 'block';
      previewEl.style.display = 'none';
      progressEl.textContent = '准备中...';

      try {
        await runPipeline({
          charId,
          charName: charId,
          description,
          role: roleInput.value.trim(),
          ip: ipInput.value.trim(),
          mode: modeSelect.value,
          isNew: charSelect.value === '__new__',
          progressEl,
          previewEl,
          statusEl,
        });
      } catch (err) {
        console.error('[SpriteGen] Pipeline error:', err);
        showStatus(statusEl, `生成失败: ${err.message}`, C.errorBg, C.errorClr);
      } finally {
        genBtn.disabled = false;
        genBtn.style.opacity = '1';
      }
    });

    panel.open();
  }

  // ═══════════════════════════════════════════════════════
  // 核心管线
  // ═══════════════════════════════════════════════════════

  async function runPipeline({ charId, charName, description, role, ip, mode, isNew, progressEl, previewEl, statusEl }) {
    const log = (msg) => { progressEl.textContent += `\n${msg}`; progressEl.scrollTop = progressEl.scrollHeight; };
    const invoke = getTauriInvoke();

    const isFreeMode = mode === 'free';

    // ── Step 1: 拼装 Prompt ──────────────────────────
    log(`📝 Step 1/5: 拼装 Prompt (${isFreeMode ? '自由形态' : '人形'})...`);
    const template = isFreeMode ? promptTemplateFree : promptTemplate;
    const promptText = template
      .replace(/\{\{characterRole\}\}/g, role || charName)
      .replace(/\{\{characterAppearance\}\}/g, description)
      .replace(/\{\{worldVisualContext\}\}/g, '现代世界')
      .replace(/\{\{ipSource\}\}/g, ip || '无')
      .replace(/\{\{characterDescription\}\}/g, description);

    // ── Step 2: 调 AI 生成精灵图 ─────────────────────
    log('🤖 Step 2/5: 调用 AI 生成精灵图...');

    // 读取 AI 配置
    const aiConfig = await loadAIConfig();

    // 自由形态不传参考图，人形模式传参考图
    const refImg = isFreeMode ? null : referenceImgBase64;

    let spriteBase64;
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        log(`  尝试 ${attempt}/${MAX_RETRIES}...`);
        spriteBase64 = await callImageGenAPI(promptText, refImg, aiConfig);
        log('  ✅ AI 生成完成');
        break;
      } catch (err) {
        log(`  ❌ 尝试 ${attempt} 失败: ${err.message}`);
        if (attempt === MAX_RETRIES) throw err;
        const delay = Math.min(RETRY_BASE_DELAY_MS * Math.pow(2, attempt - 1), 60000);
        log(`  等待 ${(delay / 1000).toFixed(0)}s 后重试...`);
        await sleep(delay);
      }
    }

    // ── Step 3: 后处理管线 ───────────────────────────
    // 将 base64 转为 ImageData
    const rawImg = await base64ToImage(spriteBase64);
    const rawCanvas = document.createElement('canvas');
    rawCanvas.width = rawImg.width;
    rawCanvas.height = rawImg.height;
    const rawCtx = rawCanvas.getContext('2d');
    rawCtx.drawImage(rawImg, 0, 0);
    let imageData = rawCtx.getImageData(0, 0, rawImg.width, rawImg.height);

    // 3a: 网格对齐
    log('📐 Step 3/5: 网格对齐...');
    const alignResult = alignGrid(imageData);
    imageData = alignResult.imageData;
    if (alignResult.aligned) log('  ✅ 网格已重新对齐');
    else log('  ℹ️ 网格已对齐，无需调整');

    // 3b: 绿幕抠图
    log('🟢 Step 4/5: 绿幕抠图...');
    imageData = removeGreenBackground(imageData);
    log('  ✅ 背景已移除');

    // 3c: 帧归一化
    log('📏 Step 5/5: 帧归一化...');
    imageData = normalizeFrames(imageData);
    log('  ✅ 帧大小已归一化');

    // ── Step 4: 输出 ─────────────────────────────────
    // 转为 PNG base64
    const outCanvas = document.createElement('canvas');
    outCanvas.width = imageData.width;
    outCanvas.height = imageData.height;
    const outCtx = outCanvas.getContext('2d');
    outCtx.putImageData(imageData, 0, 0);
    const pngDataUrl = outCanvas.toDataURL('image/png');
    const pngBase64 = pngDataUrl.split(',')[1];

    // 生成 metadata
    const metadata = buildMetadata(imageData.width, imageData.height, {
      id: charId,
      name: charName,
      description,
    });

    // ── 显示 WASD 动画预览 ──────────────────────────
    previewEl.style.display = 'block';
    previewEl.innerHTML = '';
    createAnimationPreview(previewEl, pngDataUrl, metadata);

    // ── 保存文件 ────────────────────────────────────
    log('\n💾 保存文件...');
    let autoSaved = false;
    try {
      const charDir = `characters/_game-assets/${charId}`;

      autoSaved = await trySaveFiles(invoke, charDir, pngBase64, metadata, progressEl);

      if (autoSaved) {
        log('✅ 文件已保存');
        showStatus(statusEl, `✅ 已保存到 characters/_game-assets/${charId}/`, C.successBg, C.successClr);
      }

      // 通知气泡
      const pets = desk.pet?.list() || [];
      if (pets.length > 0 && desk.bubble) {
        desk.bubble.show(pets[0].id, {
          text: `精灵图生成完成！角色: ${charId}`,
          duration: 4000,
        });
      }
    } catch (saveErr) {
      log(`⚠️ 保存异常 (${saveErr.message})`);
    }

    // ── 仅在自动保存失败时显示手动保存按钮 ──────────
    if (!autoSaved) {
      const dlRow = document.createElement('div');
      Object.assign(dlRow.style, { display: 'flex', gap: '8px', marginTop: '10px', justifyContent: 'center' });

      const saveBtn = createButton('💾 保存到角色文件夹', C.accent, '#fff');
      saveBtn.style.flex = '0 0 auto';
      saveBtn.style.padding = '8px 16px';
      saveBtn.addEventListener('click', async () => {
        saveBtn.textContent = '⏳ 保存中...';
        const result = await trySaveFiles(invoke, `characters/_game-assets/${charId}`, pngBase64, metadata, progressEl);
        if (result) {
          saveBtn.textContent = '✅ 已保存!';
          showStatus(statusEl, `✅ 已保存到 characters/_game-assets/${charId}/`, C.successBg, C.successClr);
        } else {
          saveBtn.textContent = '❌ 保存失败';
        }
        setTimeout(() => { saveBtn.textContent = '💾 保存到角色文件夹'; }, 4000);
      });

      dlRow.appendChild(saveBtn);
      previewEl.appendChild(dlRow);
    }
  }

  // ═══════════════════════════════════════════════════════
  // AI Image Gen API 调用（已移除，需自行接入 AI 服务）
  // ═══════════════════════════════════════════════════════

  /**
   * 【请自行配置 AI API】
   * 原功能：调用 AI 网关生成精灵图。
   * 需要自行实现：POST {apiBase}/api/chat，请求体 { model, message: [...] }
   * 响应格式：{ content: [...] } 其中含图片 base64 或 URL
   */
  async function callImageGenAPI(promptText, refImgBase64, aiConfig) {
    throw new Error('【请自行配置 AI API】callImageGenAPI() 需要接入你自己的 AI 图像生成服务（如 OpenAI DALL-E、Stability AI、Gemini 等）。请在 loadAIConfig() 中配置 apiBase 和 imageGenModel。');
  }

  /**
   * 从 AI 响应中提取图片 base64（保留作为参考实现）。
   * 支持多种响应格式：
   *   1. content 数组中的 venus_multimodal_url
   *   2. content 数组中的 image_url
   *   3. content 字符串中的 data URL
   *   4. images 字段
   *   5. data.images 字段
   */
  function extractImageFromChatResponse(data) {
    const content = data.content;

    // 格式 1: content 是数组
    if (Array.isArray(content)) {
      for (const part of content) {
        if (!part || typeof part !== 'object') continue;
        // ClawPet 网关: venus_multimodal_url
        if (part.venus_multimodal_url?.url) {
          return dataUrlToBase64(part.venus_multimodal_url.url);
        }
        // image_url 格式
        if (part.type === 'image_url') {
          const u = part.image_url?.url || part.image_url;
          if (typeof u === 'string' && u.includes('base64')) return dataUrlToBase64(u);
        }
        // inlineData 格式
        const inlineData = part.inlineData || part.inline_data;
        if (inlineData?.data) return inlineData.data;
      }
    }

    // 格式 2: content 是字符串（含 data URL）
    if (typeof content === 'string' && content.length > 0) {
      const m = content.match(/data:image\/\w+;base64,([A-Za-z0-9+/=]+)/);
      if (m) return m[1];
    }

    // 格式 3: images 字段
    if (Array.isArray(data.images) && data.images.length > 0) {
      const img = data.images[0];
      const url = typeof img === 'string' ? img : (img?.url || img?.image_url?.url || '');
      if (url) return dataUrlToBase64(url);
    }

    // 格式 4: data.images 嵌套
    if (data.data?.images?.[0]?.url) {
      return dataUrlToBase64(data.data.images[0].url);
    }

    throw new Error('AI 响应中未找到图片');
  }

  function dataUrlToBase64(dataUrl) {
    if (!dataUrl) throw new Error('空的图片 URL');
    // 如果已经是纯 base64（无前缀），直接返回
    if (!dataUrl.includes(',') && /^[A-Za-z0-9+/=]+$/.test(dataUrl)) return dataUrl;
    // 去掉 data:image/xxx;base64, 前缀
    const b64 = dataUrl.replace(/^data:image\/\w+;base64,/, '');
    if (!b64) throw new Error('无法从 data URL 提取 base64');
    return b64;
  }

  // ═══════════════════════════════════════════════════════
  // 工具函数
  // ═══════════════════════════════════════════════════════

  async function loadAIConfig() {
    // ═══════════════════════════════════════════════════════
    // 【注意】AI API 配置已移除，请自行接入 AI 服务
    // 需要自行实现配置读取，返回格式：{ apiBase, imageGenModel }
    // 示例：return { apiBase: 'https://your-api.com/api', imageGenModel: 'your-model' };
    // ═══════════════════════════════════════════════════════
    throw new Error('【请自行配置 AI API】请在 loadAIConfig() 中填写你的 apiBase 和 imageGenModel。');
  }

  async function getCharacterNames(desk) {
    if (desk.character?.listAvailable) {
      try { return await desk.character.listAvailable(); } catch { /* ignore */ }
    }
    return [];
  }

  async function getCharacterAppearance(desk, charName) {
    try {
      const invoke = getTauriInvoke();
      const personaStr = await invoke('read_asset_file', { path: `characters/${charName}/persona.json` });
      const j = JSON.parse(personaStr);
      const parts = [];
      if (j.name) parts.push(j.name);
      if (j.identity?.origin) parts.push(`来自${j.identity.origin}`);
      const a = j.appearance;
      if (a && typeof a === 'object') {
        if (a.description) parts.push(a.description);
        if (a.overall) parts.push(a.overall);
        if (a.hair) parts.push(a.hair);
        if (a.clothing) parts.push(a.clothing);
      } else if (typeof a === 'string' && a) parts.push(a);
      return {
        description: parts.filter(Boolean).join('，'),
        ip: j.identity?.origin || '',
        role: j.name || charName,
      };
    } catch {
      return { description: '', ip: '', role: charName };
    }
  }

  function getTauriInvoke() {
    const t = window.__TAURI__;
    if (!t?.core?.invoke) throw new Error('Tauri runtime not available');
    return t.core.invoke.bind(t.core);
  }

  function base64ToImage(b64) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = `data:image/png;base64,${b64}`;
    });
  }

  function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

  /**
   * 保存文件到角色文件夹。
   * 使用 Tauri fs API，baseDir: 11 (AppData) 映射到 ClawPet 安装目录。
   * 用 fs.writeFile 写入真正的 PNG 二进制文件。
   */
  async function trySaveFiles(invoke, charDir, pngBase64, metadata, progressEl) {
    const log = (msg) => { progressEl.textContent += `\n${msg}`; progressEl.scrollTop = progressEl.scrollHeight; };
    const metaJson = JSON.stringify(metadata, null, 2);
    const fs = window.__TAURI__?.fs;

    if (!fs?.writeFile || !fs?.writeTextFile || !fs?.mkdir) {
      log('❌ Tauri fs API 不完整');
      return false;
    }

    log('\n💾 保存中...');
    log(`目标: ${charDir}/`);

    try {
      // 1. 创建目录
      await fs.mkdir(charDir, { baseDir: 11, recursive: true });
      log('✅ 目录已创建');

      // 2. 写入 metadata.json（文本）
      await fs.writeTextFile(`${charDir}/metadata.json`, metaJson, { baseDir: 11 });
      log('✅ metadata.json 已保存');

      // 3. 将 base64 解码为 Uint8Array，写入真正的 PNG 文件
      const binaryData = base64ToUint8Array(pngBase64);
      await fs.writeFile(`${charDir}/spritesheet.png`, binaryData, { baseDir: 11 });
      log('✅ spritesheet.png 已保存 (' + (binaryData.length / 1024).toFixed(0) + ' KB)');

      log(`\n🎉 文件已保存到: ${charDir}/`);
      return true;
    } catch (e) {
      log(`❌ 保存失败: ${e?.message || e}`);
      return false;
    }
  }

  /** base64 字符串 → Uint8Array */
  function base64ToUint8Array(base64) {
    const binaryString = atob(base64);
    const len = binaryString.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes;
  }

  /**
   * 探测 Tauri WebView 中所有可用的 API（调试用）。
   */
  async function probeAvailableAPIs(progressEl) {
    const log = (msg) => { progressEl.textContent += `\n${msg}`; progressEl.scrollTop = progressEl.scrollHeight; };
    const t = window.__TAURI__;
    if (!t) { log('❌ window.__TAURI__ 不存在'); return; }

    log('\n══════ API 信息 ══════');
    log(`__TAURI__ keys: [${Object.keys(t).join(', ')}]`);
    if (t.fs) log(`fs keys: [${Object.keys(t.fs).join(', ')}]`);
    if (t.path) {
      try { log(`appDataDir: ${await t.path.appDataDir()}`); } catch {}
      try { log(`resourceDir: ${await t.path.resourceDir()}`); } catch {}
    }
    log('══════════════════════');
  }

  // ═══════════════════════════════════════════════════════
  // WASD 动画预览
  // ═══════════════════════════════════════════════════════

  function createAnimationPreview(container, spritesheetDataUrl, metadata) {
    const { frameWidth, frameHeight, columns, animations } = metadata;

    // 预览容器
    const wrapper = document.createElement('div');
    Object.assign(wrapper.style, {
      display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px',
      padding: '12px', background: 'rgba(0,0,0,0.03)', borderRadius: '12px',
    });

    // 标题
    const title = document.createElement('div');
    Object.assign(title.style, { fontSize: '13px', fontWeight: '600', color: C.section });
    title.textContent = '🎮 WASD 动画预览（按方向键或点击按钮）';
    wrapper.appendChild(title);

    // 动画 Canvas
    const canvas = document.createElement('canvas');
    const displayScale = 2;
    canvas.width = frameWidth * displayScale;
    canvas.height = frameHeight * displayScale;
    Object.assign(canvas.style, {
      border: '2px solid rgba(170,220,190,0.3)', borderRadius: '8px',
      background: 'repeating-conic-gradient(#f0f0f0 0% 25%, #fff 0% 50%) 50% / 16px 16px',
      imageRendering: 'pixelated',
    });
    wrapper.appendChild(canvas);

    // 方向按钮
    const btnGrid = document.createElement('div');
    Object.assign(btnGrid.style, {
      display: 'grid', gridTemplateColumns: 'repeat(3, 48px)', gridTemplateRows: 'repeat(2, 36px)',
      gap: '4px', justifyItems: 'center',
    });
    const dirs = [
      { label: '↑ W', key: 'up', col: 2, row: 1 },
      { label: '← A', key: 'left', col: 1, row: 2 },
      { label: '↓ S', key: 'down', col: 2, row: 2 },
      { label: '→ D', key: 'right', col: 3, row: 2 },
    ];

    // 状态
    let currentDir = 'down';
    let currentFrame = 0;
    let isWalking = false;
    let animTimer = null;

    // 加载精灵图
    const spriteImg = new Image();
    spriteImg.src = spritesheetDataUrl;

    const ctx = canvas.getContext('2d');

    function drawFrame(animKey, frameIdx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (!spriteImg.complete) return;

      const anim = animations[animKey];
      if (!anim) return;

      let srcFrame;
      if ('frame' in anim) {
        srcFrame = anim.frame;
      } else {
        srcFrame = anim.start + (frameIdx % (anim.end - anim.start + 1));
      }

      const srcCol = srcFrame % columns;
      const srcRow = Math.floor(srcFrame / columns);
      const sx = srcCol * frameWidth;
      const sy = srcRow * frameHeight;

      // 右方向 = 翻转左方向
      if (currentDir === 'right') {
        ctx.save();
        ctx.scale(-1, 1);
        ctx.drawImage(spriteImg, sx, sy, frameWidth, frameHeight,
          -canvas.width, 0, canvas.width, canvas.height);
        ctx.restore();
      } else {
        ctx.drawImage(spriteImg, sx, sy, frameWidth, frameHeight,
          0, 0, canvas.width, canvas.height);
      }
    }

    function startWalking(dir) {
      currentDir = dir;
      isWalking = true;
      currentFrame = 0;

      const animKey = dir === 'right' ? 'walk-left' : `walk-${dir}`;
      const anim = animations[animKey];
      if (!anim || !('start' in anim)) return;

      const fps = anim.frameRate || 8;
      if (animTimer) clearInterval(animTimer);
      drawFrame(animKey, currentFrame);

      animTimer = setInterval(() => {
        currentFrame++;
        drawFrame(animKey, currentFrame);
      }, 1000 / fps);
    }

    function stopWalking() {
      isWalking = false;
      if (animTimer) { clearInterval(animTimer); animTimer = null; }

      // 显示 idle 帧
      const idleKey = currentDir === 'right' ? 'idle-left'
        : currentDir === 'up' ? 'idle-back'
        : currentDir === 'left' ? 'idle-left'
        : 'idle-front';
      drawFrame(idleKey, 0);
    }

    // 方向按钮
    dirs.forEach(({ label, key, col, row }) => {
      const btn = document.createElement('button');
      btn.textContent = label;
      Object.assign(btn.style, {
        gridColumn: col, gridRow: row,
        padding: '4px 8px', fontSize: '11px', fontWeight: '600',
        border: `1.5px solid ${C.inputBdr}`, borderRadius: '6px',
        background: C.inputBg, color: C.text, cursor: 'pointer',
        fontFamily: FONT,
      });
      btn.addEventListener('mousedown', () => startWalking(key));
      btn.addEventListener('mouseup', stopWalking);
      btn.addEventListener('mouseleave', () => { if (isWalking) stopWalking(); });
      btnGrid.appendChild(btn);
    });
    wrapper.appendChild(btnGrid);

    // 状态文字
    const stateLabel = document.createElement('div');
    Object.assign(stateLabel.style, { fontSize: '11px', color: C.muted });
    stateLabel.textContent = '按住方向按钮播放行走动画，松开显示站立帧';
    wrapper.appendChild(stateLabel);

    // 键盘事件
    const keyMap = { KeyW: 'up', KeyA: 'left', KeyS: 'down', KeyD: 'right',
                     ArrowUp: 'up', ArrowLeft: 'left', ArrowDown: 'down', ArrowRight: 'right' };

    const onKeyDown = (e) => {
      const dir = keyMap[e.code];
      if (dir && !isWalking) startWalking(dir);
    };
    const onKeyUp = (e) => {
      const dir = keyMap[e.code];
      if (dir && isWalking && currentDir === dir) stopWalking();
    };

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('keyup', onKeyUp);

    // 初始显示 idle-front
    spriteImg.onload = () => { drawFrame('idle-front', 0); };

    container.appendChild(wrapper);

    // 返回清理函数（面板关闭时调用）
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('keyup', onKeyUp);
      if (animTimer) clearInterval(animTimer);
    };
  }

  // ═══════════════════════════════════════════════════════
  // UI 工具
  // ═══════════════════════════════════════════════════════

  function applyTheme(panel) {
    const el = panel.contentElement;
    const container = el.parentElement;
    if (container) {
      Object.assign(container.style, {
        background: 'linear-gradient(145deg, rgba(245,255,250,0.97), rgba(235,250,240,0.97))',
        border: '2px solid rgba(170,220,190,0.4)',
        borderRadius: '24px',
        boxShadow: '0 8px 40px rgba(130,200,160,0.3), 0 2px 8px rgba(0,0,0,0.06)',
      });
      const titleBar = container.querySelector('.desk-panel-titlebar');
      if (titleBar) {
        Object.assign(titleBar.style, {
          background: 'linear-gradient(90deg, rgba(170,220,190,0.15), rgba(200,235,210,0.12))',
          borderBottom: '1px solid rgba(170,220,190,0.2)',
        });
        const t = titleBar.querySelector('.desk-panel-title');
        if (t) Object.assign(t.style, { color: C.title, fontFamily: FONT });
        const closeBtn = titleBar.querySelector('.desk-panel-close');
        if (closeBtn) {
          Object.assign(closeBtn.style, {
            width: '28px', height: '28px', borderRadius: '50%',
            background: 'rgba(220,80,80,0.15)', color: '#c44',
            border: '1.5px solid rgba(220,80,80,0.3)',
            fontSize: '16px', fontWeight: '700',
            cursor: 'pointer', display: 'flex',
            alignItems: 'center', justifyContent: 'center',
            transition: 'background 0.2s, color 0.2s',
          });
          closeBtn.addEventListener('mouseenter', () => {
            closeBtn.style.background = 'rgba(220,80,80,0.9)';
            closeBtn.style.color = '#fff';
          });
          closeBtn.addEventListener('mouseleave', () => {
            closeBtn.style.background = 'rgba(220,80,80,0.15)';
            closeBtn.style.color = '#c44';
          });
        }
      }
    }
    Object.assign(el.style, {
      padding: '0', fontFamily: FONT, color: C.text,
      overflowY: 'auto', scrollbarWidth: 'thin',
    });
    el.innerHTML = '';
    return el;
  }

  function createSection(parent, label) {
    const header = document.createElement('div');
    Object.assign(header.style, {
      fontSize: '14px', fontWeight: '700', color: C.section,
      marginBottom: '8px', marginTop: '12px',
    });
    header.textContent = label;
    parent.appendChild(header);

    const card = document.createElement('div');
    Object.assign(card.style, {
      background: C.cardBg, border: `1.5px solid ${C.cardBdr}`,
      borderRadius: '12px', marginBottom: '4px', padding: '12px 14px',
      display: 'flex', flexDirection: 'column', gap: '10px',
    });
    parent.appendChild(card);
    return card;
  }

  function createRow(parent, labelText) {
    const row = document.createElement('div');
    Object.assign(row.style, { display: 'flex', alignItems: 'center', gap: '10px' });
    const label = document.createElement('label');
    Object.assign(label.style, {
      fontSize: '12px', color: C.text, minWidth: '80px', flexShrink: '0', fontWeight: '500',
    });
    label.textContent = labelText;
    row.appendChild(label);
    parent.appendChild(row);
    return row;
  }

  function styleControl(el) {
    Object.assign(el.style, {
      flex: '1', padding: '6px 10px', fontSize: '12px',
      border: `1.5px solid ${C.inputBdr}`, borderRadius: '8px',
      background: C.inputBg, color: C.text, fontFamily: FONT, outline: 'none',
    });
  }

  function createSelect(parent, labelText, options, currentValue) {
    const row = createRow(parent, labelText);
    const select = document.createElement('select');
    styleControl(select);
    select.style.cursor = 'pointer';
    for (const opt of options) {
      const o = document.createElement('option');
      o.value = opt.value;
      o.textContent = opt.label;
      if (opt.value === currentValue) o.selected = true;
      select.appendChild(o);
    }
    row.appendChild(select);
    return select;
  }

  function createInput(parent, labelText, value, placeholder, type) {
    const row = createRow(parent, labelText);
    const input = document.createElement('input');
    input.type = type || 'text';
    input.value = value || '';
    input.placeholder = placeholder || '';
    styleControl(input);
    row.appendChild(input);
    return input;
  }

  function createTextarea(parent, labelText, placeholder, rows) {
    const row = createRow(parent, labelText);
    const textarea = document.createElement('textarea');
    textarea.placeholder = placeholder || '';
    textarea.rows = rows || 3;
    styleControl(textarea);
    textarea.style.resize = 'vertical';
    textarea.style.lineHeight = '1.5';
    row.appendChild(textarea);
    return textarea;
  }

  function createButton(text, bg, color) {
    const btn = document.createElement('button');
    btn.textContent = text;
    Object.assign(btn.style, {
      flex: '1', padding: '10px 16px', fontSize: '13px', fontWeight: '600',
      border: 'none', borderRadius: '10px', cursor: 'pointer',
      background: bg, color, fontFamily: FONT,
      transition: 'opacity 0.2s, transform 0.1s',
    });
    btn.addEventListener('mouseenter', () => { btn.style.opacity = '0.85'; });
    btn.addEventListener('mouseleave', () => { btn.style.opacity = '1'; });
    return btn;
  }

  function showStatus(el, text, bg, color) {
    el.textContent = text;
    Object.assign(el.style, {
      display: 'block', background: bg, color,
      border: `1px solid ${color}20`,
    });
    setTimeout(() => { el.style.display = 'none'; }, 8000);
  }
}
