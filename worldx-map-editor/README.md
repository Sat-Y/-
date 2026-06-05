# WorldX 地图编辑器插件 — 技术说明文档

## 概述

WorldX Map Editor 是 ClawPet 桌宠系统的 Gen2 Desk Plugin，提供**预制体驱动的像素 RPG 地图生成、语义布局引擎、室内场景自动化、碰撞编辑与实时角色行走测试**功能。通过 AI 图像生成模型生成素材预制体，代码驱动布局撒点，实现完整的 2880×1920 像素大地图。

---

## 文件结构

```
plugins/worldx-map-editor/
├── manifest.json          # 插件元数据（权限、入口、版本）
├── adapter.js             # Gen2 入口适配器（注册菜单/命令，加载8个子模块）
├── plugin.js              # 主业务逻辑（UI面板、用户交互、室内切换、角色控制）
├── assets/tilesets/       # 本地瓦片素材（草地、石板路等）
└── utils/
    ├── prompts.js         # AI Prompt模板 + 8大主题预设（纯数据，无API调用）
    ├── map-generator.js   # AI API引擎（工厂模式，注入Prompts生成图像/文本）
    ├── placement.js       # 语义布局引擎（物件撒点算法，种子确定性）
    ├── chunk-manager.js   # 3×3区块管理 + 预制体池 + 路网生成 + 室内异步
    ├── tileset-loader.js  # 瓦片地面渲染（本地素材 + tilemap字符矩阵拼图）
    ├── image-processor.js # 图像处理（去背景、BFS切割、碰撞推导、预制体提取）
    ├── renderer.js        # Canvas渲染引擎（室外Y-Sort + 室内三层 + 摄像机）
    └── shared.js          # 共享工具函数（loadImage、createCanvas、base64等）
```

---

## 模块依赖关系

```
adapter.js
  ├── 加载 8 个模块（并行 Tauri IPC + Blob URL import）
  ├── 创建 MapGenerator 实例：mgMod.createMapGenerator({ Prompts: promptsMod })
  └── 传递给 plugin.js：{ MapGenerator, Placement, ChunkManager, TilesetLoader, ... }

plugin.js
  └── ChunkManager.createChunkManager({ ImageProcessor, MapGenerator, TilesetLoader, Placement })

chunk-manager.js
  ├── 使用 Placement.placeGlobal / placeChunk（物件放置）
  ├── 使用 Placement.seededRng（路网生成）
  ├── 使用 MapGenerator.*（AI素材/室内生成）
  └── 使用 TilesetLoader.*（地面渲染）

map-generator.js（工厂模式）
  └── 使用 Prompts.*（构建各类 AI prompt）
```

---

## 核心架构：预制体池 + 语义布局

### 设计理念

不再每次 AI 生成完整地图，而是：
1. **AI 生成素材图一次**（白底建筑+物件），BFS 切割为预制体池
2. **代码语义布局**：按建筑/树/石头/水井/灯柱等 subtype 规则撒点
3. **本地瓦片铺底**：草地+路面完全用本地素材+tilemap字符矩阵渲染，无 AI 调用

### 渲染层架构（室外）

```
第1层：groundCanvas（瓦片地面 + 路面一体渲染，tilemap字符矩阵决定每格用什么瓦片）
第2层：Y-Sort 混合渲染（物件切片 + 角色，按 sortY 排序）
```

> 注：路面已集成到 groundCanvas 中（tilemap 模式），不再需要单独的 pathCanvas 层。

---

## 操作流程（当前工作流）

### 完整三步流程

```
① 铺满全图（瓦片底层 + 路网）
   → 代码算法生成连通路网（十字主路 + 随机支路）
   → 本地瓦片 + tilemap 字符矩阵渲染 9 个区块地面
   → 路面直接渲染在 groundCanvas 中（G/D/P/E 字符映射不同瓦片池）

② 生产素材库（AI 白底素材图 → BFS 切割 → 预制体池）
   → 调用 AI 图像模型生成 960×640 白底素材图
   → BFS 切割为独立物件（建筑+道具）
   → AI 文本模型识别物件中文名称
   → 保存到 prefabs/ 目录，可多次追加

③ 铺满地图（语义布局撒点 + 保存）
   → 像素分析 groundCanvas 检测路面区域（暗色=路）
   → 语义布局引擎按 16 种 subtype 规则撒点，避开路面
   → 物件按中心点归属区块，碰撞跨区块写入
   → 后台异步生成室内（不阻塞，限流 15s/次）
   → 保存 ground/building PNG + map_data.json
```

### UI 工具栏按钮

