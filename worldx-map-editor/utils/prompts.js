/**
 * prompts.js — AI Prompt 模板与主题预设
 *
 * 纯数据 + 纯函数模块（无 API 调用），供 map-generator 使用。
 * 包含：主题调色板、各类 prompt 构建函数。
 */

// ══════════════════════════════════════════════════════════════
// 主题预设
// ══════════════════════════════════════════════════════════════

// 主题调色板与物件配置（根据场景描述关键词匹配）
export const THEME_PRESETS = [
  {
    keys: ['地狱', 'hell', 'inferno', 'demon', '恶魔', '炼狱', 'underworld', '冥界', 'abyss', '深渊'],
    palette: [
      `- Lava ground: #8b1a00 (base), #c03000 (highlight), #5a0a00 (shadow)`,
      `- Obsidian/Dark stone: #1a1a2e (base), #2e2e4e (highlight), #0a0a18 (shadow)`,
      `- Hellstone wall: #6b2010 (base), #8b3020 (highlight), #4a1008 (shadow)`,
      `- Bone/Ash path: #c8a880 (base), #e0c898 (highlight), #a08860 (shadow)`,
      `- Lava river: #ff4400 (base), #ff6600 (highlight), #cc2200 (shadow)`,
      `- Sulfur/Ash ground: #3a2a10 (base), #4a3a18 (highlight), #2a1a08 (shadow)`,
    ],
    texture: [
      `- Ground: cracked lava rock with glowing orange cracks (#ff4400) on dark base`,
      `- Walls: rough obsidian blocks with faint ember glow on edges`,
      `- Path: crushed bone fragments and ash on dark stone`,
    ],
    objects: `demon towers, hellfire altars, bone pillars, lava pools, cursed skulls, iron cages, obsidian spires, molten rock formations, chains, hellhound kennels`,
    buildings: `demonic fortresses, bone temples, lava forges, soul prisons, skull shrines`,
    ground: `cracked volcanic rock, ash fields, rivers of lava`,
  },
  {
    keys: ['雪地', 'snow', 'ice', '冰', '冰雪', 'frozen', '寒冰', 'tundra', '冻原', 'winter', '冬天', '北极', 'arctic'],
    palette: [
      `- Snow: #e8f0f8 (base), #ffffff (highlight), #c0ccd8 (shadow)`,
      `- Ice: #a0c8e0 (base), #c0e0f0 (highlight), #7090b0 (shadow)`,
      `- Frozen stone: #7090a8 (base), #90aac0 (highlight), #506880 (shadow)`,
      `- Ice path: #b0d4e8 (base), #d0eafc (highlight), #88b0c8 (shadow)`,
      `- Dark pine wood: #3a5030 (base), #4a6040 (highlight), #2a3820 (shadow)`,
      `- Frozen dirt: #8090a0 (base), #98a8b8 (highlight), #607080 (shadow)`,
    ],
    texture: [
      `- Ground: snow with small blue-tinted shadow dips and sparkle pixels (#ffffff)`,
      `- Ice: smooth flat surface with faint crack lines in #7090b0`,
      `- Stone: frost-covered blocks with white pixel edges`,
    ],
    objects: `frozen pine trees, snowmen, icicle clusters, ice crystals, snow-covered rocks, frozen ponds, sleds, fur-clad merchant stalls, snow lanterns`,
    buildings: `log cabins with snow-covered roofs, ice towers, frozen shrines, igloo-style storage`,
    ground: `snow fields, frozen lakes, ice plains`,
  },
  {
    keys: ['沙漠', 'desert', 'sand', '沙', '荒漠', 'oasis', '绿洲', 'pyramid', '金字塔', 'egypt', '埃及'],
    palette: [
      `- Sand: #d4a855 (base), #e8c070 (highlight), #b08838 (shadow)`,
      `- Sandstone wall: #c89848 (base), #ddb060 (highlight), #a07830 (shadow)`,
      `- Desert rock: #b08040 (base), #c89858 (highlight), #886020 (shadow)`,
      `- Oasis water: #3090c0 (base), #40b0e0 (highlight), #206890 (shadow)`,
      `- Dry clay path: #c09858 (base), #d8b070 (highlight), #a07840 (shadow)`,
      `- Cactus green: #3a7030 (base), #4a8838 (highlight), #285020 (shadow)`,
    ],
    texture: [
      `- Ground: smooth sand with subtle ripple dashes in slightly darker tone`,
      `- Stone: sandstone blocks with horizontal layering lines`,
      `- Path: packed sand with occasional pebble pixel noise`,
    ],
    objects: `cacti, sand dunes, oasis palms, clay pots, desert tents, camel hitching posts, sun-bleached bones, stone ruins, scarabs, torches`,
    buildings: `sandstone temples, desert merchant tents, ancient pyramids, oasis trading posts`,
    ground: `sand dunes, rocky outcrops, dry riverbeds`,
  },
  {
    keys: ['森林', 'forest', 'jungle', '丛林', '古森', 'woodland', '树林', '幽林', 'ancient forest', 'enchanted'],
    palette: [
      `- Deep grass: #2a6028 (base), #3a7838 (highlight), #1a4818 (shadow)`,
      `- Moss stone: #4a6840 (base), #5a7850 (highlight), #3a5030 (shadow)`,
      `- Dark wood: #4a3018 (base), #604028 (highlight), #342010 (shadow)`,
      `- Forest path: #5a4828 (base), #6a5838 (highlight), #3a3018 (shadow)`,
      `- Fern/Bush: #1e5a1e (base), #2e7a2e (highlight), #0e3a0e (shadow)`,
      `- Ancient stone: #607060 (base), #708070 (highlight), #485048 (shadow)`,
    ],
    texture: [
      `- Ground: dense layered grass with darker green undergrowth patches`,
      `- Stone: moss-covered blocks with green tint on upper edges`,
      `- Path: leaf litter and exposed roots on dark soil`,
    ],
    objects: `ancient trees, giant mushrooms, mossy ruins, fallen logs, forest shrines, hanging vines, fireflies (glow pixel), stone idols, wild berry bushes, rabbit burrows`,
    buildings: `treehouse platforms, druid circles, overgrown stone temples, ranger outposts`,
    ground: `dense forest floor, moss patches, forest clearings`,
  },
  {
    keys: ['海边', 'beach', 'ocean', '海洋', '港口', 'port', 'harbor', '码头', 'pirate', '海盗', 'coastal', '海岸'],
    palette: [
      `- Sand: #d4b870 (base), #e8d088 (highlight), #b09850 (shadow)`,
      `- Ocean water: #2070c0 (base), #3090e0 (highlight), #185090 (shadow)`,
      `- Wet sand: #c0a060 (base), #d0b078 (highlight), #a08040 (shadow)`,
      `- Driftwood: #8b6a40 (base), #a07848 (highlight), #6a4a28 (shadow)`,
      `- Stone dock: #7080a0 (base), #8898b8 (highlight), #586078 (shadow)`,
      `- Seafoam: #c0e8f0 (base), #e0f8ff (highlight), #90c8d8 (shadow)`,
    ],
    texture: [
      `- Sand: smooth with scattered shell pixel dots and tide line ripples`,
      `- Water: horizontal wave lines alternating base and highlight colors`,
      `- Dock: weathered plank boards with vertical grain lines`,
    ],
    objects: `palm trees, seashells, boat anchors, fishing nets, treasure chests, crabs, barrels of rum, docked boats, lighthouses, coral formations`,
    buildings: `pirate taverns, fishing shacks, lighthouse towers, dock warehouses, captain's quarters`,
    ground: `sandy beach, ocean shallows, rocky shoreline`,
  },
  {
    keys: ['城市', 'city', '都市', 'urban', '街道', 'street', '现代', 'modern', '科技', 'tech', 'cyberpunk', '赛博'],
    palette: [
      `- Concrete: #909090 (base), #a8a8a8 (highlight), #707070 (shadow)`,
      `- Asphalt: #505060 (base), #686878 (highlight), #383848 (shadow)`,
      `- Brick: #a05038 (base), #b86048 (highlight), #803820 (shadow)`,
      `- Glass/Metal: #7090b0 (base), #90b0d0 (highlight), #507090 (shadow)`,
      `- Road marking: #e0d060 (base), #f0e070 (highlight), #c0b040 (shadow)`,
      `- Neon accent: #00ffcc (base), #80ffe0 (highlight), #00cc99 (shadow)`,
    ],
    texture: [
      `- Pavement: regular grid of concrete slabs with thin dark grout lines`,
      `- Asphalt road: flat dark surface with white/yellow dashed lane markings`,
      `- Brick: staggered rectangular blocks with mortar lines`,
    ],
    objects: `street lamps, trash cans, benches, manhole covers, vending machines, newspaper stands, fire hydrants, traffic cones, bikes`,
    buildings: `apartment blocks, shops with awnings, office towers, parking garages`,
    ground: `paved streets, sidewalks, plazas`,
  },
  {
    keys: ['魔法', 'magic', '魔幻', 'fantasy', '奇幻', 'arcane', '秘法', 'wizard', '巫师', '法师', 'mystical', '神秘'],
    palette: [
      `- Arcane ground: #1a1040 (base), #2a2060 (highlight), #100830 (shadow)`,
      `- Crystal: #8060e0 (base), #a080ff (highlight), #6040b0 (shadow)`,
      `- Glowing stone: #4040a0 (base), #5050c0 (highlight), #303080 (shadow)`,
      `- Magic path: #5030a0 (base), #6840c0 (highlight), #381880 (shadow)`,
      `- Enchanted wood: #3a2060 (base), #4a3080 (highlight), #280e48 (shadow)`,
      `- Rune glow: #e080ff (base), #f0a0ff (highlight), #c060e0 (shadow)`,
    ],
    texture: [
      `- Ground: dark stone with glowing rune cracks emitting purple/blue light`,
      `- Crystal: faceted gem surfaces with star-shaped glint pixels (#ffffff)`,
      `- Path: floating magical stones with glow halo pixels around edges`,
    ],
    objects: `crystal formations, magic rune stones, floating orbs, arcane bookshelves, potion stands, spell circle markings, enchanted trees, mana fountains, spell tomes`,
    buildings: `wizard towers, arcane libraries, crystal observatories, enchanter's workshops`,
    ground: `arcane stone plaza, floating platforms, rune-inscribed ground`,
  },
  {
    keys: ['墓地', 'graveyard', 'cemetery', '坟场', '鬼', 'ghost', 'haunted', '幽灵', 'undead', '亡灵', 'zombie', '僵尸', 'horror', '恐怖'],
    palette: [
      `- Dead grass: #3a4830 (base), #4a5838 (highlight), #2a3820 (shadow)`,
      `- Grave stone: #7a8080 (base), #9098a0 (highlight), #5a6068 (shadow)`,
      `- Dark soil: #2a2018 (base), #3a3028 (highlight), #1a1010 (shadow)`,
      `- Mist/Fog: #c0c8d0 (base), #d8e0e8 (highlight), #a0a8b0 (shadow)`,
      `- Dead wood: #4a3828 (base), #5a4838 (highlight), #3a2818 (shadow)`,
      `- Eerie glow: #80ff80 (base), #a0ffa0 (highlight), #60cc60 (shadow)`,
    ],
    texture: [
      `- Ground: patchy dead grass with bare dark soil spots and small pebbles`,
      `- Grave stone: weathered rough surface with horizontal crack lines`,
      `- Path: muddy dark soil with footprint-like indentations`,
    ],
    objects: `gravestones, crypts, dead trees, iron fences, will-o-wisps (glow pixels), coffins, skulls, ravens, withered flowers, lanterns`,
    buildings: `haunted manor houses, chapels, mausoleums, bone altars, vampire castles`,
    ground: `overgrown graveyard, fog patches, muddy paths`,
  },
];

