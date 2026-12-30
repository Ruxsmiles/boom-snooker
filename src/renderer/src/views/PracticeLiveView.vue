<script setup lang="ts">
/**
 * 练习窗口页面（2026-12-30，布局改版）
 *
 * 按主窗口的「悬浮卡片」骨架布局（草图：左占位 / 中列 / 右列）：
 *   - 左侧：数据相关内容（占位）
 *   - 中间：标题栏（主窗口同款：品牌 + 主题切换 + 最小化/关闭）→ 游戏控制卡（当前击打目标球、
 *           规则模拟、撤销/重做、游戏设置、大小窗口、重置球局、结束练习）→ #game-area 占位 → 底部占位
 *   - 右侧：历史记录 / 状态与日志（默认折叠）
 * #game-area 仍是游戏窗口的占位区：量出 DOM 矩形×dpr 报给主进程，游戏窗口是主进程挂到本窗口名下的
 * 归属顶层窗口，贴着占位区显示。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import AppIcon from '@renderer/components/AppIcon.vue'
import WindowControls from '@renderer/components/layout/WindowControls.vue'
import { iconSize, type IconName } from '@renderer/icons'
import { usePracticeStore, useThemeStore } from '@renderer/stores'
import { GAME_SIZE_LABEL } from '@renderer/stores/practice'

const practice = usePracticeStore()
const s = computed(() => practice.state)

const dpr = window.devicePixelRatio || 1

/** 占位区 CSS 尺寸 = 游戏画面区物理像素 / dpr */
const gameCssW = computed(() => Math.round(s.value.gameWidth / dpr))
const gameCssH = computed(() => Math.round(s.value.gameHeight / dpr))

/* ────────────────────────── 标题栏：主题切换（与主窗口顶部栏同款） ────────────────────────── */

const theme = useThemeStore()
const { isDark: themeIsDark } = storeToRefs(theme)
const themeIcon = computed<IconName>(() => (themeIsDark.value ? 'moon' : 'sun'))

function toggleTheme(): void {
  void theme.toggle()
}

/* ────────────────────────── 当前击打目标球（CSS 实体球） ────────────────────────── */

type BallKey = 'red' | 'yellow' | 'green' | 'brown' | 'blue' | 'pink' | 'black'
const COLOUR_BALLS: BallKey[] = ['yellow', 'green', 'brown', 'blue', 'pink', 'black']
const COLOUR_NAMES = ['', '黄球', '绿球', '棕球', '蓝球', '粉球', '黑球']

interface TargetView {
  balls: BallKey[]
  label: string
  sub: string
}

const targetView = computed<TargetView>(() => {
  if (!s.value.ruleEnabled) {
    return { balls: [], label: '规则模拟已关闭', sub: '不限制击球目标' }
  }
  if (!s.value.active || !s.value.hasTable) {
    return { balls: [], label: '等待进入球桌…', sub: '' }
  }
  const r = s.value.rule
  if (r.stage === 0) {
    if (r.onRed) return { balls: ['red'], label: '红球', sub: `剩余红球 ${r.reds}` }
    return { balls: COLOUR_BALLS, label: '任意彩球', sub: `剩余红球 ${r.reds}` }
  }
  if (r.stage === 1) {
    return { balls: COLOUR_BALLS, label: '任意彩球', sub: '最后一颗红球后的自由彩球' }
  }
  if (r.stage === 2) {
    const key = COLOUR_BALLS[r.target - 1]
    return {
      balls: key ? [key] : [],
      label: COLOUR_NAMES[r.target] ?? '—',
      sub: '按顺序打彩球'
    }
  }
  return { balls: [], label: '彩球清台完成', sub: '' }
})

function onRuleChange(value: string | number | boolean): void {
  void practice.setRule(Boolean(value))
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
const isLaunching = computed(() =>
  ['launching', 'waiting-dialog', 'selecting', 'waiting-game'].includes(s.value.launchStage)
)
const sizeLabel = computed(() => GAME_SIZE_LABEL(s.value.gameWidth))
const sizeButtonTitle = computed(() =>
  s.value.gameWidth >= 1024
    ? `当前：${sizeLabel.value}，点击切到小窗口`
    : `当前：${sizeLabel.value}，点击切到大窗口`
)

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

/* ────────────────────────── 状态与日志（默认折叠，展开限高内部滚动） ────────────────────────── */

const logsRef = ref<HTMLElement | null>(null)
const logsOpen = ref(false)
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
  resizeObserver = new ResizeObserver(() => scheduleReport())
  if (gameAreaEl.value) resizeObserver.observe(gameAreaEl.value)
  if (centerEl.value) resizeObserver.observe(centerEl.value)
  centerEl.value?.addEventListener('scroll', scheduleReport, { passive: true })
  scheduleReport()
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', onViewportResize)
  resizeObserver?.disconnect()
  resizeObserver = null
  centerEl.value?.removeEventListener('scroll', scheduleReport)
  window.clearTimeout(reportTimer)
})
</script>

