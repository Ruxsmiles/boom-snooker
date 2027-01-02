/**
 * 练习模式主进程服务（2026-12-30）
 *
 * 一个“练习会话” = 练习窗口（独立 BrowserWindow，最大化、无边框、自带标题栏）+ 归属它的游戏窗口
 * （owned window，顶层弹窗，贴在页面占位区上方）。
 * 全部能力都在本进程里：启动游戏（自动选斯洛克）、挂窗口、读内存/规则/撤销（PracticeEngine）、
 * 游戏按钮转发（设置/大小窗口）、全局快捷键（F7/F8/F10）与滚轮钩子。
 *
 * 状态只有一份（getState()），变了就推给所有窗口；渲染层只画。
 */
import { app, BrowserWindow, dialog, globalShortcut, ipcMain, screen } from 'electron'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { is } from '@electron-toolkit/utils'
import {
  GAME_BIG,
  PRACTICE_LIVE_PATH,
  PRACTICE_OVERLAY_PATH,
  type PracticeActionResult,
  type PracticeAdvancedPatch,
  type PracticeAdvancedState,
  type PracticeAngleOverlay,
  type PracticeLaunchStage,
  type PracticeLayoutBall,
  type PracticeLayoutSummary,
  type PracticeOverlayState,
  type PracticeOverlayUpdate,
  type PracticePlacementOverlay,
  type PracticePoint,
  type PracticeState,
  type PracticeTrajectoryView
} from '@shared/types/practice'
import { BALL_DIAMETER, insideTable, tableViewMap, viewToTable } from '@shared/practice/tableMap'
import { mainLog } from '../log'
import { getPreferences, updatePreferences } from '../preferences'
import { currentThemeState } from '../theme'
import { isQuitting } from '../tray'
import { getMainWindow, showMainWindow } from '../window'
import { PracticeEngine, type ShotTrajectoryData } from './engine'
import * as G from './gameWindow'
import * as Layouts from './layouts'
import * as W from './win32'

/** 开发环境的本机游戏目录（打包版不用它：用安装包内置的 resources/game） */
const DEV_GAME_DIR = 'E:\\防安全删除\\QQ2D桌球单机版\\QQ2Dzqdjb'
const GAME_VERSION_MARKER = '.snooker-game-version'
/** 内置游戏内容修订号：游戏文件内容变化（如替换干净启动器）时 +1，让旧 userData/game 重新复制 */
const GAME_CONTENT_REV = 1

const STATE_TICK_MS = 200
const POINTER_TICK_MS = 33
const MAX_TRAJECTORIES = 6
const RESERVED_HOTKEYS = ['F7', 'F8', 'F10']
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/

interface StoredTrajectory {
  id: number
  cue: PracticePoint[] | null
  target: PracticePoint[] | null
  cueColor: string
  targetColor: string
}

interface AdvancedRuntime {
  placeMode: boolean
  trajectoryEnabled: boolean
  recordCue: boolean
  recordCueAfterContact: boolean
  recordTarget: boolean
  shotColor: string
  cueColor: string
  angleEnabled: boolean
  angleHotkey: string
  angleHotkeyError: string | null
  angleShowDistance: boolean
  dotEnabled: boolean
  dotColor: string
}

interface Session {
  window: BrowserWindow
  hostHwnd: number
  engine: PracticeEngine
  buttons: G.GameButtons | null
  gameHwnd: number
  gamePid: number
  embedded: boolean
  launchStage: PracticeLaunchStage
  launchMessage: string
  error: string | null
  /** 渲染层报上来的占位区左上角（物理像素，相对练习窗口内容区左上角） */
  embedPos: { x: number; y: number } | null
  /**
   * 游戏画面区（渲染子窗口 AfxWnd42，不含游戏自带标题栏）相对游戏窗口的偏移，
   * 以及游戏窗口自身尺寸。state 里的 gameWidth/gameHeight = 画面区尺寸（= 渲染层占位区大小）。
   */
  viewRelX: number
  viewRelY: number
  winWidth: number
  winHeight: number
  gameWidth: number
  gameHeight: number
  /** 正在切换大小窗口（期间游戏窗口先藏起来，避免闪） */
  sizeToggling: boolean
  startTaskRunning: boolean
  closing: boolean
  stateTimer: NodeJS.Timeout | null
  lastStateJson: string
  wheelHook: number
  hookProc: bigint | null
  wheelAccum: number
  keyboardHook: number
  keyHookProc: bigint | null
  escSwallowUp: boolean
  /** 游戏画面上的透明覆盖层（幽灵球/轨迹/角度） */
  overlay: BrowserWindow | null
  advanced: AdvancedRuntime
  layouts: PracticeLayoutSummary[]
  trajectories: StoredTrajectory[]
  trajSeq: number
  placeSelectedSlot: number | null
  /** 角度测量：按快捷键记录下来的起始线方向角（弧度）和起始点（光圈中心点） */
  angleStartAngle: number | null
  angleStartPoint: PracticePoint | null
  /** 角度测量下「绘制白点」右键标记的点（球桌坐标） */
  dots: PracticePoint[]
  /** 右键按下被白点功能吞掉后，抬起也要吞掉 */
  dotSwallowUp: boolean
  overlayTimer: NodeJS.Timeout | null
  pointerLastJson: string
  angleHotkeyRegistered: boolean
}

let session: Session | null = null

/* ────────────────────────── 游戏目录（内置分发） ────────────────────────── */

function bundledGameDir(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'game')
    : join(app.getAppPath(), 'resources', 'game')
}

/** 游戏本体是否齐全（不依赖第三方启动器：主进程直接启动 PocketRPG.exe） */
function hasGameFiles(dir: string): boolean {
  return existsSync(join(dir, 'PocketRPG', 'PocketRPG.exe'))
}

/** 找到可用的游戏来源目录 */
function gameSourceDir(): string | null {
  if (app.isPackaged) {
    const bundled = bundledGameDir()
    return hasGameFiles(bundled) ? bundled : null
  }
  // dev：优先本机原始游戏目录（开发机已有），没有再退回 resources/game
  if (hasGameFiles(DEV_GAME_DIR)) return DEV_GAME_DIR
  const bundled = bundledGameDir()
  return hasGameFiles(bundled) ? bundled : null
}

/**
 * 得到可以运行的游戏目录
 * 打包版：资源目录是只读的（Program Files），而游戏会往自己目录写 Pocket.ini/0.ini，
 * 所以首次（或 app 版本变化）把内置游戏复制到 userData/game 再运行。
 */
function prepareGameDir(): string | null {
  const src = gameSourceDir()
  if (!src) return null
  if (!app.isPackaged) return src
  const target = join(app.getPath('userData'), 'game')
  const marker = join(target, GAME_VERSION_MARKER)
  const want = `${app.getVersion()}-r${GAME_CONTENT_REV}`
  let ok: boolean
  try {
    ok = readFileSync(marker, 'utf8').trim() === want && hasGameFiles(target)
  } catch {
    ok = false
  }
  if (!ok) {
    try {
      rmSync(target, { recursive: true, force: true })
      mkdirSync(target, { recursive: true })
      cpSync(src, target, { recursive: true })
      writeFileSync(marker, want, 'utf8')
    } catch (error) {
      mainLog.error('practice', '复制内置游戏文件失败', error)
      return null
    }
  }
  return target
}

/* ────────────────────────── 状态 ────────────────────────── */

function defaultAdvancedFromPrefs(): PracticeAdvancedState {
  const p = getPreferences().practice
  return {
    placeMode: false,
    trajectoryEnabled: false,
    recordCue: p.recordCue,
    recordCueAfterContact: p.recordCueAfterContact,
    recordTarget: p.recordTarget,
    shotColor: p.shotColor,
    cueColor: p.cueColor,
    trajectoryCount: 0,
    angleEnabled: false,
    angleStartSet: false,
    angleHotkey: p.angleHotkey,
    angleHotkeyError: null,
    angleShowDistance: p.angleShowDistance,
    dotEnabled: false,
    dotColor: p.dotColor,
    dotCount: 0
  }
}

