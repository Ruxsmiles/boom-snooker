<script setup lang="ts">
/**
 * 练习窗口页面（2026-12-30）
 *
 * 独立窗口（最大化、无边框、自带标题栏）。布局：中央 #game-area 是游戏窗口的占位区
 * （游戏窗口是主进程挂到本窗口名下的「归属顶层窗口」，按这里量出的矩形贴在屏幕对应位置）；
 * 右侧是规则模拟 / 撤销重做 / 历史 / 游戏按钮 / 状态日志面板；左下角是操作提示。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import AppIcon from '@renderer/components/AppIcon.vue'
import { usePracticeStore } from '@renderer/stores'
import { GAME_SIZE_LABEL } from '@renderer/stores/practice'

const practice = usePracticeStore()
const s = computed(() => practice.state)

const dpr = window.devicePixelRatio || 1
const viewport = ref({ width: window.innerWidth, height: window.innerHeight })

/** 占位区 CSS 尺寸 = 游戏客户区物理像素 / dpr（100% 缩放下就是 1024×738 或 800×600） */
const gameCssW = computed(() => Math.round(s.value.gameWidth / dpr))
const gameCssH = computed(() => Math.round(s.value.gameHeight / dpr))

/** 右侧面板宽度：占右侧留白（游戏居中时两侧各一半），夹在 260~440 之间 */
const sideWidth = computed(() => {
  const side = Math.floor((viewport.value.width - gameCssW.value) / 2)
  return Math.max(260, Math.min(440, side - 32))
})

const gameAreaEl = ref<HTMLElement | null>(null)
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
  viewport.value = { width: window.innerWidth, height: window.innerHeight }
  scheduleReport()
}

watch([gameCssW, gameCssH], async () => {
  await nextTick()
  scheduleReport()
})

/* 结束练习：交给主进程弹原生确认框（网页弹层会被游戏窗口挡住） */
function minimize(): void {
  window.api.windowControls.minimize()
}

function closeWindow(): void {
  window.api.windowControls.close()
}

function onRuleChange(value: string | number | boolean): void {
  void practice.setRule(Boolean(value))
}

/* 规则标题：大字号显示“目标”，小字显示剩余红球/说明 */
const COLOUR_NAMES = ['', '黄球', '绿球', '棕球', '蓝球', '粉球', '黑球']
const ruleHeadline = computed<{ main: string; sub: string }>(() => {
  if (!s.value.ruleEnabled) return { main: '规则模拟已关闭', sub: '' }
  if (!s.value.active) return { main: '规则模拟', sub: '开始练习后显示当前目标' }
  const r = s.value.rule
  if (r.stage === 0) {
    return {
      main: r.onRed ? '目标：红球' : '目标：彩球（任意）',
      sub: `剩余红球 ${r.reds}`
    }
  }
  if (r.stage === 1) return { main: '目标：任意彩球', sub: '最后一颗红球后的自由彩球' }
  if (r.stage === 2) {
    return { main: `目标：${COLOUR_NAMES[r.target] ?? '—'}`, sub: '按顺序打彩球，进错袋会复位' }
  }
  return { main: '彩球全部清台完成', sub: '' }
})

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

const canUndo = computed(() => s.value.active && s.value.undo.length > 0)
const canRedo = computed(() => s.value.active && s.value.redo.length > 0)
const isLaunching = computed(() =>
  ['launching', 'waiting-dialog', 'selecting', 'waiting-game'].includes(s.value.launchStage)
)
const sizeLabel = computed(() => GAME_SIZE_LABEL(s.value.gameWidth))

const logsRef = ref<HTMLElement | null>(null)
/** 状态与日志卡片：默认折叠，点标题展开（展开后日志区有最大高度、内部滚动，不顶出可视区） */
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
  scheduleReport()
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', onViewportResize)
  resizeObserver?.disconnect()
  resizeObserver = null
  window.clearTimeout(reportTimer)
})
</script>