// 默认小镇主题（兜底）
export const THEME_DEFAULT = {
  palette: [
    `- Grass: #4a8c3f (base), #5aaa4c (highlight), #3a6e30 (shadow)`,
    `- Dirt/Path: #8b6340 (base), #a07848 (highlight), #6b4a28 (shadow)`,
    `- Wood floor: #c8853a (base), #e0a050 (highlight), #a06020 (shadow)`,
    `- Wood wall: #8b5e2a (base), #a07038 (highlight), #6a4418 (shadow)`,
    `- Stone wall: #8090a0 (base), #98aab8 (highlight), #607080 (shadow)`,
    `- Stone path: #a0a8b0 (base), #b8c0c8 (highlight), #808890 (shadow)`,
    `- Roof/Eave: #c05020 (base), #d86030 (highlight), #903810 (shadow)`,
  ],
  texture: [
    `- Grass: small #3a6e30 pixel dots/dashes scattered on #4a8c3f base`,
    `- Wood floor: thin vertical lines alternating base and highlight`,
    `- Stone: irregular 4-8px blocks with 1px dark grout lines`,
    `- Dirt: irregular light/dark pixel noise on base color`,
  ],
  objects: `trees (full canopy + trunk), rocks, wells, barrels, fences, lamp posts, flower beds, crates`,
  buildings: `cottage, tavern, shop, barn, tower`,
  ground: `grass fields, dirt paths`,
};

