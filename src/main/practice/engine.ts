/**
 * 斯诺克练习引擎（2026-12-30，从 BilliardUndo.cs 的 UndoEngine 移植）
 *
 * 职责：读游戏进程里的球桌状态对象，检测“一次击球结束”，把击球前的整张球桌快照压栈；
 * 撤销 = 把快照写回；规则模拟 = 按斯诺克规则复位彩球并维护目标/剩余红球。
 *
 * 内存布局（pocketclient.dll，2010 版单机客户端）：
 *   - 全局球桌对象指针：模块基址 + 0x9AD04（对象虚表 = 基址 + 0x8ADCC，大小 0x10D8）
 *   - 回合相位：基址 + 0x995DC（0=正常瞄准 1=放置自由球 2=过渡）
 *   - 球 i：x = +0x08+0x20i，y = +0x0C+0x20i，state = +0x24+0x20i（bit0=1 在台；0=已进袋）
 *
 * 逻辑与原 C# 一一对应（中文日志文案也保持一致），改动处都有注释。
 */
import * as W from './win32'
import { COLOUR_SPOT_X, COLOUR_SPOT_Y, respotColourPosition, type RespotBall } from './respot'
import type { PracticeLayoutBall, PracticeRuleInfo } from '@shared/types/practice'

export const RVA_TABLE_PTR = 0x9ad04
export const RVA_TABLE_VTABLE = 0x8adcc
export const RVA_PHASE_FLAG = 0x995dc
export const TABLE_SIZE = 0x10d8
export const BALL_OFF = 0x4
export const BALL_STRIDE = 0x20
export const BALL_BLOCK = 0x2c0
export const NUM_BALLS = 22

const COLOUR_NAME = ['', '黄球', '绿球', '棕球', '蓝球', '粉球', '黑球']
const OUT_X = 1.58
const OUT_Y = 0.83
const STABLE_MS = 320
const POLL_MS = 22
const FAST_POLL_MS = 8
const FAST_WINDOW_MS = 180
const WARMUP_MS = 1500
const ATTACH_RETRY_MS = 250

export interface BallInfo {
  slot: number
  x: number
  y: number
  state: number
  inPlay: boolean
}

export interface TrajectoryPoint {
  x: number
  y: number
}

export interface ShotTrajectoryData {
  cue: TrajectoryPoint[] | null
  target: { slot: number; path: TrajectoryPoint[] } | null
}

interface TrajSample {
  cueX: number
  cueY: number
  /** 22 颗球的位置 [x0,y0,x1,y1,...]（球桌坐标） */
  coords: Float32Array
}

export interface RuleState {
  stage: number
  onRed: boolean
  target: number
}

function cloneRule(r: RuleState): RuleState {
  return { stage: r.stage, onRed: r.onRed, target: r.target }
}

function newRule(): RuleState {
  return { stage: 0, onRed: true, target: 0 }
}

export interface ShotSnapshot {
  data: Buffer
  phase: number
  rule: RuleState | null
  label: string
  time: number
}

interface EpisodeSample {
  xn: number
  yn: number
  cx: number
  cy: number
}

/** 第 slot 号球的 state 字段偏移（在球桌对象内） */
function stateOff(slot: number): number {
  return BALL_OFF + (slot + 1) * BALL_STRIDE
}

/** 是否在台面上：state 位为 1 且球心在台内（进袋后 state=0，位置也被放到袋口外的捕球点） */
function ballInPlay(table: Buffer, slot: number): boolean {
  if ((table.readUInt32LE(stateOff(slot)) & 1) === 0) return false
  const o = BALL_OFF + slot * BALL_STRIDE
  const x = table.readFloatLE(o + 4)
  const y = table.readFloatLE(o + 8)
  return Math.abs(x) <= OUT_X && Math.abs(y) <= OUT_Y
}

function countReds(table: Buffer): number {
  let n = 0
  for (let i = 7; i < NUM_BALLS; i++) if (ballInPlay(table, i)) n++
  return n
}

