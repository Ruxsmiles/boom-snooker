<script setup lang="ts">
/**
 * 练习覆盖层（透明、鼠标穿透的独立窗口，盖在游戏画面上）
 *
 * 绘制三类内容：轨迹（最多 6 杆）、摆球幽灵/选中环、角度测量线。
 * 坐标由主进程推来（球桌坐标），这里用 tableMap 换算成覆盖层像素。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type {
  PracticeOverlayState,
  PracticeOverlayUpdate,
  PracticePoint
} from '@shared/types/practice'
import { BALL_DIAMETER, tableViewMap } from '@shared/practice/tableMap'

const canvasEl = ref<HTMLCanvasElement | null>(null)
let overlay: PracticeOverlayState | null = null
let unsubscribe: (() => void) | null = null
let raf = 0

function scheduleDraw(): void {
  if (raf) return
  raf = requestAnimationFrame(() => {
    raf = 0
    draw()
  })
}

function applyUpdate(update: PracticeOverlayUpdate): void {
  if (!overlay) return
  if (update.viewWidth !== undefined) overlay.viewWidth = update.viewWidth
  if (update.viewHeight !== undefined) overlay.viewHeight = update.viewHeight
  if (update.trajectories !== undefined) overlay.trajectories = update.trajectories
  if (update.placement !== undefined) overlay.placement = update.placement
  if (update.angle !== undefined) overlay.angle = update.angle
  if (update.dots !== undefined) overlay.dots = update.dots
  scheduleDraw()
}

function draw(): void {
  const canvas = canvasEl.value
  if (!canvas || !overlay) return
  const dpr = window.devicePixelRatio || 1
  const cw = window.innerWidth
  const ch = window.innerHeight
  const pw = Math.max(1, Math.round(cw * dpr))
  const ph = Math.max(1, Math.round(ch * dpr))
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw
    canvas.height = ph
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, cw, ch)
  if (!overlay.viewWidth || !overlay.viewHeight) return

  const map = tableViewMap(overlay.viewWidth, overlay.viewHeight)
  const sx = cw / overlay.viewWidth
  const sy = ch / overlay.viewHeight
  const scale = (sx + sy) / 2
  const X = (x: number): number => (map.cx + map.k * x) * sx
  const Y = (y: number): number => (map.cy - map.k * y) * sy
  const ballR = (BALL_DIAMETER / 2) * map.k * scale

  const drawPath = (pts: PracticePoint[] | null, color: string): void => {
    if (!pts || pts.length < 2) return
    ctx.save()
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(X(pts[0].x), Y(pts[0].y))
    for (let i = 1; i < pts.length; i++) ctx.lineTo(X(pts[i].x), Y(pts[i].y))
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)'
    ctx.lineWidth = 5
    ctx.stroke()
    ctx.strokeStyle = color
    ctx.lineWidth = 2.5
    ctx.stroke()
    ctx.restore()
  }

  /* 轨迹：母球 + 第一颗目标球 */
  for (const tr of overlay.trajectories) {
    drawPath(tr.cue, tr.cueColor)
    drawPath(tr.target, tr.targetColor)
  }

  /* 摆球：选中环 + 幽灵球 */
  const pl = overlay.placement
  if (pl.active) {
    if (pl.selected) {
      const mx = X(pl.selected.x)
      const my = Y(pl.selected.y)
      ctx.save()
      ctx.beginPath()
      ctx.arc(mx, my, ballR + 4, 0, Math.PI * 2)
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)'
      ctx.lineWidth = 4
      ctx.stroke()
      ctx.strokeStyle = '#ffd54f'
      ctx.lineWidth = 2
      ctx.stroke()
      ctx.restore()
    }
    if (pl.ghost) {
      const gx = X(pl.ghost.x)
      const gy = Y(pl.ghost.y)
      ctx.save()
      ctx.globalAlpha = 0.55
      ctx.beginPath()
      ctx.arc(gx, gy, ballR, 0, Math.PI * 2)
      ctx.fillStyle = pl.ghost.valid ? '#ffffff' : '#ff5252'
      ctx.fill()
      ctx.restore()
      ctx.beginPath()
      ctx.arc(gx, gy, ballR, 0, Math.PI * 2)
      ctx.strokeStyle = pl.ghost.valid ? '#ffd54f' : '#ff5252'
      ctx.lineWidth = 2
      ctx.stroke()
    }
  }

  /* 角度：起始线（虚线）+ 当前线（实线）+ 弧线 + 度数 */
  const ang = overlay.angle
  if (ang.enabled && ang.startSet && ang.vertex && ang.startAngle !== null) {
    const vx = X(ang.vertex.x)
    const vy = Y(ang.vertex.y)

    const strokeRay = (angle: number, lengthPx: number, color: string, dash: number[]): void => {
      const ex = vx + Math.cos(angle) * lengthPx
      const ey = vy + Math.sin(angle) * lengthPx
      ctx.save()
      ctx.setLineDash(dash)
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.moveTo(vx, vy)
      ctx.lineTo(ex, ey)
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.5)'
      ctx.lineWidth = 4
      ctx.stroke()
      ctx.strokeStyle = color
      ctx.lineWidth = 2
      ctx.stroke()
      ctx.restore()
    }

    const aStart = -ang.startAngle
    /* 开启距离连线且已记录起始点时：两者共线，只画“母球中心→起始点”的虚线连接线+距离，不再重复画固定长度的起始线 */
    if (ang.showDistance && ang.startPoint && ang.startDistance !== null) {
      const sx = X(ang.startPoint.x)
      const sy = Y(ang.startPoint.y)
      ctx.save()
      ctx.setLineDash([4, 4])
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.moveTo(vx, vy)
      ctx.lineTo(sx, sy)
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)'
      ctx.lineWidth = 4.5
      ctx.stroke()
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)'
      ctx.lineWidth = 2
      ctx.stroke()
      ctx.setLineDash([])
      ctx.beginPath()
      ctx.arc(sx, sy, 3.5, 0, Math.PI * 2)
      ctx.fillStyle = '#ffffff'
      ctx.fill()
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)'
      ctx.lineWidth = 1.5
      ctx.stroke()
      const len = Math.hypot(sx - vx, sy - vy) || 1
      const mx = (vx + sx) / 2 - ((sy - vy) / len) * 14
      const my = (vy + sy) / 2 + ((sx - vx) / len) * 14
      const text = `${Math.round(ang.startDistance * map.k)}px`
      ctx.font = '13px "Microsoft YaHei", "PingFang SC", sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.lineWidth = 3.5
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.7)'
      ctx.strokeText(text, mx, my)
      ctx.fillStyle = '#ffffff'
      ctx.fillText(text, mx, my)
      ctx.restore()
    } else {
      strokeRay(aStart, 0.85 * map.k * scale, 'rgba(255, 255, 255, 0.9)', [7, 5])
    }

    let aCur: number | null = null
    if (ang.cursorInTable && ang.currentAngle !== null && ang.cursor) {
      aCur = -ang.currentAngle
      const cx = X(ang.cursor.x)
      const cy = Y(ang.cursor.y)
      strokeRay(aCur, Math.hypot(cx - vx, cy - vy), 'rgba(255, 213, 79, 0.95)', [])
    }

    ctx.beginPath()
    ctx.arc(vx, vy, 3, 0, Math.PI * 2)
    ctx.fillStyle = '#ffffff'
    ctx.fill()

    if (ang.degrees !== null && aCur !== null) {
      const r = 0.26 * map.k * scale
      let d = aCur - aStart
      while (d > Math.PI) d -= Math.PI * 2
      while (d < -Math.PI) d += Math.PI * 2
      ctx.save()
      ctx.beginPath()
      ctx.arc(vx, vy, r, aStart, aStart + d, d < 0)
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.5)'
      ctx.lineWidth = 4
      ctx.stroke()
      ctx.strokeStyle = '#ffd54f'
      ctx.lineWidth = 2
      ctx.stroke()
      const mid = aStart + d / 2
      const tx = vx + Math.cos(mid) * (r + 20)
      const ty = vy + Math.sin(mid) * (r + 20)
      const text = `${ang.degrees.toFixed(1)}°`
      ctx.font = '16px "Microsoft YaHei", "PingFang SC", sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.lineWidth = 4
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.65)'
      ctx.strokeText(text, tx, ty)
      ctx.fillStyle = '#ffe066'
      ctx.fillText(text, tx, ty)
      ctx.restore()
    }
  }

  /* 右键白点（光圈中心标记） */
  const dotR = Math.max(2, 0.011 * map.k * scale)
  for (const dot of overlay.dots) {
    const dx = X(dot.x)
    const dy = Y(dot.y)
    ctx.save()
    ctx.beginPath()
    ctx.arc(dx, dy, dotR, 0, Math.PI * 2)
    ctx.fillStyle = dot.color
    ctx.fill()
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)'
    ctx.lineWidth = 1.2
    ctx.stroke()
    ctx.restore()
  }
}

onMounted(async () => {
  overlay = await window.api.practice.overlayState()
  unsubscribe = window.api.practice.onOverlay((update) => applyUpdate(update))
  window.addEventListener('resize', scheduleDraw)
  scheduleDraw()
})

onBeforeUnmount(() => {
  unsubscribe?.()
  unsubscribe = null
  window.removeEventListener('resize', scheduleDraw)
  if (raf) cancelAnimationFrame(raf)
})
</script>

<template>
  <canvas ref="canvasEl" class="overlay-canvas" aria-hidden="true" />
</template>

<style>
html,
body,
#app {
  overflow: hidden;
  background: transparent !important;
}

body {
  transition: none !important;
}

.overlay-canvas {
  position: fixed;
  inset: 0;
  display: block;
  width: 100vw;
  height: 100vh;
  pointer-events: none;
}
</style>