| 按钮 | 功能 |
|------|------|
| 🧱 铺满全图 | 生成路网 + 用种子渲染 3×3 区块瓦片地面（含路面） |
| 🏭 生产素材库 | AI 生成白底素材图 → 切割为预制体池（建筑+物件） |
| 🗺️ 铺满地图 | 像素避路 + 语义布局撒点 + 保存 + 后台室内 |
| 🏠 重新生成室内 | 清除旧室内文件，重新触发后台室内生成 |

---

## 路网生成算法

路网在"铺满全图"阶段由代码算法生成（确定性，不依赖 AI）：

```
1. 用 seed 初始化 RNG（mulberry32）
2. 在 90×60 字符网格（每格=32px）中画路：
   - 一条水平主路（y 在 40%-60% 之间），宽 2 格
   - 一条垂直主路（x 在 35%-65% 之间），宽 2 格
   - 1-2 条随机支路（宽 1 格）
3. 路面两侧自动加 E（边缘）字符
4. 结果存为 tilemap 字符矩阵：
   G=普通地面, D=装饰地面, P=路面, E=路面边缘, S=人行道
5. 渲染时每格字符映射到对应瓦片池：
   G → variants[0-15]（草地变体）
   D → variants[16-31]（装饰草地）
   P → pathTiles[0-15]（石板路）
   E → pathTiles（50%透明度，做过渡）
```

tilemap 保存为 `tilemap.json`，加载世界时自动恢复。

---

## AI 生成模块 (`map-generator.js`)

> **⚠️ 注意：AI API 调用已移除**
> 
> 本插件中的 AI API 调用代码已被移除，需要自行接入 AI 服务才能使用 AI 生成功能。

### 工厂模式

```javascript
// adapter.js 中创建实例
const MapGenerator = mgMod.createMapGenerator({ Prompts: promptsMod });
// 向后兼容：模块也导出 named exports（使用内置 fallback prompts）
```

### 自行接入 AI API

需要修改以下文件实现你自己的 AI 调用：

1. **`utils/map-generator.js`** — 修改 `loadAIConfig()` 返回你的 API 配置
2. **`utils/map-generator.js`** — 修改 `callImageAPI()` / `callTextOnlyAPI()` / `callVisionTextAPI()` 实现实际的 HTTP 请求
3. **`services/ai-layout.js`** — 修改 `_callTextLLM()` 实现文本 LLM 调用

#### 参考请求格式

```javascript
POST {apiBase}/api/chat
{
  model: "your-image-model",  // 图片生成模型
  message: [
    { type: "text", text: "prompt..." },
    { type: "image_url", image_url: { url: "data:image/png;base64,..." } }
  ]
}
```

### 主要功能

| 函数 | 用途 | 模型 |
|------|------|------|
| `callImageAPI` | 图像生成/编辑 | 需自行配置 |
| `callTextOnlyAPI` | 纯文本（tilemap、描述） | 需自行配置 |
| `callVisionTextAPI` | 看图识别（物件命名） | 需自行配置 |
| `generateBuildingLayer` | 白底素材图 | 图像 |
| `identifyPrefabNames` | 物件中文命名 | 视觉+文本 |
| `generateInteriorFullscene` | 室内全景图 | 图像 |

---

## 主题系统 (`prompts.js`)

### 8 大主题预设

| 主题 | 关键词 |
|------|--------|
| 地狱 | 地狱, hell, inferno, demon, 恶魔 |
| 雪地 | 雪地, snow, ice, frozen, winter |
| 沙漠 | 沙漠, desert, sand, pyramid |
| 森林 | 森林, forest, jungle, woodland |
| 海边 | 海边, beach, ocean, pirate, port |
| 城市 | 城市, city, cyberpunk, modern |
| 魔法 | 魔法, magic, wizard, arcane |
| 墓地 | 墓地, graveyard, ghost, haunted |

未匹配 → 默认小镇（草地+木屋风格）

每个预设包含：调色板、纹理规则、建筑类型、物件类型、地面描述。

---

## 语义布局引擎 (`placement.js`)

### 16 类 subtype 放置规则

| 物件类型 | 放置规则 |
|----------|----------|
| building | tilemap G/D 区域，间距 150px |
| tree | 全图散布（70%边缘+30%中间），2-4棵一组聚集 |
| rock | 全图随机，1大+1-2小成堆 |
| well | 建筑旁 150-280px，50%概率 |
| lamp | 路边（tilemap E/S）等距 200px |
| fence | 建筑周围成排 |
| flower | 建筑周围 200px |
| barrel | 建筑旁 80-160px |
| crate | 60%建筑旁，40%随机 |
| chest | 建筑旁，60%概率，每栋最多1个 |
| sign | 70%路旁，30%随机 |
| cart | 中心区随机 |
| stump | 全图随机 |
| hay | 全图随机 |
| prop | 中心区填充 |

