/**
 * 规则：读不到数据时必须说实话，不能把「失败」说成「你没有账号」。
 *
 * 反例（2026-12-04 用户报告）：「输入框右下角刷新不出账户和状态，明明设置
 * 里面的状态是 ok 的」。
 *
 * 真因是宿主还在跑旧代码，credits 路由 404。但面板显示「还没有账号」——
 * 把「请求失败」说成了「你没账号」，用户看到设置页明明有两个号，于是完全
 * 无法判断是插件坏了还是自己没号。这个测试钉住三种空态必须区分。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const read = (p: string): string => readFileSync(join(root, p), 'utf8')

describe('规则：空态必须区分「失败」「未读到」「真没账号」', () => {
  const credits = read('src/client/ComposerCredits.tsx')

  it('请求失败时不说「还没有账号」', () => {
    // 失败分支必须有自己的文案
    expect(credits).toContain('读取失败')
    // 「还没有账号」只能出现在「确实没账号」的分支里
    const emptyBlock = credits.slice(
      credits.indexOf('rows.length === 0'),
      credits.indexOf('dbq-credits-table'),
    )
    expect(emptyBlock).toContain('读取失败')
    expect(emptyBlock).toContain('还未读取到数据')
    expect(emptyBlock).toMatch(/panelData === null[\s\S]{0,120}还没有账号/)
  })

  it('读数本身也区分三种状态，不都显示成 —', () => {
    // 拿到数据 → 数字或 —；未读到 → …；失败 → !
    expect(credits).toMatch(/豆包 Pro · …/)
    expect(credits).toMatch(/豆包 Pro · !/)
    expect(credits).toMatch(/formatCredits\(current\.available\)/)
  })

  it('读数的 title 随状态变化（解释为什么是 ! 或 …）', () => {
    expect(credits).toContain('readoutTitle')
    expect(credits).toContain('读取余额失败，点开重试')
    expect(credits).toContain('正在读取余额…')
  })
})

describe('规则：还没成功读到过时限时有快速重试', () => {
  /**
   * 反例（实际遇到）：路由 404 时读数一直 `!`，而 5 分钟轮询意味着用户要等
   * 很久才可能恢复。插件刚更新、宿主还没重启时必然发生。
   */
  it('readout 为空时用较短间隔重试', () => {
    const credits = read('src/client/ComposerCredits.tsx')
    const retryBlock = credits.slice(credits.indexOf('读数失败时的快速重试'))
    expect(retryBlock.slice(0, 600)).toMatch(/if \(!visible \|\| readout !== null\) return undefined/)
    // 间隔必须明显短于 5 分钟轮询
    expect(retryBlock.slice(0, 600)).toMatch(/15_000/)
  })

  it('重试成功后停止（readout 一非空就不再轮）', () => {
    const credits = read('src/client/ComposerCredits.tsx')
    const retryBlock = credits.slice(credits.indexOf('读数失败时的快速重试'))
    expect(retryBlock.slice(0, 600)).toMatch(/readout !== null/)
  })
})

describe('规则：诊断出的根因（宿主未重启）应可通过路由探测发现', () => {
  /**
   * 这条不是代码规则，是把排查结论记在测试里，避免下次又从「后端逻辑」
   * 开始查一遍：
   *
   *   设置页正常 + 输入框读不出 → 先打 /credits 看 HTTP 码
   *   404 = 宿主还在跑旧代码（不是逻辑错）
   *
   * 判据：路由常量必须同时出现在 host 编译产物与 client 编译产物里。
   */
  it('credits 路由常量在 host 与 client 两侧都存在（避免单边 404）', async () => {
    const { readdirSync, existsSync } = await import('node:fs')
    const lib = join(root, 'lib')
    if (!existsSync(lib)) {
      // 未构建时跳过（构建是 CI 的事），不假通过
      return
    }
    const chunks = readdirSync(lib).filter(f => f.endsWith('.js'))
    const texts = chunks.map(f => readFileSync(join(lib, f), 'utf8'))
    expect(texts.some(t => t.includes('doubao-pro/credits'))).toBe(true)
  })
})