function buildAdvancedState(s: Session): PracticeAdvancedState {
  const a = s.advanced
  return {
    placeMode: a.placeMode,
    trajectoryEnabled: a.trajectoryEnabled,
    recordCue: a.recordCue,
    recordCueAfterContact: a.recordCueAfterContact,
    recordTarget: a.recordTarget,
    shotColor: a.shotColor,
    cueColor: a.cueColor,
    trajectoryCount: s.trajectories.length,
    angleEnabled: a.angleEnabled,
    angleStartSet: s.angleStartAngle !== null,
    angleHotkey: a.angleHotkey,
    angleHotkeyError: a.angleHotkeyError,
    angleShowDistance: a.angleShowDistance,
    dotEnabled: a.dotEnabled,
    dotColor: a.dotColor,
    dotCount: s.dots.length
  }
}

function idleState(): PracticeState {
  return {
    active: false,
    windowOpen: false,
    status: '未开始练习',
    connected: false,
    hasTable: false,
    gameRunning: G.findGamePids().length > 0,
    embedded: false,
    ruleEnabled: getPreferences().practice.ruleEnabled,
    ruleText: '',
    rule: { stage: 0, onRed: true, target: 0, reds: 0 },
    undo: [],
    redo: [],
    logs: [],
    gameWidth: GAME_BIG.width,
    gameHeight: GAME_BIG.height,
    launchStage: 'idle',
    launchMessage: '',
    error: null,
    advanced: defaultAdvancedFromPrefs(),
    layouts: Layouts.listLayoutSummaries()
  }
}

function getState(): PracticeState {
  const s = session
  if (!s) return idleState()
  const engine = s.engine
  return {
    active: true,
    windowOpen: !s.window.isDestroyed(),
    status: engine.statusText,
    connected: engine.isConnected,
    hasTable: engine.hasTableValue,
    gameRunning: s.gamePid > 0 && G.findGamePids().includes(s.gamePid),
    embedded: s.embedded,
    ruleEnabled: engine.ruleEnabledValue,
    ruleText: engine.ruleTextValue,
    rule: engine.ruleInfo(),
    undo: engine.getUndoLabels(),
    redo: engine.getRedoLabels(),
    logs: engine.getLogs(),
    gameWidth: s.gameWidth,
    gameHeight: s.gameHeight,
    launchStage: s.launchStage,
    launchMessage: s.launchMessage,
    error: s.error,
    advanced: buildAdvancedState(s),
    layouts: s.layouts
  }
}

function broadcast(): void {
  const state = getState()
  if (session) session.lastStateJson = JSON.stringify(state)
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('practice:state', state)
  }
}

/* ────────────────────────── 高级功能：覆盖层 / 摆球 / 轨迹 / 角度 ────────────────────────── */

function emptyOverlayState(): PracticeOverlayState {
  return {
    viewWidth: 1024,
    viewHeight: 712,
    trajectories: [],
    placement: { active: false, selected: null, ghost: null },
    angle: {
      enabled: false,
      startSet: false,
      vertex: null,
      startAngle: null,
      currentAngle: null,
      degrees: null,
      cursor: null,
      cursorInTable: false,
      startPoint: null,
      startDistance: null,
      showDistance: false
    },
    dots: []
  }
}

function isPracticeForeground(s: Session): boolean {
  const fg = W.getForegroundWindow()
  if (!fg) return false
  if (fg === s.hostHwnd || fg === s.gameHwnd) return true
  // 游戏进程里还有一个无 owner 的 Afx 顶层小窗（常成为前台窗口），同进程也算前台
  if (s.gamePid > 0 && W.getWindowPid(fg) === s.gamePid) return true
  if (W.getAncestor(fg, W.GA_ROOT) === s.hostHwnd) return true
  return W.getWindow(fg, W.GW_OWNER) === s.hostHwnd
}

/** 前台窗口是否属于游戏（不含练习窗口本身的网页面板：那里 Esc 由页面 keydown 处理） */
function isGameForeground(s: Session): boolean {
  const fg = W.getForegroundWindow()
  if (!fg) return false
  if (s.gameHwnd && fg === s.gameHwnd) return true
  if (s.gamePid > 0 && W.getWindowPid(fg) === s.gamePid) return true
  return false
}

interface ViewScreenRect {
  x: number
  y: number
  width: number
  height: number
}

/** 游戏画面区在屏幕上的物理像素矩形（与 placeGame 同一套坐标） */
function gameViewScreenRect(s: Session): ViewScreenRect | null {
  if (!s.embedded || !s.embedPos || !s.gameHwnd || !W.isWindow(s.gameHwnd)) return null
  if (W.isIconic(s.hostHwnd)) return null
  const origin = W.clientToScreen(s.hostHwnd, 0, 0)
  return {
    x: origin.x + s.embedPos.x,
    y: origin.y + s.embedPos.y,
    width: s.gameWidth,
    height: s.gameHeight
  }
}

function cursorToTable(
  s: Session,
  pt: { x: number; y: number }
): { inView: boolean; inTable: boolean; x: number; y: number } {
  const rect = gameViewScreenRect(s)
  if (!rect) return { inView: false, inTable: false, x: 0, y: 0 }
  const lx = pt.x - rect.x
  const ly = pt.y - rect.y
  if (lx < 0 || ly < 0 || lx > rect.width || ly > rect.height) {
    return { inView: false, inTable: false, x: 0, y: 0 }
  }
  const map = tableViewMap(rect.width, rect.height)
  const t = viewToTable(map, lx, ly)
  return { inView: true, inTable: insideTable(t.x, t.y), x: t.x, y: t.y }
}

function createOverlayWindow(s: Session): BrowserWindow {
  const win = new BrowserWindow({
    width: Math.max(1, s.gameWidth),
    height: Math.max(1, s.gameHeight),
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    autoHideMenuBar: true,
    title: '练习覆盖层',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })
  win.setIgnoreMouseEvents(true)
  win.setAlwaysOnTop(true, 'screen-saver')
  win.on('closed', () => {
    if (session === s) s.overlay = null
  })
  win.webContents.on('did-finish-load', () => {
    if (session === s) pushOverlayFull(s)
  })
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}#${PRACTICE_OVERLAY_PATH}`)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'), { hash: PRACTICE_OVERLAY_PATH })
  }
  return win
}

function buildPlacementOverlay(s: Session): PracticePlacementOverlay {
  if (!s.advanced.placeMode) return { active: false, selected: null, ghost: null }
  const balls = s.engine.getBalls()
  const selectedBall =
    s.placeSelectedSlot !== null
      ? balls.find((b) => b.slot === s.placeSelectedSlot && b.inPlay)
      : undefined
  if (!selectedBall) {
    return { active: true, selected: null, ghost: null }
  }
  const selected = {
    slot: selectedBall.slot,
    x: selectedBall.x,
    y: selectedBall.y
  }
  let ghost: { x: number; y: number; valid: boolean } | null = null
  const cur = W.getCursorPos()
  const t = cursorToTable(s, cur)
  if (t.inView) {
    let valid = t.inTable
    if (valid) {
      for (const b of balls) {
        if (!b.inPlay || b.slot === selectedBall.slot) continue
        const dx = b.x - t.x
        const dy = b.y - t.y
        if (dx * dx + dy * dy < (BALL_DIAMETER - 0.002) ** 2) {
          valid = false
          break
        }
      }
    }
    ghost = { x: t.x, y: t.y, valid }
  }
  return { active: true, selected, ghost }
}

function buildAngleOverlay(s: Session): PracticeAngleOverlay {
  if (!s.advanced.angleEnabled) {
    return {
      enabled: false,
      startSet: false,
      vertex: null,
      startAngle: null,
      currentAngle: null,
      degrees: null,
      cursor: null,
      cursorInTable: false,
      startPoint: null,
      startDistance: null,
      showDistance: s.advanced.angleShowDistance
    }
  }
  const cue = s.engine.getBalls().find((b) => b.slot === 0 && b.inPlay)
  const vertex = cue ? { x: cue.x, y: cue.y } : null
  const t = cursorToTable(s, W.getCursorPos())
  const inTable = t.inView && t.inTable
  const cursor = inTable ? { x: t.x, y: t.y } : null
  const startAngle = s.angleStartAngle
  const startPoint = s.angleStartPoint
  let currentAngle: number | null = null
  let degrees: number | null = null
  if (vertex && inTable) {
    currentAngle = Math.atan2(t.y - vertex.y, t.x - vertex.x)
    if (startAngle !== null) {
      let d = Math.abs(currentAngle - startAngle) % (Math.PI * 2)
      if (d > Math.PI) d = Math.PI * 2 - d
      degrees = (d * 180) / Math.PI
    }
  }
  const startDistance =
    vertex && startPoint ? Math.hypot(startPoint.x - vertex.x, startPoint.y - vertex.y) : null
  return {
    enabled: true,
    startSet: startAngle !== null,
    vertex,
    startAngle,
    currentAngle,
    degrees,
    cursor,
    cursorInTable: inTable,
    startPoint,
    startDistance,
    showDistance: s.advanced.angleShowDistance
  }
}

