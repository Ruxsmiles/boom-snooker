#!/usr/bin/env node
/**
 * 打包前把 QQ2D 斯诺克游戏目录复制到 resources/game/（随后由 electron-builder 的 extraResources 带进安装包）
 *
 * 游戏来源（按顺序）：
 *   1. 环境变量 SNOOKER_GAME_SRC
 *   2. 本机默认：E:\防安全删除\QQ2D桌球单机版\QQ2Dzqdjb
 * 目标：resources/game/（已 gitignore；每次覆盖，保证和源一致）。
 * 复制时排除原第三方启动器 QQ2D桌球单机版.exe，改用 scripts/launcher/QQ2DLauncher.cs
 * 编译出的干净启动器（无壳、无提权，替换旧启动器，避免被杀毒软件启发式误报）。
 * 找不到来源时只警告不报错（普通 build 不一定要出安装包）。
 */
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildLauncher } from './build-launcher.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dest = join(root, 'resources', 'game')
const LAUNCHER_NAME = 'QQ2D桌球单机版.exe'
const candidates = [
  process.env.SNOOKER_GAME_SRC,
  'E:\\防安全删除\\QQ2D桌球单机版\\QQ2Dzqdjb'
].filter(Boolean)

const hasGame = (dir) => existsSync(join(dir, 'PocketRPG', 'PocketRPG.exe'))

const src = candidates.find((dir) => hasGame(dir))
if (!src) {
  console.warn('[prepare-game] 没找到 QQ2D 游戏目录（可用 SNOOKER_GAME_SRC 指定），跳过复制；打包后将缺少内置游戏')
  process.exit(0)
}

rmSync(dest, { recursive: true, force: true })
mkdirSync(dest, { recursive: true })
const oldLauncher = join(src, LAUNCHER_NAME).toLowerCase()
cpSync(src, dest, {
  recursive: true,
  filter: (p) => resolve(p).toLowerCase() !== oldLauncher
})
if (!buildLauncher(join(dest, LAUNCHER_NAME))) {
  console.warn('[prepare-game] 内置启动器没有编译成功；练习模式直接启动 PocketRPG，不依赖启动器')
}
console.log(`[prepare-game] ${src} → ${dest}`)
