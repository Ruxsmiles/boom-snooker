/**
 * 练习模式球局：内置预设 + 自定义保存（本机 userData/practice-layouts.json）
 *
 * 每个球局只存 22 颗球的 { slot, x, y, state }（球桌坐标 + 原始 state 字），
 * 加载时写回内存；文件写入用 tmp + rename 原子替换。
 */
import { app } from 'electron'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type {
  PracticeActionResult,
  PracticeLayoutBall,
  PracticeLayoutSummary
} from '@shared/types/practice'

const FILE_NAME = 'practice-layouts.json'
const MAX_NAME_LEN = 24
const NUM_BALLS = 22

interface StoredLayout {
  id: string
  name: string
  balls: PracticeLayoutBall[]
}

const COLOUR_SPOTS: Array<[number, number, number]> = [
  [1, -0.936176, -0.292482],
  [2, -0.936176, 0.292482],
  [3, -0.936176, 0],
  [4, 0, 0],
  [5, 0.800728, 0],
  [6, 1.425848, 0]
]

const RED_RACK: Array<[number, number, number]> = [
  [7, 0.903752, 0],
  [8, 0.984313, 0.046512],
  [9, 0.984313, -0.046512],
  [10, 1.064874, 0.093024],
  [11, 1.064874, 0],
  [12, 1.064874, -0.093024],
  [13, 1.145435, 0.139536],
  [14, 1.145435, 0.046512],
  [15, 1.145435, -0.139536],
  [16, 1.145435, -0.046512],
  [17, 1.225996, 0.186048],
  [18, 1.225996, 0.093024],
  [19, 1.225996, 0],
  [20, 1.225996, -0.093024],
  [21, 1.225996, -0.186048]
]

/** 开球区（D 区）内的一个白球位置：到棕球点距离 0.2797 < D 半径 0.2925 */
const CUE_START = { x: -0.7, y: 0.15 }

function buildBalls(opts: {
  redsInPlay: 'all' | 'none'
  singleRed?: { slot: number; x: number; y: number }
}): PracticeLayoutBall[] {
  const balls: PracticeLayoutBall[] = [{ slot: 0, x: CUE_START.x, y: CUE_START.y, state: 1 }]
  for (const [slot, x, y] of COLOUR_SPOTS) balls.push({ slot, x, y, state: 1 })
  for (const [slot, x, y] of RED_RACK) {
    if (opts.singleRed && opts.singleRed.slot === slot) {
      balls.push({ slot, x: opts.singleRed.x, y: opts.singleRed.y, state: 1 })
    } else {
      balls.push({ slot, x, y, state: opts.redsInPlay === 'all' ? 1 : 0 })
    }
  }
  return balls
}

const BUILTINS: StoredLayout[] = [
  { id: 'builtin:standard', name: '标准开局', balls: buildBalls({ redsInPlay: 'all' }) },
  { id: 'builtin:colours', name: '清彩阶段', balls: buildBalls({ redsInPlay: 'none' }) },
  {
    id: 'builtin:single-red',
    name: '单红球练习',
    balls: buildBalls({ redsInPlay: 'none', singleRed: { slot: 7, x: 0.35, y: 0.25 } })
  }
]

let customCache: StoredLayout[] | null = null

function layoutsFile(): string {
  return join(app.getPath('userData'), FILE_NAME)
}

function isHexOrNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

function normalizeBalls(raw: unknown): PracticeLayoutBall[] | null {
  if (!Array.isArray(raw) || raw.length !== NUM_BALLS) return null
  const balls: PracticeLayoutBall[] = []
  const seen = new Set<number>()
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) return null
    const b = item as Partial<PracticeLayoutBall>
    if (!Number.isInteger(b.slot) || (b.slot as number) < 0 || (b.slot as number) >= NUM_BALLS)
      return null
    if (seen.has(b.slot as number)) return null
    if (!isHexOrNumber(b.x) || !isHexOrNumber(b.y) || !isHexOrNumber(b.state)) return null
    seen.add(b.slot as number)
    balls.push({ slot: b.slot as number, x: b.x as number, y: b.y as number, state: b.state >>> 0 })
  }
  balls.sort((a, b) => a.slot - b.slot)
  return balls
}

