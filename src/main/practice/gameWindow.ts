/**
 * 游戏窗口相关：启动器自动化、找窗口、嵌入（SetParent）、转发游戏自带按钮、关游戏
 *
 * 这些操作 2026-12-29 都用真实游戏验证过：
 *   - 启动器对话框（#32770「请选择桌球类型」）子控件 ComboBox/Button 用 SendMessage 选择并点击即可
 *   - 嵌入：去边框样式 → SetParent(游戏, 宿主) → SetWindowPos 摆到占位区
 *   - 嵌入前游戏窗口若是前台窗口，游戏会自动隐藏自带的 26px 标题栏（干净的整幅球桌）；
 *     否则/或之后标题栏又出现时也不影响使用（球桌区域 712px 高）
 *   - 游戏标题栏按钮是真实的 Button 子窗口；即使被游戏隐藏，PostMessage(BM_CLICK) 仍有效
 */
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import type { PracticeLaunchStage } from '@shared/types/practice'
import { mainLog } from '../log'
import * as W from './win32'

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

const LAUNCHER_EXE = 'QQ2D桌球单机版.exe'
const GAME_EXE = 'PocketRPG.exe'

export function gameExecutables(gameDir: string): { launcher: string; game: string } {
  return {
    launcher: join(gameDir, LAUNCHER_EXE),
    game: join(gameDir, 'PocketRPG', GAME_EXE)
  }
}

export function findGamePids(): number[] {
  return W.findPids(GAME_EXE)
}

export function findLauncherPids(): number[] {
  return W.findPids(LAUNCHER_EXE)
}

