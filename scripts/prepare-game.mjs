#!/usr/bin/env node
/**
 * 打包前把 QQ2D 斯诺克游戏目录复制到 resources/game/（随后由 electron-builder 的 extraResources 带进安装包）
 *
 * 游戏来源（按顺序）：
 *   1. 环境变量 SNOOKER_GAME_SRC
 *   2. 本机默认：E:\防安全删除\QQ2D桌球单机版\QQ2Dzqdjb
 * 目标：resources/game/（已 gitignore；每次覆盖，保证和源一致）。
 * 找不到来源时只警告不报错（普通 build 不一定要出安装包）。
 */
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dest = join(root, 'resources', 'game')
const candidates = [
  process.env.SNOOKER_GAME_SRC,
  'E:\\防安全删除\\QQ2D桌球单机版\\QQ2Dzqdjb'
].filter(Boolean)

const hasGame = (dir) =>
  existsSync(join(dir, 'QQ2D桌球单机版.exe')) && existsSync(join(dir, 'PocketRPG', 'PocketRPG.exe'))

const src = candidates.find((dir) => hasGame(dir))
if (!src) {
  console.warn('[prepare-game] 没找到 QQ2D 游戏目录（可用 SNOOKER_GAME_SRC 指定），跳过复制；打包后将缺少内置游戏')
  process.exit(0)
}

rmSync(dest, { recursive: true, force: true })
mkdirSync(dest, { recursive: true })
cpSync(src, dest, { recursive: true })
console.log(`[prepare-game] ${src} → ${dest}`)