<template>
  <div class="live">
    <header class="live__titlebar">
      <div class="live__brand">
        <AppIcon name="logo" size="1.2rem" />
        <span class="live__brand-text">斯诺克练习</span>
      </div>
      <div class="live__win-controls">
        <button
          class="live__winbtn"
          type="button"
          aria-label="最小化"
          title="最小化"
          @click="minimize"
        >
          <AppIcon name="minimize" size="0.85rem" />
        </button>
        <button
          class="live__winbtn live__winbtn--close"
          type="button"
          aria-label="关闭"
          title="关闭"
          @click="closeWindow"
        >
          <AppIcon name="close" size="0.85rem" />
        </button>
      </div>
    </header>

    <div class="live__stage">
      <!-- 游戏窗口会嵌在这个占位区上（DOM 只负责量位置；被游戏窗口盖住） -->
      <div
        ref="gameAreaEl"
        class="live__game-area"
        :style="{ width: gameCssW + 'px', height: gameCssH + 'px' }"
      >
        <p v-if="!s.embedded" class="live__game-placeholder">
          {{
            isLaunching
              ? s.launchMessage || '正在启动游戏…'
              : s.launchStage === 'failed'
                ? '游戏未就绪'
                : '游戏画面将显示在这里'
          }}
        </p>
      </div>

      <aside class="live__panel" :style="{ width: sideWidth + 'px' }">
        <section class="pcard">
          <div class="pcard__head">
            <span class="pcard__title">斯诺克规则模拟</span>
            <el-switch :model-value="s.ruleEnabled" @change="onRuleChange" />
          </div>
          <p class="rule-main">{{ ruleHeadline.main }}</p>
          <p v-if="ruleHeadline.sub" class="rule-sub">{{ ruleHeadline.sub }}</p>
        </section>

        <section class="pcard">
          <div class="pcard__actions">
            <button
              class="act act--primary"
              type="button"
              :disabled="!canUndo"
              @click="practice.undo()"
            >
              撤销上一杆
              <span class="act__kbd">F7 / 滚轮↑</span>
            </button>
            <button class="act" type="button" :disabled="!canRedo" @click="practice.redo()">
              重做
              <span class="act__kbd">F8 / 滚轮↓</span>
            </button>
          </div>
          <p class="pcard__hint">球滚动中按下会等停稳后生效；滚轮需鼠标在球桌上。</p>
        </section>

        <section class="pcard pcard--grow">
          <div class="pcard__head">
            <span class="pcard__title">历史记录</span>
            <span class="pcard__meta">可撤销 {{ s.undo.length }} · 可重做 {{ s.redo.length }}</span>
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

        <section class="pcard">
          <div class="pcard__head">
            <span class="pcard__title">游戏</span>
            <span class="pcard__meta">{{ sizeLabel }}</span>
          </div>
          <div class="pcard__grid">
            <button class="btn" type="button" @click="practice.openGameSettings()">游戏设置</button>
            <button class="btn" type="button" @click="practice.toggleGameSize()">
              切换大小窗口
            </button>
          </div>

          <p v-if="isLaunching" class="pcard__busy">{{ s.launchMessage || '正在启动游戏…' }}</p>
          <el-alert
            v-if="s.launchStage === 'failed' || s.error"
            class="pcard__alert"
            :title="s.error || s.launchMessage"
            type="error"
            :closable="false"
            show-icon
          />
          <div v-if="s.active && !s.gameRunning && !isLaunching" class="pcard__exited">
            <span>游戏已退出</span>
            <button class="btn btn--primary" type="button" @click="practice.start()">
              重新开始游戏
            </button>
          </div>

          <button class="btn btn--danger" type="button" @click="practice.requestStop()">
            结束练习
          </button>
        </section>

        <section class="pcard pcard--logs">
          <button
            class="pcard__toggle"
            type="button"
            :aria-expanded="logsOpen"
            @click="logsOpen = !logsOpen"
          >
            <span class="pcard__title">状态与日志</span>
            <span class="pcard__chevron" :class="{ 'is-open': logsOpen }" aria-hidden="true"
              >▾</span
            >
          </button>
          <template v-if="logsOpen">
            <p class="status">{{ s.status }}</p>
            <pre ref="logsRef" class="logs">{{ s.logs.join('\n') }}</pre>
          </template>
        </section>
      </aside>

      <div class="live__hint" :style="{ width: sideWidth + 'px' }">
        <p><span class="live__key">F7</span> / 滚轮↑ 撤销上一杆</p>
        <p><span class="live__key">F8</span> / 滚轮↓ 重做</p>
        <p><span class="live__key">F10</span> 结束练习</p>
        <p class="live__hint-muted">滚轮需鼠标在球桌上；球滚动中按会等停稳后生效。</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.live {
  display: flex;
  flex-direction: column;
  height: 100vh;
  overflow: hidden;
  color: var(--text-1);
  background: var(--bg);
}

/* ---------- 标题栏（可拖拽） ---------- */
.live__titlebar {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  height: 2.5rem;
  padding: 0 0.5rem 0 1rem;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
  -webkit-app-region: drag;
  user-select: none;
}

.live__brand {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  color: var(--primary);
}

.live__brand-text {
  font-size: 0.875rem;
  color: var(--text-1);
  letter-spacing: 0.06em;
}

.live__win-controls {
  display: flex;
  gap: 0.125rem;
  -webkit-app-region: no-drag;
}

.live__winbtn {
  display: grid;
  place-items: center;
  width: 2.25rem;
  height: 2rem;
  color: var(--text-2);
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 0.375rem;
  transition:
    background-color var(--transition-fast),
    color var(--transition-fast);
}

.live__winbtn:hover {
  color: var(--text-1);
  background: var(--sidebar-hover);
}

.live__winbtn--close:hover {
  color: #fff;
  background: var(--danger);
}

