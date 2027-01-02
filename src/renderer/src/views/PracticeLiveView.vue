<script setup lang="ts">
/**
 * 练习窗口页面（2026-12-30，三列布局）
 *
 * 三列网格：左右两列等宽；中间列宽 = 当前游戏画面宽度（大 1024 / 小 800）。
 * 标题栏横跨中、右两列；游戏窗口（以及它上、下的两张卡片）在整个窗口水平居中。
 *   - 左列：数据面板占位（全高）
 *   - 中列：游戏控制卡（左上规则模拟开关；右上球杆动画 + 实体球；按钮行靠右）→ 游戏占位 → 状态与日志
 *   - 右列：高级功能（球局/轨迹/角度全部展开）/ 历史记录，上下平分高度
 * #game-area 仍是游戏窗口的占位区：量出 DOM 矩形×dpr 报给主进程，游戏窗口是主进程挂到本窗口名下的
 * 归属顶层窗口，贴着占位区显示。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import type { PracticeAdvancedPatch } from '@shared/types/practice'
import AppIcon from '@renderer/components/AppIcon.vue'
import WindowControls from '@renderer/components/layout/WindowControls.vue'
import { iconSize, type IconName } from '@renderer/icons'
import { usePracticeStore, useThemeStore } from '@renderer/stores'

const practice = usePracticeStore()
const s = computed(() => practice.state)

const dpr = window.devicePixelRatio || 1

/** 占位区 / 中列的 CSS 尺寸 = 游戏画面区物理像素 / dpr */
const gameCssW = computed(() => Math.round(s.value.gameWidth / dpr))
const gameCssH = computed(() => Math.round(s.value.gameHeight / dpr))
const liveStyle = computed(() => ({ '--game-w': `${gameCssW.value}px` }))

/* ────────────────────────── 标题栏：主题切换（与主窗口共用同一套主题状态） ────────────────────────── */

const theme = useThemeStore()
const { isDark: themeIsDark } = storeToRefs(theme)
const themeIcon = computed<IconName>(() => (themeIsDark.value ? 'moon' : 'sun'))

function toggleTheme(): void {
  void theme.toggle()
}

/* ────────────────────────── 当前击打目标球（球杆 + CSS 实体球；不显示文字） ────────────────────────── */

type BallKey = 'red' | 'yellow' | 'green' | 'brown' | 'blue' | 'pink' | 'black'
const COLOUR_BALLS: BallKey[] = ['yellow', 'green', 'brown', 'blue', 'pink', 'black']
const COLOUR_NAMES = ['', '黄球', '绿球', '棕球', '蓝球', '粉球', '黑球']

interface TargetView {
  balls: BallKey[]
  /** 仅给无障碍 aria-label 用，不显示在界面上 */
  label: string
}

const targetView = computed<TargetView>(() => {
  if (!s.value.ruleEnabled) return { balls: [], label: '规则模拟已关闭' }
  if (!s.value.active || !s.value.hasTable) return { balls: [], label: '等待进入球桌' }
  const r = s.value.rule
  if (r.stage === 0) {
    if (r.onRed) return { balls: ['red'], label: '红球' }
    return { balls: COLOUR_BALLS, label: '任意彩球' }
  }
  if (r.stage === 1) return { balls: COLOUR_BALLS, label: '任意彩球' }
  if (r.stage === 2) {
    const key = COLOUR_BALLS[r.target - 1]
    return { balls: key ? [key] : [], label: COLOUR_NAMES[r.target] ?? '—' }
  }
  return { balls: [], label: '彩球清台完成' }
})

function onRuleChange(value: string | number | boolean): void {
  void practice.setRule(Boolean(value))
}

/* ────────────────────────── 右侧高级功能卡片（球局 / 轨迹 / 角度，全部展开） ────────────────────────── */

/** 规则模拟只与自由摆球互斥：摆球开启时规则开关置灰 */
const ruleDisabled = computed(() => s.value.advanced.placeMode)

const selectedLayoutId = ref('')
const selectedLayout = computed(
  () => s.value.layouts.find((l) => l.id === selectedLayoutId.value) ?? null
)
watch(
  () => s.value.layouts.map((l) => l.id).join('|'),
  () => {
    if (!s.value.layouts.some((l) => l.id === selectedLayoutId.value)) {
      selectedLayoutId.value = s.value.layouts[0]?.id ?? ''
    }
  },
  { immediate: true }
)

const layoutEdit = ref<null | { mode: 'save' | 'rename' | 'delete'; name: string }>(null)
const layoutInputEl = ref<HTMLInputElement | null>(null)

const advMessage = ref<{ kind: 'ok' | 'err'; text: string } | null>(null)
let advMsgTimer = 0
function showAdvMessage(kind: 'ok' | 'err', text: string): void {
  advMessage.value = { kind, text }
  window.clearTimeout(advMsgTimer)
  advMsgTimer = window.setTimeout(() => {
    advMessage.value = null
  }, 3500)
}

function onAdvancedToggle(
  key: 'placeMode' | 'trajectoryEnabled' | 'angleEnabled',
  value: string | number | boolean
): void {
  void practice.setAdvanced({ [key]: Boolean(value) } as PracticeAdvancedPatch)
}

function onRecordToggle(
  key: 'recordCue' | 'recordCueAfterContact' | 'recordTarget',
  event: Event
): void {
  const checked = (event.target as HTMLInputElement).checked
  void practice.setAdvanced({ [key]: checked })
}

function onAngleOptionToggle(key: 'angleShowDistance' | 'dotEnabled', event: Event): void {
  const checked = (event.target as HTMLInputElement).checked
  void practice.setAdvanced({ [key]: checked })
}

