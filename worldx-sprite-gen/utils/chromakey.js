/**
 * Green-screen (chromakey) removal — Canvas2D 版
 *
 * 从图像四边开始 BFS 洪水填充，只移除与边缘连通的背景色区域。
 * 角色身上的同色服饰（被轮廓包围、BFS 不可达）会被保留。
 *
 * 两阶段：
 *   Phase 1 — BFS 标记：从边缘种子出发，分类为"硬背景"或"软边缘"
 *   Phase 2 — 透明化：硬背景→alpha=0；软边缘→渐变透明+去色溢
 */

const HARD_THRESHOLD = 50;
const SOFT_THRESHOLD = 85;

/**
 * @param {ImageData} imageData - 带绿色背景的 RGBA 像素数据
 * @returns {ImageData} 透明背景的像素数据
 */
export function removeGreenBackground(imageData) {
  const { width, height } = imageData;
  const pixels = new Uint8ClampedArray(imageData.data);
  const channels = 4;

  // Step 1: 检测背景色
  const bgColor = detectBackgroundColor(pixels, width, height, channels);
  console.log(`[chromakey] BG color: rgb(${bgColor.r},${bgColor.g},${bgColor.b})`);

  // BFS 状态数组: 0=未访问 1=硬背景 2=软边缘
  const state = new Uint8Array(width * height);
  const queue = [];

  const idx = (x, y) => y * width + x;
  const pixelIdx = (x, y) => (y * width + x) * channels;

  const distAt = (x, y) => {
    const pi = pixelIdx(x, y);
    return colorDistance(
      pixels[pi], pixels[pi + 1], pixels[pi + 2],
      bgColor.r, bgColor.g, bgColor.b,
    );
  };

  // 种子：上下两条边
  for (let x = 0; x < width; x++) {
    for (const y of [0, height - 1]) {
      const d = distAt(x, y);
      if (d < SOFT_THRESHOLD) {
        state[idx(x, y)] = d < HARD_THRESHOLD ? 1 : 2;
        queue.push(x, y);
      }
    }
  }
  // 种子：左右两条边
  for (let y = 1; y < height - 1; y++) {
    for (const x of [0, width - 1]) {
      const d = distAt(x, y);
      if (d < SOFT_THRESHOLD) {
        state[idx(x, y)] = d < HARD_THRESHOLD ? 1 : 2;
        queue.push(x, y);
      }
    }
  }

  // BFS 四方向扩散
  let qi = 0;
  const dx4 = [-1, 1, 0, 0];
  const dy4 = [0, 0, -1, 1];

  while (qi < queue.length) {
    const cx = queue[qi++];
    const cy = queue[qi++];

    for (let dir = 0; dir < 4; dir++) {
      const nx = cx + dx4[dir];
      const ny = cy + dy4[dir];
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const ni = idx(nx, ny);
      if (state[ni] !== 0) continue;

      const d = distAt(nx, ny);
      if (d < HARD_THRESHOLD) {
        state[ni] = 1;
        queue.push(nx, ny);
      } else if (d < SOFT_THRESHOLD) {
        state[ni] = 2;
        queue.push(nx, ny);
      }
    }
  }

  // Phase 2: 应用透明度 + 去色溢
  let removedCount = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const s = state[idx(x, y)];
      const pi = pixelIdx(x, y);

      if (s === 1) {
        pixels[pi + 3] = 0;
        removedCount++;
      } else if (s === 2) {
        const d = distAt(x, y);
        const t = Math.max(0, Math.min(1, (d - HARD_THRESHOLD) / (SOFT_THRESHOLD - HARD_THRESHOLD)));
        pixels[pi + 3] = Math.min(pixels[pi + 3], Math.round(255 * t));

        if (t >= 0.15 && t < 1) {
          const bgMix = 1 - t;
          pixels[pi]     = clampByte((pixels[pi]     - bgColor.r * bgMix) / t);
          pixels[pi + 1] = clampByte((pixels[pi + 1] - bgColor.g * bgMix) / t);
          pixels[pi + 2] = clampByte((pixels[pi + 2] - bgColor.b * bgMix) / t);
        }
      }
    }
  }

  const totalPixels = width * height;
  console.log(`[chromakey] Removed ${removedCount}/${totalPixels} (${((removedCount / totalPixels) * 100).toFixed(1)}%)`);

  return new ImageData(pixels, width, height);
}

function detectBackgroundColor(pixels, width, height, channels) {
  const ps = 5;
  const corners = [
    { x: 0, y: 0 },
    { x: width - ps, y: 0 },
    { x: 0, y: height - ps },
    { x: width - ps, y: height - ps },
  ];
  let tR = 0, tG = 0, tB = 0, n = 0;
  for (const c of corners) {
    for (let dy = 0; dy < ps; dy++) {
      for (let dx = 0; dx < ps; dx++) {
        const pi = ((c.y + dy) * width + (c.x + dx)) * channels;
        tR += pixels[pi]; tG += pixels[pi + 1]; tB += pixels[pi + 2];
        n++;
      }
    }
  }
  return { r: Math.round(tR / n), g: Math.round(tG / n), b: Math.round(tB / n) };
}

function colorDistance(r1, g1, b1, r2, g2, b2) {
  return Math.sqrt((r1 - r2) ** 2 + (g1 - g2) ** 2 + (b1 - b2) ** 2);
}

function clampByte(v) {
  return Math.min(255, Math.max(0, Math.round(v)));
}