function buildOverlayFullState(s: Session): PracticeOverlayState {
  const trajectories: PracticeTrajectoryView[] = s.trajectories.map((t) => ({
    id: t.id,
    cue: t.cue,
    target: t.target,
    cueColor: t.cueColor,
    targetColor: t.targetColor
  }))
  return {
    viewWidth: s.gameWidth,
    viewHeight: s.gameHeight,
    trajectories,
    placement: buildPlacementOverlay(s),
    angle: buildAngleOverlay(s),
    dots: s.dots.map((d) => ({ x: d.x, y: d.y, color: s.advanced.dotColor }))
  }
}

function pushOverlayFull(s: Session): void {
  if (!s.overlay || s.overlay.isDestroyed()) return
  s.pointerLastJson = ''
  s.overlay.webContents.send('practice:overlay', buildOverlayFullState(s))
}

function pushOverlayPointer(s: Session): void {
  if (!s.overlay || s.overlay.isDestroyed()) return
  const update: PracticeOverlayUpdate = {
    placement: buildPlacementOverlay(s),
    angle: buildAngleOverlay(s)
  }
  const json = JSON.stringify(update)
  if (json === s.pointerLastJson) return
  s.pointerLastJson = json
  s.overlay.webContents.send('practice:overlay', update)
}

function overlayNeeded(s: Session): boolean {
  if (s.trajectories.length > 0) return true
  if (s.advanced.placeMode && s.placeSelectedSlot !== null) return true
  if (s.advanced.angleEnabled && s.angleStartAngle !== null) return true
  if (s.dots.length > 0) return true
  return false
}

function overlayBoundsFor(s: Session): Electron.Rectangle | null {
  const rect = gameViewScreenRect(s)
  if (!rect) return null
  const display = screen.getDisplayNearestPoint({
    x: Math.round(rect.x),
    y: Math.round(rect.y)
  })
  const sf = display.scaleFactor || 1
  return {
    x: Math.round(rect.x / sf),
    y: Math.round(rect.y / sf),
    width: Math.max(1, Math.round(rect.width / sf)),
    height: Math.max(1, Math.round(rect.height / sf))
  }
}

function syncOverlayWindow(s: Session): void {
  const win = s.overlay
  if (!win || win.isDestroyed()) return
  const need = overlayNeeded(s) && isPracticeForeground(s)
  const bounds = need ? overlayBoundsFor(s) : null
  if (!need || !bounds) {
    if (win.isVisible()) win.hide()
    return
  }
  const cur = win.getBounds()
  if (
    cur.x !== bounds.x ||
    cur.y !== bounds.y ||
    cur.width !== bounds.width ||
    cur.height !== bounds.height
  ) {
    win.setBounds(bounds, false)
  }
  if (!win.isVisible()) {
    win.showInactive()
    pushOverlayFull(s)
  }
}

function pointerTick(s: Session): void {
  if (session !== s) return
  if (!s.advanced.placeMode && !s.advanced.angleEnabled && s.dots.length === 0) return
  if (!isPracticeForeground(s)) {
    if (s.overlay && !s.overlay.isDestroyed() && s.overlay.isVisible()) s.overlay.hide()
    return
  }
  syncOverlayWindow(s)
  pushOverlayPointer(s)
}

function clearTrajectoriesInternal(s: Session): void {
  if (s.trajectories.length === 0) return
  s.trajectories = []
  pushOverlayFull(s)
}

function clearDotsInternal(s: Session): void {
  if (s.dots.length === 0) return
  s.dots = []
  pushOverlayFull(s)
}

function clearAngleStart(s: Session): void {
  s.angleStartAngle = null
  s.angleStartPoint = null
}

function hasDrawnLinesToClear(s: Session): boolean {
  if (s.trajectories.length > 0) return true
  if (s.angleStartAngle !== null) return true
  if (s.dots.length > 0) return true
  return false
}

/** Esc 快速清除桌面上全部绘制：轨迹线、角度线（起始线/距离连线/夹角）与白点 */
function clearDrawnLinesByEsc(s: Session): boolean {
  const cleared: string[] = []
  if (s.trajectories.length > 0) {
    s.trajectories = []
    cleared.push('轨迹')
  }
  if (s.angleStartAngle !== null) {
    clearAngleStart(s)
    cleared.push('角度线')
  }
  if (s.dots.length > 0) {
    s.dots = []
    cleared.push('白点')
  }
  if (cleared.length === 0) return false
  s.engine.addLog(`Esc：已清除${cleared.join('、')}`)
  pushOverlayFull(s)
  syncOverlayWindow(s)
  broadcast()
  return true
}

/** 开始击球（球开始运动且不是自由球摆位）时：不再显示角度起始线/距离连线（夹角与白点不受影响） */
function onEngineShotStart(s: Session): void {
  if (session !== s) return
  if (s.angleStartAngle === null) return
  clearAngleStart(s)
  pushOverlayFull(s)
  syncOverlayWindow(s)
  broadcast()
}

function onEngineTrajectory(s: Session, data: ShotTrajectoryData): void {
  if (session !== s || !s.advanced.trajectoryEnabled) return
  if (!data.cue && !data.target) return
  const traj: StoredTrajectory = {
    id: ++s.trajSeq,
    cue: data.cue ? data.cue.map((p) => ({ x: p.x, y: p.y })) : null,
    target: data.target ? data.target.path.map((p) => ({ x: p.x, y: p.y })) : null,
    cueColor: s.advanced.cueColor,
    targetColor: s.advanced.shotColor
  }
  s.trajectories.push(traj)
  while (s.trajectories.length > MAX_TRAJECTORIES) s.trajectories.shift()
  s.engine.addLog(`已记录本杆轨迹（当前 ${s.trajectories.length}/${MAX_TRAJECTORIES} 杆）`)
  pushOverlayFull(s)
  syncOverlayWindow(s)
}

function ensureRuleOffForAdvanced(s: Session): void {
  if (!s.engine.ruleEnabledValue) return
  // 只关本次会话的规则模拟，不改偏好：每次启动练习窗口默认仍是规则开
  s.engine.setRuleEnabled(false)
  s.engine.addLog('规则模拟已自动关闭')
}

function setPlaceEnabledInternal(s: Session, enabled: boolean): void {
  const a = s.advanced
  if (a.placeMode === enabled) return
  a.placeMode = enabled
  s.placeSelectedSlot = null
  s.engine.addLog(enabled ? '自由摆球：开启' : '自由摆球：关闭')
}

function setTrajectoryEnabledInternal(s: Session, enabled: boolean): void {
  const a = s.advanced
  if (a.trajectoryEnabled === enabled) return
  a.trajectoryEnabled = enabled
  if (!enabled) clearTrajectoriesInternal(s)
  s.engine.addLog(enabled ? '轨迹绘制：开启' : '轨迹绘制：关闭（已清除所有轨迹）')
  s.engine.setTrajectoryOptions(
    a.trajectoryEnabled,
    a.recordCue,
    a.recordCueAfterContact,
    a.recordTarget
  )
}

function setAngleEnabledInternal(s: Session, enabled: boolean): void {
  const a = s.advanced
  if (a.angleEnabled === enabled) return
  a.angleEnabled = enabled
  if (!enabled) clearAngleStart(s)
  s.engine.addLog(enabled ? '角度测量：开启' : '角度测量：关闭')
}