// ══════════════════════════════════════════════════════════════
// 主题匹配
// ══════════════════════════════════════════════════════════════

/**
 * 根据场景描述匹配主题预设
 */
export function getThemePreset(desc) {
  if (!desc) return THEME_DEFAULT;
  const lower = desc.toLowerCase();
  for (const preset of THEME_PRESETS) {
    if (preset.keys.some(k => lower.includes(k.toLowerCase()))) {
      return preset;
    }
  }
  return THEME_DEFAULT;
}

/**
 * 判断是否为默认小镇主题（未匹配到任何特定主题预设）
 * 默认主题直接用本地草地瓦片，不触发 AI 瓦片生成
 */
export function isDefaultTheme(desc) {
  if (!desc) return true;
  const lower = desc.toLowerCase();
  return !THEME_PRESETS.some(preset =>
    preset.keys.some(k => lower.includes(k.toLowerCase()))
  );
}

/**
 * 动态生成艺术风格描述（根据主题调整调色板）
 */
export function buildArtStyle(desc) {
  const theme = getThemePreset(desc);
  return [
    `=== ART STYLE (MANDATORY — MUST BE CONSISTENT ACROSS ALL TILES) ===`,
    `You MUST follow this EXACT pixel art style with NO deviation:`,
    ``,
    `PIXEL STYLE:`,
    `- 16-bit RPG pixel art aesthetic`,
    `- Front-facing flat view — objects face the camera directly, axis-aligned`,
    `- DO NOT use isometric perspective, DO NOT rotate or tilt objects`,
    `- All objects must appear "square" and straight — edges should be horizontal/vertical`,
    `- Every element has a clear 1-2px dark outline`,
    `- Clean, crisp pixels — absolutely NO anti-aliasing, NO blurring, NO gradients`,
    `- Consistent light source from top-left`,
    ``,
    `MANDATORY COLOR PALETTE for this theme (use ONLY these colors):`,
    ...theme.palette,
    ``,
    `TEXTURE RULES:`,
    ...theme.texture,
    ``,
    `CRITICAL: Strictly follow this theme palette. Do NOT default to green grass / brown wood village colors unless the theme calls for it.`,
  ].join('\n');
}

