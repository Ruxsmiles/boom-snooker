/**
 * 游戏窗口相关：直接启动游戏并进入练习模式、找窗口、嵌入、转发游戏自带按钮、关游戏
 *
 * 这些操作 2026-12-29 都用真实游戏验证过：
 *   - 嵌入：去边框样式 → SetParent(游戏, 宿主) → SetWindowPos 摆到占位区
 *   - 嵌入前游戏窗口若是前台窗口，游戏会自动隐藏自带的 26px 标题栏（干净的整幅球桌）；
 *     否则/或之后标题栏又出现时也不影响使用（球桌区域 712px 高）
 *   - 游戏标题栏按钮是真实的 Button 子窗口；即使被游戏隐藏，PostMessage(BM_CLICK) 仍有效
 *   - 2027-01-02：不再经过旧第三方启动器（QQ2D桌球单机版.exe）——直接启动 PocketRPG.exe，
 *     等它隐藏的主窗口出现后写入斯诺克类型并发送两条私有消息，游戏自己进入练习模式（见 enterPracticeMode）
 */
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import type { PracticeLaunchStage } from '@shared/types/practice'
import * as W from './win32'

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

const GAME_EXE = 'PocketRPG.exe'
const GAME_MAIN_CLASS = '#32770'
/** 游戏主窗口里的隐藏按钮文字，用来在窗口还没显示时认出它 */
const GAME_MARKER_BUTTON = 'REPLAY_F55'
/** 旧启动器逆向得到的私有消息：先发 0x4CC 再发 0x4D3 进入单机练习模式（0x4D3 才是关键） */
const WM_PRACTICE_READY = 0x4cc
const WM_PRACTICE_START = 0x4d3
/** PocketRPG.exe 无 ASLR，ImageBase 固定 0x400000；+0x2F5F8 是游戏类型：斯洛克 0x10 / 八球 5 / 九球 4 */
const GAME_IMAGE_BASE = 0x400000
const GAME_TYPE_RVA = 0x2f5f8
const GAME_TYPE_SNOOKER = 0x10

export function gameExecutables(gameDir: string): { game: string } {
  return {
    game: join(gameDir, 'PocketRPG', GAME_EXE)
  }
}

export function findGamePids(): number[] {
  return W.findPids(GAME_EXE)
}

/** 找已显示的游戏主窗口：同 pid、可见、类名 #32770，取面积最大的那个（与旧 C# FindGameWindow 一致） */
export function findGameWindow(pid: number): number {
  let best = 0
  let bestArea = 0
  W.enumWindows((h) => {
    if (W.getWindowPid(h) !== pid) return true
    if (!W.isWindowVisible(h)) return true
    if (W.getClassName(h) !== GAME_MAIN_CLASS) return true
    const r = W.getWindowRect(h)
    const area = (r.right - r.left) * (r.bottom - r.top)
    if (area > bestArea) {
      bestArea = area
      best = h
    }
    return true
  })
  return best
}

/** 找游戏主窗口（未显示时也能找到）：同 pid、#32770 且里面有隐藏按钮 REPLAY_F55 */
function findRawGameWindow(pid: number): number {
  let found = 0
  W.enumWindows((h) => {
    if (W.getWindowPid(h) !== pid) return true
    if (W.getClassName(h) !== GAME_MAIN_CLASS) return true
    let isGame = false
    W.enumChildWindows(h, (c) => {
      if (
        W.getClassName(c) === 'Button' &&
        W.getWindowTextViaMessage(c).trim() === GAME_MARKER_BUTTON
      ) {
        isGame = true
        return false
      }
      return true
    })
    if (isGame) {
      found = h
      return false
    }
    return true
  })
  return found
}

/** 写斯诺克类型并向游戏主窗口发私有消息：游戏从等待房间切到单机练习模式并显示窗口 */
function enterPracticeMode(pid: number, hwnd: number): void {
  const handle = W.openProcess(
    W.PROCESS_VM_WRITE | W.PROCESS_VM_OPERATION | W.PROCESS_QUERY_INFORMATION,
    pid
  )
  if (handle) {
    const buf = Buffer.alloc(4)
    buf.writeUInt32LE(GAME_TYPE_SNOOKER, 0)
    W.writeProcessMemory(handle, GAME_IMAGE_BASE + GAME_TYPE_RVA, buf, 4)
    W.closeHandle(handle)
  }
  W.sendMessage(hwnd, WM_PRACTICE_READY, 1, 0)
  W.sendMessage(hwnd, WM_PRACTICE_START, 1, 0)
}

export interface LaunchResult {
  ok: boolean
  pid?: number
  hwnd?: number
  message: string
}

