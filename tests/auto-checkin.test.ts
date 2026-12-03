/**
 * 规则：自动签到必须是「纯决策 + 有界重试 + 幂等 + 默认不打断」。
 *
 * 参考 dsh-connect-workbuddy 的 `auto-checkin.ts`：
 *   - 规则全是导出函数，不持有 timer、不读时钟 → 可以在这里直接测
 *   - 失败按退避重试，退避用完后慢轮询直到跨天
 *   - `pending === 0` 是「没事可做」，不是「到期」
 *   - 默认关（它的 README/CHANGELOG 曾明确不做自动签到，后来改成 opt-in）
 *
 * 豆包独有的一条：签到要重启桌面端，所以默认**只在豆包没在运行时**才动手。
 */
import { describe, it, expect } from 'vitest'
import {
  AUTO_CHECKIN_BACKOFF_MS,
  AUTO_CHECKIN_IDLE_MS,
  AUTO_CHECKIN_TAIL_MS,
  DOUBAO_AUTO_CHECKIN_TARGET,
  autoCheckinWindowOpen,
  emptyAutoCheckinState,
  foldAttempt,
  isDue,
  localDayKey,
  nextDelayMs,
  pendingTargets,
  summarizeAutoCheckin,
  todaySummary,
  type AutoCheckinRow,
} from '../src/doubao-auto-checkin.ts'

const DAY = '2026-12-04'
const T0 = new Date(2026, 11, 4, 9, 0, 0).getTime()

const row = (status: AutoCheckinRow['status'], message?: string): AutoCheckinRow => ({
  accountId: DOUBAO_AUTO_CHECKIN_TARGET,
  status,
  ...message === undefined ? {} : { message },
})

describe('规则：日期键按本地时间算', () => {
  it('localDayKey 用本地年月日，零填充', () => {
    expect(localDayKey(new Date(2026, 11, 4, 23, 59).getTime())).toBe('2026-12-04')
    expect(localDayKey(new Date(2026, 0, 9, 0, 1).getTime())).toBe('2026-01-09')
  })

  /** 跨天必须重置：昨天的完成记录不能冒充今天。 */
  it('跨天的状态不带今天的完成记录', () => {
    const yesterday = { ...emptyAutoCheckinState('2026-12-03'), doneAccountIds: [DOUBAO_AUTO_CHECKIN_TARGET] }
    expect(todaySummary(yesterday, T0)).toBeUndefined()
  })
})

describe('规则：折叠一次尝试', () => {
  it('claimed / already 都算完成', () => {
    expect(foldAttempt(emptyAutoCheckinState(DAY), [row('claimed')], T0, 1).doneAccountIds)
      .toEqual([DOUBAO_AUTO_CHECKIN_TARGET])
    expect(foldAttempt(emptyAutoCheckinState(DAY), [row('already')], T0, 1).doneAccountIds)
      .toEqual([DOUBAO_AUTO_CHECKIN_TARGET])
  })

  /** 反例：失败也记成完成 → 当天再也不会重试。 */
  it('failed 不算完成，会留在待办里', () => {
    const state = foldAttempt(emptyAutoCheckinState(DAY), [row('failed', '超时')], T0, 1)
    expect(state.doneAccountIds).toEqual([])
    expect(pendingTargets(state)).toEqual([DOUBAO_AUTO_CHECKIN_TARGET])
    expect(state.failures).toBe(1)
    expect(state.lastError).toBe('超时')
  })

  it('skipped 不算失败（不适用就是永远不可能成功，不该拖累退避）', () => {
    const state = foldAttempt(emptyAutoCheckinState(DAY), [row('skipped')], T0, 1)
    expect(state.failures).toBe(0)
  })

  /** 有进展就重置连续失败计数：说明上游可达，下次失败该从短退避重新开始。 */
  it('有进展时把连续失败计数清零', () => {
    const failed = foldAttempt(emptyAutoCheckinState(DAY), [row('failed')], T0, 1)
    expect(failed.failures).toBe(1)
    const recovered = foldAttempt(failed, [row('claimed')], T0 + 1000, 1)
    expect(recovered.failures).toBe(0)
    expect(recovered.doneAccountIds).toEqual([DOUBAO_AUTO_CHECKIN_TARGET])
  })

  /** 反例：只用本次结果重算 → 把已经成功的目标又签一遍。 */
  it('完成记录跨多次尝试累加', () => {
    const first = foldAttempt(emptyAutoCheckinState(DAY), [row('claimed')], T0, 1)
    const second = foldAttempt(first, [row('failed')], T0 + 5000, 1)
    expect(second.doneAccountIds).toEqual([DOUBAO_AUTO_CHECKIN_TARGET])
    expect(pendingTargets(second)).toEqual([])
  })

  it('记下 scopeSize 与 lastAttemptAtMs', () => {
    const state = foldAttempt(emptyAutoCheckinState(DAY), [row('failed')], T0, 3)
    expect(state.scopeSize).toBe(3)
    expect(state.lastAttemptAtMs).toBe(T0)
  })
})