function readBallInfos(table: Buffer): BallInfo[] {
  const out: BallInfo[] = []
  for (let i = 0; i < NUM_BALLS; i++) {
    const o = BALL_OFF + i * BALL_STRIDE
    out.push({
      slot: i,
      x: table.readFloatLE(o + 4),
      y: table.readFloatLE(o + 8),
      state: table.readUInt32LE(stateOff(i)),
      inPlay: ballInPlay(table, i)
    })
  }
  return out
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function hms(d: Date): string {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

export class PracticeEngine {
  private running = false
  private timer: NodeJS.Timeout | null = null
  private clockStart = Date.now()

  private hProc = 0
  private pid = 0
  private moduleBase = 0
  private tableAddr = 0
  /** 游戏主窗口（嵌入后在宿主里是子窗口；滚轮判定用它的屏幕矩形） */
  gameHwnd = 0
  private lastAttachTry = -1e9

  private undoStack: ShotSnapshot[] = []
  private redoStack: ShotSnapshot[] = []
  private logLines: string[] = []
  private status = '正在查找游戏进程 PocketRPG.exe ...'
  private connected = false
  private hasTable = false
  private shotSerial = 0

  private reqUndo = 0
  private reqRedo = 0
  private reqReset = 0
  /** 标准开局摆球时的整桌快照（一键重置球局用） */
  private initialSnap: Buffer | null = null
  private initialPhase = 0

  private prevBlock: Buffer | null = null
  private idleSnap: Buffer | null = null
  private episodeStartSnap: Buffer | null = null
  private episodeStartBlock: Buffer | null = null
  private lastChangeMs = 0
  private tableFoundMs = 0
  private inEpisode = false
  private shotStartNotified = false
  private idlePhase = 0
  private episodeStartPhase = 0
  private idleRule: RuleState = newRule()
  private episodeStartRule: RuleState | null = null
  private redsUi = 0
  private ruleEnabled = true
  private ruleRecompute = false
  private ruleText = ''
  private episodeSamples: EpisodeSample[] = []
  private prevXn = 0
  private prevYn = 0
  private prevCx = 0
  private prevCy = 0

  /** 最近一次读到的 22 颗球信息（覆盖层/摆球/角度用） */
  private latestBalls: BallInfo[] = []
  /** 轨迹录制选项（主进程推过来；关闭时清空缓存） */
  private trajectoryEnabled = false
  private recordCueTraj = true
  private recordCueAfterContactTraj = true
  private recordTargetTraj = true
  private trajSamples: TrajSample[] | null = null
  /** 一杆结束并判定为击球后的轨迹回调（主进程负责配色/留存/推给覆盖层） */
  onTrajectory: ((data: ShotTrajectoryData) => void) | null = null
  /** 检测到“开始击球”（母球在非自由球相位移动，或其它球被碰动）时回调 */
  onShotStart: (() => void) | null = null

  /** 本局是否已经记录过任何击球（练习窗口/面板用不到，留给日志） */
  private now(): number {
    return Date.now() - this.clockStart
  }

  /* ────────────────────────── 生命周期 ────────────────────────── */

  start(): void {
    if (this.running) return
    this.running = true
    this.schedule()
  }

  stop(): void {
    this.running = false
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.closeProc()
  }

  private schedule(): void {
    const fast = this.inEpisode || this.now() - this.lastChangeMs < FAST_WINDOW_MS
    this.timer = setTimeout(
      () => {
        if (!this.running) return
        try {
          this.tick()
        } catch (error) {
          this.addLog('内部错误: ' + (error instanceof Error ? error.message : String(error)))
        }
        if (this.running) this.schedule()
      },
      fast ? FAST_POLL_MS : POLL_MS
    )
  }

  requestUndo(): void {
    this.reqUndo += 1
  }

  requestRedo(): void {
    this.reqRedo += 1
  }

  requestReset(): void {
    this.reqReset += 1
  }

  get ruleEnabledValue(): boolean {
    return this.ruleEnabled
  }

  setRuleEnabled(value: boolean): void {
    this.ruleEnabled = value
    if (value) this.ruleRecompute = true
    this.updateRuleText(null)
  }

  get ruleTextValue(): string {
    return this.ruleText
  }

  get statusText(): string {
    return this.status
  }

  get isConnected(): boolean {
    return this.connected
  }

  get hasTableValue(): boolean {
    return this.hasTable
  }

  get gamePid(): number {
    return this.pid
  }

  getUndoLabels(): string[] {
    return this.undoStack.map((s) => s.label)
  }

  getRedoLabels(): string[] {
    return this.redoStack.map((s) => s.label)
  }

  getLogs(): string[] {
    return this.logLines.slice()
  }

  /** 最新球位（22 颗，含是否在台）—— 供摆球命中/落点校验、角度顶点、选中高亮 */
  getBalls(): BallInfo[] {
    return this.latestBalls
  }

  setTrajectoryOptions(
    enabled: boolean,
    recordCue: boolean,
    recordCueAfterContact: boolean,
    recordTarget: boolean
  ): void {
    this.trajectoryEnabled = enabled
    this.recordCueTraj = recordCue
    this.recordCueAfterContactTraj = recordCueAfterContact
    this.recordTargetTraj = recordTarget
    if (!enabled) this.trajSamples = null
  }

  /** 读当前整桌状态并导出 22 颗球的坐标与状态字（保存球局用） */
  captureLayout(): PracticeLayoutBall[] {
    const snap = this.readTableSnapshot()
    if (!snap) return []
    const out: PracticeLayoutBall[] = []
    for (let i = 0; i < NUM_BALLS; i++) {
      const o = BALL_OFF + i * BALL_STRIDE
      out.push({
        slot: i,
        x: snap.readFloatLE(o + 4),
        y: snap.readFloatLE(o + 8),
        state: snap.readUInt32LE(stateOff(i))
      })
    }
    return out
  }

  /** 加载球局：整桌写回 22 颗球坐标/状态，清空撤销/重做；白球在台时回到正常瞄准 */
  applyLayout(balls: PracticeLayoutBall[]): { ok: boolean; message?: string } {
    if (!this.tableAddr || !this.hProc) return { ok: false, message: '还没有连接到游戏球桌' }
    if (this.inEpisode || this.now() - this.lastChangeMs < STABLE_MS) {
      return { ok: false, message: '球还在滚动，请停稳后再试' }
    }
    const snap = this.readTableSnapshot()
    if (!snap) return { ok: false, message: '读取球桌失败' }
    for (const b of balls) {
      if (!Number.isInteger(b.slot) || b.slot < 0 || b.slot >= NUM_BALLS) continue
      if (!Number.isFinite(b.x) || !Number.isFinite(b.y)) continue
      const o = BALL_OFF + b.slot * BALL_STRIDE
      snap.writeFloatLE(b.x, o + 4)
      snap.writeFloatLE(b.y, o + 8)
      snap.writeUInt32LE(b.state >>> 0, stateOff(b.slot))
    }
    const phase = ballInPlay(snap, 0) ? 0 : 1
    if (!this.writeMem(this.tableAddr, snap, TABLE_SIZE)) {
      return { ok: false, message: '写入内存失败' }
    }
    this.writePhaseFlag(phase)
    this.undoStack = []
    this.redoStack = []
    this.shotSerial = 0
    this.applyWrittenState(snap, phase, null)
    this.setIdleStatus()
    return { ok: true }
  }

  /** 手动摆球：移动一颗球（不改规则/不算一杆，清空撤销/重做） */
  moveBall(slot: number, x: number, y: number): { ok: boolean; message?: string } {
    if (!this.tableAddr || !this.hProc) return { ok: false, message: '还没有连接到游戏球桌' }
    if (!Number.isInteger(slot) || slot < 0 || slot >= NUM_BALLS) {
      return { ok: false, message: '无效的球' }
    }
    if (this.inEpisode || this.now() - this.lastChangeMs < STABLE_MS) {
      return { ok: false, message: '球还在滚动，请停稳后再试' }
    }
    const snap = this.readTableSnapshot()
    if (!snap) return { ok: false, message: '读取球桌失败' }
    const o = BALL_OFF + slot * BALL_STRIDE
    snap.writeFloatLE(x, o + 4)
    snap.writeFloatLE(y, o + 8)
    snap.writeUInt32LE((snap.readUInt32LE(stateOff(slot)) | 1) >>> 0, stateOff(slot))
    let phase = this.readPhaseFlag()
    if (slot === 0) {
      // 手动放下白球后直接进入正常瞄准，避免「自由球」相位让白球继续跟着光标走
      phase = 0
      this.writePhaseFlag(0)
    }
    if (!this.writeMem(this.tableAddr, snap, TABLE_SIZE)) {
      return { ok: false, message: '写入内存失败' }
    }
    this.undoStack = []
    this.redoStack = []
    this.shotSerial = 0
    this.applyWrittenState(snap, phase, null)
    this.setIdleStatus()
    return { ok: true }
  }

  ruleInfo(): PracticeRuleInfo {
    const r = this.idleRule
    return { stage: r.stage, onRed: r.onRed, target: r.target, reds: this.redsUi }
  }

  addLog(message: string): void {
    this.logLines.push(`${hms(new Date())}  ${message}`)
    if (this.logLines.length > 200) this.logLines.shift()
  }

  /** 供滚轮钩子调用：鼠标是否位于游戏窗口内 */
  cursorOverGameWindow(pt: { x: number; y: number }): boolean {
    const hwnd = this.gameHwnd
    if (!hwnd || !W.isWindow(hwnd)) return false
    const r = W.getWindowRect(hwnd)
    return pt.x >= r.left && pt.x < r.right && pt.y >= r.top && pt.y < r.bottom
  }

  /* ────────────────────────── 进程/内存 ────────────────────────── */

  private closeProc(): void {
    if (this.hProc) {
      W.closeHandle(this.hProc)
      this.hProc = 0
    }
    this.pid = 0
    this.moduleBase = 0
    this.tableAddr = 0
  }

  private tryAttach(): boolean {
    let pids: number[]
    try {
      pids = W.findPids('PocketRPG.exe')
    } catch {
      return false
    }
    for (const pId of pids) {
      const baseAddr = W.findModuleBase(pId, 'pocketclient.dll')
      if (!baseAddr) continue
      const h = W.openProcess(
        W.PROCESS_VM_READ |
          W.PROCESS_VM_WRITE |
          W.PROCESS_VM_OPERATION |
          W.PROCESS_QUERY_INFORMATION |
          W.SYNCHRONIZE,
        pId
      )
      if (!h) {
        this.status = '找到游戏进程，但无法读写其内存（请尝试以管理员身份运行本程序）'
        continue
      }
      this.hProc = h
      this.pid = pId
      this.moduleBase = baseAddr
      this.connected = true
      this.hasTable = false
      this.status = `已找到游戏 (PID ${pId})，等待进入球桌…`
      this.addLog(
        `已连接到 PocketRPG.exe (PID ${pId})，pocketclient.dll 基址 0x${baseAddr.toString(16).toUpperCase().padStart(8, '0')}`
      )
      return true
    }
    return false
  }

  private readMem(addr: number, buf: Buffer, size = buf.length): boolean {
    return W.readProcessMemory(this.hProc, addr, buf, size)
  }

  private writeMem(addr: number, data: Buffer, size = data.length): boolean {
    return W.writeProcessMemory(this.hProc, addr, data, size)
  }

  private readU32(addr: number): number | null {
    const b = Buffer.allocUnsafe(4)
    if (!this.readMem(addr, b, 4)) return null
    return b.readUInt32LE(0)
  }

  private readTableSnapshot(): Buffer | null {
    if (!this.tableAddr || !this.hProc) return null
    const b = Buffer.allocUnsafe(TABLE_SIZE)
    return this.readMem(this.tableAddr, b, TABLE_SIZE) ? b : null
  }

  private readPhaseFlag(): number {
    if (!this.moduleBase) return 0
    const v = this.readU32(this.moduleBase + RVA_PHASE_FLAG)
    return v ?? 0
  }

  private writePhaseFlag(v: number): void {
    const b = Buffer.allocUnsafe(4)
    b.writeUInt32LE(v >>> 0, 0)
    this.writeMem(this.moduleBase + RVA_PHASE_FLAG, b, 4)
  }

  private resetTrackingAndHistory(newStatus: string): void {
    this.tableFoundMs = this.now()
    this.prevBlock = null
    this.idleSnap = null
    this.initialSnap = null
    this.initialPhase = 0
    this.episodeStartSnap = null
    this.episodeStartBlock = null
    this.inEpisode = false
    this.shotStartNotified = false
    this.idlePhase = 0
    this.episodeStartPhase = 0
    this.idleRule = newRule()
    this.episodeStartRule = null
    this.undoStack = []
    this.redoStack = []
    this.trajSamples = null
    this.latestBalls = []
    this.hasTable = true
    this.status = newStatus
  }

  /* ────────────────────────── 轮询 ────────────────────────── */

  private tick(): void {
    const now = this.now()
    if (!this.hProc) {
      if (now - this.lastAttachTry < ATTACH_RETRY_MS) return
      this.lastAttachTry = now
      if (!this.tryAttach()) {
        this.status = '正在查找游戏进程 PocketRPG.exe ...'
        this.connected = false
        this.hasTable = false
        return
      }
    }
    if (W.waitForSingleObject(this.hProc, 0) !== W.WAIT_TIMEOUT) {
      this.addLog('游戏进程已退出')
      this.closeProc()
      this.resetTrackingAndHistory('游戏已退出，等待重新启动…')
      this.connected = false
      this.hasTable = false
      return
    }

    const ptr = this.readU32(this.moduleBase + RVA_TABLE_PTR)
    if (ptr === null || ptr === 0) {
      if (this.tableAddr !== 0) {
        this.tableAddr = 0
        this.resetTrackingAndHistory('已连接游戏，等待进入球桌…')
      }
      return
    }
    const vt = this.readU32(ptr)
    if (vt === null || vt !== this.moduleBase + RVA_TABLE_VTABLE) return
    if (ptr !== this.tableAddr) {
      this.tableAddr = ptr
      this.resetTrackingAndHistory('已进入球桌：击球结束后按 F7 或滚轮↑ 返回上一杆')
      this.addLog(`已定位球桌状态对象 0x${ptr.toString(16).toUpperCase().padStart(8, '0')}`)
    }
    const buf = Buffer.allocUnsafe(TABLE_SIZE)
    if (!this.readMem(this.tableAddr, buf, TABLE_SIZE)) return
    this.processSample(buf)
  }

  /* ────────────────────────── 击球检测（ProcessSample） ────────────────────────── */

  private isRedoUndoPending(): boolean {
    return this.reqUndo > 0 || this.reqRedo > 0
  }

  private processSample(buf: Buffer): void {
    const now = this.now()
    const block = Buffer.from(buf.subarray(BALL_OFF, BALL_OFF + BALL_BLOCK))
    const curXn = block.readFloatLE(4)
    const curYn = block.readFloatLE(8)
    const curPos = W.getCursorPos()
    const curCx = curPos.x
    const curCy = curPos.y
    const curPhase = this.readPhaseFlag()
    this.latestBalls = readBallInfos(buf)

    // 开局快照：不能取“球桌对象刚创建”的那一帧（球还没摆上去），
    // 等看到标准开局摆球（15 红 + 6 彩球都在各自点位）时再记
    if (this.initialSnap === null && this.looksLikeOpeningRack(buf)) {
      this.initialSnap = Buffer.from(buf)
      this.initialPhase = curPhase
    }

    if (this.ruleRecompute && this.prevBlock) {
      this.ruleRecompute = false
      this.idleRule = this.deriveRule(buf)
      this.updateRuleText(buf)
    }

    // 刚进入球桌的初始化阶段只更新基准，不判定为击球
    if (now - this.tableFoundMs < WARMUP_MS || !this.prevBlock) {
      this.prevBlock = block
      this.idleSnap = Buffer.from(buf)
      this.idlePhase = curPhase
      this.idleRule = this.deriveRule(buf)
      this.updateRuleText(buf)
      this.episodeStartSnap = null
      this.episodeStartBlock = null
      this.inEpisode = false
      this.shotStartNotified = false
      this.trajSamples = null
      this.lastChangeMs = now
      this.prevXn = curXn
      this.prevYn = curYn
      this.prevCx = curCx
      this.prevCy = curCy
      this.setIdleStatus()
      return
    }

    const same = block.equals(this.prevBlock)
    if (!same) {
      if (!this.inEpisode && now - this.lastChangeMs >= STABLE_MS && !this.isRedoUndoPending()) {
        this.inEpisode = true
        this.episodeStartSnap = this.idleSnap
        this.episodeStartPhase = this.idlePhase
        this.episodeStartRule = cloneRule(this.idleRule)
        this.episodeStartBlock = this.prevBlock
        this.episodeSamples = []
        this.episodeSamples.push({
          xn: this.prevXn,
          yn: this.prevYn,
          cx: this.prevCx,
          cy: this.prevCy
        })
        this.beginTrajSamples(this.prevBlock)
        this.status = '球在运动中…'
      } else if (!this.inEpisode) {
        // 还没稳定够久就再次变化：继续当作同一段运动
        if (this.episodeStartSnap === null) {
          this.episodeStartSnap = this.idleSnap
          this.episodeStartPhase = this.idlePhase
          this.episodeStartRule = cloneRule(this.idleRule)
        }
        if (this.episodeStartBlock === null) this.episodeStartBlock = this.prevBlock
        this.inEpisode = true
        if (!this.trajSamples) this.beginTrajSamples(this.prevBlock)
      }
      if (this.inEpisode) {
        this.episodeSamples.push({ xn: curXn, yn: curYn, cx: curCx, cy: curCy })
        this.pushTrajSample(block)
      }
      if (!this.shotStartNotified && this.isShotStartBlock(this.prevBlock, block, curPhase)) {
        this.shotStartNotified = true
        this.onShotStart?.()
      }
      this.prevBlock = block
      this.lastChangeMs = now
      this.prevXn = curXn
      this.prevYn = curYn
      this.prevCx = curCx
      this.prevCy = curCy
      return
    }

    // 本次与上次相同
    if (this.inEpisode && now - this.lastChangeMs >= STABLE_MS) {
      this.pushTrajSample(block)
      this.inEpisode = false
      this.shotStartNotified = false
      const isShot = this.classifyEpisode(
        this.episodeStartBlock,
        block,
        this.episodeSamples,
        this.episodeStartPhase
      )
      const trajectory = isShot ? this.buildTrajectory() : null
      if (isShot && this.episodeStartSnap) {
        // 击球前一定是正常瞄准相位(0)，不用 episodeStartPhase（可能被击球瞬间的过渡相位 2 污染）
        this.pushUndo(this.episodeStartSnap, 0, this.episodeStartRule)
        if (this.ruleEnabled) {
          this.applyRuleAfterShot(this.episodeStartSnap, buf)
        }
        buf.copy(block, 0, BALL_OFF, BALL_OFF + BALL_BLOCK)
      }
      this.idleSnap = Buffer.from(buf)
      this.idlePhase = curPhase
      this.prevBlock = block
      this.setIdleStatus()
      this.updateRuleText(buf)
      this.trajSamples = null
      if (isShot && trajectory) this.onTrajectory?.(trajectory)
    } else if (!this.inEpisode) {
      this.idleSnap = Buffer.from(buf)
      this.idlePhase = curPhase
      this.prevBlock = block
    } else if (this.inEpisode) {
      this.episodeSamples.push({ xn: curXn, yn: curYn, cx: curCx, cy: curCy })
      this.pushTrajSample(block)
    }
    this.prevXn = curXn
    this.prevYn = curYn
    this.prevCx = curCx
    this.prevCy = curCy

    // 只有完全静止时才执行撤销/重做请求
    if (!this.inEpisode && now - this.lastChangeMs >= STABLE_MS) {
      const u = this.reqUndo
      const r = this.reqRedo
      const z = this.reqReset
      this.reqUndo = 0
      this.reqRedo = 0
      this.reqReset = 0
      for (let i = 0; i < u; i++) {
        if (!this.applyUndo()) break
      }
      for (let i = 0; i < r; i++) {
        if (!this.applyRedo()) break
      }
      if (z > 0) this.applyReset()
      if (u > 0 || r > 0 || z > 0) this.setIdleStatus()
    }
  }

  private pushUndo(snap: Buffer, phase: number, rule: RuleState | null): void {
    this.shotSerial += 1
    const time = Date.now()
    const d = new Date(time)
    const s: ShotSnapshot = {
      data: snap,
      phase,
      rule: rule ? cloneRule(rule) : null,
      time,
      label: `第 ${this.shotSerial} 杆之前 · ${hms(d)}`
    }
    this.undoStack.push(s)
    this.redoStack = []
    this.addLog('检测到击球结束，已记录「' + s.label + '」')
  }

  private applyUndo(): boolean {
    const target = this.undoStack.pop()
    if (!target) return false
    const cur = this.idleSnap
    const curPhase = this.idlePhase
    const curRule = cloneRule(this.idleRule)
    if (cur) {
      this.redoStack.push({
        data: cur,
        phase: curPhase,
        rule: curRule,
        time: Date.now(),
        label: target.label.replace('之前', '之后')
      })
    }
    if (!this.writeMem(this.tableAddr, target.data, TABLE_SIZE)) {
      this.addLog('写入内存失败，撤销未生效')
      return false
    }
    this.writePhaseFlag(target.phase)
    this.applyWrittenState(target.data, target.phase, target.rule)
    this.addLog('已撤销 → 回到「' + target.label + '」')
    return true
  }

  private applyRedo(): boolean {
    const target = this.redoStack.pop()
    if (!target) return false
    const cur = this.idleSnap
    const curPhase = this.idlePhase
    const curRule = cloneRule(this.idleRule)
    if (cur) {
      this.undoStack.push({
        data: cur,
        phase: curPhase,
        rule: curRule,
        time: Date.now(),
        label: target.label.replace('之后', '之前')
      })
    }
    if (!this.writeMem(this.tableAddr, target.data, TABLE_SIZE)) {
      this.addLog('写入内存失败，重做未生效')
      return false
    }
    this.writePhaseFlag(target.phase)
    this.applyWrittenState(target.data, target.phase, target.rule)
    this.addLog('已重做 → 「' + target.label + '」')
    return true
  }

  /** 一键重置球局：写回开局快照、清空撤销/重做；成功返回 true */
  private applyReset(): boolean {
    const snap = this.initialSnap
    if (!snap || !this.tableAddr) {
      this.addLog('重置球局失败：还没有记录到开局球局')
      return false
    }
    if (!this.writeMem(this.tableAddr, snap, TABLE_SIZE)) {
      this.addLog('重置球局失败：写入内存失败')
      return false
    }
    this.writePhaseFlag(this.initialPhase)
    this.undoStack = []
    this.redoStack = []
    this.shotSerial = 0
    this.applyWrittenState(snap, this.initialPhase, null)
    this.addLog('已重置球局')
    return true
  }

  private applyWrittenState(snap: Buffer, phase: number, rule: RuleState | null): void {
    const block = Buffer.from(snap.subarray(BALL_OFF, BALL_OFF + BALL_BLOCK))
    this.prevBlock = block
    this.idleSnap = Buffer.from(snap)
    this.idlePhase = phase
    this.idleRule = rule ? cloneRule(rule) : this.deriveRule(snap)
    this.episodeStartSnap = null
    this.episodeStartBlock = null
    this.inEpisode = false
    this.shotStartNotified = false
    this.trajSamples = null
    this.lastChangeMs = this.now()
    this.updateRuleText(snap)
  }

  /** 球开始运动时判断是否属于“开始击球”：其它球被碰动，或母球在非自由球相位下移动 */
  private isShotStartBlock(prev: Buffer, cur: Buffer, phase: number): boolean {
    for (let i = 1; i < NUM_BALLS; i++) {
      const o = i * BALL_STRIDE
      if (
        prev.readUInt32LE(o + 4) !== cur.readUInt32LE(o + 4) ||
        prev.readUInt32LE(o + 8) !== cur.readUInt32LE(o + 8)
      ) {
        return true
      }
    }
    const cueMoved =
      prev.readUInt32LE(4) !== cur.readUInt32LE(4) || prev.readUInt32LE(8) !== cur.readUInt32LE(8)
    return cueMoved && phase !== 1
  }

  /** 是否是标准斯诺克开局摆球（6 颗彩球都在各自点位、15 颗红球都在台上） */
  private looksLikeOpeningRack(buf: Buffer): boolean {
    for (let i = 1; i <= 6; i++) {
      if (!ballInPlay(buf, i)) return false
      const o = BALL_OFF + i * BALL_STRIDE
      const x = buf.readFloatLE(o + 4)
      const y = buf.readFloatLE(o + 8)
      if (Math.abs(x - COLOUR_SPOT_X[i]) > 0.02 || Math.abs(y - COLOUR_SPOT_Y[i]) > 0.02) {
        return false
      }
    }
    return countReds(buf) === 15
  }

  /* ────────────────────────── 斯诺克规则模拟 ────────────────────────── */

  private deriveRule(table: Buffer): RuleState {
    const r = newRule()
    const reds = countReds(table)
    if (reds > 0) {
      r.stage = 0
      r.onRed = true
      r.target = 0
      return r
    }
    for (let i = 1; i <= 6; i++) {
      if (ballInPlay(table, i)) {
        r.stage = 2
        r.target = i
        return r
      }
    }
    r.stage = 3
    r.target = 7
    return r
  }

  /**
   * 彩球复位：
   *   1. 自身点位空着 → 原位
   *   2. 原位被占 → 空置的最高分彩球点位（黑 6 → 黄 1）
   *   3. 全部点位被占 → 朝顶库方向（+x）靠原位找空位；粉/黑顶库侧无空间时沿中心线（y=0）朝开球区（-x）找
   * 几何计算（含球体体积占位）见 respot.ts 的 respotColourPosition。
   */
  private respotColour(buf: Buffer, slot: number): void {
    if (slot < 1 || slot > 6) return
    const balls: RespotBall[] = []
    for (let j = 0; j < NUM_BALLS; j++) {
      const o = BALL_OFF + j * BALL_STRIDE
      balls.push({
        slot: j,
        x: buf.readFloatLE(o + 4),
        y: buf.readFloatLE(o + 8),
        inPlay: ballInPlay(buf, j)
      })
    }
    const { x, y } = respotColourPosition(balls, slot)
    const po = BALL_OFF + slot * BALL_STRIDE + 4 // x,y
    const so = stateOff(slot) // state
    buf.writeFloatLE(x, po)
    buf.writeFloatLE(y, po + 4)
    buf.writeUInt32LE(1, so)
    this.writeMem(this.tableAddr + po, buf.subarray(po, po + 8), 8)
    const one = Buffer.allocUnsafe(4)
    one.writeUInt32LE(1, 0)
    this.writeMem(this.tableAddr + so, one, 4)
  }

  private applyRuleAfterShot(preSnap: Buffer, post: Buffer): void {
    const pottedReds: number[] = []
    const pottedCols: number[] = []
    for (let i = 7; i < NUM_BALLS; i++) {
      if (ballInPlay(preSnap, i) && !ballInPlay(post, i)) pottedReds.push(i)
    }
    for (let i = 1; i <= 6; i++) {
      if (ballInPlay(preSnap, i) && !ballInPlay(post, i)) pottedCols.push(i)
    }
    const cuePotted = !ballInPlay(post, 0)
    const redsAfter = countReds(post)
    const respot: number[] = []
    let note = ''
    const rule = this.idleRule

    switch (rule.stage) {
      case 0: // 红球阶段：红球没打完之前，彩球进袋一律复位
        for (const c of pottedCols) respot.push(c)
        if (cuePotted) rule.onRed = true
        else if (rule.onRed) {
          if (pottedReds.length > 0) rule.onRed = false
        } else rule.onRed = true
        if (redsAfter === 0) {
          if (pottedReds.length > 0 && !cuePotted) {
            rule.stage = 1
            note = '红球打完 → 下一杆打一记任意彩球（进袋后复位），之后按黄→黑顺序'
          } else {
            rule.stage = 2
            rule.target = 1
            note = '红球清完 → 开始按顺序打彩球（黄）'
          }
        }
        break
      case 1: // 最后一颗红球后的自由彩球
        for (const c of pottedCols) respot.push(c)
        rule.stage = 2
        rule.target = 1
        note = '自由彩球结束 → 按顺序打彩球，从黄球开始'
        break
      case 2: // 按顺序打彩球
        if (cuePotted) {
          for (const c of pottedCols) respot.push(c) // 犯规：彩球全复位，目标不变
        } else if (pottedCols.includes(rule.target)) {
          for (const c of pottedCols) if (c !== rule.target) respot.push(c)
          rule.target += 1
          if (rule.target > 6) {
            rule.stage = 3
            rule.target = 7
            note = '彩球全部清台完成'
          }
        } else {
          for (const c of pottedCols) respot.push(c) // 没按顺序进袋 → 复位
        }
        break
      default:
        break
    }

    if (respot.length > 0) {
      // 多颗彩球同时复位：按分值从高到低依次落位（黑→粉→蓝→棕→绿→黄）
      respot.sort((a, b) => b - a)
      const names: string[] = []
      for (const c of respot) {
        this.respotColour(post, c)
        names.push(COLOUR_NAME[c])
      }
      this.addLog('规则: ' + names.join('、') + ' 进袋 → 已复位')
    }
    if (note.length > 0) this.addLog('规则: ' + note)
    this.updateRuleText(post)
  }

  /** 生成规则提示文字（table 可为 null，仅重绘文字时沿用上次红球数） */
  private updateRuleText(table: Buffer | null): void {
    if (table) this.redsUi = countReds(table)
    let s: string
    if (!this.ruleEnabled) {
      s = '规则模拟：已关闭'
    } else {
      const r = this.idleRule
      if (r.stage === 0) {
        s = r.onRed
          ? `规则模拟：目标 红球 ｜ 剩余红球 ${this.redsUi}`
          : `规则模拟：目标 彩球（任意，进袋复位） ｜ 剩余红球 ${this.redsUi}`
      } else if (r.stage === 1) {
        s = '规则模拟：目标 任意彩球（最后一颗红球后的自由彩球，进袋复位）'
      } else if (r.stage === 2) {
        s = `规则模拟：目标 ${r.target >= 1 && r.target <= 6 ? COLOUR_NAME[r.target] : '—'}（按顺序打彩球，进错袋的复位）`
      } else {
        s = '规则模拟：彩球全部清台完成'
      }
    }
    this.ruleText = s
  }

  private setIdleStatus(): void {
    const n = this.undoStack.length
    const r = this.redoStack.length
    if (n === 0 && r === 0) {
      this.status = '已连接：瞄准中 — 击球结束后按 F7 或滚轮↑ 撤销'
    } else {
      this.status = `已连接：可撤销 ${n} 杆，可重做 ${r} 杆（F7 / 滚轮↑ 撤销，F8 / 滚轮↓ 重做）`
    }
  }

  /* ────────────────────────── 轨迹采样 ────────────────────────── */

  private beginTrajSamples(block: Buffer | null): void {
    if (!this.trajectoryEnabled || (!this.recordCueTraj && !this.recordTargetTraj) || !block) {
      this.trajSamples = null
      return
    }
    this.trajSamples = []
    this.pushTrajSample(block)
  }

  private pushTrajSample(block: Buffer): void {
    if (!this.trajSamples) return
    const coords = new Float32Array(NUM_BALLS * 2)
    for (let i = 0; i < NUM_BALLS; i++) {
      const o = i * BALL_STRIDE
      coords[i * 2] = block.readFloatLE(o + 4)
      coords[i * 2 + 1] = block.readFloatLE(o + 8)
    }
    this.trajSamples.push({ cueX: coords[0], cueY: coords[1], coords })
    if (this.trajSamples.length > 4000) this.trajSamples.shift()
  }

  private buildTrajectory(): ShotTrajectoryData | null {
    const samples = this.trajSamples
    if (!samples || samples.length < 2) return null
    const EPS_DIST = 0.0012
    const init = samples[0].coords
    const moveEps = 0.0025

    // 找第一颗被母球碰动的球（同时用于裁切母球碰球前/后轨迹 + 目标球轨迹）
    let firstSlot = -1
    let firstIdx = -1
    for (let k = 1; k < samples.length && firstSlot < 0; k++) {
      const c = samples[k].coords
      for (let i = 1; i < NUM_BALLS; i++) {
        const dx = c[i * 2] - init[i * 2]
        const dy = c[i * 2 + 1] - init[i * 2 + 1]
        if (dx * dx + dy * dy > moveEps * moveEps) {
          firstSlot = i
          firstIdx = k
          break
        }
      }
    }

    let cue: TrajectoryPoint[] | null = null
    if (this.recordCueTraj) {
      const lastIdx =
        !this.recordCueAfterContactTraj && firstIdx > 0 ? firstIdx : samples.length - 1
      const pts: TrajectoryPoint[] = []
      let lx = NaN
      let ly = NaN
      for (let k = 0; k <= lastIdx; k++) {
        const s = samples[k]
        if (Number.isNaN(lx) || Math.hypot(s.cueX - lx, s.cueY - ly) >= EPS_DIST) {
          pts.push({ x: s.cueX, y: s.cueY })
          lx = s.cueX
          ly = s.cueY
        }
      }
      const endS = samples[lastIdx]
      if (
        pts.length > 0 &&
        (pts[pts.length - 1].x !== endS.cueX || pts[pts.length - 1].y !== endS.cueY)
      ) {
        pts.push({ x: endS.cueX, y: endS.cueY })
      }
      cue = pts.length >= 2 ? pts : null
    }

    let target: { slot: number; path: TrajectoryPoint[] } | null = null
    if (this.recordTargetTraj && firstSlot > 0 && firstIdx > 0) {
      const pts: TrajectoryPoint[] = [{ x: init[firstSlot * 2], y: init[firstSlot * 2 + 1] }]
      let lx = pts[0].x
      let ly = pts[0].y
      for (let k = firstIdx; k < samples.length; k++) {
        const x = samples[k].coords[firstSlot * 2]
        const y = samples[k].coords[firstSlot * 2 + 1]
        if (Math.hypot(x - lx, y - ly) >= EPS_DIST) {
          pts.push({ x, y })
          lx = x
          ly = y
        }
      }
      if (pts.length >= 2) target = { slot: firstSlot, path: pts }
    }

    if (!cue && !target) return null
    return { cue, target }
  }

  /* ────────────────────────── 运动归类：击球还是摆球 ────────────────────────── */

  private classifyEpisode(
    startBlock: Buffer | null,
    endBlock: Buffer | null,
    samples: EpisodeSample[],
    startPhase: number
  ): boolean {
    if (!startBlock || !endBlock) return false
    for (let i = 1; i < NUM_BALLS; i++) {
      const o = i * BALL_STRIDE
      if (
        startBlock.readUInt32LE(o + 4) !== endBlock.readUInt32LE(o + 4) ||
        startBlock.readUInt32LE(o + 8) !== endBlock.readUInt32LE(o + 8)
      ) {
        return true // 其它球也动了 → 真实击球
      }
    }
    const cueMoved =
      startBlock.readUInt32LE(4) !== endBlock.readUInt32LE(4) ||
      startBlock.readUInt32LE(8) !== endBlock.readUInt32LE(8)
    if (!cueMoved) return false // 仅状态位变化，不算击球
    // 处于“放置自由球”相位(1)时白球本来就跟着鼠标走，不算击球
    if (startPhase === 1) {
      this.addLog(
        `白球单独移动: 样本 ${samples ? samples.length : 0} → 判定为摆球(自由球相位,不记录)`
      )
      return false
    }
    // 兜底：如果这段白球移动与鼠标位置同步，也判为摆球
    const follow =
      samples.length >= 2 ? this.looksLikeCursorFollow(samples) : { ok: false, diag: '' }
    this.addLog(
      `白球单独移动: 样本 ${samples ? samples.length : 0} → ${follow.ok ? '判定为摆球(不记录)' : '判定为击球'} ${follow.diag}`
    )
    return !follow.ok
  }

  /** 动态判断这段运动是否与鼠标位置线性同步（不依赖固定坐标映射，适配不同球桌/分辨率） */
  private looksLikeCursorFollow(s: EpisodeSample[]): { ok: boolean; diag: string } {
    // 只看“白球最后还在变化”之前（含）的采样：摆球停下后鼠标可能移开，不影响判断
    let lastMove = 0
    for (let i = 1; i < s.length; i++) {
      if (s[i].xn !== s[i - 1].xn || s[i].yn !== s[i - 1].yn) lastMove = i
    }
    if (lastMove === 0) return { ok: false, diag: '[no-move]' }
    const count = lastMove + 1

    let mx = 0
    let my = 0
    let mcx = 0
    let mcy = 0
    for (let k = 0; k < count; k++) {
      mx += s[k].xn
      my += s[k].yn
      mcx += s[k].cx
      mcy += s[k].cy
    }
    mx /= count
    my /= count
    mcx /= count
    mcy /= count
    let sxx = 0
    let sxc = 0
    let syy = 0
    let syc = 0
    for (let k = 0; k < count; k++) {
      const dx = s[k].xn - mx
      const dy = s[k].yn - my
      const dcx = s[k].cx - mcx
      const dcy = s[k].cy - mcy
      sxx += dx * dx
      sxc += dx * dcx
      syy += dy * dy
      syc += dy * dcy
    }
    let Sx = 0
    let Sy = 0
    let hx = false
    let hy = false
    if (sxx > 1e-9) {
      Sx = sxc / sxx
      hx = true
    }
    if (syy > 1e-9) {
      Sy = -syc / syy
      hy = true
    }
    if (!hx && !hy) return { ok: false, diag: '[no-var]' }
    let S: number
    if (hx && hy) {
      S = (Sx * sxx + Sy * syy) / (sxx + syy)
      if (Math.abs(Sx - Sy) > 0.35 * Math.max(Math.abs(Sx), Math.abs(Sy))) {
        return { ok: false, diag: `[aniso Sx=${Sx.toFixed(0)} Sy=${Sy.toFixed(0)}]` }
      }
    } else S = hx ? Sx : Sy
    if (S < 60 || S > 900) return { ok: false, diag: `[S=${S.toFixed(0)} bad]` }
    const ox = mcx - S * mx
    const oy = mcy + S * my

    // 采样存在几帧延迟：允许白球位置匹配“前后各 3 个采样内”的鼠标位置
    let inliers = 0
    for (let k = 0; k < count; k++) {
      const px = ox + S * s[k].xn
      const py = oy - S * s[k].yn
      let ok = false
      const lo = Math.max(0, k - 3)
      const hi = Math.min(count - 1, k + 3)
      for (let m = lo; m <= hi; m++) {
        if (Math.abs(px - s[m].cx) <= 6 && Math.abs(py - s[m].cy) <= 6) {
          ok = true
          break
        }
      }
      if (ok) inliers += 1
    }
    const res = inliers >= 2 && inliers * 4 >= count * 3
    return { ok: res, diag: `[n=${count} inl=${inliers} S=${S.toFixed(1)}]` }
  }
}