export type StageFn = (stage: PracticeLaunchStage, message: string) => void

/**
 * 把某进程的所有可见顶层窗口标成工具窗口：任务栏和 Alt+Tab 里不再出现它的按钮。
 * 游戏窗口挂上 owner 后本来就不进任务栏，但进程里还留着一个无 owner 的
 * 顶层小窗口（Afx 类，屏幕外 136×39），它的任务栏图标要靠这个去掉。
 */
export function hideProcessTaskbarButtons(pid: number): void {
  const hwnds: number[] = []
  W.enumWindows((h) => {
    if (W.getWindowPid(h) === pid && W.isWindowVisible(h)) hwnds.push(h)
    return true
  })
  for (const h of hwnds) W.makeToolWindow(h)
}

/**
 * 启动游戏并直接进斯诺克：直接起 PocketRPG.exe（无参数，工作目录=游戏根目录）→
 * 等它隐藏的主窗口出现（#32770 + 隐藏按钮 REPLAY_F55）→ 写类型 0x10 + 发两条私有消息 →
 * 等窗口显示出来。若游戏已经在跑：进入/等待现有游戏的练习模式窗口。
 */
export async function launchSnooker(gameDir: string, onStage: StageFn): Promise<LaunchResult> {
  const existing = findGamePids()
  if (existing.length > 0) {
    const pid = existing[0]
    onStage('waiting-game', '检测到游戏已在运行，正在连接…')
    let raw = 0
    for (let i = 0; i < 60; i++) {
      const hwnd = findGameWindow(pid)
      if (hwnd) {
        hideProcessTaskbarButtons(pid)
        return { ok: true, pid, hwnd, message: '游戏已在运行' }
      }
      raw = findRawGameWindow(pid)
      if (raw) break
      await sleep(100)
    }
    if (raw) enterPracticeMode(pid, raw)
    for (let i = 0; i < 60; i++) {
      const hwnd = findGameWindow(pid)
      if (hwnd) {
        hideProcessTaskbarButtons(pid)
        return { ok: true, pid, hwnd, message: '游戏已在运行' }
      }
      await sleep(150)
    }
    return { ok: false, message: '游戏进程在运行，但找不到游戏窗口' }
  }

  const { game } = gameExecutables(gameDir)
  onStage('launching', '正在打开游戏…')
  let pid: number
  try {
    const child = spawn(game, [], { cwd: gameDir, stdio: 'ignore', windowsHide: false })
    child.on('error', () => undefined)
    child.unref()
    pid = child.pid ?? 0
  } catch (error) {
    return {
      ok: false,
      message: '启动游戏失败：' + (error instanceof Error ? error.message : String(error))
    }
  }
  if (!pid) return { ok: false, message: '启动游戏失败：无法创建游戏进程' }

  // 等隐藏的游戏主窗口出现（约 0.3s）
  onStage('waiting-game', '正在进入斯诺克练习模式…')
  let raw = 0
  for (let i = 0; i < 150; i++) {
    raw = findRawGameWindow(pid)
    if (raw) break
    await sleep(100)
  }
  if (!raw) return { ok: false, pid, message: '游戏进程已启动，但没等到游戏窗口' }
  enterPracticeMode(pid, raw)

  // 等游戏自己把窗口显示出来
  for (let i = 0; i < 100; i++) {
    const hwnd = findGameWindow(pid)
    if (hwnd) {
      hideProcessTaskbarButtons(pid)
      return { ok: true, pid, hwnd, message: '' }
    }
    await sleep(100)
  }
  return { ok: false, pid, message: '游戏已启动，但窗口没有显示出来' }
}

/**
 * 把游戏窗口挂成宿主窗口的「归属窗口」（owned window，不是子窗口）：
 *   - 游戏仍是顶层弹窗（不改样式），由它自己的线程拥有光标 → 游戏自带的抓手/瞄准圈光标正常
 *   - 归属窗口永远在宿主之上、随宿主最小化/销毁、不进任务栏和 Alt+Tab
 *   - 它是独立顶层窗口，网页内容重绘（悬停动画、状态更新）不会闪到它
 *
 * 历史：最早用 SetParent 改成子窗口（嵌入），踩了三个坑：游戏光标不生效、网页重绘把游戏窗口闪花、
 * 页面上的确认框被游戏窗口盖住；2026-12-30 改为归属顶层窗口 + 原生确认框。
 */
export function attachGameWindow(gameHwnd: number, hostHwnd: number): boolean {
  // GWLP_HWNDPARENT 对顶层窗口就是「owner」；不改父子关系
  W.setWindowLongPtr(gameHwnd, W.GWLP_HWNDPARENT, hostHwnd)
  return W.getWindow(gameHwnd, W.GW_OWNER) === hostHwnd
}

