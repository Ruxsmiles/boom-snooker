<script setup lang="ts">
/**
 * 练习模式入口页（主窗口内，2026-12-30）
 *
 * 侧栏「练习 → 斯诺克练习」进这里：说明 + 开始练习 + 规则开关 + 当前状态。
 * 真正的练习画面在独立的练习窗口（/practice-live）里。
 */
import { computed } from 'vue'
import { usePracticeStore } from '@renderer/stores'
import { GAME_SIZE_LABEL } from '@renderer/stores/practice'

const practice = usePracticeStore()
const s = computed(() => practice.state)
const placeMode = computed(() => s.value.advanced.placeMode)

async function onStart(): Promise<void> {
  try {
    await practice.start()
  } catch {
    // 错误由主进程写进 state.error，页面展示
  }
}

function onRuleChange(value: string | number | boolean): void {
  void practice.setRule(Boolean(value))
}
</script>

<template>
  <section class="practice">
    <header class="card hero">
      <p class="hero__eyebrow">PRACTICE</p>
      <h1 class="hero__title">斯诺克练习</h1>
      <p class="hero__sub">
        在应用里直接开一局 QQ2D 斯诺克：自动进入斯诺克模式（不用再选游戏类型），可选规则模拟， 支持
        F7 / 滚轮 返回上一杆。
      </p>

      <div class="hero__actions">
        <el-button
          v-if="!s.active"
          type="primary"
          size="large"
          :loading="practice.starting"
          @click="onStart"
        >
          开始练习
        </el-button>
        <template v-else>
          <el-button type="primary" size="large" @click="onStart">返回练习窗口</el-button>
          <span class="hero__status">练习进行中 · {{ s.status }}</span>
        </template>
      </div>

      <el-alert
        v-if="s.error"
        class="hero__alert"
        :title="s.error"
        type="error"
        :closable="false"
        show-icon
      />
    </header>

    <div class="grid">
      <article class="card block">
        <h2 class="block__title">规则模拟</h2>
        <div class="row">
          <div class="row__text">
            <p class="row__label">启用斯诺克规则模拟</p>
            <p class="row__desc">
              红彩交替；红球没打完之前彩球进袋自动复位（优先自身点位，被占则占空置的最高分彩球点位，全部被占则朝顶库方向靠原位，粉/黑无空间时沿中心线朝开球区）；红球清完后按
              黄 → 绿 → 棕 → 蓝 → 粉 → 黑
              顺序打彩球，打错也会复位。每次启动练习窗口默认开启；规则模拟只与自由摆球互斥（可同时开启轨迹绘制和角度测量）。
            </p>
          </div>
          <el-switch :model-value="s.ruleEnabled" :disabled="placeMode" @change="onRuleChange" />
        </div>
      </article>

      <article class="card block">
        <h2 class="block__title">操作方式</h2>
        <ul class="tips">
          <li>点「开始练习」会弹出练习窗口（最大化）并直接以斯诺克模式启动游戏。</li>
          <li>
            练习窗口三列布局：左右两列等宽，中间列与游戏画面等宽（当前
            {{ GAME_SIZE_LABEL(s.gameWidth) }}）。右上角是球杆动画 +
            当前击打目标球（实体球）；按钮行靠右（撤销/重做 +
            游戏设置/切换大小窗口/重置球局三个图标按钮）；游戏窗口下方是状态与日志；右列上方是高级功能（顶部为规则模拟开关）、下方是历史记录。
          </li>
          <li>
            右列上方「高级功能」卡（顶部为规则模拟、自由摆球两行，下面球局 / 轨迹绘制 /
            角度测量全部展开，不用切换）：规则模拟只与自由摆球互斥（可与轨迹、角度同时开启）；球局（自由摆球、内置预设、
            保存/改名/删除自定义球局）、轨迹（母球/母球碰球后/目标球轨迹开关、每杆颜色与母球颜色、最多保留
            6 杆、手动清除）、角度（自定义快捷键，默认
            F9，在球桌内按快捷键记录起始线后移动光标实时显示 0–180°
            夹角；可选显示母球到起始点的虚线连线与距离（像素取整；开启后不再重复画起始线）；可开启「绘制白点」，在球桌上按右键打点，颜色可配置；开始击球后起始线/距离线自动隐藏）。自由摆球与规则、轨迹、角度均互斥；轨迹与角度可同时开启；按
            Esc 可一次清除轨迹线、角度线（起始线/距离线/夹角）与白点。
          </li>
          <li>
            快捷键：<b>F7</b> / 滚轮↑ 撤销上一杆，<b>F8</b> / 滚轮↓ 重做，<b>F10</b> 结束练习；
            快捷键与鼠标操作（左键/右键/滚轮）仅在练习窗口/游戏窗口处于前台时生效。
          </li>
          <li>结束练习（F10 / 练习窗口的关闭按钮）会关闭游戏并恢复主窗口。</li>
        </ul>
      </article>
    </div>
  </section>
</template>

<style scoped>
.practice {
  display: flex;
  flex-direction: column;
  gap: 0.875rem;
  padding: clamp(16px, 2.2vw, 28px);
}

.hero {
  padding: clamp(1.25rem, 2.2vw, 2rem);
  background:
    linear-gradient(135deg, color-mix(in srgb, var(--primary) 10%, transparent), transparent 62%),
    var(--surface-1);
}

.hero__eyebrow {
  margin: 0;
  font-size: 0.75rem;
  color: var(--text-3);
  letter-spacing: 0.28em;
}

.hero__title {
  margin: 0.375rem 0 0;
  font-size: clamp(1.375rem, 2vw, 1.75rem);
  font-weight: 500;
  color: var(--text-1);
}

.hero__sub {
  max-width: 46rem;
  margin: 0.5rem 0 0;
  font-size: var(--font-size-sm);
  line-height: 1.8;
  color: var(--text-2);
}

.hero__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  align-items: center;
  margin-top: 1.25rem;
}

.hero__status {
  font-size: var(--font-size-sm);
  color: var(--text-2);
}

.hero__alert {
  margin-top: 0.875rem;
}

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(22rem, 1fr));
  gap: 0.875rem;
  align-items: start;
}

.block {
  padding: clamp(1rem, 1.8vw, 1.5rem);
}

.block__title {
  margin: 0;
  font-size: var(--font-size-lg);
  font-weight: 500;
  color: var(--text-1);
}

.row {
  display: flex;
  gap: 1rem;
  align-items: flex-start;
  justify-content: space-between;
  margin-top: 0.75rem;
}

.row__text {
  min-width: 0;
}

.row__label {
  margin: 0;
  font-size: var(--font-size-sm);
  color: var(--text-1);
}

.row__desc {
  margin: 0.25rem 0 0;
  font-size: var(--font-size-sm);
  line-height: 1.8;
  color: var(--text-3);
}

.tips {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  margin: 0.75rem 0 0;
  padding-left: 1.125rem;
  font-size: var(--font-size-sm);
  line-height: 1.8;
  color: var(--text-2);
}
</style>