function setDotEnabledInternal(s: Session, enabled: boolean): void {
  const a = s.advanced
  if (a.dotEnabled === enabled) return
  a.dotEnabled = enabled
  if (!enabled) {
    s.dotSwallowUp = false
    clearDotsInternal(s)
  }
  s.engine.addLog(enabled ? '绘制白点：开启（球桌上右键打点）' : '绘制白点：关闭（已清除白点）')
}

function applyAdvancedPatch(s: Session, patch: PracticeAdvancedPatch): void {
  const a = s.advanced

  // 互斥原则：自由摆球与规则模拟 / 轨迹绘制 / 角度测量互斥；规则、轨迹、角度三者可以同时开启
  if (typeof patch.placeMode === 'boolean' && patch.placeMode !== a.placeMode) {
    if (patch.placeMode) {
      ensureRuleOffForAdvanced(s)
      setTrajectoryEnabledInternal(s, false)
      setAngleEnabledInternal(s, false)
    }
    setPlaceEnabledInternal(s, patch.placeMode)
  }
  if (
    typeof patch.trajectoryEnabled === 'boolean' &&
    patch.trajectoryEnabled !== a.trajectoryEnabled
  ) {
    if (patch.trajectoryEnabled) setPlaceEnabledInternal(s, false)
    setTrajectoryEnabledInternal(s, patch.trajectoryEnabled)
  }
  if (typeof patch.angleEnabled === 'boolean' && patch.angleEnabled !== a.angleEnabled) {
    if (patch.angleEnabled) setPlaceEnabledInternal(s, false)
    setAngleEnabledInternal(s, patch.angleEnabled)
  }

  let prefsDirty = false
  if (typeof patch.recordCue === 'boolean' && patch.recordCue !== a.recordCue) {
    a.recordCue = patch.recordCue
    prefsDirty = true
  }
  if (
    typeof patch.recordCueAfterContact === 'boolean' &&
    patch.recordCueAfterContact !== a.recordCueAfterContact
  ) {
    a.recordCueAfterContact = patch.recordCueAfterContact
    prefsDirty = true
  }
  if (typeof patch.recordTarget === 'boolean' && patch.recordTarget !== a.recordTarget) {
    a.recordTarget = patch.recordTarget
    prefsDirty = true
  }
  if (typeof patch.shotColor === 'string' && HEX_COLOR_RE.test(patch.shotColor)) {
    a.shotColor = patch.shotColor
    prefsDirty = true
  }
  if (typeof patch.cueColor === 'string' && HEX_COLOR_RE.test(patch.cueColor)) {
    a.cueColor = patch.cueColor
    prefsDirty = true
  }
  if (
    typeof patch.angleShowDistance === 'boolean' &&
    patch.angleShowDistance !== a.angleShowDistance
  ) {
    a.angleShowDistance = patch.angleShowDistance
    prefsDirty = true
  }
  if (typeof patch.dotColor === 'string' && HEX_COLOR_RE.test(patch.dotColor)) {
    a.dotColor = patch.dotColor
    prefsDirty = true
  }
  if (typeof patch.dotEnabled === 'boolean' && patch.dotEnabled !== a.dotEnabled) {
    setDotEnabledInternal(s, patch.dotEnabled)
  }
  if (prefsDirty) {
    const prefs = getPreferences().practice
    updatePreferences({
      practice: {
        ...prefs,
        recordCue: a.recordCue,
        recordCueAfterContact: a.recordCueAfterContact,
        recordTarget: a.recordTarget,
        shotColor: a.shotColor,
        cueColor: a.cueColor,
        angleShowDistance: a.angleShowDistance,
        dotColor: a.dotColor
      }
    })
  }
  s.engine.setTrajectoryOptions(
    a.trajectoryEnabled,
    a.recordCue,
    a.recordCueAfterContact,
    a.recordTarget
  )
  pushOverlayFull(s)
  syncOverlayWindow(s)
}

function ballDisplayName(slot: number): string {
  if (slot === 0) return '白球'
  const names = ['', '黄球', '绿球', '棕球', '蓝球', '粉球', '黑球']
  return slot >= 1 && slot <= 6 ? names[slot] : '红球'
}

function handlePlaceLeftDown(s: Session, pt: { x: number; y: number }): void {
  const t = cursorToTable(s, pt)
  if (!t.inView) return
  const balls = s.engine.getBalls()
  if (s.placeSelectedSlot === null) {
    let best = -1
    let bestDist = 0.075
    for (const b of balls) {
      if (!b.inPlay) continue
      const d = Math.hypot(b.x - t.x, b.y - t.y)
      if (d <= bestDist) {
        bestDist = d
        best = b.slot
      }
    }
    if (best < 0) {
      s.engine.addLog('摆球：请先点击要移动的球')
      broadcast()
      return
    }
    s.placeSelectedSlot = best
    s.engine.addLog(`摆球：已选中${ballDisplayName(best)}，点击落点放下（右键取消）`)
    pushOverlayPointer(s)
    syncOverlayWindow(s)
    broadcast()
    return
  }

  const slot = s.placeSelectedSlot
  if (!t.inTable) {
    s.engine.addLog('摆球：落点必须在球桌内')
    broadcast()
    return
  }
  for (const b of balls) {
    if (!b.inPlay || b.slot === slot) continue
    if (Math.hypot(b.x - t.x, b.y - t.y) < BALL_DIAMETER - 0.002) {
      s.engine.addLog('摆球：落点与其它球重叠')
      broadcast()
      return
    }
  }
  const res = s.engine.moveBall(slot, t.x, t.y)
  if (!res.ok) {
    s.engine.addLog('摆球失败：' + (res.message || '未知错误'))
    broadcast()
    return
  }
  s.placeSelectedSlot = null
  clearAngleStart(s)
  clearTrajectoriesInternal(s)
  s.engine.addLog(`摆球：已把${ballDisplayName(slot)}放到 (${t.x.toFixed(2)}, ${t.y.toFixed(2)})`)
  pushOverlayFull(s)
  syncOverlayWindow(s)
  broadcast()
}

function handlePlaceRightDown(s: Session): void {
  if (s.placeSelectedSlot !== null) {
    s.placeSelectedSlot = null
    s.engine.addLog('摆球：已取消选中')
    pushOverlayPointer(s)
    syncOverlayWindow(s)
    broadcast()
    return
  }
  applyAdvancedPatch(s, { placeMode: false })
  broadcast()
}

/** 角度组「绘制白点」：右键在球桌上（光圈中心）记一个点 */
function handleDotRightDown(s: Session, pt: { x: number; y: number }): void {
  if (session !== s || !s.advanced.dotEnabled || s.advanced.placeMode) return
  if (!isPracticeForeground(s)) return
  const t = cursorToTable(s, pt)
  if (!t.inView || !t.inTable) return
  s.dots.push({ x: t.x, y: t.y })
  s.engine.addLog(`绘制白点：(${t.x.toFixed(2)}, ${t.y.toFixed(2)})`)
  pushOverlayFull(s)
  syncOverlayWindow(s)
  broadcast()
}

function registerAngleHotkey(s: Session, accel: string): { ok: boolean; message?: string } {
  if (RESERVED_HOTKEYS.includes(accel.toUpperCase())) {
    return { ok: false, message: `快捷键 ${accel} 已被占用，请换一个` }
  }
  try {
    const ok = globalShortcut.register(accel, () => onAngleHotkey(s))
    if (!ok) return { ok: false, message: `快捷键 ${accel} 已被占用，请换一个` }
    s.angleHotkeyRegistered = true
    return { ok: true }
  } catch {
    return { ok: false, message: `快捷键 ${accel} 无法注册` }
  }
}

function onAngleHotkey(s: Session): void {
  if (session !== s || !s.advanced.angleEnabled) return
  if (!isPracticeForeground(s)) return
  if (!s.embedded || !s.engine.hasTableValue) return
  const cue = s.engine.getBalls().find((b) => b.slot === 0 && b.inPlay)
  if (!cue) {
    s.engine.addLog('角度测量：白球不在台上，无法记录起始线')
    broadcast()
    return
  }
  const t = cursorToTable(s, W.getCursorPos())
  if (!t.inView || !t.inTable) {
    s.engine.addLog('角度测量：请把光标移到球桌内再按快捷键')
    broadcast()
    return
  }
  s.angleStartAngle = Math.atan2(t.y - cue.y, t.x - cue.x)
  s.angleStartPoint = { x: t.x, y: t.y }
  s.engine.addLog('角度测量：已记录起始线')
  pushOverlayPointer(s)
  syncOverlayWindow(s)
  broadcast()
}