// ══════════════════════════════════════════════════════════════
// Prompt 构建函数
// ══════════════════════════════════════════════════════════════

export function buildObjectExtractPrompt(desc) {
  return [
    `Based on the provided complete scene image, extract ONLY the freestanding furniture items, keeping them at their EXACT original positions.`,
    ``,
    `=== YOUR TASK ===`,
    `- Keep every furniture item at the EXACT same position, size, and scale as in the original scene`,
    `- Replace EVERYTHING else with PURE MAGENTA #FF00FF (R=255, G=0, B=255)`,
    `- The objects must NOT be moved, resized, rotated, or rearranged in any way`,
    ``,
    `=== CRITICAL: BACKGROUND COLOR IS #FF00FF (MAGENTA) — NOT WHITE, NOT BLACK ===`,
    `The background fill color MUST be exactly #FF00FF (pure magenta, R=255 G=0 B=255).`,
    `This is a chroma-key color used for automated extraction. Any deviation will break the pipeline.`,
    `NEVER use white, grey, black, or any other color for the background.`,
    ``,
    `=== WHAT TO KEEP (at original position) ===`,
    `- ONLY freestanding movable furniture: tables, chairs, benches, shelves, cabinets, beds, large chests`,
    `- Significant standalone objects: large barrels, large crates, bookshelves, fireplaces (the fireplace body only, not its wall surround)`,
    `- Each kept item must be clearly a STANDALONE object that could be physically picked up and moved`,
    ``,
    `=== WHAT TO REMOVE — replace with #FF00FF magenta ===`,
    `- ALL walls (stone walls, brick walls, wooden walls, any wall material) — MUST be #FF00FF`,
    `- ALL floor/ground textures (stone, wood planks, carpet, dirt, tiles, grass) — MUST be #FF00FF`,
    `- ALL structural elements: door frames, window frames, pillars, foundations, fences, railings`,
    `- ALL architectural features that are part of the building structure`,
    `- Wells, fountains attached to the ground, any object that is BUILT INTO the structure`,
    `- ALL floor shadows and ground shadows beneath objects — replace with #FF00FF`,
    ``,
    `=== CRITICAL RULE: NO MAGENTA IN OBJECTS ===`,
    `The kept furniture objects MUST NOT contain any magenta (#FF00FF) pixels.`,
    `If any furniture pixel is close to magenta, shift its color slightly (e.g., add 1 to green channel).`,
    ``,
    `=== RULES ===`,
    `- Object positions are FIXED — do NOT rearrange or sort them`,
    `- Background must be pure flat #FF00FF everywhere except the furniture items`,
    `- Preserve pixel art style, outlines, and colors of every kept object exactly`,
    `- Canvas size: 960x640 pixels`,
    ``,
    `Output: 960x640 PNG, only freestanding furniture at original positions on pure #FF00FF magenta background.`,
  ].join('\n');
}

export function buildBackgroundExtractPrompt(desc) {
  return [
    `Based on the provided complete scene image, remove ALL furniture and movable objects, leaving ONLY the base scene structure.`,
    ``,
    `=== YOUR TASK ===`,
    `- Remove all furniture, objects, and items from the scene (tables, chairs, shelves, barrels, chests, lamps, decorations, trees, rocks, wells, etc.)`,
    `- Keep ONLY: building walls, structural elements, fixed architectural features, interior floor textures, stone paths/roads`,
    `- Fill the areas where outdoor objects (trees, rocks) were removed with pure white #FFFFFF`,
    `- Fill the areas where indoor furniture was removed with the matching floor texture (wood planks, stone tiles)`,
    ``,
    `=== RULES ===`,
    `- ALL outdoor grass/dirt/unpaved ground → pure white #FFFFFF (same as original)`,
    `- Building interiors: fill removed furniture areas with matching floor texture`,
    `- Wall structures and architectural elements MUST be preserved exactly`,
    `- No floating shadows or artifacts from removed objects`,
    `- Maintain the same pixel art style, perspective, and lighting`,
    `- Canvas size: 960x640 pixels`,
    ``,
    `Output: 960x640 PNG, scene with only structural elements (building walls + floors + paths), no furniture or outdoor objects.`,
  ].join('\n');
}

/**
 * 预制体素材库 Prompt：生成室外场景组件图，背景纯白 #FFFFFF
 */