/* ---------- 舞台：占位区居中 + 右侧面板 ---------- */
.live__stage {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.live__game-area {
  position: absolute;
  top: 50%;
  left: 50%;
  display: grid;
  place-items: center;
  background: var(--surface-2);
  border-radius: 0.5rem;
  transform: translate(-50%, -50%);
}

.live__game-placeholder {
  margin: 0;
  padding: 1rem;
  font-size: 0.9375rem;
  color: var(--text-2);
  text-align: center;
}

.live__panel {
  position: absolute;
  top: 1rem;
  right: 1rem;
  bottom: 1rem;
  display: flex;
  flex-direction: column;
  gap: 0.625rem;
  overflow-y: auto;
}

.live__hint {
  position: absolute;
  bottom: 1rem;
  left: 1rem;
  font-size: 0.8125rem;
  line-height: 1.9;
  color: var(--text-2);
}

.live__hint p {
  margin: 0;
}

.live__hint-muted {
  margin-top: 0.25rem !important;
  font-size: 0.75rem;
  color: var(--text-3);
}

.live__key {
  display: inline-block;
  min-width: 1.75rem;
  padding: 0 0.375rem;
  font-family: Consolas, 'Courier New', monospace;
  font-size: 0.75rem;
  color: var(--text-1);
  text-align: center;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 0.25rem;
}

/* ---------- 面板卡片 ---------- */
.pcard {
  flex: none;
  padding: 0.75rem 0.875rem;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 0.75rem;
  box-shadow: var(--shadow-card);
}

.pcard--grow {
  min-height: 7rem;
  flex: 1 1 auto;
}

.pcard--logs {
  display: flex;
  flex-direction: column;
  padding: 0.625rem 0.875rem;
}

/* 折叠卡片的标题行：整行可点 */
.pcard__toggle {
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

.pcard__chevron {
  display: inline-block;
  font-size: 0.75rem;
  color: var(--text-3);
  transition: transform 0.15s ease;
}

.pcard__chevron.is-open {
  transform: rotate(180deg);
}

.pcard__head {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 0.5rem;
}

.pcard__title {
  font-size: 0.8125rem;
  color: var(--text-2);
  letter-spacing: 0.04em;
}

.pcard__meta {
  font-size: 0.75rem;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

.pcard__hint {
  margin: 0.5rem 0 0;
  font-size: 0.75rem;
  line-height: 1.6;
  color: var(--text-3);
}

/* 规则大字 */
.rule-main {
  margin: 0;
  font-size: 1.5rem;
  line-height: 1.35;
  color: var(--primary);
  letter-spacing: 0.04em;
}

.rule-sub {
  margin: 0.25rem 0 0;
  font-size: 0.875rem;
  color: var(--text-2);
}

/* 撤销 / 重做按钮 */
.pcard__actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.5rem;
}

.act {
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
  align-items: center;
  justify-content: center;
  padding: 0.5rem 0.375rem;
  font: inherit;
  font-size: 0.875rem;
  color: var(--text-1);
  cursor: pointer;
  background: var(--surface-2);
  border: 1px solid transparent;
  border-radius: 0.5rem;
  transition:
    background-color var(--transition-fast),
    border-color var(--transition-fast);
}

.act:hover:not(:disabled) {
  border-color: var(--primary);
}

.act--primary {
  color: #fff;
  background: var(--primary-active);
}

.act--primary:hover:not(:disabled) {
  background: var(--primary);
}

.act:disabled {
  cursor: default;
  opacity: 0.45;
}

.act__kbd {
  font-size: 0.6875rem;
  opacity: 0.85;
}

/* 历史 */
.hist {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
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

/* 游戏按钮 */
.pcard__grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.5rem;
}

.btn {
  padding: 0.5rem 0.75rem;
  font: inherit;
  font-size: 0.8125rem;
  color: var(--text-1);
  cursor: pointer;
  background: var(--surface-2);
  border: 1px solid transparent;
  border-radius: 0.5rem;
  transition:
    background-color var(--transition-fast),
    border-color var(--transition-fast);
}

.btn:hover {
  border-color: var(--primary);
}

.btn--primary {
  color: #fff;
  background: var(--primary-active);
}

.btn--primary:hover {
  background: var(--primary);
}

.btn--danger {
  width: 100%;
  margin-top: 0.5rem;
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 10%, transparent);
  border-color: color-mix(in srgb, var(--danger) 35%, transparent);
}

.btn--danger:hover {
  color: #fff;
  background: var(--danger);
  border-color: var(--danger);
}

.pcard__busy {
  margin: 0.5rem 0 0;
  font-size: 0.8125rem;
  color: var(--text-2);
}

.pcard__alert {
  margin-top: 0.5rem;
}

.pcard__exited {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  justify-content: space-between;
  margin-top: 0.5rem;
  font-size: 0.8125rem;
  color: var(--text-2);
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
</style>