function onColorChange(key: 'shotColor' | 'cueColor' | 'dotColor', event: Event): void {
  const value = (event.target as HTMLInputElement).value
  if (/^#[0-9a-fA-F]{6}$/.test(value)) void practice.setAdvanced({ [key]: value })
}

function onClearTrajectories(): void {
  void practice.clearTrajectories()
  showAdvMessage('ok', '已清除全部轨迹')
}

function onClearDots(): void {
  void practice.clearDots()
  showAdvMessage('ok', '已清除全部白点')
}

function stepLayout(delta: number): void {
  const list = s.value.layouts
  if (list.length === 0) return
  const idx = list.findIndex((l) => l.id === selectedLayoutId.value)
  const next = list[(idx + delta + list.length) % list.length]
  if (next) selectedLayoutId.value = next.id
}

async function onLoadLayout(): Promise<void> {
  const target = selectedLayout.value
  if (!target) return
  const res = await practice.loadLayout(target.id)
  if (res.ok) showAdvMessage('ok', `已加载球局「${target.name}」`)
  else showAdvMessage('err', res.message || '加载球局失败')
}

function focusLayoutInput(): void {
  void nextTick(() => {
    layoutInputEl.value?.focus()
    layoutInputEl.value?.select()
  })
}

function openSaveLayout(): void {
  const customCount = s.value.layouts.filter((l) => !l.builtin).length
  layoutEdit.value = { mode: 'save', name: `球局 ${customCount + 1}` }
  focusLayoutInput()
}

function openRenameLayout(): void {
  if (!selectedLayout.value || selectedLayout.value.builtin) return
  layoutEdit.value = { mode: 'rename', name: selectedLayout.value.name }
  focusLayoutInput()
}

function openDeleteLayout(): void {
  if (!selectedLayout.value || selectedLayout.value.builtin) return
  layoutEdit.value = { mode: 'delete', name: selectedLayout.value.name }
}

async function confirmLayoutEdit(): Promise<void> {
  const edit = layoutEdit.value
  if (!edit) return
  if (edit.mode === 'delete') {
    const target = selectedLayout.value
    if (!target) {
      layoutEdit.value = null
      return
    }
    const res = await practice.deleteLayout(target.id)
    layoutEdit.value = null
    if (!res.ok) {
      showAdvMessage('err', res.message || '删除失败')
    } else {
      selectedLayoutId.value = s.value.layouts[0]?.id ?? ''
      showAdvMessage('ok', `已删除球局「${target.name}」`)
    }
    return
  }
  const name = edit.name.trim()
  if (!name) {
    showAdvMessage('err', '球局名称不能为空')
    return
  }
  if (edit.mode === 'save') {
    const res = await practice.saveLayout(name)
    if (!res.ok) {
      showAdvMessage('err', res.message || '保存失败')
      return
    }
    layoutEdit.value = null
    if (res.id) selectedLayoutId.value = res.id
    showAdvMessage('ok', `已保存球局「${name}」`)
    return
  }
  const target = selectedLayout.value
  if (!target) {
    layoutEdit.value = null
    return
  }
  const res = await practice.renameLayout(target.id, name)
  if (!res.ok) {
    showAdvMessage('err', res.message || '改名失败')
    return
  }
  layoutEdit.value = null
  showAdvMessage('ok', `已改名为「${name}」`)
}

/* ────────────────────────── 角度测量快捷键捕获 ────────────────────────── */

const angleCapturing = ref(false)

function startCaptureHotkey(): void {
  advMessage.value = null
  angleCapturing.value = true
}

function stopCaptureHotkey(): void {
  angleCapturing.value = false
}

function buildAccelerator(e: KeyboardEvent): string | null {
  const key = e.key
  const parts: string[] = []
  if (e.ctrlKey) parts.push('Control')
  if (e.altKey) parts.push('Alt')
  if (e.shiftKey) parts.push('Shift')
  if (e.metaKey) parts.push('Super')
  let name: string
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(key)) {
    name = key.toUpperCase()
  } else if (key === ' ' || key === 'Spacebar') {
    name = 'Space'
  } else if (key.length === 1) {
    if (/[a-zA-Z]/.test(key)) name = key.toUpperCase()
    else if (/[0-9]/.test(key)) name = key
    else return null
  } else if (
    [
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
      'Home',
      'End',
      'PageUp',
      'PageDown',
      'Insert',
      'Delete',
      'Tab',
      'Enter',
      'Backspace'
    ].includes(key)
  ) {
    name = key
  } else {
    return null
  }
  if (!name) return null
  if (parts.length === 0 && name.length === 1) return null
  parts.push(name)
  return parts.join('+')
}

async function onCaptureKeydown(e: KeyboardEvent): Promise<void> {
  if (!angleCapturing.value) return
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    angleCapturing.value = false
    return
  }
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return
  e.preventDefault()
  e.stopPropagation()
  const accel = buildAccelerator(e)
  if (!accel) {
    showAdvMessage('err', '请按 F1–F12，或带 Ctrl/Alt/Shift 的组合键')
    return
  }
  const res = await practice.setAngleHotkey(accel)
  if (res.ok) {
    angleCapturing.value = false
    showAdvMessage('ok', `快捷键已改为 ${accel}`)
  } else {
    showAdvMessage('err', res.message || '快捷键设置失败')
  }
}

watch(angleCapturing, (on) => {
  if (on) window.addEventListener('keydown', onCaptureKeydown, true)
  else window.removeEventListener('keydown', onCaptureKeydown, true)
})

/* ────────────────────────── Esc 快速清除轨迹/角度线（练习窗口前台时） ────────────────────────── */

function onEscapeKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || e.repeat) return
  if (angleCapturing.value || layoutEdit.value) return
  const target = e.target as HTMLElement | null
  if (target) {
    const tag = target.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable)
      return
  }
  const a = s.value.advanced
  const hasLines =
    (a.trajectoryEnabled && a.trajectoryCount > 0) ||
    (a.angleEnabled && a.angleStartSet) ||
    a.dotCount > 0
  if (!hasLines) return
  e.preventDefault()
  e.stopPropagation()
  void practice.clearLines()
}