export function buildTileModeScenePrompt(desc) {
  const theme = getThemePreset(desc);
  return [
    `You are creating a top-down RPG pixel art ASSET SHEET: isolated buildings and outdoor objects on a pure white background.`,
    `These assets will be cut out individually and placed on a map by code.`,
    ``,
    buildArtStyle(desc),
    ``,
    `Theme: ${desc}`,
    `Canvas: 960x640 pixels.`,
    ``,
    `=== IMPORTANT: FOLLOW THE THEME STRICTLY ===`,
    `The scene theme is "${desc}". Every building, object, and color MUST match this theme.`,
    `Do NOT default to generic green meadow / brown village aesthetics unless the theme calls for it.`,
    ``,
    `=== VIEW ANGLE (CRITICAL) ===`,
    `- Front-facing RPG view — objects face the camera directly, NOT isometric, NOT rotated`,
    `- Buildings: show the front wall facing the player (south-facing), with roof visible above`,
    `- Objects: draw them STRAIGHT and SQUARE — vending machines, trash cans, etc. should face forward`,
    `- DO NOT tilt, rotate, or use any diagonal/isometric angle on any object`,
    `- All edges of objects should be strictly horizontal or vertical (axis-aligned)`,
    `- NO interior visible — outside view of the building only`,
    ``,
    `=== CRITICAL: BACKGROUND COLOR IS PURE WHITE #FFFFFF ===`,
    `ALL background space between objects MUST be pure white #FFFFFF.`,
    `This white background will be removed automatically — keep it absolutely flat and pure (R=255, G=255, B=255).`,
    `DO NOT add shadows on the white background. Object drop-shadows are OK if they are part of the sprite.`,
    ``,
    `=== WHAT TO DRAW ===`,
    `- 1-2 complete buildings fitting the theme: ${theme.buildings}`,
    `  Each building must have: visible roof + south-facing front wall + door + optional windows`,
    `  Buildings must be STANDALONE — not touching each other or the canvas edge`,
    `- 4-8 outdoor standalone objects spread across the canvas matching the theme:`,
    `  ${theme.objects}`,
    ``,
    `=== SPACING RULES ===`,
    `- Every object must have at least 20px of white space on all sides`,
    `- Keep all objects at least 50px away from canvas edges`,
    `- Objects must NOT touch or overlap each other`,
    `- Leave objects clearly separated so they can be cut out individually`,
    ``,
    `Output: 960x640 PNG. Isolated theme-appropriate buildings + objects, all on pure white #FFFFFF background, well-spaced.`,
  ].join('\n');
}

/**
 * 预制体素材库 Prompt（带边缘约束，用于多次生成时风格统一）
 */
export function buildTileModeScenePromptWithConstraint(desc, neighborDirs) {
  const theme = getThemePreset(desc);
  const edgeList = neighborDirs.map(dir => ({
    left: 'LEFT edge', right: 'RIGHT edge', up: 'TOP edge', down: 'BOTTOM edge',
  }[dir])).filter(Boolean).join(', ');

  return [
    `You are creating a top-down RPG pixel art ASSET SHEET: isolated buildings and outdoor objects on a pure white background.`,
    `Match the art style and theme of the reference edge strips shown.`,
    ``,
    buildArtStyle(desc),
    ``,
    `Theme: ${desc}`,
    `Canvas: 960x640 pixels.`,
    ``,
    `=== IMPORTANT: FOLLOW THE THEME STRICTLY ===`,
    `The scene theme is "${desc}". Every building, object, and color MUST match this theme.`,
    `Do NOT default to generic green meadow / brown village aesthetics unless the theme calls for it.`,
    ``,
    `=== VIEW ANGLE (CRITICAL) ===`,
    `- Front-facing RPG view — objects face the camera directly, NOT isometric, NOT rotated`,
    `- Buildings: front wall facing player with roof above, drawn STRAIGHT (no tilt)`,
    `- All objects must be axis-aligned (square edges, no diagonal perspective)`,
    `- NO interior visible — outside view only`,
    ``,
    `=== CRITICAL: BACKGROUND COLOR IS PURE WHITE #FFFFFF ===`,
    `ALL background space MUST be pure white #FFFFFF (no texture, no noise).`,
    ``,
    `=== STYLE CONSISTENCY ===`,
    `Match the pixel art style, color palette, and object types visible in the reference edges: ${edgeList}`,
    `Theme-appropriate objects for this scene: ${theme.objects}`,
    ``,
    `=== SPACING RULES ===`,
    `- Every object must have at least 20px of white space on all sides`,
    `- Keep all objects at least 50px away from canvas edges`,
    `- Objects must NOT touch or overlap each other`,
    ``,
    `Output: 960x640 PNG. Isolated theme-appropriate buildings + objects on pure white #FFFFFF background, well-spaced.`,
  ].join('\n');
}

/**
 * 室内 fullscene Prompt：640×480，完整室内场景
 */
