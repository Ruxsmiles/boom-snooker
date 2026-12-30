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
  type PracticeLaunchStage,
  type PracticeState
} from '@shared/types/practice'
import { mainLog } from '../log'
import { getPreferences, updatePreferences } from '../preferences'
import { currentThemeState } from '../theme'
import { isQuitting } from '../tray'
import { getMainWindow, showMainWindow } from '../window'
import { PracticeEngine } from './engine'
import * as G from './gameWindow'
import * as W from './win32'

/** 开发环境的本机游戏目录（打包版不用它：用安装包内置的 resources/game） */
const DEV_GAME_DIR = 'E:\\防安全删除\\QQ2D桌球单机版\\QQ2Dzqdjb'
const GAME_VERSION_MARKER = '.snooker-game-version'

const STATE_TICK_MS = 200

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
}

let session: Session | null = null

/* ────────────────────────── 游戏目录（内置分发） ────────────────────────── */

function bundledGameDir(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'game')
    : join(app.getAppPath(), 'resources', 'game')
}

function hasLauncher(dir: string): boolean {
  return (
    existsSync(join(dir, 'QQ2D桌球单机版.exe')) &&
    existsSync(join(dir, 'PocketRPG', 'PocketRPG.exe'))
  )
}

/** 找到可用的游戏来源目录 */
function gameSourceDir(): string | null {
  if (app.isPackaged) {
    const bundled = bundledGameDir()
    return hasLauncher(bundled) ? bundled : null
  }
  // dev：优先本机原始游戏目录（开发机已有），没有再退回 resources/game
  if (hasLauncher(DEV_GAME_DIR)) return DEV_GAME_DIR
  const bundled = bundledGameDir()
  return hasLauncher(bundled) ? bundled : null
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
  const want = app.getVersion()
  let ok: boolean
  try {
    ok = readFileSync(marker, 'utf8').trim() === want && hasLauncher(target)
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
    error: null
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
    error: s.error
  }
}

function broadcast(): void {
  const state = getState()
  if (session) session.lastStateJson = JSON.stringify(state)
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('practice:state', state)
  }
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
    } else if (s.embedded) {
      applyViewIfChanged(s)
      placeGame(s)
    }
  }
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
    if (s && s.window === win) placeGame(s)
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
    if (!globalShortcut.register('F7', () => s.engine.requestUndo())) {
      mainLog.warn('practice', 'F7 全局快捷键注册失败')
    }
    if (!globalShortcut.register('F8', () => s.engine.requestRedo())) {
      mainLog.warn('practice', 'F8 全局快捷键注册失败')
    }
    if (
      !globalShortcut.register('F10', () => {
        // 仅当练习窗口或游戏窗口在前台时响应
        if (session !== s) return
        const fg = W.getForegroundWindow()
        if (fg === s.hostHwnd || fg === s.gameHwnd || W.getAncestor(fg, W.GA_ROOT) === s.hostHwnd) {
          void requestStopConfirm(s)
        }
      })
    ) {
      mainLog.warn('practice', 'F10 全局快捷键注册失败')
    }
  } catch (error) {
    mainLog.warn('practice', '注册全局快捷键异常', error)
  }
}

function unregisterShortcuts(): void {
  for (const key of ['F7', 'F8', 'F10']) {
    if (globalShortcut.isRegistered(key)) globalShortcut.unregister(key)
  }
}

function installWheelHook(s: Session): void {
  try {
    const cb = (nCode: number, wParam: number, lParam: bigint): number => {
      try {
        if (nCode >= 0 && wParam === W.WM_MOUSEWHEEL && session === s) {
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
  unregisterShortcuts()
  uninstallWheelHook(s)
  if (s.stateTimer) {
    clearInterval(s.stateTimer)
    s.stateTimer = null
  }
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

  const win = createPracticeWindow()
  const hostHwnd = readHwnd(win)
  const engine = new PracticeEngine()
  engine.setRuleEnabled(getPreferences().practice.ruleEnabled)
  engine.start()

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
    wheelAccum: 0
  }
  session = s
  registerShortcuts(s)
  installWheelHook(s)
  s.stateTimer = setInterval(() => tickState(s), STATE_TICK_MS)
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
  for (const pid of [...G.findGamePids(), ...G.findLauncherPids()]) {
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
    session?.engine.requestReset()
  })
  ipcMain.handle('practice:set-rule', (_event, enabled: boolean) => {
    const value = Boolean(enabled)
    const prefs = getPreferences()
    updatePreferences({ practice: { ...prefs.practice, ruleEnabled: value } })
    session?.engine.setRuleEnabled(value)
    broadcast()
    return getState()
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
          await G.sleep(160) // 等渲染层把新占位矩形报上来（onEmbedRect → placeGame）
        }
        if (session === s && W.isWindow(s.gameHwnd)) {
          placeGame(s)
          W.showWindow(s.gameHwnd, W.SW_SHOWNOACTIVATE)
        }
      }
    } finally {
      s.sizeToggling = false
    }
  })
}