/* ────────────────────────── 占位区量尺寸报给主进程 ────────────────────────── */

const gameAreaEl = ref<HTMLElement | null>(null)
const centerEl = ref<HTMLElement | null>(null)
let resizeObserver: ResizeObserver | null = null
let reportTimer = 0

function reportRect(): void {
  const el = gameAreaEl.value
  if (!el) return
  const r = el.getBoundingClientRect()
  if (r.width <= 0 || r.height <= 0) return
  practice.embedRect(
    Math.round(r.left * dpr),
    Math.round(r.top * dpr),
    Math.round(r.width * dpr),
    Math.round(r.height * dpr)
  )
}

function scheduleReport(): void {
  window.clearTimeout(reportTimer)
  reportTimer = window.setTimeout(reportRect, 30)
}

function onViewportResize(): void {
  scheduleReport()
}

watch([gameCssW, gameCssH], async () => {
  await nextTick()
  scheduleReport()
})

/* ────────────────────────── 按钮状态 / 文案 ────────────────────────── */

const canUndo = computed(() => s.value.active && s.value.undo.length > 0)
const canRedo = computed(() => s.value.active && s.value.redo.length > 0)
const canReset = computed(() => s.value.active && s.value.hasTable)
const gameReady = computed(() => s.value.embedded)
const sizeIcon = computed<IconName>(() => (s.value.gameWidth >= 1024 ? 'restore' : 'maximize'))
const isLaunching = computed(() => ['launching', 'waiting-game'].includes(s.value.launchStage))

interface GamePlaceholder {
  title: string
  sub: string
  showRetry: boolean
  isError: boolean
}

const gamePlaceholder = computed<GamePlaceholder>(() => {
  if (isLaunching.value) {
    return {
      title: s.value.launchMessage || '正在启动游戏…',
      sub: '自动进入斯诺克模式，请稍候',
      showRetry: false,
      isError: false
    }
  }
  if (s.value.launchStage === 'failed' || s.value.error) {
    return {
      title: s.value.error || s.value.launchMessage || '启动游戏失败',
      sub: '可以点击下方按钮重试',
      showRetry: s.value.active,
      isError: true
    }
  }
  if (s.value.active && !s.value.gameRunning) {
    return { title: '游戏已退出', sub: '可以重新开始游戏', showRetry: true, isError: false }
  }
  return { title: '游戏画面将显示在这里', sub: '', showRetry: false, isError: false }
})

/* ────────────────────────── 历史记录 ────────────────────────── */

interface HistoryRow {
  kind: 'current' | 'redo' | 'undo'
  text: string
}

const historyRows = computed<HistoryRow[]>(() => {
  const rows: HistoryRow[] = [{ kind: 'current', text: '当前局面' }]
  const redo = s.value.redo
  for (let i = redo.length - 1; i >= 0; i--) rows.push({ kind: 'redo', text: redo[i] })
  const undo = s.value.undo
  for (let i = undo.length - 1; i >= 0; i--) rows.push({ kind: 'undo', text: undo[i] })
  return rows
})

/* ────────────────────────── 状态与日志（游戏窗口下方，内部滚动） ────────────────────────── */

const logsRef = ref<HTMLElement | null>(null)
watch(
  () => s.value.logs[s.value.logs.length - 1],
  async () => {
    await nextTick()
    const el = logsRef.value
    if (el) el.scrollTop = el.scrollHeight
  }
)

onMounted(() => {
  window.addEventListener('resize', onViewportResize)
  window.addEventListener('keydown', onEscapeKeydown, true)
  resizeObserver = new ResizeObserver(() => scheduleReport())
  if (gameAreaEl.value) resizeObserver.observe(gameAreaEl.value)
  if (centerEl.value) resizeObserver.observe(centerEl.value)
  centerEl.value?.addEventListener('scroll', scheduleReport, { passive: true })
  scheduleReport()
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', onViewportResize)
  window.removeEventListener('keydown', onEscapeKeydown, true)
  window.removeEventListener('keydown', onCaptureKeydown, true)
  window.clearTimeout(advMsgTimer)
  resizeObserver?.disconnect()
  resizeObserver = null
  centerEl.value?.removeEventListener('scroll', scheduleReport)
  window.clearTimeout(reportTimer)
})
</script>