/** 找游戏主窗口：同 pid、可见、类名 #32770，取面积最大的那个（与旧 C# FindGameWindow 一致） */
export function findGameWindow(pid: number): number {
  let best = 0
  let bestArea = 0
  W.enumWindows((h) => {
    if (W.getWindowPid(h) !== pid) return true
    if (!W.isWindowVisible(h)) return true
    if (W.getClassName(h) !== '#32770') return true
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

function findLauncherDialog(): number {
  let found = 0
  W.enumWindows((h) => {
    if (W.getClassName(h) !== '#32770') return true
    const title = W.getWindowText(h)
    if (title.includes('请选择桌球类型')) {
      found = h
      return false
    }
    return true
  })
  return found
}

export interface LaunchResult {
  ok: boolean
  pid?: number
  hwnd?: number
  message: string
}

export type StageFn = (stage: PracticeLaunchStage, message: string) => void

/**
 * 启动游戏并直接进斯诺克：起启动器 → 等「请选择桌球类型」对话框 → 选 斯洛克(下标 0) → 点确定 →
 * 等 PocketRPG.exe 出现并找到它的主窗口。
 * 若游戏已经在跑：直接返回现有进程/窗口。
 */
export async function launchSnooker(gameDir: string, onStage: StageFn): Promise<LaunchResult> {
  const existing = findGamePids()
  if (existing.length > 0) {
    const pid = existing[0]
    onStage('waiting-game', '检测到游戏已在运行，正在连接…')
    for (let i = 0; i < 60; i++) {
      const hwnd = findGameWindow(pid)
      if (hwnd) return { ok: true, pid, hwnd, message: '游戏已在运行' }
      await sleep(150)
    }
    return { ok: false, message: '游戏进程在运行，但找不到游戏窗口' }
  }

  const { launcher, game } = gameExecutables(gameDir)
  onStage('launching', '正在打开游戏…')
  try {
    const child = spawn(launcher, [], { cwd: gameDir, stdio: 'ignore', windowsHide: false })
    child.on('error', () => undefined)
  } catch (error) {
    return {
      ok: false,
      message: '启动游戏失败：' + (error instanceof Error ? error.message : String(error))
    }
  }
  void game

  // 等对话框
  onStage('waiting-dialog', '正在等待游戏启动对话框…')
  let dlg = 0
  for (let i = 0; i < 100; i++) {
    await sleep(150)
    if (findGamePids().length > 0) break
    dlg = findLauncherDialog()
    if (dlg) break
  }

  if (dlg) {
    onStage('selecting', '正在选择斯诺克…')
    await sleep(200)
    // 「选斯洛克 → 点确定」的自动化：偶发一次点不下去（实测第二次启动时出现过），多试几轮、换着方式触发
    for (let attempt = 1; attempt <= 6 && W.isWindow(dlg); attempt++) {
      let combo = 0
      let okBtn = 0
      let okText = ''
      W.enumChildWindows(dlg, (h) => {
        const cls = W.getClassName(h)
        if (cls === 'ComboBox') combo = h
        if (cls === 'Button') {
          const text = W.getWindowTextViaMessage(h)
          if (text.startsWith('确定')) {
            okBtn = h
            okText = text
          }
        }
        return true
      })
      if (attempt === 1) {
        mainLog.info(
          `practice 启动器对话框 0x${dlg.toString(16)}: combo=0x${combo.toString(16)} ok=0x${okBtn.toString(16)} (${okText})`
        )
      }
      if (combo) {
        W.sendMessage(combo, W.CB_SETCURSEL, 0, 0) // 0 = 斯洛克
        const cid = W.getDlgCtrlId(combo)
        W.sendMessage(dlg, W.WM_COMMAND, ((1 << 16) | (cid & 0xffff)) >>> 0, combo) // CBN_SELCHANGE
        await sleep(250)
      }
      if (!okBtn) {
        await sleep(250)
        continue
      }
      if (attempt % 2 === 1) W.postMessage(okBtn, W.BM_CLICK, 0, 0)
      else W.sendMessage(okBtn, W.BM_CLICK, 0, 0)
      await sleep(350)
      if (!W.isWindow(dlg)) break
      // 最后几轮：直接给对话框发 IDOK 的 WM_COMMAND 兜底
      if (attempt >= 4) {
        W.postMessage(dlg, W.WM_COMMAND, 1, okBtn)
        await sleep(350)
      }
    }
    if (W.isWindow(dlg)) mainLog.warn('practice', '启动器对话框多次尝试后仍未关闭')
  }

  // 等 PocketRPG.exe 进程
  onStage('waiting-game', '正在等待游戏窗口…')
  let pid = 0
  for (let i = 0; i < 120; i++) {
    await sleep(150)
    const pids = findGamePids()
    if (pids.length > 0) {
      pid = pids[0]
      break
    }
  }
  if (!pid) {
    return {
      ok: false,
      message: dlg
        ? '已点击确定，但游戏进程没有出现'
        : '没有等到「请选择桌球类型」对话框，请手动启动游戏'
    }
  }

  // 等主窗口
  for (let i = 0; i < 160; i++) {
    const hwnd = findGameWindow(pid)
    if (hwnd) return { ok: true, pid, hwnd, message: '' }
    await sleep(150)
  }
  return { ok: false, pid, message: '游戏进程已启动，但没等到游戏窗口' }
}

/** 让游戏窗口成为前台窗口（它在嵌入前是前台窗口时，嵌入后会切到干净的无内置标题栏布局） */
export async function ensureGameForeground(gameHwnd: number): Promise<boolean> {
  if (W.getForegroundWindow() === gameHwnd) return true
  W.setForegroundWindow(gameHwnd)
  await sleep(120)
  if (W.getForegroundWindow() === gameHwnd) return true
  // 再试一次（进程刚收到过输入时有效）
  W.setForegroundWindow(gameHwnd)
  await sleep(120)
  return W.getForegroundWindow() === gameHwnd
}

/** 把游戏窗口嵌进宿主窗口：去边框改子窗口样式 → SetParent → 摆到 (x,y,w,h) */
export function embedGameWindow(
  gameHwnd: number,
  hostHwnd: number,
  x: number,
  y: number,
  w: number,
  h: number
): boolean {
  const style = W.getWindowLongPtr(gameHwnd, W.GWL_STYLE)
  const exStyle = W.getWindowLongPtr(gameHwnd, W.GWL_EXSTYLE)
  const strip =
    (W.WS_POPUP |
      W.WS_CAPTION |
      W.WS_THICKFRAME |
      W.WS_SYSMENU |
      W.WS_MINIMIZEBOX |
      W.WS_MAXIMIZEBOX |
      W.WS_BORDER |
      W.WS_DLGFRAME) >>>
    0
  const newStyle = ((style & ~strip) | W.WS_CHILD | W.WS_CLIPCHILDREN | W.WS_CLIPSIBLINGS | 0) >>> 0
  const exStrip =
    (W.WS_EX_APPWINDOW |
      W.WS_EX_WINDOWEDGE |
      W.WS_EX_CLIENTEDGE |
      W.WS_EX_DLGMODALFRAME |
      W.WS_EX_TOPMOST) >>>
    0
  const newExStyle = (exStyle & ~exStrip) >>> 0

  // intptr 参数：超过 2^31 的值按有符号数传（koffi 会符号扩展到 64 位）
  W.setWindowLongPtr(gameHwnd, W.GWL_STYLE, newStyle | 0)
  W.setWindowLongPtr(gameHwnd, W.GWL_EXSTYLE, newExStyle | 0)
  W.setParent(gameHwnd, hostHwnd)
  const flags = W.SWP_FRAMECHANGED | W.SWP_SHOWWINDOW | W.SWP_NOACTIVATE
  W.setWindowPos(gameHwnd, 0, x, y, w, h, flags)
  W.showWindow(gameHwnd, W.SW_SHOW)
  return W.getParent(gameHwnd) === hostHwnd
}

/** 只挪位置/尺寸（渲染层占位区变化时调用） */
export function positionGameWindow(
  gameHwnd: number,
  x: number,
  y: number,
  w: number,
  h: number
): void {
  W.setWindowPos(gameHwnd, 0, x, y, w, h, W.SWP_FRAMECHANGED | W.SWP_NOACTIVATE | W.SWP_SHOWWINDOW)
}

/** 把键盘焦点给游戏窗口（跨进程要 AttachThreadInput；SetFocus 后游戏对话框会把焦点转给它自己的子控件） */
export function focusGameWindow(gameHwnd: number): void {
  const our = W.getCurrentThreadId()
  const gameThread = W.getWindowThreadId(gameHwnd)
  W.attachThreadInput(our, gameThread, true)
  W.setFocus(gameHwnd)
  W.attachThreadInput(our, gameThread, false)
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

/** 关闭游戏进程：先对主窗口 WM_CLOSE，等一会儿还在就强杀（PocketRPG 与启动器都处理） */
export async function closeGameProcesses(): Promise<void> {
  const gamePids = findGamePids()
  for (const pid of gamePids) {
    const hwnd = findGameWindow(pid)
    if (hwnd) W.postMessage(hwnd, W.WM_CLOSE, 0, 0)
  }
  for (let i = 0; i < 15; i++) {
    await sleep(120)
    if (findGamePids().length === 0) break
  }
  for (const pid of findGamePids()) {
    try {
      process.kill(pid)
    } catch {
      // 已退出
    }
  }
  for (const pid of findLauncherPids()) {
    try {
      process.kill(pid)
    } catch {
      // 已退出
    }
  }
}