export function buildInteriorPrompt(desc) {
  const theme = getThemePreset(desc);
  const interiorFurniture = desc && (
    desc.includes('地狱') || desc.includes('hell') || desc.includes('demon')
      ? `bone altars, iron torture racks, hellfire braziers, chains, skull decorations, obsidian furniture, dark grimoires`
      : desc.includes('雪') || desc.includes('snow') || desc.includes('ice')
        ? `fur rugs, wooden fireplace, fur-covered beds, hunting trophies, dried herb bundles, warm candlesticks`
        : desc.includes('沙漠') || desc.includes('desert')
          ? `clay pots, woven rugs, low wooden tables, hanging lanterns, sand jars, merchant scales, treasure chests`
          : desc.includes('魔法') || desc.includes('magic') || desc.includes('wizard')
            ? `arcane bookshelves, crystal ball stands, potion racks, spell tables, enchanted chests, magical glowing orbs`
            : desc.includes('墓地') || desc.includes('grave') || desc.includes('haunted')
              ? `dusty shelves, old coffins, candelabras, cracked mirrors, cobwebs, cursed tomes, bone piles`
              : `tables, chairs, beds, shelves, chests, fireplace, rugs, bookshelves`
  );
  return [
    `You are creating a top-down RPG pixel art INTERIOR scene for a building in a "${desc}" themed world.`,
    ``,
    buildArtStyle(desc),
    ``,
    `Canvas: 640x480 pixels.`,
    ``,
    `=== IMPORTANT: THEME IS "${desc}" ===`,
    `All interior elements MUST match the theme. Do NOT generate a generic cozy cottage interior.`,
    ``,
    `=== VIEW ANGLE ===`,
    `- Front-facing RPG interior view — furniture and objects face the camera directly`,
    `- All furniture edges should be horizontal/vertical (axis-aligned, no tilt)`,
    `- NO roof visible — the player is INSIDE the building`,
    `- Show the floor, walls, and furniture`,
    ``,
    `=== SCENE CONTENT ===`,
    `- Floor: theme-appropriate texture covering the ENTIRE canvas (no gaps, no white areas)`,
    `- Top wall strip (top 40-60px): interior north wall with theme-appropriate decoration`,
    `- Left & right walls (thin strips ~20px): theme-appropriate material`,
    `- Furniture placed naturally: ${interiorFurniture}`,
    `- A door opening at BOTTOM CENTER (~60px wide) as the exit`,
    ``,
    `=== CRITICAL ===`,
    `- The floor texture must fill the entire canvas — NO white or empty areas inside the room`,
    `- Every object has 1-2px dark outline, lighting appropriate to the theme`,
    ``,
    `Output: 640x480 PNG, complete themed indoor scene, floor fills entire canvas.`,
  ].join('\n');
}

/**
 * 室内物件提取 Prompt：原位保留家具，其余替换为洋红
 */
export function buildInteriorObjectPrompt() {
  return [
    `You are given an interior scene image. Your task: extract the freestanding furniture by keeping them at their EXACT original positions.`,
    ``,
    `=== CRITICAL POSITIONING RULE ===`,
    `Every kept furniture item MUST remain at its EXACT original pixel position — do NOT move, resize, rotate, or rearrange anything.`,
    `The output canvas size is the same as the input (640x480). Pixel coordinates must not shift.`,
    ``,
    `=== BACKGROUND REPLACEMENT ===`,
    `Replace EVERYTHING that is NOT a freestanding furniture item with PURE MAGENTA #FF00FF (R=255, G=0, B=255).`,
    `This includes: floor textures, carpets, rugs, walls, door frames, window frames, shadows, and any structural elements.`,
    ``,
    `=== WHAT TO KEEP at original position ===`,
    `- Freestanding movable furniture: tables, chairs, beds, bookshelves, cabinets, chests, barrels, lamps, fireplaces (body only)`,
    `- Each kept item must be a clearly standalone object`,
    ``,
    `=== NO MAGENTA IN OBJECTS ===`,
    `Kept furniture pixels must NOT contain magenta (#FF00FF). Shift slightly if needed.`,
    ``,
    `Output: 640x480 PNG. Furniture at EXACT original positions. Pure #FF00FF everywhere else.`,
  ].join('\n');
}

/**
 * 室内背景提取 Prompt：移除家具，保留地板+墙
 */
export function buildInteriorBackgroundPrompt() {
  return [
    `You are given an interior scene image. Your task: remove all freestanding furniture and fill those areas with the floor texture.`,
    ``,
    `=== YOUR TASK ===`,
    `- Remove all freestanding furniture: tables, chairs, beds, shelves, chests, barrels, lamps, fireplaces`,
    `- Fill every removed area with the MATCHING floor texture that would be underneath (wood planks, stone tiles, etc.)`,
    `- The result should look like the same room, but empty — with a clean continuous floor`,
    ``,
    `=== WHAT TO KEEP ===`,
    `- ALL floor textures, carpets, and rugs (these are background)`,
    `- ALL wall structures (top wall, left/right walls)`,
    `- Door frames, window frames, and all architectural elements`,
    ``,
    `=== CRITICAL ===`,
    `- Do NOT add any white areas — the floor must fill the entire canvas`,
    `- Maintain exact pixel art style, lighting, and perspective`,
    `- Canvas size stays 640x480`,
    ``,
    `Output: 640x480 PNG, empty room with clean floor, walls preserved, no furniture.`,
  ].join('\n');
}

/**
 * 主题瓦片素材表 Prompt
 */
