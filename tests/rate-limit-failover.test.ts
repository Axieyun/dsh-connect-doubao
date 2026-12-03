/**
 * 规则：限流必须换号，这是账户池存在的理由。
 *
 * 反例（2026-12-04 用户报告）：「工作中限流会自动切换账户继续工作，这就是
 * 账户池的作用！！！你做了吗？」
 *
 * 我确实漏了：把 `rate_limited` 整个排除在换号之外，理由是「风控滑块换号
 * 无效」。但豆包的限流有两种，结论相反：
 *
 *   frequency_limited  账号维度频率限流 → **换号有效**（账户池核心场景）
 *   rate_limited       710022004 风控滑块 → 换号无效（另一个号也会被打标记）
 *
 * 合成一类的后果：「工作中被限流」永远不会切换号，账户池最核心的功能失效。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const read = (p: string): string => readFileSync(join(root, p), 'utf8')

describe('规则：频率限流与风控滑块必须分成两类', () => {
  it('DoubaoErrorKind 同时有 frequency_limited 和 rate_limited', () => {
    const upstream = read('src/doubao-upstream.ts')
    const block = upstream.slice(upstream.indexOf('export type DoubaoErrorKind'))
    const kinds = block.slice(0, block.indexOf('\n\n'))
    expect(kinds).toContain("'frequency_limited'")
    expect(kinds).toContain("'rate_limited'")
  })

  /** 710022004 是滑块；文本 "rate limit" 是频率限流。 */
  it('STREAM_ERROR 里按 710022004 与文本分开判定', () => {
    const upstream = read('src/doubao-upstream.ts')
    expect(upstream).toMatch(/sliderChallenge\s*=\s*code === 710022004/)
    expect(upstream).toMatch(/textRateLimit\s*=\s*!sliderChallenge/)
    // 文本限流必须抛 frequency_limited
    expect(upstream).toMatch(/kind: 'frequency_limited'/)
  })
})

describe('规则：频率限流必须触发换号，风控滑块不触发', () => {
  it('isPoolFailoverKind：frequency_limited → true', () => {
    const upstream = read('src/doubao-upstream.ts')
    const fnStart = upstream.indexOf('function isPoolFailoverKind')
    const fnBody = upstream.slice(fnStart, upstream.indexOf('\n}', fnStart))
    expect(fnBody).toMatch(/case 'frequency_limited':[\s\S]{0,60}return true/)
  })

  it('isPoolFailoverKind：rate_limited → false', () => {
    const upstream = read('src/doubao-upstream.ts')
    const fnStart = upstream.indexOf('function isPoolFailoverKind')
    const fnBody = upstream.slice(fnStart, upstream.indexOf('\n}', fnStart))
    expect(fnBody).toMatch(/case 'rate_limited':[\s\S]{0,200}return false/)
  })

  it('isAccountLevelFailure：frequency_limited 记为账号级（写进 probe）', () => {
    const runtime = read('src/doubao-pool-runtime.ts')
    const fnStart = runtime.indexOf('function isAccountLevelFailure')
    const fnBody = runtime.slice(fnStart, runtime.indexOf('\n}', fnStart))
    expect(fnBody).toMatch(/case 'frequency_limited':[\s\S]{0,200}return true/)
  })

  /** outcomeOfKind 必须映射成独立的 outcome，不能折回 rate-limited。 */
  it('outcomeOfKind：frequency_limited → frequency-limited（独立类别）', () => {
    const pool = read('src/doubao-pool.ts')
    expect(pool).toMatch(/case 'frequency_limited': return 'frequency-limited'/)
  })

  /** 冷却时长必须不同：限流 5 分钟，滑块沿用长冷却。 */
  it('频率限流有独立的短冷却（5 分钟），不沿用额度的 30 分钟', () => {
    const pool = read('src/doubao-pool.ts')
    expect(pool).toMatch(/FREQUENCY_COOLDOWN_MS\s*=\s*5 \* 60_000/)
    expect(pool).toMatch(/case 'frequency-limited':[\s\S]{0,120}FREQUENCY_COOLDOWN_MS/)
  })

  /** 排除出池后也要能按时回来（否则换过去一次就永久废掉）。 */
  it('perlim 恢复时间用 FREQUENCY_COOLDOWN_MS', () => {
    const pool = read('src/doubao-pool.ts')
    const fnStart = pool.indexOf('function recoversAtOf')
    const fnBody = pool.slice(fnStart, pool.indexOf('\n}', fnStart))
    expect(fnBody).toMatch(/case 'frequency-limited':[\s\S]{0,120}FREQUENCY_COOLDOWN_MS/)
  })
})

