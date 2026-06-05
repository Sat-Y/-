# WorldX 精灵图生成器

AI 驱动的角色四方向行走精灵图（WASD）生成插件，包含完整的后处理管线。

## 功能

- **AI 精灵图生成**：输入角色描述，调用 AI 生成 5×6 网格的 Q 版像素风精灵图
- **自动后处理管线**：网格对齐 → 绿幕抠图 → 帧归一化，全流程 Canvas2D 实现
- **WASD 动画预览**：生成后可在面板内实时测试四方向行走动画
- **自动保存**：保存为真正的 PNG 文件到 `characters/_game-assets/{角色名}/`

## 使用方式

- **命令**：输入 `/sprite-gen` 打开面板
- **菜单**：右键 →「🎨 生成精灵图」

## 精灵图布局（5 行 × 6 列）

| 行 | 内容 | 帧号 |
|---|---|---|
| 第 1 行 | 向左走 6 帧 | 0 - 5 |
| 第 2 行 | 向下走/正面 6 帧 | 6 - 11 |
| 第 3 行 | 向上走/背面 6 帧 | 12 - 17 |
| 第 4 行 | 站立帧：正面(18)、背面(19)、左侧(20) | 18 - 20 |
| 第 5 行 | 保留空行 | — |

> 右方向通过水平翻转左方向帧实现，AI 只需生成 3 个方向。

## 文件结构

```
worldx-sprite-gen/
├── manifest.json              # 插件声明
├── adapter.js                 # Gen2 入口 — 注册命令/菜单，加载子模块
├── plugin.js                  # 主业务 — UI 面板 + AI 调用 + 管线编排
├── assets/
│   ├── reference-img.png      # 5×6 网格参考图（给 AI 看的）
│   └── reference-img.b64      # 参考图的 base64 文本（Tauri 文本加载用）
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

## 后处理管线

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
   硬背景(色距<50) → 全透明
   软边缘(50~85) → 渐变透明 + 去色溢（color decontamination）
   角色身上的绿色服饰（BFS 不可达）→ 保留
    │
    ▼
3. 帧归一化 (normalize-frames.js)
   扫描所有有效帧的 bounding box
   若最大内容占比 > 88% → 统一缩放所有帧并居中
    │
    ▼
输出: spritesheet.png (透明背景) + metadata.json
```

## 输出文件

保存位置：`characters/_game-assets/{角色名}/`

| 文件 | 说明 |
|---|---|
| `spritesheet.png` | 透明背景的精灵图（真正的 PNG 二进制文件） |
| `metadata.json` | 帧尺寸、列数、行数、动画定义（行走帧范围 + 站立帧号） |

### metadata.json 示例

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

## 技术架构

- **插件模式**：adapter.js（Gen2 入口）+ 子模块注入，参考 drama 插件模式
- **子文件加载**：`read_asset_file` 读取文本文件 → Blob URL → 动态 `import()` 加载 ESM 模块
- **图片加载**：参考图预转为 `.b64` 纯文本文件存储（Tauri `read_asset_file` 不支持二进制读取）
- **文件保存**：`window.__TAURI__.fs.mkdir` + `fs.writeFile`（二进制 PNG）+ `fs.writeTextFile`（JSON），`baseDir: 11 (AppData)`
- **后处理**：全部用浏览器 Canvas2D API 实现，不依赖 Node.js 或 sharp

## ⚠️ AI API 配置说明

> **AI API 调用已移除，需要自行接入 AI 服务。**

需要修改以下文件实现你自己的 AI 调用：

1. **`plugin.js` — `loadAIConfig()`**：返回你的 API 配置对象 `{ apiBase, imageGenModel }`
2. **`plugin.js` — `callImageGenAPI()`**：实现实际的 AI 图像生成 HTTP 请求

#### 参考请求格式

```javascript
POST {apiBase}/api/chat
{
  model: "your-image-model",
  message: [
    { type: "text", text: "prompt..." },
    { type: "image_url", image_url: { url: "data:image/png;base64,..." } }  // 可选参考图
  ]
}
```

响应中需返回图片 base64 数据，插件内置了 `extractImageFromChatResponse()` 用于从多种响应格式中提取图片。

## 权限说明

| 权限 | 用途 |
|---|---|
| `ui.panel` | 创建生成器面板 |
| `ui.command` | 注册 `/sprite-gen` 命令 |
| `ui.menu` | 添加右键菜单项 |
| `chat.send` | 调用 AI 生成图像 |
| `character.read` | 读取角色列表和 persona 信息 |
| `pet.query` | 获取当前宠物信息 |
| `bubble.show` | 生成完成后的气泡通知 |
| `storage` | 插件 KV 存储 |
