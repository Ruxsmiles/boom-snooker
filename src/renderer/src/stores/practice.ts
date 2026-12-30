/**
 * 练习模式 store（2026-12-30）
 *
 * 主进程是唯一状态源（practice:state 推送快照）；这里原样保存 + 暴露动作。
 * `init()` 幂等：bootstrapStores 调一次，Home / 入口页 / 练习窗口共用同一个订阅。
 */
import { defineStore } from 'pinia'
import { ref } from 'vue'
import { GAME_BIG, GAME_SMALL, type PracticeState } from '@shared/types/practice'

const INITIAL: PracticeState = {
  active: false,
  windowOpen: false,
  status: '未开始练习',
  connected: false,
  hasTable: false,
  gameRunning: false,
  embedded: false,
  ruleEnabled: true,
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

export const usePracticeStore = defineStore('practice', () => {
  const state = ref<PracticeState>({ ...INITIAL })
  /** 点「开始练习」到主进程返回之间（按钮转圈） */
  const starting = ref(false)
  /** 结束练习确认后到主进程收尾之间 */
  const stopping = ref(false)

  let off: (() => void) | null = null

  async function init(): Promise<void> {
    if (off) return
    try {
      state.value = await window.api.practice.state()
    } catch {
      // 主进程没注册（理论上不会）：保持初始态
    }
    off = window.api.practice.onState((next) => {
      state.value = next
    })
  }

  async function start(): Promise<PracticeState> {
    if (starting.value) return state.value
    starting.value = true
    try {
      state.value = await window.api.practice.start()
      return state.value
    } finally {
      starting.value = false
    }
  }

  async function stop(): Promise<void> {
    if (stopping.value) return
    stopping.value = true
    try {
      state.value = await window.api.practice.stop()
    } finally {
      stopping.value = false
    }
  }

  async function undo(): Promise<void> {
    await window.api.practice.undo()
  }

  async function redo(): Promise<void> {
    await window.api.practice.redo()
  }

  async function reset(): Promise<void> {
    await window.api.practice.reset()
  }

  async function setRule(enabled: boolean): Promise<void> {
    state.value = await window.api.practice.setRule(enabled)
  }

  /** 练习窗口把占位区（物理像素）报给主进程 */
  function embedRect(x: number, y: number, width: number, height: number): void {
    window.api.practice.embedRect(x, y, width, height)
  }

  async function openGameSettings(): Promise<void> {
    await window.api.practice.openGameSettings()
  }

  async function toggleGameSize(): Promise<void> {
    await window.api.practice.toggleGameSize()
  }

  /** 请求结束练习：主进程弹原生确认框（盖在游戏窗口之上），确认后自动收尾 */
  async function requestStop(): Promise<void> {
    await window.api.practice.requestStop()
  }

  return {
    state,
    starting,
    stopping,
    init,
    start,
    stop,
    undo,
    redo,
    reset,
    setRule,
    embedRect,
    openGameSettings,
    toggleGameSize,
    requestStop
  }
})

export const GAME_SIZE_LABEL = (width: number): string =>
  width >= GAME_BIG.width
    ? `大窗口 ${GAME_BIG.width}×${GAME_BIG.height}`
    : `小窗口 ${GAME_SMALL.width}×${GAME_SMALL.height}`