<template>
  <div class="live" :style="liveStyle">
    <!-- 左列：后续数据面板占位（全高） -->
    <aside class="live__side card">
      <div class="live__side-empty">
        <p class="live__side-text">后期会做一些<br />数据相关内容</p>
        <span class="live__side-tag">先占位</span>
      </div>
    </aside>

    <!-- 标题栏：横跨中、右两列（按主窗口顶部栏样式） -->
    <header class="live__topbar card">
      <div class="live__brand">
        <span class="live__brand-mark">
          <AppIcon name="logo" size="1.35rem" />
        </span>
        <span class="live__brand-name">斯诺克练习</span>
      </div>
      <div class="live__topbar-right no-drag">
        <button
          class="icon-btn"
          type="button"
          :title="themeIsDark ? '切换到亮色' : '切换到暗色'"
          :aria-label="themeIsDark ? '切换到亮色' : '切换到暗色'"
          @click="toggleTheme"
        >
          <AppIcon :name="themeIcon" :size="iconSize(themeIcon, '1.125rem')" />
        </button>
        <span class="divider" aria-hidden="true" />
        <WindowControls :show-maximize="false" />
      </div>
    </header>

    <!-- 中列：游戏控制卡 / 游戏窗口 / 底部占位（宽度 = 游戏画面宽度） -->
    <main ref="centerEl" class="live__center">
      <section class="ctrl card">
        <div class="ctrl__row ctrl__row--top">
          <div class="target" :aria-label="targetView.label" aria-live="polite">
            <svg class="cue" viewBox="0 0 120 16" aria-hidden="true">
              <defs>
                <linearGradient id="practice-cue-wood" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0" stop-color="#3a2211" />
                  <stop offset="0.3" stop-color="#7c4b22" />
                  <stop offset="0.62" stop-color="#d2a361" />
                  <stop offset="0.84" stop-color="#eed6a4" />
                </linearGradient>
              </defs>
              <path d="M1 3.4 L96 6.7 L96 9.3 L1 12.6 Z" fill="url(#practice-cue-wood)" />
              <rect x="96" y="6" width="9" height="4" rx="0.8" fill="#f1ead9" />
              <path d="M105 6 L115 7.1 L115 8.9 L105 10 Z" fill="#3b73d9" />
            </svg>
            <div v-if="targetView.balls.length" class="target__balls">
              <span v-for="b in targetView.balls" :key="b" class="ball" :class="`ball--${b}`" />
            </div>
          </div>
        </div>

        <div class="ctrl__row ctrl__row--actions">
          <button
            class="act act--primary"
            type="button"
            :disabled="!canUndo"
            title="撤销上一杆（F7 / 滚轮↑）；球滚动中按下会等停稳后生效"
            @click="practice.undo()"
          >
            撤销上一杆
            <span class="act__kbd">F7 / 滚轮↑</span>
          </button>
          <button
            class="act"
            type="button"
            :disabled="!canRedo"
            title="重做（F8 / 滚轮↓）"
            @click="practice.redo()"
          >
            重做
            <span class="act__kbd">F8 / 滚轮↓</span>
          </button>
          <span class="ctrl__sep" aria-hidden="true" />

          <el-tooltip content="游戏设置" placement="top" :show-after="150">
            <button
              class="icon-act"
              type="button"
              :disabled="!gameReady"
              aria-label="游戏设置"
              @click="practice.openGameSettings()"
            >
              <svg class="icon-svg" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                <path
                  d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.8"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
            </button>
          </el-tooltip>

          <el-tooltip content="切换大小窗口" placement="top" :show-after="150">
            <button
              class="icon-act"
              type="button"
              :disabled="!gameReady"
              aria-label="切换大小窗口"
              @click="practice.toggleGameSize()"
            >
              <AppIcon :name="sizeIcon" size="1.05rem" />
            </button>
          </el-tooltip>

          <el-tooltip content="重置球局" placement="top" :show-after="150">
            <button
              class="icon-act"
              type="button"
              :disabled="!canReset"
              aria-label="重置球局"
              @click="practice.reset()"
            >
              <svg class="icon-svg" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                <polyline
                  points="1 4 1 10 7 10"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.8"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
                <path
                  d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.8"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
            </button>
          </el-tooltip>
        </div>
      </section>

      <div class="live__game">
        <div
          ref="gameAreaEl"
          class="live__game-area"
          :style="{ width: gameCssW + 'px', height: gameCssH + 'px' }"
        >
          <div
            v-if="!s.embedded"
            class="live__game-placeholder"
            :class="{ 'is-error': gamePlaceholder.isError }"
          >
            <p class="live__game-title">{{ gamePlaceholder.title }}</p>
            <p v-if="gamePlaceholder.sub" class="live__game-sub">{{ gamePlaceholder.sub }}</p>
            <button
              v-if="gamePlaceholder.showRetry"
              class="btn btn--primary"
              type="button"
              @click="practice.start()"
            >
              重新开始游戏
            </button>
          </div>
        </div>
      </div>

      <section class="console card">
        <div class="console__head">
          <span class="sidecard__title">状态与日志</span>
          <span class="console__status" :title="s.status">{{ s.status }}</span>
        </div>
        <pre ref="logsRef" class="console__logs">{{ s.logs.join('\n') }}</pre>
      </section>
    </main>

    <!-- 右列：高级功能（上）/ 历史记录（下），上下平分 -->
    <aside class="live__right">
      <section class="sidecard card adv">
        <div class="sidecard__head">
          <span class="sidecard__title">高级功能</span>
          <span class="sidecard__meta">自由摆球与规则/轨迹/角度互斥</span>
        </div>

        <!-- 规则模拟 / 自由摆球：各占一行（规则模拟只与自由摆球互斥） -->
        <div class="adv__toggles">
          <div class="adv__rule">
            <div class="adv__rule-main">
              <span class="adv__group-title">规则模拟</span>
              <el-switch
                :model-value="s.ruleEnabled"
                :disabled="ruleDisabled"
                @change="onRuleChange"
              />
            </div>
            <span class="adv__rule-hint">
              {{
                ruleDisabled
                  ? '自由摆球开启中，规则模拟不可用'
                  : '仅与自由摆球互斥，可与轨迹/角度同时开启'
              }}
            </span>
          </div>
          <div class="adv__rule">
            <div class="adv__rule-main">
              <span class="adv__group-title">自由摆球</span>
              <el-switch
                :model-value="s.advanced.placeMode"
                @change="(v) => onAdvancedToggle('placeMode', v)"
              />
            </div>
            <span class="adv__rule-hint">
              {{
                s.advanced.placeMode
                  ? '开启中：与规则/轨迹/角度互斥'
                  : '与规则模拟、轨迹绘制、角度测量互斥'
              }}
            </span>
          </div>
        </div>

        <!-- 球局 -->
        <div class="adv__group">
          <div class="adv__group-head">
            <span class="adv__group-title">球局</span>
          </div>
          <template v-if="layoutEdit">
            <template v-if="layoutEdit.mode === 'delete'">
              <div class="adv__row">
                <span class="adv__label">删除球局「{{ selectedLayout?.name }}」？</span>
                <button class="adv-btn adv-btn--danger" type="button" @click="confirmLayoutEdit">
                  删除
                </button>
                <button class="adv-btn" type="button" @click="layoutEdit = null">取消</button>
              </div>
            </template>
            <template v-else>
              <div class="adv__row">
                <span class="adv__label">
                  {{ layoutEdit.mode === 'save' ? '保存为：' : '重命名为：' }}
                </span>
                <input
                  ref="layoutInputEl"
                  v-model="layoutEdit.name"
                  class="adv__input"
                  maxlength="24"
                  @keydown.enter.prevent="confirmLayoutEdit"
                  @keydown.esc.stop="layoutEdit = null"
                />
                <button class="adv-btn adv-btn--primary" type="button" @click="confirmLayoutEdit">
                  确定
                </button>
                <button class="adv-btn" type="button" @click="layoutEdit = null">取消</button>
              </div>
            </template>
          </template>
          <div v-else class="adv__row">
            <button
              class="adv-nav"
              type="button"
              aria-label="上一个球局"
              :disabled="s.layouts.length === 0"
              @click="stepLayout(-1)"
            >
              ‹
            </button>
            <span class="adv__value" :title="selectedLayout?.name || ''">
              {{ selectedLayout?.name || '暂无球局' }}
            </span>
            <button
              class="adv-nav"
              type="button"
              aria-label="下一个球局"
              :disabled="s.layouts.length === 0"
              @click="stepLayout(1)"
            >
              ›
            </button>
            <button
              class="adv-btn"
              type="button"
              :disabled="!selectedLayout || !gameReady"
              @click="onLoadLayout"
            >
              加载
            </button>
            <button class="adv-btn" type="button" :disabled="!gameReady" @click="openSaveLayout">
              保存
            </button>
            <button
              class="adv-btn"
              type="button"
              :disabled="!selectedLayout || selectedLayout.builtin"
              @click="openRenameLayout"
            >
              改名
            </button>
            <button
              class="adv-btn"
              type="button"
              :disabled="!selectedLayout || selectedLayout.builtin"
              @click="openDeleteLayout"
            >
              删除
            </button>
          </div>
          <p class="adv__hint">
            {{
              s.advanced.placeMode
                ? '点击球选中 → 点击落点放下；右键取消选中/退出'
                : '开启自由摆球会自动关闭规则模拟、轨迹绘制与角度测量'
            }}
          </p>
        </div>

        <!-- 轨迹绘制 -->
        <div class="adv__group">
          <div class="adv__group-head">
            <span class="adv__group-title">轨迹绘制</span>
            <el-switch
              :model-value="s.advanced.trajectoryEnabled"
              @change="(v) => onAdvancedToggle('trajectoryEnabled', v)"
            />
          </div>
          <div class="adv__row">
            <label class="adv__option">
              <input
                type="checkbox"
                :checked="s.advanced.recordCue"
                @change="onRecordToggle('recordCue', $event)"
              />
              <span>母球轨迹</span>
            </label>
            <label class="adv__option">
              <input
                type="checkbox"
                :checked="s.advanced.recordCueAfterContact"
                @change="onRecordToggle('recordCueAfterContact', $event)"
              />
              <span>母球碰球后轨迹</span>
            </label>
            <label class="adv__option">
              <input
                type="checkbox"
                :checked="s.advanced.recordTarget"
                @change="onRecordToggle('recordTarget', $event)"
              />
              <span>目标球轨迹</span>
            </label>
          </div>
          <div class="adv__row">
            <label class="adv__color">
              <span>每杆颜色</span>
              <input
                type="color"
                :value="s.advanced.shotColor"
                @change="onColorChange('shotColor', $event)"
              />
            </label>
            <label class="adv__color">
              <span>母球颜色</span>
              <input
                type="color"
                :value="s.advanced.cueColor"
                @change="onColorChange('cueColor', $event)"
              />
            </label>
            <button
              class="adv-btn"
              type="button"
              :disabled="s.advanced.trajectoryCount === 0"
              @click="onClearTrajectories"
            >
              清除轨迹
            </button>
          </div>
          <p class="adv__hint">
            保留最近 6 杆（已有 {{ s.advanced.trajectoryCount }} 杆）；Esc/关闭清除，撤销重做不清除
          </p>
        </div>

        <!-- 角度测量 -->
        <div class="adv__group">
          <div class="adv__group-head">
            <span class="adv__group-title">角度测量</span>
            <el-switch
              :model-value="s.advanced.angleEnabled"
              @change="(v) => onAdvancedToggle('angleEnabled', v)"
            />
          </div>
          <div class="adv__row">
            <span class="adv__label">快捷键</span>
            <template v-if="!angleCapturing">
              <button
                class="adv-btn adv__key"
                type="button"
                title="点击修改快捷键"
                @click="startCaptureHotkey"
              >
                {{ s.advanced.angleHotkey }}
              </button>
            </template>
            <template v-else>
              <span class="adv__capture">请按下新快捷键…</span>
              <button class="adv-btn" type="button" @click="stopCaptureHotkey">取消</button>
            </template>
            <span class="adv__hint adv__hint--inline">
              球桌内按快捷键记录起始线；Esc 清除线条
            </span>
          </div>
          <div class="adv__row">
            <label class="adv__option" title="在母球中心与起始点之间画虚线并显示距离">
              <input
                type="checkbox"
                :checked="s.advanced.angleShowDistance"
                @change="onAngleOptionToggle('angleShowDistance', $event)"
              />
              <span>距离连线</span>
            </label>
            <label class="adv__option" title="开启后鼠标在球桌上按右键绘制白点">
              <input
                type="checkbox"
                :checked="s.advanced.dotEnabled"
                @change="onAngleOptionToggle('dotEnabled', $event)"
              />
              <span>绘制白点</span>
            </label>
            <label class="adv__color">
              <span>颜色</span>
              <input
                type="color"
                :value="s.advanced.dotColor"
                @change="onColorChange('dotColor', $event)"
              />
            </label>
            <button
              class="adv-btn"
              type="button"
              :disabled="s.advanced.dotCount === 0"
              @click="onClearDots"
            >
              清除白点
            </button>
          </div>
          <p v-if="s.advanced.angleHotkeyError" class="adv__hint adv__hint--err">
            {{ s.advanced.angleHotkeyError }}
          </p>
        </div>

        <p v-if="advMessage" class="adv__message" :class="{ 'is-err': advMessage.kind === 'err' }">
          {{ advMessage.text }}
        </p>
      </section>

      <section class="sidecard card">
        <div class="sidecard__head">
          <span class="sidecard__title">历史记录</span>
          <span class="sidecard__meta"
            >可撤销 {{ s.undo.length }} · 可重做 {{ s.redo.length }}</span
          >
        </div>
        <ul class="hist">
          <li
            v-for="(row, i) in historyRows"
            :key="i"
            class="hist__row"
            :class="`hist__row--${row.kind}`"
          >
            <span class="hist__mark">{{
              row.kind === 'current' ? '▶' : row.kind === 'redo' ? '↪' : '↩'
            }}</span>
            <span class="hist__text">{{ row.text }}</span>
          </li>
        </ul>
      </section>
    </aside>
  </div>