function changeAngleHotkey(raw: unknown): PracticeActionResult {
  const s = session
  if (!s) return { ok: false, message: '练习未开始' }
  if (typeof raw !== 'string') return { ok: false, message: '无效的快捷键' }
  const next = raw.trim()
  if (!next) return { ok: false, message: '快捷键不能为空' }
  if (next === s.advanced.angleHotkey) {
    if (!s.angleHotkeyRegistered) {
      const msg = `快捷键 ${next} 已被占用，请换一个`
      s.advanced.angleHotkeyError = msg
      broadcast()
      return { ok: false, message: msg }
    }
    return { ok: true }
  }
  const prev = s.advanced.angleHotkey
  const prevRegistered = s.angleHotkeyRegistered
  if (prevRegistered) {
    try {
      globalShortcut.unregister(prev)
    } catch {
      // 忽略
    }
    s.angleHotkeyRegistered = false
  }
  const res = registerAngleHotkey(s, next)
  if (!res.ok) {
    if (prevRegistered) {
      const back = registerAngleHotkey(s, prev)
      if (!back.ok) {
        s.angleHotkeyRegistered = false
        s.advanced.angleHotkeyError = back.message ?? `快捷键 ${prev} 已被占用`
      }
    }
    const msg = res.message ?? `快捷键 ${next} 已被占用，请换一个`
    s.advanced.angleHotkeyError = msg
    broadcast()
    return { ok: false, message: msg }
  }
  s.advanced.angleHotkey = next
  s.advanced.angleHotkeyError = null
  const prefs = getPreferences().practice
  updatePreferences({ practice: { ...prefs, angleHotkey: next } })
  s.engine.addLog(`角度测量快捷键已改为 ${next}`)
  broadcast()
  return { ok: true }
}

function loadLayoutSession(id: unknown): PracticeActionResult {
  const s = session
  if (!s) return { ok: false, message: '练习未开始' }
  if (typeof id !== 'string') return { ok: false, message: '无效的球局' }
  if (!s.embedded || !s.engine.hasTableValue) return { ok: false, message: '游戏未就绪' }
  const layout = Layouts.getLayoutBalls(id)
  if (!layout) return { ok: false, message: '找不到这个球局' }
  s.placeSelectedSlot = null
  const res = s.engine.applyLayout(layout.balls)
  if (!res.ok) {
    const msg = res.message || '加载球局失败'
    s.engine.addLog(`加载球局失败：${msg}`)
    broadcast()
    return { ok: false, message: msg }
  }
  clearAngleStart(s)
  clearTrajectoriesInternal(s)
  clearDotsInternal(s)
  s.engine.addLog(`已加载球局「${layout.name}」`)
  pushOverlayFull(s)
  pushOverlayPointer(s)
  syncOverlayWindow(s)
  broadcast()
  return { ok: true }
}

function saveLayoutSession(name: unknown): PracticeActionResult {
  const s = session
  if (!s) return { ok: false, message: '练习未开始' }
  if (!s.engine.hasTableValue) return { ok: false, message: '游戏未就绪' }
  if (typeof name !== 'string') return { ok: false, message: '球局名称不能为空' }
  const balls: PracticeLayoutBall[] = s.engine.captureLayout()
  if (balls.length !== 22) return { ok: false, message: '读取球桌失败，保存失败' }
  const res = Layouts.saveCustomLayout(name, balls)
  if (res.ok) {
    s.layouts = Layouts.listLayoutSummaries()
    s.engine.addLog(`已保存球局「${name.trim()}」`)
    broadcast()
  }
  return res
}

function renameLayoutSession(id: unknown, name: unknown): PracticeActionResult {
  const s = session
  if (!s) return { ok: false, message: '练习未开始' }
  if (typeof id !== 'string' || typeof name !== 'string') {
    return { ok: false, message: '参数错误' }
  }
  const res = Layouts.renameCustomLayout(id, name)
  if (res.ok) {
    s.layouts = Layouts.listLayoutSummaries()
    s.engine.addLog(`球局已改名为「${name.trim()}」`)
    broadcast()
  }
  return res
}

function deleteLayoutSession(id: unknown): PracticeActionResult {
  const s = session
  if (!s) return { ok: false, message: '练习未开始' }
  if (typeof id !== 'string') return { ok: false, message: '参数无效' }
  const target = s.layouts.find((l) => l.id === id)
  const res = Layouts.deleteCustomLayout(id)
  if (res.ok) {
    s.layouts = Layouts.listLayoutSummaries()
    if (target) s.engine.addLog(`已删除球局「${target.name}」`)
    broadcast()
  }
  return res
}

/** 每 200ms 检查一遍：状态变了才推；顺便盯游戏窗口存活/画面区变化、跟住练习窗口位置 */
function tickState(s: Session): void {
  if (session !== s) return
  if (s.gameHwnd) {
    if (!W.isWindow(s.gameHwnd)) {
      // 游戏窗口没了（游戏退出/被杀）
      s.embedded = false
      s.gameHwnd = 0
      s.gamePid = 0
      s.buttons = null
      s.engine.gameHwnd = 0
      s.placeSelectedSlot = null
      clearAngleStart(s)
      clearTrajectoriesInternal(s)
      clearDotsInternal(s)
    } else if (s.embedded) {
      applyViewIfChanged(s)
      placeGame(s)
    }
  }
  syncOverlayWindow(s)
  const json = JSON.stringify(getState())
  if (json !== s.lastStateJson) {
    s.lastStateJson = json
    broadcast()
  }
}

/**
 * 量游戏画面区（渲染子窗口）；尺寸/偏移有变化就更新状态并重新裁剪窗口区域。
 * 游戏切大/小窗口后画面区尺寸会变（1024×712 ↔ 小窗口按游戏实测），渲染层据此调整占位区大小。
 */
function applyViewIfChanged(s: Session): boolean {
  const view = G.measureGameView(s.gameHwnd)
  if (!view) return false
  const win = W.getClientSize(s.gameHwnd)
  const changed =
    view.width !== s.gameWidth ||
    view.height !== s.gameHeight ||
    view.relX !== s.viewRelX ||
    view.relY !== s.viewRelY ||
    win.width !== s.winWidth ||
    win.height !== s.winHeight
  if (changed) {
    s.gameWidth = view.width
    s.gameHeight = view.height
    s.viewRelX = view.relX
    s.viewRelY = view.relY
    s.winWidth = win.width || view.width
    s.winHeight = win.height || view.height
    s.buttons = G.collectGameButtons(s.gameHwnd)
    G.clipToView(s.gameHwnd, view)
  }
  return changed
}

/** 把游戏窗口按占位区摆到屏幕上的对应位置（画面区对齐占位区：窗口位置 = 占位区原点 - 画面区在窗口内的偏移） */
function placeGame(s: Session): void {
  if (!s.embedded || !s.gameHwnd || !s.embedPos || !W.isWindow(s.gameHwnd)) return
  // 练习窗口最小化时不动游戏窗口（归属窗口会被系统一起最小化，挪到 -32000 附近）
  if (W.isIconic(s.hostHwnd)) return
  const origin = W.clientToScreen(s.hostHwnd, 0, 0)
  const x = origin.x + s.embedPos.x - s.viewRelX
  const y = origin.y + s.embedPos.y - s.viewRelY
  // 用实际矩形判断（不用缓存）：最小化/还原后窗口可能被系统挪走，必须拉回来
  const r = W.getWindowRect(s.gameHwnd)
  const mismatch =
    r.left !== x ||
    r.top !== y ||
    r.right - r.left !== s.winWidth ||
    r.bottom - r.top !== s.winHeight
  if (!mismatch) return
  if (W.isIconic(s.gameHwnd) || r.left <= -30000 || r.top <= -30000) {
    // 随宿主一起被最小化了：先还原（不抢焦点），再摆位置
    W.showWindow(s.gameHwnd, W.SW_SHOWNOACTIVATE)
  }
  G.positionGameWindow(s.gameHwnd, x, y, s.winWidth, s.winHeight)
}