export function buildTilesetPrompt(desc) {
  const theme = getThemePreset(desc);
  return [
    `You are creating a 256x256 pixel art TILESET SHEET for a top-down RPG game.`,
    `The reference image shows the EXACT pixel art style and 32×32 grid format you must follow.`,
    ``,
    `=== REFERENCE IMAGE ===`,
    `The provided reference image is a grass tileset (TX Tileset Grass.png).`,
    `Use it ONLY as a reference for: pixel density, tile size (32×32 px), grid layout, outline style, and level of detail.`,
    `Do NOT copy the green grass colors — replace ALL colors with theme-appropriate ones.`,
    ``,
    `=== THEME ===`,
    `Theme: "${desc}"`,
    `Every tile MUST visually match this theme. Do NOT generate green grass.`,
    ``,
    `=== MANDATORY COLOR PALETTE ===`,
    ...theme.palette,
    ``,
    `=== SHEET LAYOUT (CRITICAL — MUST MATCH EXACTLY) ===`,
    `- Canvas: exactly 256×256 pixels`,
    `- Grid: 8 columns × 8 rows of 32×32 tiles`,
    `- Row 0 (top): 8 ground base tiles — slight color variation only, same texture`,
    `- Row 1: 8 ground tiles — slightly different texture variation (still clean)`,
    `- Row 2: 8 ground tiles with sparse decorative details (small rocks, cracks, embers, bones, etc.)`,
    `- Row 3: 8 ground tiles with moderate details`,
    `- Row 4: 8 PATH tiles — theme-appropriate walkable path surface (ash road, bone path, ice path, sand path, etc.)`,
    `- Row 5: 8 PATH tiles — slight variation, more worn/weathered look`,
    `- Row 6-7: 16 transition/edge tiles (ground-to-path transitions, optional)`,
    ``,
    `=== TILE RULES (CRITICAL) ===`,
    `- Each 32×32 tile must be SEAMLESSLY tileable — when placed side by side, left edge MUST perfectly match right edge, top MUST match bottom`,
    `- Every tile fills the full 32×32 area with NO border or edge outline`,
    `- DO NOT draw any dark outlines or dark borders at the edges of tiles`,
    `- DO NOT draw grid patterns, brick/stone block outlines, or mortar lines that go all the way to tile edges`,
    `- Keep the 2-3px outer border zone of each tile filled with the ground base color (no dark lines near edges)`,
    `- Interior details are fine, but ALL 4 edges must be smooth continuous base color so tiles blend seamlessly`,
    `- Consistent lighting: light source from top-left`,
    `- NO white space between tiles, NO grid lines, NO visible seams when tiled`,
    `- Pixel art only — NO anti-aliasing, NO blurring, NO gradients`,
    ``,
    `=== GROUND STYLE ===`,
    `Ground texture: ${theme.texture[0] || 'theme-appropriate ground texture'}`,
    `Path style: theme-appropriate path for "${desc}" (e.g., cracked lava for hell, packed ice for snow, dry sand for desert)`,
    ``,
    `Output: exactly 256×256 PNG tileset sheet, 8×8 grid of 32×32 seamless tiles, theme="${desc}".`,
  ].join('\n');
}

/**
 * 单类瓦片 Prompt（用于分类瓦片生成）
 */
export function buildSingleCategoryTilePrompt(desc, category) {
  return [
    `Generate EXACTLY a 128x128 pixel image containing 4 tiles arranged in a 2×2 grid.`,
    `Each tile is 64×64 pixels. The image MUST be exactly 128×128 pixels total.`,
    ``,
    `All 4 tiles are: ${desc}`,
    `Category: ${category}`,
    ``,
    `Rules:`,
    `- Top-down RPG view, pixel art style`,
    `- Each 64×64 tile must be seamlessly tileable`,
    `- All 4 tiles are the SAME type with subtle variation (different texture detail)`,
    `- Fill every pixel completely — NO transparency, NO white/blank areas`,
    `- NO outlines or borders between the 4 tiles`,
    `- The entire 128×128 image should look like one continuous surface when tiles are placed together`,
    ``,
    `Output: exactly 128×128 PNG pixel art, 2×2 grid of 64×64 seamless tiles.`,
  ].join('\n');
}

/**
 * Tilemap 布局 Prompt
 */
export function buildTilemapPrompt(sceneDesc, cols, rows) {
  const total = cols * rows;
  return [
    `Generate a ${cols}x${rows} tile layout for a "${sceneDesc}" themed RPG map.`,
    ``,
    `Characters: G=ground, D=decorated ground, P=road, E=road edge`,
    ``,
    `Rules:`,
    `- Roads(P) are thin paths, only 1 cell wide, forming a simple cross or L shape`,
    `- Road edges(E): 1 cell on each side of P. So a road looks like: G-E-P-E-G`,
    `- Roads should only be 1-2 simple paths, NOT a grid of many roads`,
    `- D scattered in patches, about 15% of total`,
    `- Most of the map (70%+) should be G`,
    `- Border 1 cell = all G`,
    `- Total P cells should be less than 5% of the map`,
    ``,
    `Return EXACTLY ${total} characters in a SINGLE line, no spaces, only GDPE:`,
  ].join('\n');
}

/**
 * Tilemap 参考图布局 Prompt
 */
