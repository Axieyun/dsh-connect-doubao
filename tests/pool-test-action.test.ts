/**
 * 规则：批量测试必须存在，且必须写回 probe store。
 *
 * 为什么需要（反例）：probe 原本只在**真实请求失败**时才写。用户装三个号，
 * 在第一个号跑通之前，另外两个永远是「未测试」，排序等于瞎猜 —— 而排序
 * 正是账户池选号的唯一依据。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const read = (p: string): string => readFileSync(join(root, p), 'utf8')

/** 取 pool 路由里某个 action 分支的代码，剥掉注释。 */
function actionCode(action: string): string {
  const status = read('src/doubao-status.ts')
  const start = status.indexOf(`case '${action}':`)
  if (start === -1) throw new Error(`case '${action}' not found`)
  // 找下一个 case 或 switch 结束
  const after = status.slice(start + 1)
  const next = after.search(/\n\s+case '\w+':/)
  const block = next === -1 ? status.slice(start) : status.slice(start, start + 1 + next)
  return stripComments(block)
}

function stripComments(code: string): string {
  let out = ''
  let i = 0
  let inS = false
  let inD = false
  let inT = false
  while (i < code.length) {
    const ch = code[i]!
    const nx = code[i + 1]
    if (!inS && !inD && !inT) {
      if (ch === '/' && nx === '/') { i = code.indexOf('\n', i); if (i === -1) break; continue }
      if (ch === '/' && nx === '*') { const c = code.indexOf('*/', i + 2); i = c === -1 ? code.length : c + 2; continue }
    }
    if (ch === "'" && !inD && !inT) inS = !inS
    else if (ch === '"' && !inS && !inT) inD = !inD
    else if (ch === '`' && !inS && !inD) inT = !inT
    out += ch
    i += 1
  }
  return out
}

describe('规则：账户池必须能主动测试账号（不依赖真实请求失败）', () => {
  it('存在 test-all 动作', () => {
    expect(() => actionCode('test-all')).not.toThrow()
  })

  it('test-all 遍历所有账号并逐个探测', () => {
    const code = actionCode('test-all')
    expect(code).toContain('readAccountRoster')
    expect(code).toContain('probeAccount')
  })

  it('test-all 必须把结果写回 probe store', () => {
    const code = actionCode('test-all')
    expect(code).toContain('writePoolProbes')
  })

  /** 测试结果必须标 source: 'test-batch'，否则分不清「用户测的」还是「请求碰巧失败」。 */
  it('测试结果标记来源为 test-batch', () => {
    const code = actionCode('test-all')
    expect(code).toContain("source: 'test-batch'")
  })

  /** 探测失败也要记录：记的是「这次能不能用」，不是「账号好不好」。 */
  it('探测失败同样记录（不跳过）', () => {
    const code = actionCode('test-all')
    // outcome 必须有三元/条件分支，不能只记录成功
    expect(code).toMatch(/outcome:\s*result\.ok\s*\?/)
  })

  it('存在 test-one 动作', () => {
    expect(() => actionCode('test-one')).not.toThrow()
  })

  it('test-one 必须校验 accountId', () => {
    const code = actionCode('test-one')
    expect(code).toMatch(/accountId === undefined/)
  })

  /**
   * 规则：测试用只读接口，不得消耗推理额度。
   *
   * 反例：如果测试发真聊天请求，用户点一次「测试全部」就烧掉 N 份额度。
   */
  it('测试走 probeAccount（只读账号信息接口），不发聊天请求', () => {
    const code = actionCode('test-all')
    expect(code).toContain('probeAccount')
    expect(code).not.toContain('streamChat')
    expect(code).not.toContain('chat(')
  })
})

describe('规则：UI 必须暴露测试入口', () => {
  it('卡片有「测试全部」按钮', () => {
    const card = read('src/client/DoubaoPoolCard.tsx')
    expect(card).toContain("postPool('test-all')")
    expect(card).toContain('测试全部')
  })

  it('每行有「测试」按钮', () => {
    const card = read('src/client/DoubaoPoolCard.tsx')
    expect(card).toContain("postPool('test-one'")
  })

  /** 没有账号时「测试全部」必须禁用：空池跑了也没意义，还会让用户以为卡住。 */
  it('无账号时测试全部按钮禁用', () => {
    const card = read('src/client/DoubaoPoolCard.tsx')
    const idx = card.indexOf("postPool('test-all')")
    expect(idx).toBeGreaterThan(-1)
    // 该按钮的 disabled 表达式里必须检查账号数
    const before = card.slice(Math.max(0, idx - 400), idx)
    expect(before).toMatch(/disabled=\{[^}]*accounts\.length/)
  })
})
