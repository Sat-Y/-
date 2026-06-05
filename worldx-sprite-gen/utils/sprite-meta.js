/**
 * 生成精灵图 metadata（帧尺寸 + 动画定义）
 */

const COLUMNS = 6;
const ROWS = 5;
const WALK_FRAME_RATE = 8;

/**
 * @param {number} width - 精灵图总宽度
 * @param {number} height - 精灵图总高度
 * @param {{ id: string, name: string, description: string }} charInfo
 * @returns {object} metadata 对象
 */
export function buildMetadata(width, height, charInfo) {
  const frameWidth = Math.floor(width / COLUMNS);
  const frameHeight = Math.floor(height / ROWS);

  return {
    id: charInfo.id,
    name: charInfo.name,
    description: charInfo.description,
    createdAt: new Date().toISOString(),
    frameWidth,
    frameHeight,
    columns: COLUMNS,
    rows: ROWS,
    animations: {
      'walk-left':  { start: 0,  end: 5,  frameRate: WALK_FRAME_RATE },
      'walk-down':  { start: 6,  end: 11, frameRate: WALK_FRAME_RATE },
      'walk-up':    { start: 12, end: 17, frameRate: WALK_FRAME_RATE },
      'idle-front': { frame: 18 },
      'idle-back':  { frame: 19 },
      'idle-left':  { frame: 20 },
    },
  };
}