describe('规则：换号必须让用户看见（不能只写日志）', () => {
  /**
   * workbuddy 的提示形态：「『134****7211』被限流，已改用池中另一个账号回答」。
   *
   * 为什么必须可见：用户在工作中被限流，看到答复换个了号继续，却不知道发生
   * 了什么 —— 会以为插件在乱答，或以为消息发给了别人。
   */
  it('换号时通过 callbacks.onText 注入可见提示', () => {
    const upstream = read('src/doubao-upstream.ts')
    const fnStart = upstream.indexOf('账户池 failover 编排')
    const block = upstream.slice(fnStart, fnStart + 3000)
    expect(block).toContain('callbacks?.onText')
    expect(block).toContain('已改用')
  })

  it('提示里带原账号名与目标账号名', () => {
    const upstream = read('src/doubao-upstream.ts')
    expect(upstream).toContain('fromName')
    expect(upstream).toContain('toName')
    // 找**模板字符串**那句（注释里也提到「已改用」，但那不是代码）
    const marker = '已改用「${toName}」回答'
    expect(upstream).toContain(marker)
    const idx = upstream.indexOf(marker)
    // 同一句里必须有 fromName 与 reasonText
    const line = upstream.slice(idx - 200, idx + marker.length)
    expect(line).toContain('${fromName}')
    expect(line).toContain('${reasonText}')
  })

  /** 提示要说「为什么」换，不能只说换了。 */
  it('提示里带换号原因的人话文案', () => {
    const upstream = read('src/doubao-upstream.ts')
    expect(upstream).toContain('POOL_FAILOVER_REASON')
    expect(upstream).toMatch(/frequency_limited: '被限流'/)
    expect(upstream).toMatch(/quota_exhausted: '额度已用尽'/)
  })

  /** 展示失败不能影响换号本身。 */
  it('注入提示失败时不中断换号', () => {
    const upstream = read('src/doubao-upstream.ts')
    // 从 failover 段落里找注入点（别处也有 callbacks?.onText，那是 wrapper）
    const failoverStart = upstream.indexOf('账户池 failover 编排')
    expect(failoverStart).toBeGreaterThan(-1)
    const block = upstream.slice(failoverStart, failoverStart + 4000)
    const injectAt = block.indexOf('callbacks?.onText')
    expect(injectAt).toBeGreaterThan(-1)
    const around = block.slice(injectAt, injectAt + 400)
    expect(around).toMatch(/catch\s*\{/)
  })

  /** stderr 日志仍保留（排查用），只是不再是唯一通道。 */
  it('同时保留 stderr 日志便于排查', () => {
    const upstream = read('src/doubao-upstream.ts')
    expect(upstream).toMatch(/process\.stderr\.write\(`\[pool\]/)
  })
})

describe('规则：错误提示表必须覆盖所有 kind（TS 强制，这里再钉一次）', () => {
  it('DOUBAO_ERROR_HINTS 含 frequency_limited', () => {
    const upstream = read('src/doubao-upstream.ts')
    const idx = upstream.indexOf('DOUBAO_ERROR_HINTS')
    const block = upstream.slice(idx, idx + 2000)
    expect(block).toContain('frequency_limited')
    expect(block).toContain('已尝试切换到账户池里的其他账号')
  })

  it('KIND_STATUS 含 frequency_limited（429）', () => {
    const shim = read('src/doubao-shim.ts')
    expect(shim).toMatch(/frequency_limited: 429/)
  })

  it('UI 有「被限流」标签', () => {
    const card = read('src/client/DoubaoPoolCard.tsx')
    expect(card).toMatch(/case 'frequency-limited': return '被限流'/)
  })
})