<template>
  <div class="live">
    <!-- 左侧：后续数据面板占位 -->
    <aside class="live__side card">
      <div class="live__side-empty">
        <p class="live__side-text">后期会做一些<br />数据相关内容</p>
        <span class="live__side-tag">先占位</span>
      </div>
    </aside>

    <div class="live__main">
      <!-- 标题栏：按主窗口顶部栏样式（品牌 + 主题 + 最小化/关闭） -->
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

      <div class="live__body">
        <!-- 中间列：游戏控制卡 / 游戏窗口 / 底部占位 -->
        <main ref="centerEl" class="live__center">
          <section class="ctrl card">
            <div class="ctrl__row">
              <div class="target" aria-live="polite">
                <span class="target__label">当前击打</span>
                <div v-if="targetView.balls.length" class="target__balls">
                  <span v-for="b in targetView.balls" :key="b" class="ball" :class="`ball--${b}`" />
                </div>
                <span class="target__name">{{ targetView.label }}</span>
                <span v-if="targetView.sub" class="target__sub">{{ targetView.sub }}</span>
              </div>
              <div class="rule-switch">
                <span class="rule-switch__label">规则模拟</span>
                <el-switch :model-value="s.ruleEnabled" @change="onRuleChange" />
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
              <button
                class="btn"
                type="button"
                :disabled="!gameReady"
                @click="practice.openGameSettings()"
              >
                游戏设置
              </button>
              <button
                class="btn"
                type="button"
                :disabled="!gameReady"
                :title="sizeButtonTitle"
                @click="practice.toggleGameSize()"
              >
                切换大小窗口
              </button>
              <button
                class="btn"
                type="button"
                :disabled="!canReset"
                title="把球局恢复到开局摆球，并清空撤销/重做记录；球滚动中按下会等停稳后生效"
                @click="practice.reset()"
              >
                重置球局
              </button>
              <span class="ctrl__spacer" />
              <button
                class="btn btn--danger"
                type="button"
                title="结束练习（F10）"
                @click="practice.requestStop()"
              >
                结束练习
                <span class="act__kbd">F10</span>
              </button>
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

          <section class="live__bottom card">
            <span class="live__bottom-text">预留区域 · 这里我还没想好实现什么，先占位</span>
          </section>
        </main>

        <!-- 右侧列：历史记录 / 状态与日志 -->
        <aside class="live__right">
          <section class="sidecard sidecard--history card">
            <div class="sidecard__head">
              <span class="sidecard__title">历史记录</span>
              <span class="sidecard__meta">
                可撤销 {{ s.undo.length }} · 可重做 {{ s.redo.length }}
              </span>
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

          <section class="sidecard sidecard--logs card">
            <button
              class="sidecard__toggle"
              type="button"
              :aria-expanded="logsOpen"
              @click="logsOpen = !logsOpen"
            >
              <span class="sidecard__title">状态与日志</span>
              <span class="sidecard__chevron" :class="{ 'is-open': logsOpen }" aria-hidden="true"
                >▾</span
              >
            </button>
            <template v-if="logsOpen">
              <p class="status">{{ s.status }}</p>
              <pre ref="logsRef" class="logs">{{ s.logs.join('\n') }}</pre>
            </template>
          </section>
        </aside>
      </div>
    </div>
  </div>
</template>

<style scoped>
.live {
  display: flex;
  gap: 0.75rem;
  height: 100vh;
  padding: 0.75rem;
  overflow: hidden;
  color: var(--text-1);
  background: var(--bg);
}

/* ────────────────────────── 左侧占位 ────────────────────────── */

.live__side {
  display: flex;
  flex: 0 0 clamp(10rem, 11vw, 13rem);
  align-items: center;
  justify-content: center;
  min-height: 0;
  padding: 1rem;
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

/* ────────────────────────── 主区域 / 标题栏 ────────────────────────── */

.live__main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 0.75rem;
  min-width: 0;
  min-height: 0;
}

