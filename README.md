# WorldX Plugins — ClawPet Gen2

> ClawPet 桌宠系统 Gen2 插件集，包含 **地图编辑器** 和 **精灵图生成器** 两个插件，共同构成完整的像素 RPG 世界内容生产管线。

---

## 插件总览

| 插件 | 目录 | 核心能力 |
|------|------|----------|
| 🗺️ WorldX Map Editor | `worldx-map-editor/` | AI 驱动的像素 RPG 大地图生成、语义布局、室内场景、碰撞编辑 |
| 🎨 WorldX Sprite Gen | `worldx-sprite-gen/` | AI 驱动的角色四方向行走精灵图生成 + 完整后处理管线 |

### 协作关系

```
worldx-sprite-gen
  └─→ 生成角色 spritesheet.png + metadata.json
        └─→ worldx-map-editor 中角色行走测试直接引用同一套 spritesheet 格式
              └─→ 最终输出 map_data.json 供游戏 H/src/system/ 加载运行
```

两个插件输出文件均保存在 `characters/_game-assets/` 下，共享同一套资产目录规范。

---

## ⚠️ AI API 说明

**两个插件的 AI API 调用均已移除，需自行接入 AI 服务。**

| 插件 | 需修改文件 | 需实现的函数 |
|------|-----------|-------------|
| Map Editor | `utils/map-generator.js` | `loadAIConfig()` / `callImageAPI()` / `callTextOnlyAPI()` / `callVisionTextAPI()` |
| Sprite Gen | `plugin.js` | `loadAIConfig()` / `callImageGenAPI()` |

两者参考请求格式一致：

```javascript
POST {apiBase}/api/chat
{
  model: "your-model",
  message: [
    { type: "text", text: "prompt..." },
    { type: "image_url", image_url: { url: "data:image/png;base64,..." } }
  ]
}
```

---

## 一、WorldX Map Editor

### 功能概述

预制体驱动的像素 RPG 地图生成插件，实现 **2880×1920px** 的完整大地图，包含室外地图、路网、室内场景与碰撞系统。

核心设计理念：AI 只生成素材图一次，代码负责语义布局，本地瓦片负责铺底，最大化减少 AI 调用次数。

### 使用流程

在面板内按顺序点击三个按钮即可完成完整地图：

| 步骤 | 按钮 | 操作 |
|------|------|------|
| ① | 🧱 铺满全图 | 代码算法生成路网 + 本地瓦片渲染 3×3 区块地面 |
| ② | 🏭 生产素材库 | AI 生成白底素材图 → BFS 切割为预制体池 |
| ③ | 🗺️ 铺满地图 | 语义布局撒点 + 保存 + 后台异步生成室内 |

辅助按钮：🏠 重新生成室内（清除旧文件重新触发）

### 文件结构

```
worldx-map-editor/
├── manifest.json          # 插件元数据（权限、入口、版本）
├── adapter.js             # Gen2 入口（注册菜单/命令，并行加载 8 个子模块）
├── plugin.js              # 主业务（UI 面板、用户交互、室内切换、角色控制）
├── assets/tilesets/       # 本地瓦片素材（草地、石板路等）
└── utils/
    ├── prompts.js         # AI Prompt 模板 + 8 大主题预设（纯数据）
    ├── map-generator.js   # AI API 引擎（工厂模式，需自行接入）
    ├── placement.js       # 语义布局引擎（16 类 subtype 撒点算法）
    ├── chunk-manager.js   # 3×3 区块管理 + 预制体池 + 路网 + 室内
    ├── tileset-loader.js  # 瓦片地面渲染（tilemap 字符矩阵）
    ├── image-processor.js # 去背景、BFS 切割、碰撞推导、预制体提取
    ├── renderer.js        # Canvas 渲染引擎（Y-Sort + 室内三层 + 摄像机）
    └── shared.js          # 共享工具函数
```

### 输出文件

保存路径：`characters/_game-assets/_big_maps/{worldId}/`

