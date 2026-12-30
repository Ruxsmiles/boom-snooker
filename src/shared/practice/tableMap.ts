/**
 * 球桌坐标 ↔ 游戏画面像素坐标（2026-12-31 实测校准）
 *
 * 游戏画面区（渲染子窗口 AfxWnd42）里的球桌是线性映射：
 *   画面 x = cx + k * 球桌 x
 *   画面 y = cy - k * 球桌 y（球桌 y 向上）
 *
 * 实测（100% 缩放，屏幕截图 + 已知点位彩球质心）：
 *   - 大窗口 1024×712：cx=512, cy=279, k=288.94
 *   - 小窗口 800×536 ：cx=400, cy=218, k=225.73
 * 画面尺寸变化时按各自基准等比缩放，供主进程（光标换算/命中判定）与覆盖层（绘制）共用。
 */

export const TABLE_LIMIT_X = 1.5035
export const TABLE_LIMIT_Y = 0.8035
export const BALL_DIAMETER = 0.093

export interface TableViewMap {
  viewWidth: number
  viewHeight: number
  cx: number
  cy: number
  k: number
}

export function tableViewMap(viewWidth: number, viewHeight: number): TableViewMap {
  if (viewHeight >= 650) {
    return {
      viewWidth,
      viewHeight,
      cx: viewWidth / 2,
      cy: (279 / 712) * viewHeight,
      k: (288.94 / 1024) * viewWidth
    }
  }
  return {
    viewWidth,
    viewHeight,
    cx: viewWidth / 2,
    cy: (218 / 536) * viewHeight,
    k: (225.73 / 800) * viewWidth
  }
}

export function tableToView(map: TableViewMap, x: number, y: number): { x: number; y: number } {
  return { x: map.cx + map.k * x, y: map.cy - map.k * y }
}

export function viewToTable(map: TableViewMap, px: number, py: number): { x: number; y: number } {
  return { x: (px - map.cx) / map.k, y: (map.cy - py) / map.k }
}

export function insideTable(x: number, y: number): boolean {
  return Math.abs(x) <= TABLE_LIMIT_X && Math.abs(y) <= TABLE_LIMIT_Y
}
