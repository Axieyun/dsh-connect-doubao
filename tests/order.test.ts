/**
 * 规则：手动顺序必须是唯一真相，且必须持久化。
 *
 * 反例来源（workbuddy 踩过的坑）：池卡按 orderAccountIds 排序，另一处视图
 * 按 Host 返回顺序排 —— 用户排完序打开另一处，看到不一样的顺序，于是
 * 排序功能看起来坏了，即使它其实正确地保存了。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyManualOrder, moveAccount } from '../src/doubao-order.ts'

describe('规则：applyManualOrder 保持全序且不丢账号', () => {
  const accounts = [
    { id: 'a', name: 'A' },
    { id: 'b', name: 'B' },
    { id: 'c', name: 'C' },
  ]

  it('空顺序 → 原样返回（不改顺序，也不丢）', () => {
    expect(applyManualOrder(accounts, []).map(a => a.id)).toEqual(['a', 'b', 'c'])
  })

  it('按指定顺序重排', () => {
    expect(applyManualOrder(accounts, ['c', 'a', 'b']).map(a => a.id)).toEqual(['c', 'a', 'b'])
  })

  /** 反例：顺序里提到的账号已不存在 → 忽略那个位置，不能因此隐藏真实账号。 */
  it('顺序里含不存在的 id 时忽略它，其余照常', () => {
    const result = applyManualOrder(accounts, ['gone', 'b', 'a'])
    expect(result.map(a => a.id)).toEqual(['b', 'a', 'c'])
    expect(result).toHaveLength(3)
  })

  /** 反例：顺序没覆盖全部账号 → 未列出的排在后面，保持原相对顺序。 */
  it('未列出的账号排在后面且保持原相对顺序', () => {
    expect(applyManualOrder(accounts, ['c']).map(a => a.id)).toEqual(['c', 'a', 'b'])
  })

  /** 反例：重复 id → 只认第一次出现，否则后续全部错位。 */
  it('重复 id 只认第一次出现', () => {
    expect(applyManualOrder(accounts, ['c', 'c', 'a']).map(a => a.id)).toEqual(['c', 'a', 'b'])
  })

  /** 规则：不修改输入数组（React state 不能在背后被改）。 */
  it('不修改输入数组', () => {
    const input = [...accounts]
    const snapshot = input.map(a => a.id)
    applyManualOrder(input, ['c', 'a', 'b'])
    expect(input.map(a => a.id)).toEqual(snapshot)
  })
})

describe('规则：moveAccount 计算拖拽后的新顺序', () => {
  const ids = ['a', 'b', 'c', 'd']

  it('把 a 移到索引 2', () => {
    expect(moveAccount(ids, 'a', 2)).toEqual(['b', 'c', 'a', 'd'])
  })

  it('把 d 移到索引 0', () => {
    expect(moveAccount(ids, 'd', 0)).toEqual(['d', 'a', 'b', 'c'])
  })

  /** 反例：移到原位 → 顺序不变（不产生无意义的写入）。 */
  it('移到原位不改变顺序', () => {
    expect(moveAccount(ids, 'b', 1)).toEqual(ids)
  })

  /** 反例：目标索引越界 → 夹到合法范围，不能抛也不能丢元素。 */
  it('目标索引越界时夹取，不丢元素', () => {
    const moved = moveAccount(ids, 'a', 999)
    expect(moved).toHaveLength(4)
    expect(new Set(moved)).toEqual(new Set(ids))
    expect(moved[3]).toBe('a')
  })

  it('负索引夹到 0', () => {
    expect(moveAccount(ids, 'c', -5)).toEqual(['c', 'a', 'b', 'd'])
  })

  /** 反例：拖动一个不存在的 id → 原样返回，不插入幽灵项。 */
  it('不存在的 id 原样返回', () => {
    expect(moveAccount(ids, 'ghost', 1)).toEqual(ids)
  })

  it('不修改输入数组', () => {
    const input = [...ids]
    moveAccount(input, 'a', 3)
    expect(input).toEqual(ids)
  })
})

describe('规则：手动顺序持久化（重启后仍在）', () => {
  let tempDir: string
  let originalEnv: string | undefined

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'dbq-order-'))
    originalEnv = process.env.DSH_DOUBAO_DATA_DIR
    process.env.DSH_DOUBAO_DATA_DIR = tempDir
  })

  afterEach(() => {
    if (originalEnv === undefined) delete process.env.DSH_DOUBAO_DATA_DIR
    else process.env.DSH_DOUBAO_DATA_DIR = originalEnv
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('写入后能读回', async () => {
    const { readManualOrder, writeManualOrder } = await import('../src/doubao-order.ts')
    writeManualOrder(['c', 'a', 'b'])
    expect(readManualOrder()).toEqual(['c', 'a', 'b'])
  })

  it('文件不存在 → 空数组（不抛）', async () => {
    const { readManualOrder } = await import('../src/doubao-order.ts')
    expect(readManualOrder()).toEqual([])
  })

  it('JSON 损坏 → 空数组（不抛）', async () => {
    writeFileSync(join(tempDir, 'doubao-pool-order.json'), 'broken{', 'utf8')
    const { readManualOrder } = await import('../src/doubao-order.ts')
    expect(readManualOrder()).toEqual([])
  })

  it('版本不符 → 拒绝读取', async () => {
    writeFileSync(join(tempDir, 'doubao-pool-order.json'), JSON.stringify({
      version: 999, orderAccountIds: ['a'],
    }), 'utf8')
    const { readManualOrder } = await import('../src/doubao-order.ts')
    expect(readManualOrder()).toEqual([])
  })

  /** 反例：数组里混了非字符串 → 过滤掉，不能污染排序。 */
  it('过滤非字符串元素', async () => {
    writeFileSync(join(tempDir, 'doubao-pool-order.json'), JSON.stringify({
      version: 1, orderAccountIds: ['a', 42, null, 'b'],
    }), 'utf8')
    const { readManualOrder } = await import('../src/doubao-order.ts')
    expect(readManualOrder()).toEqual(['a', 'b'])
  })

  /** 规则：写空数组 = 清除顺序，读回是空。 */
  it('写空数组即清除', async () => {
    const { readManualOrder, writeManualOrder } = await import('../src/doubao-order.ts')
    writeManualOrder(['a', 'b'])
    writeManualOrder([])
    expect(readManualOrder()).toEqual([])
  })
})

describe('规则：poolView 必须按手动顺序返回，并回带该顺序', () => {
  it('poolView 使用 applyManualOrder 且返回 manualOrder 字段', async () => {
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const status = readFileSync(join(process.cwd(), 'src/doubao-status.ts'), 'utf8')
    const start = status.indexOf('function poolView')
    const block = status.slice(start, status.indexOf('\n}', start))
    expect(block).toContain('applyManualOrder')
    expect(block).toContain('manualOrder')
    // 返回值里必须带上顺序，前端拖拽要靠它
    expect(block).toMatch(/manualOrder\s*[,}]/)
  })

  /** 规则：选号与视图必须用同一份顺序，不许各排各的。 */
  it('rankPool 与 poolView 都读同一个 currentManualOrder', async () => {
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const runtime = readFileSync(join(process.cwd(), 'src/doubao-pool-runtime.ts'), 'utf8')
    // 选号路径
    expect(runtime).toMatch(/pickAccount\(members,\s*Date\.now\(\),\s*currentManualOrder\(\)\)/)
    // 换号路径
    expect(runtime).toMatch(/rankPool\(members,\s*now,\s*currentManualOrder\(\)\)/)
  })
})