</template>

<style scoped>
/* 三列：左右等宽（1fr + 1fr）；中列 = 游戏画面宽度；标题栏跨中、右两列 */
.live {
  display: grid;
  grid-template-columns: minmax(0, 1fr) var(--game-w) minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr);
  gap: 0.75rem;
  height: 100vh;
  padding: 0.75rem;
  overflow: hidden;
  color: var(--text-1);
  background: var(--bg);
}

/* ────────────────────────── 左列占位 ────────────────────────── */

.live__side {
  display: flex;
  grid-row: 1 / 3;
  grid-column: 1;
  align-items: center;
  justify-content: center;
  min-width: 0;
  min-height: 0;
  padding: 1rem;
  overflow: hidden;
}

.live__side-empty {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  align-items: center;
  text-align: center;
}

.live__side-text {
  margin: 0;
  font-size: 0.875rem;
  line-height: 1.8;
  color: var(--text-2);
}

.live__side-tag {
  padding: 0.125rem 0.5rem;
  font-size: 0.75rem;
  color: var(--text-3);
  border: 1px dashed var(--border);
  border-radius: 999px;
}

/* ────────────────────────── 标题栏（横跨中、右两列） ────────────────────────── */

.live__topbar {
  display: flex;
  grid-row: 1;
  grid-column: 2 / 4;
  align-items: center;
  justify-content: space-between;
  min-width: 0;
  min-height: 4rem;
  padding: 0.5rem 0.75rem 0.5rem 1rem;
  /* 整条顶栏可拖动窗口 */
  -webkit-app-region: drag;
}