### 避让机制

- tilemap P 字符区域加入 occupied 列表
- 像素亮度检测（< 80 = 路面）
- 区块边界检查（不跨区块放置）
- 重叠检测（矩形 + gap 间距）

---

## 图像处理 (`image-processor.js`)

### 去背景 (`removeGreenScreen`)

自动检测背景类型（采样边缘 12 点投票）：
- **白色**：RGB > 240
- **洋红**：R>200, B>200, G<80
- **绿幕**：G>80, G-max(R,B)>30

泛洪 BFS 从四条边去除连通背景 → 全局扫描残留 → 2-pass defringe 边缘柔化。

### BFS 切割 (`sliceObjects`)

1. 构建 opaque 掩码（alpha > 50）
2. **腐蚀 1px**（4邻域）断开相邻物件细连接
3. BFS 连通分量标记，计算 tight bbox
4. **投影切割**（方向二）：对过大区域找密度为0的分割线拆分
5. 精确裁剪 → 计算 960×640 坐标系 bbox + sortY

### 自动分类规则 (`_classifyPrefab`)

- 面积 > 5% 画布 → building
- 宽/高 > 2.5 → fence
- 高/宽 > 2.5 → lamp
- 绿色主导 → tree（大）/ flower（小）
- 灰色低饱和 → well（竖）/ rock（横）
- 棕色主导 → barrel
- 其他 → prop

---

## 瓦片系统 (`tileset-loader.js`)

### 瓦片来源

- 本地素材：`TX Tileset Grass.png`（256×256，8×8 网格，32px/格）
- 右半区 col 4-7, row 0-3 → 16 种草地变体
- 左下区 col 0-3, row 4-6 → 石板路变体

### 渲染模式

**tilemap 模式**（优先）：读 tilemap 字符矩阵决定每格的瓦片池：
```
字符 → 瓦片池:
  G → variants[0-15], 权重 row0-1×5, row2×3, row3×1
  D → variants[16-31]
  P → pathTiles[0-15]
  E → pathTiles + 50% globalAlpha（边缘过渡）
  S → sidewalkTiles（人行道）
具体选哪个: hash(x, y, seed) % poolSize
翻转变换: (hash >>> 16) % 4（无/水平翻转/垂直翻转/双翻转）
```

**hash 模式**（fallback）：无 tilemap 时用坐标哈希随机选草地变体。

---

## 区块管理系统 (`chunk-manager.js`)

### 核心常量

| 常量 | 值 | 含义 |
|------|------|------|
| CHUNK_W × CHUNK_H | 960×640 | 单区块像素尺寸 |
| MAX_COLS × MAX_ROWS | 3×3 | 网格大小（总 2880×1920） |
| COL_TILE | 8 | 碰撞格像素尺寸 |
| COL_CHUNK_GW × COL_CHUNK_GH | 120×80 | 每区块碰撞格数 |

### 预制体池

```javascript
{ buildings: [Prefab...], props: [Prefab...] }
// Prefab = { canvas, bbox, sortY, type, subtype, aiName }
```

按 worldId 持久化到 `_big_maps/{worldId}/prefabs/`，加载世界时自动恢复。

### 碰撞写入

物件碰撞跨区块正确写入：
- 物件归属按中心点决定
- 碰撞区域（底部 30-50%）遍历所有覆盖的区块独立填格

---

## 室内系统

### 生成流程（后台异步，限流 15s/次）

```
① AI 生成 fullscene（640×480 完整室内图）
② AI 提取物件层（洋红底，家具原位保留）
③ AI 提取背景层（移除家具，地板填充）
④ ImageProcessor 处理物件层 → BFS切割 → 物件列表
⑤ 生成碰撞：四周墙 + 物件底部 30%
⑥ 保存三个文件（bg.png / obj.png / meta.json）
```

### 按预制体去重

同一张建筑预制体（相同 `_sliceCanvas` 引用）共享同一个室内文件，避免重复生成。

### 存储格式

```
interiors/
├── building_0_bg.png       # 背景层（地板+墙）
├── building_0_obj.png      # 物件层（洋红底家具）
└── building_0_meta.json    # 碰撞 + 物件 bbox 列表
```

---

## 渲染引擎 (`renderer.js`)

### 室外渲染流程

