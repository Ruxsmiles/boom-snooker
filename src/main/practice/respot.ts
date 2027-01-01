/**
 * 斯诺克彩球复位落点（纯几何计算，方便单测）
 *
 * 规则（严格优先级）：
 *   1. 自身点位空着 → 放回自身点位
 *   2. 原位被占 → 放到当前空置的、分值最高的彩球点位（黑 7 > 粉 6 > 蓝 5 > 棕 4 > 绿 3 > 黄 2）
 *   3. 所有点位都被占 → 在自身点位上朝顶库方向（+x，开球区远端）找最近的空位；
 *      粉球/黑球如果顶库方向也没有空间，则沿球台中心线（y=0）朝开球区方向（-x）找最近空位
 * 全程按球体体积占位：球心之间至少相距一个球直径，球心不出台（cushion face 内缩一个半径）。
 */
import { BALL_DIAMETER, TABLE_LIMIT_X, TABLE_LIMIT_Y } from '@shared/practice/tableMap'

export const COLOUR_SPOT_X = [0, -0.936176, -0.936176, -0.936176, 0, 0.800728, 1.425848]
export const COLOUR_SPOT_Y = [0, -0.292482, 0.292482, 0, 0, 0, 0]

export interface RespotBall {
  slot: number
  x: number
  y: number
  inPlay: boolean
}

/** 找空位时与其它球心保持的最小距离：球直径 + 1 个极小间隙，避免贴球/浮点误差导致重叠 */
const CLEARANCE = BALL_DIAMETER + 0.001
const EPS = 1e-9
/** 判定“被占/相交”的容差：球心距等于一个直径（相切）不算重叠 */
const TOUCH_EPS = 1e-6

function dist2(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax - bx
  const dy = ay - by
  return dx * dx + dy * dy
}

/** 点位是否被其他球占住（球心距小于一个球直径即视为占位，相切不算） */
function spotOccupied(balls: RespotBall[], x: number, y: number, slot: number): boolean {
  const limit = BALL_DIAMETER - TOUCH_EPS
  const d2 = limit * limit
  for (const b of balls) {
    if (b.slot === slot || !b.inPlay) continue
    if (dist2(b.x, b.y, x, y) < d2) return true
  }
  return false
}

function positionFree(
  balls: RespotBall[],
  slot: number,
  x: number,
  y: number,
  clearance: number
): boolean {
  if (Math.abs(x) > TABLE_LIMIT_X + EPS || Math.abs(y) > TABLE_LIMIT_Y + EPS) return false
  const c2 = clearance * clearance
  for (const b of balls) {
    if (b.slot === slot || !b.inPlay) continue
    if (dist2(b.x, b.y, x, y) < c2) return false
  }
  return true
}

/**
 * 沿水平线 y 从 startX 朝 dir（+1 顶库 / -1 开球区）找离 startX 最近的合法球心位置。
 * 对每个挡路的球算出它在该水平线上的“禁区”区间，候选点落在区间内就推到区间外侧，直到不冲突。
 */
function findFreeOnRow(
  balls: RespotBall[],
  slot: number,
  y: number,
  startX: number,
  dir: 1 | -1
): number | null {
  if (Math.abs(y) > TABLE_LIMIT_Y + EPS) return null
  let x = startX
  for (let guard = 0; guard <= balls.length + 1; guard++) {
    let moved = false
    for (const b of balls) {
      if (b.slot === slot || !b.inPlay) continue
      const dy = b.y - y
      if (Math.abs(dy) >= CLEARANCE) continue
      const half = Math.sqrt(CLEARANCE * CLEARANCE - dy * dy)
      if (dir > 0) {
        if (x > b.x - half && x < b.x + half) {
          x = b.x + half
          moved = true
        }
      } else if (x < b.x + half && x > b.x - half) {
        x = b.x - half
        moved = true
      }
    }
    if (!moved) break
  }
  if (Math.abs(x) > TABLE_LIMIT_X + EPS) return null
  return positionFree(balls, slot, x, y, BALL_DIAMETER - TOUCH_EPS) ? x : null
}

/** 最后兜底：全台按 0.01 网格逐行找离原位最近的空位（正常规则 3 用不到） */
function findAnyFreeNearby(
  balls: RespotBall[],
  slot: number,
  sx: number,
  sy: number
): { x: number; y: number } {
  let best: { x: number; y: number; d: number } | null = null
  const step = 0.01
  const rows = Math.floor(TABLE_LIMIT_Y / step)
  for (let iy = -rows; iy <= rows; iy++) {
    const y = Math.max(-TABLE_LIMIT_Y, Math.min(TABLE_LIMIT_Y, iy * step))
    for (const dir of [1, -1] as const) {
      const x = findFreeOnRow(balls, slot, y, sx, dir)
      if (x === null) continue
      const d = Math.hypot(x - sx, y - sy)
      if (!best || d < best.d) best = { x, y, d }
    }
  }
  return best ? { x: best.x, y: best.y } : { x: sx, y: sy }
}

export function respotColourPosition(balls: RespotBall[], slot: number): { x: number; y: number } {
  const ownX = COLOUR_SPOT_X[slot]
  const ownY = COLOUR_SPOT_Y[slot]
  if (!spotOccupied(balls, ownX, ownY, slot)) return { x: ownX, y: ownY }

  for (let k = 6; k >= 1; k--) {
    if (k === slot) continue
    if (!spotOccupied(balls, COLOUR_SPOT_X[k], COLOUR_SPOT_Y[k], slot)) {
      return { x: COLOUR_SPOT_X[k], y: COLOUR_SPOT_Y[k] }
    }
  }

  const towardTop = findFreeOnRow(balls, slot, ownY, ownX, 1)
  if (towardTop !== null) return { x: towardTop, y: ownY }

  // 粉球（5）/ 黑球（6）：顶库方向无空间 → 中心线（y=0）上朝开球区（-x）靠原位
  if (slot === 5 || slot === 6) {
    const towardBaulk = findFreeOnRow(balls, slot, 0, ownX, -1)
    if (towardBaulk !== null) return { x: towardBaulk, y: 0 }
  }
  return findAnyFreeNearby(balls, slot, ownX, ownY)
}