.no-drag {
  -webkit-app-region: no-drag;
}

.live__brand {
  display: flex;
  gap: 0.75rem;
  align-items: center;
  min-width: 0;
}

.live__brand-mark {
  display: grid;
  flex: none;
  place-items: center;
  width: 2.5rem;
  height: 2.5rem;
  color: #fff;
  background: var(--primary);
  border-radius: 50%;
}

.live__brand-name {
  overflow: hidden;
  font-size: 1.125rem;
  color: var(--text-1);
  letter-spacing: 0.04em;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.live__topbar-right {
  display: flex;
  flex: 0 0 auto;
  gap: 0.5rem;
  align-items: center;
}

.icon-btn {
  display: grid;
  place-items: center;
  width: 2rem;
  height: 2rem;
  padding: 0;
  color: var(--text-2);
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: var(--radius-sm);
  transition:
    background-color var(--transition-fast),
    color var(--transition-fast);
}

.icon-btn:hover {
  color: var(--text-1);
  background: var(--surface-2);
}

.divider {
  width: 1px;
  height: 1.5rem;
  margin-inline: 0.25rem;
  background: var(--border);
}

/* ────────────────────────── 中列（宽 = 游戏画面宽度） ────────────────────────── */

.live__center {
  display: flex;
  grid-row: 2;
  grid-column: 2;
  flex-direction: column;
  gap: 0.75rem;
  min-width: 0;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
}

/* ────────────────────────── 游戏控制卡 ────────────────────────── */

.ctrl {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 0.5rem;
  padding: 0.625rem 0.875rem;
}

.ctrl__row {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  min-height: 1.75rem;
}

.ctrl__row--top {
  justify-content: flex-end;
}

.ctrl__row--actions {
  flex-wrap: wrap;
  justify-content: flex-end;
}

/* 当前击打目标：球杆（带轻微推杆动画）+ 实体球，靠右显示 */
.target {
  display: flex;
  flex: none;
  gap: 0.375rem;
  align-items: center;
  min-width: 0;
  margin-left: auto;
}

.target__balls {
  display: flex;
  gap: 0.375rem;
  align-items: center;
}

.cue {
  flex: none;
  width: 5rem;
  height: 1.125rem;
  overflow: visible;
  transform-origin: 100% 50%;
  animation: cue-stroke 2.4s ease-in-out infinite;
}

@keyframes cue-stroke {
  0%,
  100% {
    transform: translateX(0);
  }

  50% {
    transform: translateX(-0.25rem);
  }
}

@media (prefers-reduced-motion: reduce) {
  .cue {
    animation: none;
  }
}

/* 实体球（黄绿棕蓝粉黑 + 红）：纯 CSS 画，随主题不变 */
.ball {
  display: inline-block;
  flex: none;
  width: 1.25rem;
  height: 1.25rem;
  border-radius: 50%;
  background:
    radial-gradient(circle at 34% 28%, rgb(255 255 255 / 85%) 0 12%, rgb(255 255 255 / 0%) 32%),
    radial-gradient(circle at 50% 45%, var(--ball-hi), var(--ball) 58%, var(--ball-lo) 100%);
  box-shadow:
    inset -1px -2px 3px rgb(0 0 0 / 28%),
    0 1px 2px rgb(0 0 0 / 22%);
}

.ball--red {
  --ball-hi: #ff6b62;
  --ball: #d42026;
  --ball-lo: #7f0c10;
}

.ball--yellow {
  --ball-hi: #ffe86a;
  --ball: #f2c200;
  --ball-lo: #a98600;
}

.ball--green {
  --ball-hi: #56d47a;
  --ball: #178a3a;
  --ball-lo: #0b5321;
}

.ball--brown {
  --ball-hi: #c58a52;
  --ball: #7b4a20;
  --ball-lo: #472a10;
}

.ball--blue {
  --ball-hi: #6aa5ff;
  --ball: #1a5fc8;
  --ball-lo: #0c367e;
}

.ball--pink {
  --ball-hi: #ffb1cd;
  --ball: #ef6b9b;
  --ball-lo: #a63261;
}

.ball--black {
  --ball-hi: #6b6b78;
  --ball: #1c1c20;
  --ball-lo: #000;
}

.act,
.btn {
  display: inline-flex;
  gap: 0.375rem;
  align-items: center;
  justify-content: center;
  min-height: 2.125rem;
  padding: 0.25rem 0.75rem;
  font: inherit;
  font-size: 0.8125rem;
  line-height: 1.2;
  color: var(--text-1);
  white-space: nowrap;
  cursor: pointer;
  background: var(--surface-2);
  border: 1px solid transparent;
  border-radius: 0.5rem;
  transition:
    background-color var(--transition-fast),
    border-color var(--transition-fast),
    color var(--transition-fast);
}

.act:hover:not(:disabled),
.btn:hover:not(:disabled) {
  border-color: var(--primary);
}

.act--primary {
  color: #fff;
  background: var(--primary-active);
}

.act--primary:hover:not(:disabled) {
  background: var(--primary);
}

.act:disabled,
.btn:disabled {
  cursor: default;
  opacity: 0.45;
}

.act__kbd {
  font-size: 0.6875rem;
  opacity: 0.8;
}

.btn--primary {
  color: #fff;
  background: var(--primary-active);
}

.btn--primary:hover:not(:disabled) {
  background: var(--primary);
  border-color: transparent;
}

.icon-act {
  display: inline-grid;
  place-items: center;
  width: 2.125rem;
  height: 2.125rem;
  padding: 0;
  color: var(--text-2);
  cursor: pointer;
  background: var(--surface-2);
  border: 1px solid transparent;
  border-radius: 0.5rem;
  transition:
    background-color var(--transition-fast),
    border-color var(--transition-fast),
    color var(--transition-fast);
}

.icon-act:hover:not(:disabled) {
  color: var(--text-1);
  border-color: var(--primary);
}

.icon-act:disabled {
  cursor: default;
  opacity: 0.45;
}

.icon-svg {
  display: block;
}

.ctrl__sep {
  width: 1px;
  height: 1.375rem;
  margin-inline: 0.125rem;
  background: var(--border);
}

/* ────────────────────────── 游戏窗口占位 / 底部占位 ────────────────────────── */

.live__game {
  display: flex;
  flex: none;
  min-width: 0;
}

.live__game-area {
  display: grid;
  flex: none;
  place-items: center;
  margin: 0 auto;
  background: var(--surface-2);
  border-radius: var(--radius-lg);
}

.live__game-placeholder {
  display: flex;
  flex-direction: column;
  gap: 0.625rem;
  align-items: center;
  max-width: 32rem;
  padding: 1.5rem;
  text-align: center;
}

.live__game-title {
  margin: 0;
  font-size: 1rem;
  line-height: 1.6;
  color: var(--text-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.live__game-sub {
  margin: 0;
  font-size: 0.8125rem;
  color: var(--text-3);
}

.live__game-placeholder.is-error .live__game-title {
  color: var(--danger);
}

/* ────────────────────────── 状态与日志（游戏窗口下方） ────────────────────────── */

.console {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  gap: 0.375rem;
  min-height: 5.25rem;
  padding: 0.5rem 0.875rem;
  overflow: hidden;
}

.console__head {
  display: flex;
  flex: none;
  gap: 0.75rem;
  align-items: center;
  min-width: 0;
}

.console__status {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  font-size: 0.75rem;
  color: var(--text-2);
  white-space: nowrap;
  text-overflow: ellipsis;
}

.console__logs {
  flex: 1 1 0;
  min-height: 0;
  margin: 0;
  padding: 0.375rem 0.5rem;
  overflow-y: auto;
  font-family: Consolas, 'Courier New', monospace;
  font-size: 0.7rem;
  line-height: 1.5;
  color: var(--text-3);
  white-space: pre-wrap;
  word-break: break-all;
  background: var(--bg);
  border-radius: 0.375rem;
}

/* ────────────────────────── 右列：高级功能（上）/ 历史记录（下） ────────────────────────── */

.live__right {
  display: flex;
  grid-row: 2;
  grid-column: 3;
  flex-direction: column;
  gap: 0.75rem;
  min-width: 0;
  min-height: 0;
}

.sidecard {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  min-height: 0;
  padding: 0.75rem 0.875rem;
  overflow: hidden;
}

.sidecard__head {
  display: flex;
  flex: none;
  gap: 0.5rem;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 0.5rem;
}

.sidecard__title {
  font-size: 0.8125rem;
  color: var(--text-2);
  letter-spacing: 0.04em;
}

.sidecard__meta {
  font-size: 0.75rem;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

/* 高级功能（规则模拟 + 自由摆球 + 球局 / 轨迹 / 角度，全部展开） */
.adv {
  gap: 0.125rem;
  overflow-y: auto;
}

.adv .sidecard__head {
  margin-bottom: 0.125rem;
}

.adv__toggles {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 0.125rem;
  padding-bottom: 0.25rem;
  border-bottom: 1px solid var(--border);
}

.adv__rule {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  gap: 0.125rem 0.5rem;
  align-items: center;
  min-height: 1.5rem;
}

.adv__rule-main {
  display: flex;
  gap: 0.5rem;
  align-items: center;
}

.adv__rule-hint {
  font-size: 0.7rem;
  color: var(--text-3);
}

.adv__group {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 0.3rem;
  padding: 0.25rem 0;
  border-bottom: 1px solid var(--border);
}

.adv__group:last-of-type {
  padding-bottom: 0;
  border-bottom: 0;
}

.adv__group-head {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  justify-content: space-between;
  min-height: 1.5rem;
}

.adv__group-title {
  font-size: 0.8125rem;
  color: var(--text-2);
  letter-spacing: 0.04em;
}

.adv__row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;
  align-items: center;
  min-height: 1.75rem;
}

.adv__check {
  display: inline-flex;
  gap: 0.375rem;
  align-items: center;
  font-size: 0.8125rem;
  color: var(--text-1);
  white-space: nowrap;
}

.adv__option {
  display: inline-flex;
  gap: 0.25rem;
  align-items: center;
  font-size: 0.75rem;
  color: var(--text-2);
  white-space: nowrap;
  cursor: pointer;
}

.adv__option input {
  width: 0.875rem;
  height: 0.875rem;
  margin: 0;
  cursor: pointer;
  accent-color: var(--primary);
}

.adv__label {
  font-size: 0.75rem;
  color: var(--text-2);
  white-space: nowrap;
}

.adv__value {
  min-width: 6rem;
  max-width: 9rem;
  padding: 0 0.25rem;
  overflow: hidden;
  font-size: 0.8125rem;
  color: var(--text-1);
  text-align: center;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.adv__hint {
  margin: 0;
  font-size: 0.75rem;
  line-height: 1.5;
  color: var(--text-3);
}

.adv__hint--inline {
  flex: 1 1 6rem;
  min-width: 0;
}

.adv__hint--err {
  color: var(--danger);
}

.adv__message {
  flex: none;
  margin: 0.25rem 0 0;
  font-size: 0.75rem;
  color: var(--success);
}

.adv__message.is-err {
  color: var(--danger);
}

.adv-nav {
  display: inline-grid;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  padding: 0;
  font: inherit;
  font-size: 1rem;
  line-height: 1;
  color: var(--text-2);
  cursor: pointer;
  background: var(--surface-2);
  border: 1px solid transparent;
  border-radius: 0.375rem;
  transition:
    background-color var(--transition-fast),
    border-color var(--transition-fast),
    color var(--transition-fast);
}

.adv-nav:hover:not(:disabled) {
  color: var(--text-1);
  border-color: var(--primary);
}

.adv-nav:disabled {
  cursor: default;
  opacity: 0.45;
}

.adv-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 1.75rem;
  padding: 0.125rem 0.5rem;
  font: inherit;
  font-size: 0.75rem;
  line-height: 1.2;
  color: var(--text-1);
  white-space: nowrap;
  cursor: pointer;
  background: var(--surface-2);
  border: 1px solid transparent;
  border-radius: 0.375rem;
  transition:
    background-color var(--transition-fast),
    border-color var(--transition-fast),
    color var(--transition-fast);
}

.adv-btn:hover:not(:disabled) {
  border-color: var(--primary);
}

.adv-btn:disabled {
  cursor: default;
  opacity: 0.45;
}

.adv-btn--primary {
  color: #fff;
  background: var(--primary-active);
}

.adv-btn--primary:hover:not(:disabled) {
  background: var(--primary);
  border-color: transparent;
}

.adv-btn--danger {
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 10%, transparent);
  border-color: color-mix(in srgb, var(--danger) 35%, transparent);
}

.adv-btn--danger:hover:not(:disabled) {
  color: #fff;
  background: var(--danger);
  border-color: var(--danger);
}

.adv__key {
  min-width: 4.5rem;
  font-family: Consolas, 'Courier New', monospace;
}

.adv__capture {
  font-size: 0.75rem;
  color: var(--primary);
}

.adv__input {
  flex: 1 1 7rem;
  width: 9rem;
  min-width: 6rem;
  max-width: 11rem;
  height: 1.75rem;
  padding: 0 0.5rem;
  font: inherit;
  font-size: 0.8125rem;
  color: var(--text-1);
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 0.375rem;
  outline: none;
}

.adv__input:focus {
  border-color: var(--primary);
}

.adv__color {
  display: inline-flex;
  gap: 0.25rem;
  align-items: center;
  font-size: 0.75rem;
  color: var(--text-2);
  white-space: nowrap;
}

.adv__color input[type='color'] {
  width: 1.75rem;
  height: 1.75rem;
  padding: 0;
  cursor: pointer;
  background: transparent;
  border: 1px solid var(--border);
  border-radius: 0.375rem;
}

/* 历史（右列下方） */
.hist {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  gap: 0.25rem;
  min-height: 0;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
}

.hist__row {
  display: flex;
  gap: 0.375rem;
  align-items: baseline;
  font-size: 0.8125rem;
  line-height: 1.7;
  color: var(--text-2);
}

.hist__row--current {
  color: var(--text-1);
}

.hist__row--undo .hist__mark {
  color: var(--success);
}

.hist__row--redo .hist__mark {
  color: var(--warning);
}

.hist__mark {
  flex: none;
  width: 1rem;
  text-align: center;
}

.hist__text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
