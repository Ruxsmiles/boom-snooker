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
/**
 * 把某进程的所有可见顶层窗口标成工具窗口：任务栏和 Alt+Tab 里不再出现它的按钮。
 * 游戏的对话框挂上 owner 后本来就不进任务栏，但进程里还留着一个无 owner 的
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

export async function launchSnooker(gameDir: string, onStage: StageFn): Promise<LaunchResult> {
  const existing = findGamePids()
  if (existing.length > 0) {
    const pid = existing[0]
    onStage('waiting-game', '检测到游戏已在运行，正在连接…')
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
    // 启动器对话框本身也不要在任务栏露脸（从出现到点击确定只有一秒左右）
    W.makeToolWindow(dlg)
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
      hideProcessTaskbarButtons(pid)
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
    if (hwnd) {
      hideProcessTaskbarButtons(pid)
      return { ok: true, pid, hwnd, message: '' }
    }
    await sleep(150)
  }
  return { ok: false, pid, message: '游戏进程已启动，但没等到游戏窗口' }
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
  for (const pid of [...findGamePids(), ...findLauncherPids()]) {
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