```
world1/
├── map_meta.json                    # 元数据（版本、网格状态、种子、场景描述）
├── tilemap.json                     # tilemap 字符矩阵（路网布局）
├── chunk_X_Y_ground.png             # 区块地面层（草地+路面合并）
├── chunk_X_Y_building.png           # 区块物件层（透明背景，Y-Sort 用）
├── map_data.json                    # 碰撞 + 物件数据（供游戏读取）
├── prefabs/                         # 预制体持久化
│   ├── prefab_meta.json
│   ├── building_0.png ... building_N.png
│   └── prop_0.png ... prop_N.png
└── interiors/                       # 室内场景
    ├── building_0_bg.png
    ├── building_0_obj.png
    └── building_0_meta.json
```

### 主题系统

共 8 大主题预设，输入关键词自动匹配，未匹配时默认小镇风格：

| 主题 | 关键词示例 |
|------|-----------|
| 地狱 | hell, demon, 恶魔 |
| 雪地 | snow, ice, frozen, winter |
| 沙漠 | desert, sand, pyramid |
| 森林 | forest, jungle, woodland |
| 海边 | beach, ocean, pirate, port |
| 城市 | city, cyberpunk, modern |
| 魔法 | magic, wizard, arcane |
| 墓地 | graveyard, ghost, haunted |

### 技术要点

| 特性 | 实现方式 |
|------|----------|
| 模块加载 | Tauri IPC 并行读 8 个文件 → Blob URL → dynamic import |
| 素材生成 | AI 生成白底素材图一次 → BFS 切割为预制体池复用 |
| 地面铺设 | 本地瓦片 + tilemap 字符矩阵（G/D/P/E/S 映射不同瓦片池） |
| 路网生成 | 种子确定性算法（十字主路 + 随机支路），无 AI 调用 |
| 语义布局 | 16 类 subtype 规则撒点 + 像素避路 + 区块边界检查 |
| 室内系统 | AI 三步流水线（fullscene→物件→背景），异步限流 15s/次 |
| 碰撞系统 | 8px 粒度网格 + 物件底部 30% 策略 |
| 深度遮挡 | Y-Sort 排序（物件+角色混合），sortY = bbox 底部 85% |
| 限流策略 | 首次冷却 15s + 每次间隔 15s + 按预制体去重减少调用 |

### 权限说明

| 权限 | 用途 |
|------|------|
| `ui.panel` | 创建编辑器面板 |
| `ui.command` | 注册命令 |
| `ui.menu` | 添加右键菜单 |
| `chat.send` | 调用 AI 生成素材 |
| `fs.read` / `fs.write` | 读写地图文件 |
| `storage` | 插件 KV 存储 |

---

## 二、WorldX Sprite Gen

### 功能概述

AI 驱动的角色四方向行走精灵图生成插件，输入角色描述即可生成完整的 5×6 帧 spritesheet，并通过全自动后处理管线输出可直接使用的透明背景 PNG。

### 使用方式

- **命令**：输入 `/sprite-gen` 打开面板
- **菜单**：右键 →「🎨 生成精灵图」

### 精灵图布局（5 行 × 6 列）

| 行 | 内容 | 帧号 |
|----|------|------|
| 第 1 行 | 向左走 6 帧 | 0 - 5 |
| 第 2 行 | 向下走/正面 6 帧 | 6 - 11 |
| 第 3 行 | 向上走/背面 6 帧 | 12 - 17 |
| 第 4 行 | 站立帧：正面(18)、背面(19)、左侧(20) | 18 - 20 |
| 第 5 行 | 保留空行 | — |

> 右方向通过水平翻转左方向帧实现，AI 只需生成 3 个方向。

### 后处理管线

```
AI 生成绿幕精灵图
    │
    ▼
1. 网格对齐 (align-grid.js)
   扫描绿色背景上的空白行带，检测实际内容行位置
   若偏离标准网格 → 裁剪 + 缩放 + 居中重排
    │
    ▼
2. 绿幕抠图 (chromakey.js)
   从图像四边 BFS 洪水填充，标记背景像素
   硬背景（色距 < 50）→ 全透明
   软边缘（50~85）→ 渐变透明 + 去色溢（color decontamination）
   角色身上的绿色服饰（BFS 不可达）→ 保留
    │
    ▼
3. 帧归一化 (normalize-frames.js)
   扫描所有有效帧的 bounding box
   若最大内容占比 > 88% → 统一缩放所有帧并居中
    │
    ▼
输出: spritesheet.png（透明背景）+ metadata.json
```