let stopConfirming = false

/**
 * 弹出原生的「结束练习」确认框
 * 原生对话框是独立顶层窗口，能盖在游戏窗口上面；网页里的弹层（ElMessageBox）会被归属游戏的顶层窗口挡住。
 */
async function requestStopConfirm(s: Session): Promise<void> {
  if (stopConfirming || session !== s) return
  stopConfirming = true
  try {
    const { response } = await dialog.showMessageBox(s.window, {
      type: 'warning',
      title: '结束练习',
      message: '结束练习',
      detail: '将停止规则模拟与返回上一杆，并关闭游戏。确定结束练习吗？',
      buttons: ['结束练习', '继续练习'],
      defaultId: 1,
      cancelId: 1,
      noLink: true
    })
    if (response === 0 && session === s) await stopPractice()
  } catch (error) {
    mainLog.warn('practice', '确认框异常', error)
  } finally {
    stopConfirming = false
  }
}

/* ────────────────────────── 练习窗口 ────────────────────────── */

function readHwnd(win: BrowserWindow): number {
  const buf = win.getNativeWindowHandle()
  return buf.length >= 8 ? Number(buf.readBigUInt64LE(0)) : buf.readUInt32LE(0)
}

function createPracticeWindow(): BrowserWindow {
  const workArea = screen.getPrimaryDisplay().workArea
  const win = new BrowserWindow({
    width: workArea.width,
    height: workArea.height,
    x: workArea.x,
    y: workArea.y,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    frame: false,
    autoHideMenuBar: true,
    title: '斯诺克练习',
    icon: join(app.getAppPath(), 'resources', 'icon.png'),
    backgroundColor: currentThemeState().effective === 'dark' ? '#131315' : '#eeeeee',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  win.on('ready-to-show', () => {
    if (win.isDestroyed()) return
    win.show()
    win.maximize()
    win.focus()
    // 主窗口最小化到后面，结束练习后恢复
    const main = getMainWindow()
    if (main && !main.isDestroyed()) main.minimize()
  })

  // 关闭练习窗口 = 请求结束练习（弹原生确认框；程序退出/主动 stop 时不拦）
  win.on('close', (event) => {
    if (isQuitting()) return
    const s = session
    if (!s || s.closing || s.window !== win) return
    event.preventDefault()
    win.show()
    win.focus()
    void requestStopConfirm(s)
  })

  // 练习窗口被移动/缩放时，游戏窗口（归属顶层窗口，屏幕坐标）跟着占位区走
  const followGame = (): void => {
    const s = session
    if (s && s.window === win) {
      placeGame(s)
      syncOverlayWindow(s)
    }
  }
  win.on('move', followGame)
  win.on('resize', followGame)
  win.on('restore', followGame)

  win.on('closed', () => {
    // 兜底：窗口被非正常销毁（不是 stopPractice 主动关的）
    const s = session
    if (s && s.window === win) {
      session = null
      cleanupSession(s)
      void G.closeGameProcesses()
      showMainWindow()
      broadcast()
    }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}#${PRACTICE_LIVE_PATH}`)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'), { hash: PRACTICE_LIVE_PATH })
  }
  return win
}

/* ────────────────────────── 快捷键 / 滚轮钩子 ────────────────────────── */

function registerShortcuts(s: Session): void {
  try {
    if (
      !globalShortcut.register('F7', () => {
        if (session === s && isPracticeForeground(s)) s.engine.requestUndo()
      })
    ) {
      mainLog.warn('practice', 'F7 全局快捷键注册失败')
    }
    if (
      !globalShortcut.register('F8', () => {
        if (session === s && isPracticeForeground(s)) s.engine.requestRedo()
      })
    ) {
      mainLog.warn('practice', 'F8 全局快捷键注册失败')
    }
    if (
      !globalShortcut.register('F10', () => {
        // 仅当练习窗口/游戏窗口在前台时响应
        if (session !== s || !isPracticeForeground(s)) return
        void requestStopConfirm(s)
      })
    ) {
      mainLog.warn('practice', 'F10 全局快捷键注册失败')
    }
  } catch (error) {
    mainLog.warn('practice', '注册全局快捷键异常', error)
  }
  const hkRes = registerAngleHotkey(s, s.advanced.angleHotkey)
  if (!hkRes.ok) {
    s.advanced.angleHotkeyError =
      hkRes.message ?? `快捷键 ${s.advanced.angleHotkey} 已被占用，请换一个`
    s.engine.addLog('角度测量：' + s.advanced.angleHotkeyError)
    mainLog.warn('practice', `角度测量快捷键 ${s.advanced.angleHotkey} 注册失败`)
  } else {
    s.advanced.angleHotkeyError = null
  }
}

function unregisterShortcuts(s: Session): void {
  for (const key of ['F7', 'F8', 'F10']) {
    if (globalShortcut.isRegistered(key)) globalShortcut.unregister(key)
  }
  if (s.angleHotkeyRegistered) {
    try {
      if (globalShortcut.isRegistered(s.advanced.angleHotkey)) {
        globalShortcut.unregister(s.advanced.angleHotkey)
      }
    } catch {
      // 忽略
    }
    s.angleHotkeyRegistered = false
  }
}

function installWheelHook(s: Session): void {
  try {
    const cb = (nCode: number, wParam: number, lParam: bigint): number => {
      try {
        if (nCode >= 0 && session === s) {
          const isButtonEvent =
            wParam === W.WM_LBUTTONDOWN ||
            wParam === W.WM_LBUTTONUP ||
            wParam === W.WM_RBUTTONDOWN ||
            wParam === W.WM_RBUTTONUP
          // 所有鼠标操作只在练习窗口/游戏窗口前台时生效
          if (isButtonEvent && isPracticeForeground(s)) {
            const info = W.decodeMouseHookStruct(lParam)
            const p = info.pt
            const rect = gameViewScreenRect(s)
            const insideGame =
              rect !== null &&
              p.x >= rect.x &&
              p.x < rect.x + rect.width &&
              p.y >= rect.y &&
              p.y < rect.y + rect.height
            if (s.advanced.placeMode) {
              if (insideGame) {
                if (wParam === W.WM_LBUTTONDOWN) {
                  const pt = { x: p.x, y: p.y }
                  setTimeout(() => {
                    if (session === s) handlePlaceLeftDown(s, pt)
                  }, 0)
                } else if (wParam === W.WM_RBUTTONDOWN) {
                  setTimeout(() => {
                    if (session === s) handlePlaceRightDown(s)
                  }, 0)
                }
                return 1
              }
            } else if (s.advanced.dotEnabled) {
              if (wParam === W.WM_RBUTTONDOWN) {
                const t = cursorToTable(s, p)
                if (t.inView && t.inTable) {
                  s.dotSwallowUp = true
                  const pt = { x: p.x, y: p.y }
                  setTimeout(() => {
                    if (session === s) handleDotRightDown(s, pt)
                  }, 0)
                  return 1
                }
              } else if (wParam === W.WM_RBUTTONUP && s.dotSwallowUp) {
                s.dotSwallowUp = false
                return 1
              }
            }
          }
          if (wParam === W.WM_MOUSEWHEEL && !s.advanced.placeMode && isPracticeForeground(s)) {
            const info = W.decodeMouseHookStruct(lParam)
            const raw = (info.mouseData >>> 16) & 0xffff
            const delta = raw >= 0x8000 ? raw - 0x10000 : raw
            if (delta !== 0 && s.engine.cursorOverGameWindow(info.pt)) {
              s.wheelAccum += delta
              while (s.wheelAccum >= 120) {
                s.wheelAccum -= 120
                s.engine.requestUndo()
              }
              while (s.wheelAccum <= -120) {
                s.wheelAccum += 120
                s.engine.requestRedo()
              }
            }
          }
        }
      } catch {
        // 钩子回调里不能抛
      }
      return W.callNextHookEx(s.wheelHook, nCode, wParam, lParam)
    }
    s.hookProc = W.registerHookCallback(cb)
    s.wheelHook = W.setWindowsHookEx(W.WH_MOUSE_LL, s.hookProc, W.getModuleHandle())
    if (!s.wheelHook) mainLog.warn('practice', '安装鼠标滚轮钩子失败')
  } catch (error) {
    mainLog.warn('practice', '安装鼠标滚轮钩子异常', error)
  }
}

function uninstallWheelHook(s: Session): void {
  try {
    if (s.wheelHook) {
      W.unhookWindowsHookEx(s.wheelHook)
      s.wheelHook = 0
    }
    if (s.hookProc) {
      W.unregisterHookCallback(s.hookProc)
      s.hookProc = null
    }
  } catch {
    // 忽略卸载异常
  }
}

/** Esc 清除轨迹/角度线：游戏窗口前台时用低级键盘钩子截获（此时键盘事件不进练习窗口网页） */
function installKeyboardHook(s: Session): void {
  try {
    const cb = (nCode: number, wParam: number, lParam: bigint): number => {
      try {
        if (nCode >= 0 && session === s) {
          const isDown = wParam === W.WM_KEYDOWN || wParam === W.WM_SYSKEYDOWN
          const isUp = wParam === W.WM_KEYUP || wParam === W.WM_SYSKEYUP
          if (isDown || isUp) {
            const info = W.decodeKeyboardHookStruct(lParam)
            if (info.vkCode === W.VK_ESCAPE) {
              if (isDown && isGameForeground(s) && hasDrawnLinesToClear(s)) {
                s.escSwallowUp = true
                setTimeout(() => {
                  if (session === s) clearDrawnLinesByEsc(s)
                }, 0)
                return 1
              }
              if (isUp && s.escSwallowUp) {
                s.escSwallowUp = false
                return 1
              }
            }
          }
        }
      } catch {
        // 钩子回调里不能抛
      }
      return W.callNextHookEx(s.keyboardHook, nCode, wParam, lParam)
    }
    s.keyHookProc = W.registerHookCallback(cb)
    s.keyboardHook = W.setWindowsHookEx(W.WH_KEYBOARD_LL, s.keyHookProc, W.getModuleHandle())
    if (!s.keyboardHook) mainLog.warn('practice', '安装键盘钩子失败')
  } catch (error) {
    mainLog.warn('practice', '安装键盘钩子异常', error)
  }
}

function uninstallKeyboardHook(s: Session): void {
  try {
    if (s.keyboardHook) {
      W.unhookWindowsHookEx(s.keyboardHook)
      s.keyboardHook = 0
    }
    if (s.keyHookProc) {
      W.unregisterHookCallback(s.keyHookProc)
      s.keyHookProc = null
    }
  } catch {
    // 忽略卸载异常
  }
}

/* ────────────────────────── 启动 + 嵌入 ────────────────────────── */

async function launchAndEmbed(s: Session): Promise<void> {
  if (s.startTaskRunning) return
  s.startTaskRunning = true
  s.error = null
  try {
    const gameDir = prepareGameDir()
    if (!gameDir) {
      throw new Error(
        app.isPackaged
          ? '安装目录里没有内置游戏文件'
          : '找不到游戏目录（开发环境需有本机游戏或先运行 prepare:game）'
      )
    }
    const res = await G.launchSnooker(gameDir, (stage, message) => {
      if (session !== s) return
      s.launchStage = stage
      s.launchMessage = message
    })
    if (session !== s) return
    if (!res.ok || !res.hwnd || !res.pid) throw new Error(res.message || '启动游戏失败')

    s.gamePid = res.pid
    s.gameHwnd = res.hwnd
    s.engine.gameHwnd = res.hwnd
    if (!W.isWindow(res.hwnd)) throw new Error('游戏窗口已经关闭')

    // 挂成练习窗口的归属顶层窗口（不是子窗口：光标/重绘/原生弹窗都正常）
    if (!G.attachGameWindow(res.hwnd, s.hostHwnd)) throw new Error('没能把游戏窗口挂到练习窗口上')
    s.embedded = true
    s.buttons = G.collectGameButtons(res.hwnd)
    // 画面区 = 渲染子窗口 AfxWnd42（不含游戏自带标题栏那条）：
    // 量出它 → 用窗口区域把窗口裁剪成只剩它 → 占位区按它的大小算；不去改游戏内部布局
    const view = G.measureGameView(res.hwnd)
    const winSize = W.getClientSize(res.hwnd)
    s.gameWidth = view?.width ?? winSize.width
    s.gameHeight = view?.height ?? winSize.height
    s.viewRelX = view?.relX ?? 0
    s.viewRelY = view?.relY ?? 0
    s.winWidth = winSize.width || s.gameWidth
    s.winHeight = winSize.height || s.gameHeight
    if (view) G.clipToView(res.hwnd, view)
    // 先藏再摆再显，避免初始位置跳一下
    W.showWindow(res.hwnd, W.SW_HIDE)
    if (s.embedPos) {
      placeGame(s)
    } else {
      // 渲染层还没来得及报占位区：先按宿主客户区居中摆（按画面区居中）
      const origin = W.clientToScreen(s.hostHwnd, 0, 0)
      const host = W.getClientSize(s.hostHwnd)
      const viewX = Math.max(0, Math.round((host.width - s.gameWidth) / 2))
      const viewY = Math.max(0, Math.round((host.height - s.gameHeight) / 2))
      G.positionGameWindow(
        res.hwnd,
        origin.x + viewX - s.viewRelX,
        origin.y + viewY - s.viewRelY,
        s.winWidth,
        s.winHeight
      )
    }
    W.showWindow(res.hwnd, W.SW_SHOWNOACTIVATE)
    s.engine.addLog('游戏已嵌入练习窗口')
    s.launchStage = 'done'
    s.launchMessage = ''
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (session === s) {
      s.launchStage = 'failed'
      s.launchMessage = message
      s.error = message
    }
    mainLog.warn('practice', '启动/嵌入游戏失败: ' + message)
  } finally {
    s.startTaskRunning = false
    if (session === s) broadcast()
  }
}

/* ────────────────────────── 会话生命周期 ────────────────────────── */

function cleanupSession(s: Session): void {
  unregisterShortcuts(s)
  uninstallWheelHook(s)
  uninstallKeyboardHook(s)
  if (s.stateTimer) {
    clearInterval(s.stateTimer)
    s.stateTimer = null
  }
  if (s.overlayTimer) {
    clearInterval(s.overlayTimer)
    s.overlayTimer = null
  }
  if (s.overlay && !s.overlay.isDestroyed()) {
    s.overlay.destroy()
    s.overlay = null
  }
  s.engine.onTrajectory = null
  s.engine.onShotStart = null
  s.engine.stop()
}

async function startPractice(): Promise<PracticeState> {
  const existing = session
  if (existing) {
    if (!existing.window.isDestroyed()) {
      if (existing.window.isMinimized()) existing.window.restore()
      existing.window.show()
      existing.window.focus()
    }
    if (!existing.embedded && !existing.startTaskRunning) void launchAndEmbed(existing)
    return getState()
  }

  if (!gameSourceDir()) {
    // 不建窗口也能把错误展示在入口页：建一个临时错误态？直接返回 idle + error 通过一次性状态？
    // 简化：抛给调用方（IPC reject），入口页用 catch 显示。这里返回带 error 的 idle。
    const st = idleState()
    st.error = app.isPackaged ? '安装目录里没有内置游戏文件' : '找不到游戏目录'
    return st
  }

  const prefsAll = getPreferences()
  const prefs = prefsAll.practice
  if (!prefs.ruleEnabled) {
    // 启动练习窗口时规则模拟默认开启（上一轮被高级功能自动关掉的不沿用）
    updatePreferences({ practice: { ...prefs, ruleEnabled: true } })
  }
  const win = createPracticeWindow()
  const hostHwnd = readHwnd(win)
  const engine = new PracticeEngine()
  engine.setRuleEnabled(true)

  const s: Session = {
    window: win,
    hostHwnd,
    engine,
    buttons: null,
    gameHwnd: 0,
    gamePid: 0,
    embedded: false,
    launchStage: 'idle',
    launchMessage: '',
    error: null,
    embedPos: null,
    viewRelX: 0,
    viewRelY: 0,
    winWidth: GAME_BIG.width,
    winHeight: GAME_BIG.height,
    gameWidth: GAME_BIG.width,
    gameHeight: GAME_BIG.height,
    sizeToggling: false,
    startTaskRunning: false,
    closing: false,
    stateTimer: null,
    lastStateJson: '',
    wheelHook: 0,
    hookProc: null,
    wheelAccum: 0,
    keyboardHook: 0,
    keyHookProc: null,
    escSwallowUp: false,
    overlay: null,
    advanced: {
      placeMode: false,
      trajectoryEnabled: false,
      recordCue: prefs.recordCue,
      recordCueAfterContact: prefs.recordCueAfterContact,
      recordTarget: prefs.recordTarget,
      shotColor: prefs.shotColor,
      cueColor: prefs.cueColor,
      angleEnabled: false,
      angleHotkey: prefs.angleHotkey,
      angleHotkeyError: null,
      angleShowDistance: prefs.angleShowDistance,
      dotEnabled: false,
      dotColor: prefs.dotColor
    },
    layouts: Layouts.listLayoutSummaries(),
    trajectories: [],
    trajSeq: 0,
    placeSelectedSlot: null,
    angleStartAngle: null,
    angleStartPoint: null,
    dots: [],
    dotSwallowUp: false,
    overlayTimer: null,
    pointerLastJson: '',
    angleHotkeyRegistered: false
  }
  session = s
  engine.onTrajectory = (data) => onEngineTrajectory(s, data)
  engine.onShotStart = () => onEngineShotStart(s)
  engine.setTrajectoryOptions(
    false,
    prefs.recordCue,
    prefs.recordCueAfterContact,
    prefs.recordTarget
  )
  engine.start()
  s.overlay = createOverlayWindow(s)
  registerShortcuts(s)
  installWheelHook(s)
  installKeyboardHook(s)
  s.stateTimer = setInterval(() => tickState(s), STATE_TICK_MS)
  s.overlayTimer = setInterval(() => pointerTick(s), POINTER_TICK_MS)
  broadcast()
  await launchAndEmbed(s)
  return getState()
}

async function stopPractice(): Promise<PracticeState> {
  const s = session
  if (!s) return getState()
  session = null
  cleanupSession(s)
  await G.closeGameProcesses()
  s.closing = true
  if (!s.window.isDestroyed()) s.window.close()
  showMainWindow()
  broadcast()
  return getState()
}

/** 应用退出时调用（will-quit）：同步收尾，主动把游戏进程收掉（练习窗口随 app 销毁，子窗口也会跟着没） */
export function shutdownPractice(): void {
  const s = session
  session = null
  if (s) {
    cleanupSession(s)
    s.closing = true
  }
  for (const pid of G.findGamePids()) {
    try {
      process.kill(pid)
    } catch {
      // 已退出
    }
  }
}

/* ────────────────────────── IPC ────────────────────────── */

function onEmbedRect(x: number, y: number, width: number, height: number): void {
  const s = session
  if (!s) return
  if (![x, y, width, height].every((v) => typeof v === 'number' && Number.isFinite(v))) return
  const px = Math.round(x)
  const py = Math.round(y)
  s.embedPos = { x: px, y: py }
  placeGame(s)
  syncOverlayWindow(s)
}

export function initPractice(): void {
  ipcMain.handle('practice:get-state', () => getState())
  ipcMain.handle('practice:start', () => startPractice())
  ipcMain.handle('practice:stop', () => stopPractice())
  ipcMain.handle('practice:request-stop', async () => {
    const s = session
    if (s) await requestStopConfirm(s)
  })
  ipcMain.handle('practice:undo', () => {
    session?.engine.requestUndo()
  })
  ipcMain.handle('practice:redo', () => {
    session?.engine.requestRedo()
  })
  ipcMain.handle('practice:reset', () => {
    const s = session
    if (!s) return
    s.engine.requestReset()
    s.placeSelectedSlot = null
    clearAngleStart(s)
    clearTrajectoriesInternal(s)
    clearDotsInternal(s)
    pushOverlayFull(s)
    syncOverlayWindow(s)
    broadcast()
  })
  ipcMain.handle('practice:set-rule', (_event, enabled: boolean) => {
    const value = Boolean(enabled)
    const s = session
    // 规则模拟只与自由摆球互斥；轨迹/角度可与规则同时开启
    if (value && s && s.advanced.placeMode) {
      return getState()
    }
    const prefs = getPreferences()
    updatePreferences({ practice: { ...prefs.practice, ruleEnabled: value } })
    s?.engine.setRuleEnabled(value)
    broadcast()
    return getState()
  })
  ipcMain.handle('practice:advanced-set', (_event, patch: PracticeAdvancedPatch) => {
    const s = session
    if (!s) return getState()
    applyAdvancedPatch(s, patch && typeof patch === 'object' ? patch : {})
    broadcast()
    return getState()
  })
  ipcMain.handle('practice:clear-trajectories', () => {
    const s = session
    if (s) {
      clearTrajectoriesInternal(s)
      s.engine.addLog('已清除全部轨迹')
      broadcast()
    }
    return getState()
  })
  ipcMain.handle('practice:clear-dots', () => {
    const s = session
    if (s) {
      clearDotsInternal(s)
      s.engine.addLog('已清除全部白点')
      syncOverlayWindow(s)
      broadcast()
    }
    return getState()
  })
  ipcMain.handle('practice:clear-lines', () => {
    const s = session
    if (s) clearDrawnLinesByEsc(s)
    return getState()
  })
  ipcMain.handle('practice:layout-load', (_event, id: unknown) => loadLayoutSession(id))
  ipcMain.handle('practice:layout-save', (_event, name: unknown) => saveLayoutSession(name))
  ipcMain.handle('practice:layout-rename', (_event, id: unknown, name: unknown) =>
    renameLayoutSession(id, name)
  )
  ipcMain.handle('practice:layout-delete', (_event, id: unknown) => deleteLayoutSession(id))
  ipcMain.handle('practice:angle-hotkey', (_event, accel: unknown) => changeAngleHotkey(accel))
  ipcMain.handle('practice:overlay-state', () => {
    const s = session
    return s ? buildOverlayFullState(s) : emptyOverlayState()
  })
  ipcMain.on('practice:embed-rect', (_event, x: number, y: number, w: number, h: number) => {
    onEmbedRect(x, y, w, h)
  })
  ipcMain.handle('practice:game-settings', () => {
    const s = session
    if (s?.buttons && s.gameHwnd && W.isWindow(s.gameHwnd)) G.openGameSettings(s.buttons)
  })
  ipcMain.handle('practice:toggle-size', async () => {
    const s = session
    if (!s?.buttons || !s.gameHwnd || !W.isWindow(s.gameHwnd) || s.sizeToggling) return
    s.sizeToggling = true
    try {
      const beforeW = s.gameWidth
      const beforeH = s.gameHeight
      // 先藏起来再让游戏换尺寸：换完前画面不可见，避免中间态闪一下
      W.showWindow(s.gameHwnd, W.SW_HIDE)
      G.toggleGameSizeWindow(s.gameHwnd, s.buttons)
      let changed = false
      for (let i = 0; i < 60; i++) {
        await G.sleep(40)
        if (session !== s || !W.isWindow(s.gameHwnd)) break
        const view = G.measureGameView(s.gameHwnd)
        if (view && (view.width !== beforeW || view.height !== beforeH)) {
          changed = true
          break
        }
      }
      if (session === s && W.isWindow(s.gameHwnd)) {
        if (changed) {
          applyViewIfChanged(s)
          broadcast() // 渲染层拿到新 gameWidth/Height → 占位区改大小 → 发 embedRect
          pushOverlayFull(s)
          await G.sleep(160) // 等渲染层把新占位矩形报上来（onEmbedRect → placeGame）
        }
        if (session === s && W.isWindow(s.gameHwnd)) {
          placeGame(s)
          W.showWindow(s.gameHwnd, W.SW_SHOWNOACTIVATE)
          syncOverlayWindow(s)
        }
      }
    } finally {
      s.sizeToggling = false
    }
  })
}
