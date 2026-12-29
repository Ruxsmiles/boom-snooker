/**
 * 练习模式（2026-12-30）
 *
 * 把 QQ2D 斯诺克单机版游戏嵌进本应用的练习窗口里，并提供：
 *   - 直接进入斯诺克；规则模拟（红彩交替、彩球复位）；返回上一杆 / 重做
 *   - 游戏设置 / 大小窗口切换（转发游戏自带标题栏按钮）
 *
 * 这些类型同时被主进程、preload、渲染层引用，只放纯类型与常量。
 */

/** 练习窗口的页面路由（不在 MainLayout 里，独立全屏/最大化窗口） */
export const PRACTICE_LIVE_PATH = '/practice-live'

/** 游戏默认窗口尺寸（大窗口 1024×738；小窗口 800×600 由游戏自己切换） */
export const GAME_BIG = { width: 1024, height: 738 } as const
export const GAME_SMALL = { width: 800, height: 600 } as const

/** 启动游戏的阶段（界面用来显示进度/失败原因） */
export type PracticeLaunchStage =
  'idle' | 'launching' | 'waiting-dialog' | 'selecting' | 'waiting-game' | 'done' | 'failed'

/** 规则状态机快照（给界面画“目标 / 剩余红球”） */
export interface PracticeRuleInfo {
  /** 0=红球阶段 1=最后一颗红球后的自由彩球 2=按顺序打彩球 3=清台完成 */
  stage: number
  /** stage 0 时：当前目标是否为红球 */
  onRed: boolean
  /** stage 2 时目标彩球 1..6（黄..黑），7=完成，其余=无 */
  target: number
  /** 台上剩余红球数 */
  reds: number
}

/** 练习模块偏好（本机、不上云） */
export interface PracticePreferences {
  /** 斯诺克规则模拟开关（默认开，记住选择） */
  ruleEnabled: boolean
}

/** 主进程推给渲染层的练习状态快照（唯一状态源） */
export interface PracticeState {
  /** 练习会话是否进行中（练习窗口已打开） */
  active: boolean
  /** 练习窗口是否存在 */
  windowOpen: boolean
  /** 引擎状态文字（如“已连接：瞄准中…”） */
  status: string
  /** 已读到游戏进程内存 */
  connected: boolean
  /** 已定位球桌对象 */
  hasTable: boolean
  /** PocketRPG.exe 是否在运行 */
  gameRunning: boolean
  /** 游戏窗口是否已嵌入练习窗口 */
  embedded: boolean
  /** 规则模拟开关（权威值在偏好里） */
  ruleEnabled: boolean
  /** 规则提示文字（完整句子，直接显示） */
  ruleText: string
  rule: PracticeRuleInfo
  /** 撤销栈（旧→新）：每条是“第 N 杆之前 · 时间” */
  undo: string[]
  /** 重做栈（旧→新） */
  redo: string[]
  /** 引擎日志（最新在最后，≤200 行） */
  logs: string[]
  /** 当前游戏窗口客户区尺寸（物理像素） */
  gameWidth: number
  gameHeight: number
  launchStage: PracticeLaunchStage
  launchMessage: string
  /** 最近一次错误（人话），没有则 null */
  error: string | null
}

export interface PracticeApi {
  state: () => Promise<PracticeState>
  /** 开始练习：开练习窗口并启动/连接游戏；已在进行则聚焦窗口 */
  start: () => Promise<PracticeState>
  /** 结束练习：停止辅助并关闭游戏、关闭练习窗口、恢复主窗口 */
  stop: () => Promise<PracticeState>
  undo: () => Promise<void>
  redo: () => Promise<void>
  setRule: (enabled: boolean) => Promise<PracticeState>
  /** 练习窗口把 #game-area 占位矩形（物理像素，相对窗口内容）报给主进程 */
  embedRect: (x: number, y: number, width: number, height: number) => void
  /** 让游戏弹出它自己的「游戏设置」窗口 */
  openGameSettings: () => Promise<void>
  /** 切换游戏大/小窗口（1024×738 ↔ 800×600） */
  toggleGameSize: () => Promise<void>
  /** 主进程推状态快照 */
  onState: (callback: (state: PracticeState) => void) => () => void
  /** 主进程告知按了 F10（结束练习的确认由渲染层弹） */
  onHotkey: (callback: (key: string) => void) => () => void
  /** 主进程请求确认结束练习（点了练习窗口的自定义关闭按钮） */
  onAskStop: (callback: () => void) => () => void
}