function loadCustom(): StoredLayout[] {
  if (customCache) return customCache
  const result: StoredLayout[] = []
  try {
    const parsed = JSON.parse(readFileSync(layoutsFile(), 'utf8')) as { layouts?: unknown }
    const list = Array.isArray(parsed.layouts) ? parsed.layouts : []
    for (const item of list) {
      if (typeof item !== 'object' || item === null) continue
      const o = item as Partial<StoredLayout>
      if (typeof o.id !== 'string' || typeof o.name !== 'string') continue
      if (o.id.startsWith('builtin:')) continue
      const balls = normalizeBalls(o.balls)
      if (!balls) continue
      const name = o.name.trim().slice(0, MAX_NAME_LEN)
      if (!name) continue
      result.push({ id: o.id, name, balls })
    }
  } catch {
    // 文件不存在或损坏：当作没有自定义球局
  }
  customCache = result
  return result
}

function persistCustom(list: StoredLayout[]): boolean {
  const file = layoutsFile()
  const tmp = `${file}.${process.pid}.tmp`
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(tmp, JSON.stringify({ layouts: list }, null, 2), 'utf8')
    renameSync(tmp, file)
    customCache = list
    return true
  } catch {
    rmSync(tmp, { force: true })
    return false
  }
}

function validateName(
  name: unknown,
  excludeId?: string
): { ok: true; name: string } | { ok: false; message: string } {
  if (typeof name !== 'string') return { ok: false, message: '球局名称不能为空' }
  const trimmed = name.trim()
  if (!trimmed) return { ok: false, message: '球局名称不能为空' }
  if (trimmed.length > MAX_NAME_LEN)
    return { ok: false, message: `球局名称不能超过 ${MAX_NAME_LEN} 个字` }
  const clashBuiltin = BUILTINS.some((b) => b.name === trimmed)
  const clashCustom = loadCustom().some((c) => c.id !== excludeId && c.name === trimmed)
  if (clashBuiltin || clashCustom) return { ok: false, message: `已有同名球局「${trimmed}」` }
  return { ok: true, name: trimmed }
}

export function listLayoutSummaries(): PracticeLayoutSummary[] {
  return [
    ...BUILTINS.map((b) => ({ id: b.id, name: b.name, builtin: true })),
    ...loadCustom().map((c) => ({ id: c.id, name: c.name, builtin: false }))
  ]
}

export function getLayoutBalls(id: string): { name: string; balls: PracticeLayoutBall[] } | null {
  const all = [...BUILTINS, ...loadCustom()]
  const found = all.find((l) => l.id === id)
  if (!found) return null
  return { name: found.name, balls: found.balls.map((b) => ({ ...b })) }
}

export function saveCustomLayout(name: string, balls: PracticeLayoutBall[]): PracticeActionResult {
  const valid = validateName(name)
  if (!valid.ok) return { ok: false, message: valid.message }
  const normalized = normalizeBalls(balls)
  if (!normalized) return { ok: false, message: '当前球桌数据不完整，保存失败' }
  const list = loadCustom().slice()
  const id = `custom-${Date.now().toString(36)}-${Math.floor(Math.random() * 1296).toString(36)}`
  list.push({ id, name: valid.name, balls: normalized })
  if (!persistCustom(list)) return { ok: false, message: '写入球局文件失败' }
  return { ok: true, id }
}

export function renameCustomLayout(id: string, name: string): PracticeActionResult {
  const list = loadCustom().slice()
  const target = list.find((c) => c.id === id)
  if (!target) return { ok: false, message: '只能重命名自定义球局' }
  const valid = validateName(name, id)
  if (!valid.ok) return { ok: false, message: valid.message }
  target.name = valid.name
  if (!persistCustom(list)) return { ok: false, message: '写入球局文件失败' }
  return { ok: true, id }
}

export function deleteCustomLayout(id: string): PracticeActionResult {
  const list = loadCustom().slice()
  const idx = list.findIndex((c) => c.id === id)
  if (idx < 0) return { ok: false, message: '只能删除自定义球局' }
  list.splice(idx, 1)
  if (!persistCustom(list)) return { ok: false, message: '写入球局文件失败' }
  return { ok: true }
}