export function buildTilemapFromReferencePrompt(sceneDesc, refHasImage, cols, rows) {
  return [
    refHasImage
      ? `Look at this top-down game map reference image. Based on what you see, create a ${cols}×${rows} tile layout grid.`
      : `Design a ${cols}×${rows} tile layout grid for a "${sceneDesc}" themed top-down RPG map.`,
    ``,
    `Characters: G=ground, D=decorated ground, P=road, E=road edge`,
    ``,
    `Rules:`,
    `- Roads(P) are thin, only 1 cell wide, forming simple paths (cross or L shape)`,
    `- Each side of a road P has 1 cell of E (edge). So: G-E-P-E-G`,
    `- Keep roads minimal: only 1-2 paths total, NOT a grid`,
    `- D = scattered patches of decorated ground, about 15%`,
    `- G = most of the map (70%+)`,
    `- Total P should be less than 5%`,
    `- Border 1 cell = all G`,
    ``,
    `Return EXACTLY ${cols * rows} characters in a SINGLE line, no spaces, only GDPE:`,
  ].join('\n');
}

/**
 * 瓦片描述生成 Prompt
 */
export function buildTileDescriptionPrompt(sceneDesc) {
  return [
    `For a "${sceneDesc}" themed top-down RPG game map, describe what each tile type should look like.`,
    `Return EXACTLY 4 lines, each line is a short visual description (max 15 words):`,
    `Line 1: Ground tile (basic walkable surface)`,
    `Line 2: Decorated ground tile (ground with details/debris/cracks)`,
    `Line 3: Road/path tile (main road surface, must be VERY different color from ground)`,
    `Line 4: Sidewalk tile (pedestrian area between road and ground)`,
    ``,
    `Example for "neon city":`,
    `dark gray concrete pavement with subtle grid lines`,
    `cracked concrete with glowing cyan neon cracks and debris`,
    `black asphalt road with bright yellow dashed center line`,
    `light gray stone tiles with cyan neon strip edges`,
    ``,
    `Now for "${sceneDesc}":`,
  ].join('\n');
}

/**
 * 完整地面图 Prompt
 */
export function buildFullGroundImagePrompt(sceneDesc, roadDesc) {
  return [
    `Create a top-down RPG game ground/terrain map image.`,
    `Theme: "${sceneDesc}"`,
    ``,
    `The image shows a COMPLETE bird's-eye view of the ground surface of a ${sceneDesc} area.`,
    `${roadDesc}`,
    ``,
    `Requirements:`,
    `- Pure top-down view (directly from above), NO perspective, NO 3D`,
    `- Show ONLY the ground/floor surface — NO buildings, NO objects, NO characters`,
    `- Roads should be clearly DARKER than the surrounding ground (high contrast)`,
    `- Roads have lane markings, sidewalks on both sides`,
    `- Non-road areas have natural ground texture (concrete, grass, tiles, etc.) fitting the theme`,
    `- The entire image must be filled with ground texture — NO empty/white/black areas`,
    `- Pixel art style, clean and crisp`,
    `- Image should work as a seamless game map background`,
    ``,
    `Output: a single image showing the complete ground map from above.`,
  ].join('\n');
}

/**
 * 物件放置规划 Prompt
 */
export function buildObjectPlacementPrompt(objListStr, thumbW, thumbH) {
  return [
    `You are a game map layout designer. Look at this ${thumbW}×${thumbH} top-down ground map image and decide where to place objects.`,
    ``,
    `Image size: ${thumbW}×${thumbH} pixels. Return coordinates within this range.`,
    ``,
    `Available objects (sizes in image pixels):`,
    objListStr,
    ``,
    `Rules:`,
    `1. Buildings (type=building): place on LIGHT colored sidewalk/open areas, NOT on dark roads`,
    `2. Lamps (type=lamp/prop): place along the EDGES of roads (where dark meets light), spaced ~50px apart in image`,
    `3. Other props: place on light sidewalk areas near road edges`,
    `4. NEVER place anything on the DARK road surface`,
    `5. Keep 10px from image edges`,
    `6. Buildings need 40px+ spacing between each other`,
    `7. Place buildings 1-2 times, lamps 8-12 times, other props 3-5 times each`,
    ``,
    `Return ONLY a JSON array, no other text: [{"idx":0,"x":100,"y":200}, ...]`,
  ].join('\n');
}

/**
 * 物件名称识别 Prompt
 */
export function buildPrefabNamePrompt(sceneDesc, prefabCount) {
  return [
    `你是一个像素画物件识别专家。下面这张图是从一个"${sceneDesc || '像素RPG'}"场景中切割出来的独立素材，按编号排列在网格中。`,
    ``,
    `请为每个编号的物件给出一个简短的中文名称（2-4个字），描述它实际是什么东西。`,
    `例如：大树、小花丛、石头路灯、木栅栏、水井、小木屋、客栈、草丛、花坛、木桶、干草堆、路牌、宝箱等。`,
    ``,
    `要求：`,
    `- 名称要具体、准确，能区分不同物件`,
    `- 如果是建筑，说明建筑类型（如"铁匠铺"、"客栈"、"民居"）`,
    `- 如果是植物，区分类型（如"橡树"、"松树"、"灌木"、"花丛"）`,
    `- 如果有多个相似物件，用不同修饰词区分（如"大橡树"vs"小橡树"）`,
    ``,
    `图中共有 ${prefabCount} 个物件，编号 #1 到 #${prefabCount}。`,
    `请严格按 JSON 数组格式回复，不要有任何其他文字：`,
    `["名称1", "名称2", "名称3", ...]`,
  ].join('\n');
}