describe('规则：退避先快后慢，然后慢轮询', () => {
  it('pending=0 时没有下次延时', () => {
    expect(nextDelayMs(emptyAutoCheckinState(DAY), 0)).toBeUndefined()
  })

  it('第 1 次失败用最短退避，逐级加长', () => {
    for (let failures = 0; failures < AUTO_CHECKIN_BACKOFF_MS.length; failures++) {
      const state = { ...emptyAutoCheckinState(DAY), failures }
      expect(nextDelayMs(state, 1)).toBe(AUTO_CHECKIN_BACKOFF_MS[failures])
    }
  })

  /** 反例：退避用完后继续用最短档 → 一整天每分钟猛打上游。 */
  it('退避用完后进入慢轮询', () => {
    const state = { ...emptyAutoCheckinState(DAY), failures: AUTO_CHECKIN_BACKOFF_MS.length }
    expect(nextDelayMs(state, 1)).toBe(AUTO_CHECKIN_TAIL_MS)
  })
})

describe('规则：到期判定', () => {
  it('从未尝试过 → 立即到期', () => {
    expect(isDue(emptyAutoCheckinState(DAY), 1, T0)).toBe(true)
  })

  /** 反例：给空集合排重试 → timer 每档空转一次去发现同一个事实。 */
  it('没有待办时不到期（不是「到期」，是「没事可做」）', () => {
    expect(isDue(emptyAutoCheckinState(DAY), 0, T0)).toBe(false)
  })

  it('还没到退避时间 → 不到期；到了 → 到期', () => {
    const state = { ...emptyAutoCheckinState(DAY), failures: 1, lastAttemptAtMs: T0 }
    const delay = AUTO_CHECKIN_BACKOFF_MS[1]!
    expect(isDue(state, 1, T0 + delay - 1)).toBe(false)
    expect(isDue(state, 1, T0 + delay)).toBe(true)
  })
})

describe('规则：默认不打断用户（豆包独有）', () => {
  /** 签到要重启桌面端，所以豆包在跑时默认不动手。 */
  it('豆包在运行且未授权重启 → 不开窗', () => {
    expect(autoCheckinWindowOpen({ doubaoRunning: true, allowRestart: false })).toBe(false)
  })

  it('豆包没在运行 → 可以签（启动它、签完、关掉）', () => {
    expect(autoCheckinWindowOpen({ doubaoRunning: false, allowRestart: false })).toBe(true)
  })

  it('用户明确允许重启 → 任何时候都能签', () => {
    expect(autoCheckinWindowOpen({ doubaoRunning: true, allowRestart: true })).toBe(true)
  })
})

describe('规则：卡片摘要', () => {
  it('完成 / 总数 / 待办', () => {
    const state = foldAttempt(emptyAutoCheckinState(DAY), [row('claimed')], T0, 1)
    expect(summarizeAutoCheckin(state)).toMatchObject({ day: DAY, done: 1, scope: 1, pending: 0 })
  })

  it('失败时带上原因与连续失败次数', () => {
    const state = foldAttempt(emptyAutoCheckinState(DAY), [row('failed', '找不到桌面端')], T0, 1)
    const summary = summarizeAutoCheckin(state)
    expect(summary.pending).toBe(1)
    expect(summary.failures).toBe(1)
    expect(summary.lastError).toBe('找不到桌面端')
  })

  /** scope 不能小于 done（槽位可能先完成再统计） */
  it('scope 至少等于 done', () => {
    const state = { ...emptyAutoCheckinState(DAY), doneAccountIds: [DOUBAO_AUTO_CHECKIN_TARGET], scopeSize: 0 }
    expect(summarizeAutoCheckin(state).scope).toBe(1)
  })
})

describe('规则：常量取值合理（改这些值会改变打扰用户的频率）', () => {
  it('退避是递增的', () => {
    for (let i = 1; i < AUTO_CHECKIN_BACKOFF_MS.length; i++) {
      expect(AUTO_CHECKIN_BACKOFF_MS[i]!).toBeGreaterThan(AUTO_CHECKIN_BACKOFF_MS[i - 1]!)
    }
  })

  it('慢轮询与心跳都不短于 10 分钟（后台功能不该高频打上游）', () => {
    expect(AUTO_CHECKIN_TAIL_MS).toBeGreaterThanOrEqual(10 * 60_000)
    expect(AUTO_CHECKIN_IDLE_MS).toBeGreaterThanOrEqual(10 * 60_000)
  })
})
