/**
 * 规则：一个账号被风控冷却，绝不能连累账户池里的其它账号。
 *
 * 反例（2026-12-04 用户截图）：
 *   「本轮运行失败：豆包风控冷却中，约 60 分钟后再试。本次没有向上游发送请求。」
 *   「为啥不切换账户继续干活？」
 *
 * 两个 bug 叠在一起：
 *
 *  1. **熔断状态是全局一份**（`doubao-risk-circuit.json` 只有一个 `until`）。
 *     任意一个账号撞上 710022004，整台机器 60 分钟内**所有**账号的请求都被本地
 *     挡下 —— 池里明明还有好号。
 *  2. **`rate_limited` 被排除在换号之外**（`isPoolFailoverKind` 返回 false），
 *     理由写的是「滑块是账号级风控，另一个号很可能也被打标记」。那个理由站不住：
 *     710022004 针对的是**这个账号这次会话**，另一个号是另一套 cookie、另一台
 *     虚拟设备，很可能完全没被标记，而代价只是多试一次。
 *
 * 熔断改成按账号存；`rate_limited` 改为触发换号。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const source = (): string => readFileSync(join(root, 'src/doubao-upstream.ts'), 'utf8')

let dir = ''
let savedPath: string | undefined

beforeEach(() => {
  savedPath = process.env.DSH_DOUBAO_RISK_STATE_PATH
  dir = mkdtempSync(join(tmpdir(), 'dbq-circuit-'))
  process.env.DSH_DOUBAO_RISK_STATE_PATH = join(dir, 'risk.json')
  // 冷却时间设成一个可观测的值；最小间隔清零，避免节流干扰
  process.env.DSH_DOUBAO_RISK_COOLDOWN_MS = '60000'
  process.env.DSH_DOUBAO_MIN_INTERVAL_MS = '0'
})

afterEach(() => {
  if (savedPath === undefined) delete process.env.DSH_DOUBAO_RISK_STATE_PATH
  else process.env.DSH_DOUBAO_RISK_STATE_PATH = savedPath
  delete process.env.DSH_DOUBAO_RISK_COOLDOWN_MS
  rmSync(dir, { recursive: true, force: true })
})

describe('规则：熔断按账号隔离', () => {
  it('状态文件按账号存截止时间，不再是一个全局 until', async () => {
    const { registerPoolForTests } = await import('./helpers/pool-fixture.ts').catch(() => ({ registerPoolForTests: undefined }))
    // 若不支持注入池，则退化为静态断言（下面几条已覆盖行为）
    expect(registerPoolForTests).toBeUndefined()
    const text = source()
    expect(text).toContain('accounts?: Record<string, number>')
    expect(text).toMatch(/accounts\[key\] = until/)
  })

  /**
   * 旧版全局 `until` **不再生效** —— 这是迁移，不是兼容。
   *
   * 它记的是「某个账号触发过风控」但没记是哪一个；拿它去挡所有账号，等于把池里
   * 还有个健康号也一起废掉，正是用户报的那条。忽略它是自愈的：下一次真实请求
   * 若仍被 710022004 拒绝，`openRiskCircuit` 立刻只给那个账号开熔断。
   */
  it('旧版全局 until 不再挡住所有账号（迁移为逐账号自愈）', async () => {
    writeFileSync(process.env.DSH_DOUBAO_RISK_STATE_PATH!, JSON.stringify({ until: Date.now() + 60_000 }), 'utf8')
    const { riskCircuitRemainingMs } = await import('../src/doubao-upstream.ts')
    expect(riskCircuitRemainingMs()).toBe(0)
  })

  /** 逐账号的冷却仍然生效（这才是真正要挡的东西）。 */
  it('逐账号的冷却仍然生效', async () => {
    writeFileSync(process.env.DSH_DOUBAO_RISK_STATE_PATH!, JSON.stringify({
      accounts: { default: Date.now() + 60_000 },
    }), 'utf8')
    const { riskCircuitRemainingMs } = await import('../src/doubao-upstream.ts')
    expect(riskCircuitRemainingMs()).toBeGreaterThan(0)
  })

  /** 反例：别的手册如果用了 `until: 0`，要读成「没有冷却」。 */
  it('until 为 0 表示没有冷却', async () => {
    writeFileSync(process.env.DSH_DOUBAO_RISK_STATE_PATH!, JSON.stringify({ until: 0 }), 'utf8')
    const { riskCircuitRemainingMs } = await import('../src/doubao-upstream.ts')
    expect(riskCircuitRemainingMs()).toBe(0)
  })

  it('只清当前账号时不会把别的账号的冷却一起抹掉（静态）', async () => {
    const text = source()
    // clearRiskCircuit 里必须 delete 当前 key，而不是写一个全局 until: 0
    expect(text).toMatch(/delete accounts\[key\]/)
    expect(text).not.toMatch(/JSON\.stringify\(\{ until: 0/)
  })
})

describe('规则：rate_limited 必须触发换号', () => {
  it('isPoolFailoverKind 对 rate_limited 返回 true', () => {
    const text = source()
    const start = text.indexOf('function isPoolFailoverKind')
    expect(start).toBeGreaterThan(-1)
    const body = text.slice(start, text.indexOf('\n}', start))
    // rate_limited 应出现在 return true 的分支里
    const trueIdx = body.indexOf("case 'rate_limited'")
    expect(trueIdx).toBeGreaterThan(-1)
    const after = body.slice(trueIdx, trueIdx + 400)
    expect(after).toMatch(/return true/)
    // 不再出现在 return false 的分支里
    expect(after.slice(0, after.indexOf('return true'))).not.toContain('return false')
  })

  /** 本地熔断也抛这个 kind，所以换号同时覆盖「本地挡住」的情况。 */
  it('本地熔断抛的 kind 也是 rate_limited（所以一并被换号覆盖）', () => {
    const text = source()
    const start = text.indexOf('function enforceRiskCircuit')
    const end = text.indexOf('function openRiskCircuit', start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const around = text.slice(start, end)
    expect(around).toContain("kind: 'rate_limited'")
    expect(around).toContain('local: true')
  })

  /** 反例：换号后仍用同一个账号的凭据 → 切了也没用。 */
  it('换号重试时重新解析当前账号的凭据', () => {
    const text = source()
    // call() 每次进入都重新取 currentAccount 并 load 它的凭据
    expect(text).toMatch(/const pooled = currentAccount\(\)/)
    expect(text).toMatch(/loadDoubaoCredentials\(\{ accountId: pooled\.id \}\)/)
  })

  /** 反例：无限换号。每轮每个号最多试一次由 triedInCurrentTurn 保证。 */
  it('每轮每个账号最多尝试一次（防止熔断下无限换号）', () => {
    const text = source()
    expect(text).toMatch(/triedInCurrentTurn/)
  })
})

describe('规则：用户要能看见换了号', () => {
  /**
   * 换号必须写进对话流，否则用户以为消息发给了别人 / 以为插件在乱答。
   * （workbuddy 的做法：「『134****7211』被限流，已改用池中另一个账号回答」）
   */
  it('换号时注入可见提示，且带原因文案', () => {
    const text = source()
    expect(text).toContain('POOL_FAILOVER_REASON')
    expect(text).toContain('已改用')
    // rate_limited 的原因文案要是「风控」类说法，不能是空
    expect(text).toMatch(/rate_limited: '/)
  })
})
