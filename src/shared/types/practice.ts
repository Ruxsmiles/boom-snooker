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

/** 游戏画面上的透明覆盖层页面路由（幽灵球/轨迹/角度绘制） */
export const PRACTICE_OVERLAY_PATH = '/practice-overlay'

/** 游戏默认窗口尺寸（大窗口 1024×738；小窗口 800×600 由游戏自己切换） */
export const GAME_BIG = { width: 1024, height: 738 } as const
export const GAME_SMALL = { width: 800, height: 600 } as const

/** 启动游戏的阶段（界面用来显示进度/失败原因） */
export type PracticeLaunchStage = 'idle' | 'launching' | 'waiting-game' | 'done' | 'failed'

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
  /** 轨迹：是否记录母球轨迹 */
  recordCue: boolean
  /** 轨迹：是否记录母球碰球后的运动轨迹（关掉只画到第一次碰球处） */
  recordCueAfterContact: boolean
  /** 轨迹：是否记录母球碰到的第一颗目标球轨迹 */
  recordTarget: boolean
  /** 轨迹：每杆颜色（目标球轨迹 / 新一杆的「每杆颜色」） */
  shotColor: string
  /** 轨迹：母球轨迹颜色（单独设置） */
  cueColor: string
  /** 角度测量快捷键（Electron accelerator，默认 F9） */
  angleHotkey: string
  /** 角度测量：是否绘制母球中心到起始点（光圈中心）的虚线连接线并显示距离 */
  angleShowDistance: boolean
  /** 角度测量：绘制白点（右键标记）颜色 */
  dotColor: string
}

/** 高级功能开关与选项（主进程是权威，推给渲染层显示） */
export interface PracticeAdvancedState {
  placeMode: boolean
  trajectoryEnabled: boolean
  recordCue: boolean
  recordCueAfterContact: boolean
  recordTarget: boolean
  shotColor: string
  cueColor: string
  /** 当前已记录的轨迹杆数（最多 6） */
  trajectoryCount: number
  angleEnabled: boolean
  /** 已按下快捷键记录起始线 */
  angleStartSet: boolean
  angleHotkey: string
  angleHotkeyError: string | null
  /** 角度测量：是否显示母球到起始点的虚线连接线与距离 */
  angleShowDistance: boolean
  /** 角度测量：右键绘制白点开关 */
  dotEnabled: boolean
  /** 角度测量：白点颜色 */
  dotColor: string
  /** 已绘制的白点数量 */
  dotCount: number
}

export interface PracticeAdvancedPatch {
  placeMode?: boolean
  trajectoryEnabled?: boolean
  recordCue?: boolean
  recordCueAfterContact?: boolean
  recordTarget?: boolean
  shotColor?: string
  cueColor?: string
  angleEnabled?: boolean
  angleShowDistance?: boolean
  dotEnabled?: boolean
  dotColor?: string
}

export interface PracticeLayoutSummary {
  id: string
  name: string
  builtin: boolean
}

export interface PracticeLayoutBall {
  slot: number
  x: number
  y: number
  state: number
}

export interface PracticeActionResult {
  ok: boolean
  message?: string
  /** 保存成功后返回新球局 id */
  id?: string
}

/** 球桌坐标点（覆盖层用） */
export interface PracticePoint {
  x: number
  y: number
}

/** 覆盖层里一杆的轨迹 */
export interface PracticeTrajectoryView {
  id: number
  cue: PracticePoint[] | null
  target: PracticePoint[] | null
  cueColor: string
  targetColor: string
}

export interface PracticePlacementOverlay {
  active: boolean
  selected: { slot: number; x: number; y: number } | null
  ghost: { x: number; y: number; valid: boolean } | null
}