.live__topbar {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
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

/* ────────────────────────── 主体（中列 + 右列） ────────────────────────── */

.live__body {
  display: flex;
  flex: 1;
  gap: 0.75rem;
  min-width: 0;
  min-height: 0;
}

.live__center {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 0.75rem;
  min-width: 0;
  min-height: 0;
  overflow: auto;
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

.ctrl__row--actions {
  flex-wrap: wrap;
}

.target {
  display: flex;
  flex: 1 1 auto;
  gap: 0.5rem;
  align-items: center;
  min-width: 0;
}

.target__label {
  flex: none;
  font-size: 0.8125rem;
  color: var(--text-2);
  letter-spacing: 0.04em;
}

.target__balls {
  display: flex;
  flex: none;
  gap: 0.375rem;
  align-items: center;
  padding-inline: 0.125rem;
}

.target__name {
  flex: none;
  font-size: 1rem;
  color: var(--text-1);
}

.target__sub {
  min-width: 0;
  overflow: hidden;
  font-size: 0.8125rem;
  color: var(--text-3);
  white-space: nowrap;
  text-overflow: ellipsis;
}

.rule-switch {
  display: flex;
  flex: none;
  gap: 0.5rem;
  align-items: center;
  margin-left: auto;
}

.rule-switch__label {
  font-size: 0.8125rem;
  color: var(--text-2);
}

/* 实体球（黄绿棕蓝粉黑 + 红）：纯 CSS 画，随主题不变 */
.ball {
  display: inline-block;
  flex: none;
  width: 1.75rem;
  height: 1.75rem;
  border-radius: 50%;
  background:
    radial-gradient(circle at 34% 28%, rgb(255 255 255 / 85%) 0 12%, rgb(255 255 255 / 0%) 32%),
    radial-gradient(circle at 50% 45%, var(--ball-hi), var(--ball) 58%, var(--ball-lo) 100%);
  box-shadow:
    inset -2px -3px 5px rgb(0 0 0 / 28%),
    0 1px 2px rgb(0 0 0 / 25%);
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

.btn--danger {
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 10%, transparent);
  border-color: color-mix(in srgb, var(--danger) 35%, transparent);
}

.btn--danger:hover:not(:disabled) {
  color: #fff;
  background: var(--danger);
  border-color: var(--danger);
}

.ctrl__sep {
  width: 1px;
  height: 1.375rem;
  margin-inline: 0.125rem;
  background: var(--border);
}

.ctrl__spacer {
  flex: 1 1 auto;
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

.live__bottom {
  display: grid;
  flex: 1 1 0;
  place-items: center;
  min-height: 3.5rem;
  padding: 0.75rem;
}

.live__bottom-text {
  font-size: 0.8125rem;
  color: var(--text-3);
  text-align: center;
}

/* ────────────────────────── 右侧列 ────────────────────────── */

.live__right {
  display: flex;
  flex: 0 0 clamp(15rem, 16vw, 19rem);
  flex-direction: column;
  gap: 0.75rem;
  min-width: 0;
  min-height: 0;
}

.sidecard {
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 0.75rem 0.875rem;
}

.sidecard--history {
  flex: 1 1 0;
  min-height: 5rem;
  overflow: hidden;
}

.sidecard--logs {
  flex: none;
  padding: 0.625rem 0.875rem;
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

.sidecard__toggle {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 0;
  font: inherit;
  color: inherit;
  text-align: left;
  cursor: pointer;
  background: transparent;
  border: 0;
}

.sidecard__chevron {
  display: inline-block;
  font-size: 0.75rem;
  color: var(--text-3);
  transition: transform 0.15s ease;
}

.sidecard__chevron.is-open {
  transform: rotate(180deg);
}

/* 历史 */
.hist {
  display: flex;
  flex: 1;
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

/* 状态与日志（展开时） */
.status {
  margin: 0.5rem 0 0.375rem;
  font-size: 0.8125rem;
  line-height: 1.6;
  color: var(--text-2);
}

.logs {
  /* 有最大高度（不超过可视区）、卡片内部滚动 */
  max-height: clamp(6rem, 26vh, 16rem);
  margin: 0;
  padding: 0.5rem;
  overflow-y: auto;
  font-family: Consolas, 'Courier New', monospace;
  font-size: 0.7rem;
  line-height: 1.55;
  color: var(--text-3);
  white-space: pre-wrap;
  word-break: break-all;
  background: var(--bg);
  border-radius: 0.375rem;
}

/* 窄屏：左侧占位让位给游戏画面，右侧收窄 */
@media (max-width: 1500px) {
  .live__side {
    display: none;
  }

  .live__right {
    flex-basis: clamp(13rem, 17vw, 15rem);
  }
}
</style>
