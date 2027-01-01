#!/usr/bin/env node
/**
 * 编译干净的 QQ2D 启动器（替代原第三方加壳的 QQ2D桌球单机版.exe）
 *
 * 源码：scripts/launcher/QQ2DLauncher.cs（C# WinForms，无壳、无提权、无注入）
 * 用法：node scripts/build-launcher.mjs [输出路径]
 * 默认输出：resources/game/QQ2D桌球单机版.exe
 * 编译器：Windows 自带 .NET Framework 4.x 的 csc.exe（可用 SNOOKER_CSC 指定）
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const source = join(root, 'scripts', 'launcher', 'QQ2DLauncher.cs')

function findCsc() {
  const winDir = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows'
  const candidates = [
    process.env.SNOOKER_CSC,
    join(winDir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    join(winDir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe')
  ].filter(Boolean)
  return candidates.find((p) => existsSync(p)) || null
}

export function buildLauncher(outPath) {
  const target = resolve(outPath)
  const csc = findCsc()
  if (!csc) {
    console.warn('[build-launcher] 没找到 .NET Framework csc.exe，跳过编译启动器')
    return false
  }
  if (!existsSync(source)) {
    console.warn('[build-launcher] 缺少启动器源码：' + source)
    return false
  }
  mkdirSync(dirname(target), { recursive: true })
  try {
    execFileSync(
      csc,
      [
        '-nologo',
        '-target:winexe',
        '-platform:x86',
        '-optimize+',
        '-codepage:65001',
        '-out:' + target,
        '-r:System.Windows.Forms.dll',
        '-r:System.Drawing.dll',
        source
      ],
      { stdio: 'pipe', windowsHide: true }
    )
  } catch (error) {
    const detail = error && error.stderr ? error.stderr.toString() : String(error)
    console.warn('[build-launcher] 编译失败：' + detail.trim())
    return false
  }
  console.log(`[build-launcher] ${source} → ${target} (${statSync(target).size} bytes)`)
  return true
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const out = resolve(process.argv[2] || join(root, 'resources', 'game', 'QQ2D桌球单机版.exe'))
  process.exit(buildLauncher(out) ? 0 : 1)
}
