/**
 * WorldX Sprite Generator — Gen2 Adapter (入口文件)
 *
 * 职责：
 *   1. 注册 /sprite-gen 命令和菜单项
 *   2. 通过 Tauri IPC 加载所有子文件（plugin.js, utils/*, prompts/*, assets/*）
 *   3. 将子模块注入到 plugin.js 的 createPlugin 工厂函数
 */

const PLUGIN_DIR = 'plugins/worldx-sprite-gen';
const disposables = [];
let pluginInstance = null;

export function activate(desk) {
  // 注册命令
  if (desk.command) {
    disposables.push(desk.command.register({
      name: 'sprite-gen',
      description: 'AI 生成角色四方向行走精灵图（WASD）',
      usage: '/sprite-gen',
      handler: async () => { await launchPanel(desk); },
    }));
  }

  // 注册菜单项
  if (desk.menu) {
    disposables.push(desk.menu.addItem({
      label: '🎨 生成精灵图',
      section: 'desk',
      order: 60,
      onClick: () => { launchPanel(desk); },
    }));
  }
}

export function deactivate() {
  pluginInstance = null;
  for (const d of disposables) d.dispose();
  disposables.length = 0;
}

async function launchPanel(desk) {
  try {
    // 每次都重新加载子模块（确保代码更新即时生效）
    pluginInstance = null;

    const t = window.__TAURI__;
    if (!t?.core?.invoke) throw new Error('Tauri runtime not available');
    const invoke = t.core.invoke.bind(t.core);

    // ── 并行加载所有子文件 ────────────────────────────
    const [
      pluginJs,
      alignGridJs,
      chromakeyJs,
      normalizeFramesJs,
      spriteMetaJs,
      promptTemplate,
      promptTemplateFree,
      referenceImgBase64Raw,
    ] = await Promise.all([
      invoke('read_asset_file', { path: `${PLUGIN_DIR}/plugin.js` }),
      invoke('read_asset_file', { path: `${PLUGIN_DIR}/utils/align-grid.js` }),
      invoke('read_asset_file', { path: `${PLUGIN_DIR}/utils/chromakey.js` }),
      invoke('read_asset_file', { path: `${PLUGIN_DIR}/utils/normalize-frames.js` }),
      invoke('read_asset_file', { path: `${PLUGIN_DIR}/utils/sprite-meta.js` }),
      invoke('read_asset_file', { path: `${PLUGIN_DIR}/prompts/generate-sprite.md` }),
      invoke('read_asset_file', { path: `${PLUGIN_DIR}/prompts/generate-sprite-free.md` }),
      invoke('read_asset_file', { path: `${PLUGIN_DIR}/assets/reference-img.b64` }),
    ]);

    // 清理 base64 文本（去除可能的空白/换行）
    const referenceImgBase64 = referenceImgBase64Raw.replace(/\s/g, '');
    console.log(`[SpriteGen] Reference image base64 loaded: ${referenceImgBase64.length} chars`);

    // ── 将 JS 文本加载为 ESM 模块 ─────────────────────
    const loadModule = async (jsText) => {
      const blob = new Blob([jsText], { type: 'application/javascript' });
      const url = URL.createObjectURL(blob);
      const mod = await import(/* @vite-ignore */ url);
      URL.revokeObjectURL(url);
      return mod;
    };

    const [pluginMod, alignMod, chromakeyMod, normalizeMod, metaMod] = await Promise.all([
      loadModule(pluginJs),
      loadModule(alignGridJs),
      loadModule(chromakeyJs),
      loadModule(normalizeFramesJs),
      loadModule(spriteMetaJs),
    ]);

    // ── 校验导出 ──────────────────────────────────────
    if (typeof pluginMod.createPlugin !== 'function') {
      throw new Error('plugin.js must export createPlugin');
    }

    // ── 创建插件实例，注入所有依赖 ────────────────────
    pluginInstance = pluginMod.createPlugin({
      desk,
      alignGrid: alignMod.alignGrid,
      removeGreenBackground: chromakeyMod.removeGreenBackground,
      normalizeFrames: normalizeMod.normalizeFrames,
      buildMetadata: metaMod.buildMetadata,
      promptTemplate,
      promptTemplateFree,
      referenceImgBase64,
    });

    // ── 打开面板 ──────────────────────────────────────
    pluginInstance.showPanel();

  } catch (e) {
    console.error('[SpriteGen] Failed to launch:', e);
    const pets = desk.pet?.list() || [];
    if (pets.length > 0 && desk.bubble) {
      desk.bubble.show(pets[0].id, {
        text: `精灵图生成器启动失败: ${e.message}`,
        duration: 5000,
      });
    }
  }
}