/** 按屏幕坐标把游戏窗口摆到 (x,y,w,h)（顶层窗口坐标是屏幕坐标；不改变显示/隐藏） */
export function positionGameWindow(
  gameHwnd: number,
  x: number,
  y: number,
  w: number,
  h: number
): void {
  W.setWindowPos(gameHwnd, 0, x, y, w, h, W.SWP_NOACTIVATE)
}

/** 游戏渲染子窗口（AfxWnd42）相对游戏窗口的位置与尺寸 —— 也就是球桌画面真正占用的区域 */
export interface GameView {
  relX: number
  relY: number
  width: number
  height: number
}

/** 量出游戏渲染子窗口相对游戏窗口的位置/尺寸（大窗口 0,26,1024,712；小窗口按游戏自己的布局实测） */
export function measureGameView(gameHwnd: number): GameView | null {
  if (!W.isWindow(gameHwnd)) return null
  const wr = W.getWindowRect(gameHwnd)
  let af = 0
  W.enumChildWindows(gameHwnd, (h) => {
    if (W.getParent(h) === gameHwnd && W.getClassName(h) === 'AfxWnd42') {
      af = h
      return false
    }
    return true
  })
  if (!af) return null
  const ar = W.getWindowRect(af)
  const width = ar.right - ar.left
  const height = ar.bottom - ar.top
  if (width < 200 || height < 200) return null
  return { relX: ar.left - wr.left, relY: ar.top - wr.top, width, height }
}

/**
 * 把游戏窗口裁剪成只剩渲染区（SetWindowRgn 窗口区域，裁掉自带标题栏那条）：
 *   - 顶层模式下游戏会在窗口顶部 26px 画自己的标题栏（复位/播放/商城/最小化/关闭…）
 *   - 不去改游戏内部布局（之前强行改 AfxWnd42 尺寸导致坐标错位/闪烁/光标偏移），
 *     而是用窗口区域把标题栏整条裁到可视范围之外；窗口区域同时作用于绘制与点击命中
 */
export function clipToView(gameHwnd: number, view: GameView): boolean {
  const rgn = W.createRectRgn(view.relX, view.relY, view.relX + view.width, view.relY + view.height)
  if (!rgn) return false
  const ok = W.setWindowRgn(gameHwnd, rgn, true)
  // SetWindowRgn 成功后 region 归系统所有，不能删；失败才释放
  if (!ok) W.deleteObject(rgn)
  return ok
}

export interface GameButtons {
  /** 按钮文字（MIN/CLOSE/OPTION/NORMAL/MAX/...）→ 窗口句柄 */
  byName: Map<string, number>
}

export function collectGameButtons(gameHwnd: number): GameButtons {
  const byName = new Map<string, number>()
  W.enumChildWindows(gameHwnd, (h) => {
    if (W.getClassName(h) === 'Button') {
      const text = W.getWindowTextViaMessage(h).trim()
      if (text) byName.set(text, h)
    }
    return true
  })
  return { byName }
}

export function clickGameButton(buttons: GameButtons, name: string): boolean {
  const hwnd = buttons.byName.get(name)
  if (!hwnd || !W.isWindow(hwnd)) return false
  return W.postMessage(hwnd, W.BM_CLICK, 0, 0)
}

/** 弹游戏自己的「游戏设置」窗口（点它标题栏上的 OPTION 按钮；隐藏状态也能生效） */
export function openGameSettings(buttons: GameButtons): boolean {
  return clickGameButton(buttons, 'OPTION')
}

/** 切换游戏大/小窗口：大窗口(1024×738)点 NORMAL 回小窗口，小窗口点 MAX 回大窗口 */
export function toggleGameSizeWindow(gameHwnd: number, buttons: GameButtons): boolean {
  const size = W.getClientSize(gameHwnd)
  if (size.width >= 1024) return clickGameButton(buttons, 'NORMAL')
  return clickGameButton(buttons, 'MAX')
}

/**
 * 关闭游戏进程：直接结束（PocketRPG 与启动器）。
 * 不走 WM_CLOSE —— 游戏收到关闭会弹它自己的「确认退出」窗口（出现在游戏窗口左上角附近），
 * 而结束练习在先弹过我们自己的原生确认框了，这里的关闭是无条件执行的。
 */
export async function closeGameProcesses(): Promise<void> {
  for (const pid of findGamePids()) {
    try {
      process.kill(pid)
    } catch {
      // 已退出
    }
  }
  for (let i = 0; i < 15; i++) {
    if (findGamePids().length === 0) break
    await sleep(100)
  }
}