export interface PracticeAngleOverlay {
  enabled: boolean
  startSet: boolean
  vertex: PracticePoint | null
  /** 起始线 / 当前线的方向角（弧度，球桌坐标系） */
  startAngle: number | null
  currentAngle: number | null
  /** 两线夹角（0~180°，不带符号） */
  degrees: number | null
  cursor: PracticePoint | null
  cursorInTable: boolean
  /** 按快捷键时记录的光圈中心点（起始点） */
  startPoint: PracticePoint | null
  /** 母球中心到起始点的距离（球桌坐标单位） */
  startDistance: number | null
  /** 是否显示母球中心到起始点的虚线连接线与距离 */
  showDistance: boolean
}

/** 覆盖层里一个右键标记点 */
export interface PracticeDotView {
  x: number
  y: number
  color: string
}

/** 覆盖层全量状态（初始化 / 变化时推） */
export interface PracticeOverlayState {
  /** 游戏画面区物理像素尺寸（映射用） */
  viewWidth: number
  viewHeight: number
  trajectories: PracticeTrajectoryView[]
  placement: PracticePlacementOverlay
  angle: PracticeAngleOverlay
  dots: PracticeDotView[]
}

/** 覆盖层增量更新（指针移动时只推摆球 + 角度） */
export type PracticeOverlayUpdate = Partial<PracticeOverlayState>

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
  /** 底部卡片高级功能状态 */
  advanced: PracticeAdvancedState
  /** 可加载的球局（内置 + 自定义） */
  layouts: PracticeLayoutSummary[]
}

export interface PracticeApi {
  state: () => Promise<PracticeState>
  /** 开始练习：开练习窗口并启动/连接游戏；已在进行则聚焦窗口 */
  start: () => Promise<PracticeState>
  /** 结束练习：停止辅助并关闭游戏、关闭练习窗口、恢复主窗口 */
  stop: () => Promise<PracticeState>
  undo: () => Promise<void>
  redo: () => Promise<void>
  /** 一键重置球局：恢复开局摆球并清空撤销/重做记录（球滚动中会等停稳后生效） */
  reset: () => Promise<void>
  setRule: (enabled: boolean) => Promise<PracticeState>
  /** 练习窗口把 #game-area 占位矩形（物理像素，相对窗口内容）报给主进程 */
  embedRect: (x: number, y: number, width: number, height: number) => void
  /** 让游戏弹出它自己的「游戏设置」窗口 */
  openGameSettings: () => Promise<void>
  /** 切换游戏大/小窗口（1024×738 ↔ 800×600） */
  toggleGameSize: () => Promise<void>
  /** 请求结束练习：主进程弹原生确认框（能盖在游戏窗口上方），确认后走 stop */
  requestStop: () => Promise<void>
  /** 更新高级功能开关/选项（开启高级功能会自动关闭规则模拟） */
  setAdvanced: (patch: PracticeAdvancedPatch) => Promise<PracticeState>
  /** 手动清除全部轨迹 */
  clearTrajectories: () => Promise<PracticeState>
  /** 清除全部右键标记点 */
  clearDots: () => Promise<PracticeState>
  /** Esc 快速清除已绘制的轨迹线与角度线 */
  clearLines: () => Promise<PracticeState>
  /** 加载球局（内置或自定义）；规则模拟开着会自动关闭 */
  loadLayout: (id: string) => Promise<PracticeActionResult>
  /** 把当前球桌保存为自定义球局 */
  saveLayout: (name: string) => Promise<PracticeActionResult>
  /** 重命名自定义球局 */
  renameLayout: (id: string, name: string) => Promise<PracticeActionResult>
  /** 删除自定义球局 */
  deleteLayout: (id: string) => Promise<PracticeActionResult>
  /** 修改角度测量快捷键（被占用时返回 ok:false + 提示） */
  setAngleHotkey: (accelerator: string) => Promise<PracticeActionResult>
  /** 覆盖层初始化时拉一次全量状态 */
  overlayState: () => Promise<PracticeOverlayState>
  /** 主进程推覆盖层状态（全量或增量） */
  onOverlay: (callback: (update: PracticeOverlayUpdate) => void) => () => void
  /** 主进程推状态快照 */
  onState: (callback: (state: PracticeState) => void) => () => void
}