```
1. 清屏
2. 计算摄像机（跟随角色，边界钳制 0 ~ mapW-vw）
3. scale × zoom transform
4. 遍历 3×3 区块：groundCanvas（含路面）
5. 接地阴影（椭圆投影）
6. 深度排序渲染（Y-Sort：物件+角色按 sortY 混合）
7. [E] 建筑交互提示
8. 碰撞格/bbox 可视化（调试模式）
9. HUD 信息栏
```

### 角色绘制

- spritesheet 帧动画（walk-left/down/up/idle-front/back/left）
- 面向右 = X 轴镜像 walk-left
- 深度缩放：`0.88 + (y/totalH) × 0.12`

---

## 持久化存储

### 存储路径

`characters/_game-assets/_big_maps/{worldId}/`

### 文件结构

```
world1/
├── map_meta.json                    # 元数据（版本、网格状态、种子、场景描述）
├── tilemap.json                     # tilemap 字符矩阵（路网布局）
├── chunk_0_0_ground.png             # 区块地面层（草地+路面合并，不透明）
├── chunk_0_0_building.png           # 区块物件层（透明背景，供 game.js Y-Sort）
├── map_data.json                    # 导出的碰撞+物件数据（含 name 字段）
├── prefabs/                         # 预制体持久化
│   ├── prefab_meta.json
│   ├── building_0.png ... building_N.png
│   └── prop_0.png ... prop_N.png
└── interiors/                       # 室内场景
    ├── building_0_bg.png
    ├── building_0_obj.png
    └── building_0_meta.json
```

### 导出格式 (`map_data.json`)

```json
{
  "version": 2,
  "mapSize": [2880, 1920],
  "chunkSize": [960, 640],
  "maxGrid": [3, 3],
  "collisionTileSize": 8,
  "collisionGridSize": [360, 240],
  "activeBounds": [0, 0, 2880, 1920],
  "spawnChunk": [1, 1],
  "spawnPos": [1440, 960],
  "objects": [{ "id", "name", "bbox", "sortY", "type", "subtype" }],
  "collision": [0,1,0,...],
  "scene": "小镇"
}
```

---

## 与游戏 (H/src/system/) 的对接

游戏 `12b-asset-loader.js` → `_loadBigMapAssets` 流程读取编辑器输出：
1. 读 `map_meta.json` → 找 ready 区块
2. 拼合 `chunk_X_Y_ground.png` → `world.backgroundImage`
3. 拼合 `chunk_X_Y_building.png`（透明背景）→ BFS 切割 → `world._buildingSlices`（Y-Sort 遮挡）
4. 读 `map_data.json` → 碰撞数据 + 物件名称（用于 NPC 对话等）
5. 跨区块物件合并（MERGE_GAP=12px）
6. `NON_BUILDING_SUBTYPES`（tree/vending_machine/lamp 等）过滤非建筑物件，避免触发室内转场

---

## 限流策略

AI 公共服务限制 5 次/分钟：
- 室内生成首次延迟 15 秒冷却
- 每次 API 调用间隔 15 秒
- 失败后同样等待 15 秒再尝试下一个
- 按预制体去重减少总调用次数

---

## 技术要点总结

| 特性 | 实现方式 |
|------|----------|
| 模块加载 | Tauri IPC 读 8 个文件 → Blob URL → dynamic import |
| 模块架构 | 工厂模式（MapGenerator/ChunkManager），依赖注入 |
| 素材生成 | AI 生成白底素材图一次 → BFS 切割为预制体池复用 |
| 物件命名 | AI 视觉识别（拼编号网格图发给 LLM）→ 中文名称 |
| 地面铺设 | 本地瓦片 + tilemap 字符矩阵（跨区块无缝，无 AI 调用） |
| 路网生成 | 代码算法（种子确定性十字+支路），渲染在 groundCanvas 中 |
| 语义布局 | 16 类 subtype 规则撒点 + 像素避路 + 区块边界检查 |
| 室内系统 | AI 三步流水线（fullscene→物件→背景），异步限流，按预制体去重 |
| 碰撞系统 | 8px 粒度网格 + 物件底部 30% 策略 + 四周墙 |
| 深度遮挡 | Y-Sort 排序渲染（物件+角色混合），sortY = bbox 底部 85% |
| 持久化 | PNG 图片 + JSON 元数据，tilemap.json 恢复路网 |
| 相机系统 | 边界钳制（0 ~ mapW-vw）+ 缩放 + 平移限制 |
| 向后兼容 | 旧 adapter 可用内置 fallback（Placement/Prompts 内嵌） |