### 文件结构

```
worldx-sprite-gen/
├── manifest.json              # 插件声明
├── adapter.js                 # Gen2 入口（注册命令/菜单，加载子模块）
├── plugin.js                  # 主业务（UI 面板 + AI 调用 + 管线编排）
├── assets/
│   ├── reference-img.png      # 5×6 网格参考图（给 AI 看的）
│   └── reference-img.b64      # 参考图 base64 文本（Tauri 文本加载用）
├── prompts/
│   ├── generate-sprite.md     # AI 生成指令模板
│   └── review-sprite.md       # 质量审核模板（预留）
├── utils/
│   ├── align-grid.js          # 网格对齐（Canvas2D）
│   ├── chromakey.js           # 绿幕抠图（BFS 洪水填充 + 去色溢）
│   ├── normalize-frames.js    # 帧归一化（bounding box 检测 + 缩放）
│   └── sprite-meta.js         # metadata.json 生成
└── data/                      # 插件运行时数据（自动生成，可忽略）
```

### 输出文件

保存路径：`characters/_game-assets/{角色名}/`

| 文件 | 说明 |
|------|------|
| `spritesheet.png` | 透明背景精灵图（真正的 PNG 二进制文件） |
| `metadata.json` | 帧尺寸、列数、行数、动画定义 |

`metadata.json` 示例：

```json
{
  "id": "Naruto",
  "name": "Naruto",
  "frameWidth": 170,
  "frameHeight": 204,
  "columns": 6,
  "rows": 5,
  "animations": {
    "walk-left":  { "start": 0,  "end": 5,  "frameRate": 8 },
    "walk-down":  { "start": 6,  "end": 11, "frameRate": 8 },
    "walk-up":    { "start": 12, "end": 17, "frameRate": 8 },
    "idle-front": { "frame": 18 },
    "idle-back":  { "frame": 19 },
    "idle-left":  { "frame": 20 }
  }
}
```

### 技术要点

| 特性 | 实现方式 |
|------|----------|
| 插件模式 | adapter.js（Gen2 入口）+ 子模块注入 |
| 子文件加载 | `read_asset_file` → Blob URL → 动态 `import()` 加载 ESM 模块 |
| 图片加载 | 参考图预转为 `.b64` 纯文本存储（Tauri 不支持二进制读取） |
| 文件保存 | `window.__TAURI__.fs` 写入二进制 PNG + JSON，`baseDir: 11 (AppData)` |
| 后处理 | 全部用浏览器 Canvas2D API 实现，不依赖 Node.js 或 sharp |

### 权限说明

| 权限 | 用途 |
|------|------|
| `ui.panel` | 创建生成器面板 |
| `ui.command` | 注册 `/sprite-gen` 命令 |
| `ui.menu` | 添加右键菜单项 |
| `chat.send` | 调用 AI 生成图像 |
| `character.read` | 读取角色列表和 persona 信息 |
| `pet.query` | 获取当前宠物信息 |
| `bubble.show` | 生成完成后的气泡通知 |
| `storage` | 插件 KV 存储 |

---

## 共享技术规范

### 模块加载模式（两个插件通用）

```
adapter.js
  └── Tauri IPC 并行读取各子模块文件
  └── 转为 Blob URL → dynamic import() 加载 ESM 模块
  └── 依赖注入传递给 plugin.js
```

### 资产目录规范

```
characters/_game-assets/
├── {角色名}/
│   ├── spritesheet.png          ← Sprite Gen 输出
│   └── metadata.json            ← Sprite Gen 输出
└── _big_maps/{worldId}/         ← Map Editor 输出
    ├── map_data.json
    ├── chunk_X_Y_*.png
    └── ...
```

### 与游戏的对接

游戏 `H/src/system/12b-asset-loader.js` 读取 Map Editor 输出：

1. 读 `map_meta.json` → 找 ready 区块
2. 拼合 `chunk_X_Y_ground.png` → `world.backgroundImage`
3. 拼合 `chunk_X_Y_building.png` → BFS 切割 → Y-Sort 遮挡列表
4. 读 `map_data.json` → 碰撞数据 + 物件名称
5. `NON_BUILDING_SUBTYPES` 过滤非建筑物件，避免触发室内转场
