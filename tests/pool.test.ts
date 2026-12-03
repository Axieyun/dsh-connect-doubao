import { describe, it, expect } from 'vitest'
import {
  exclusionOf,
  rankPool,
  pickAccount,
  outcomeOfKind,
  type DoubaoPoolProbe,
  type DoubaoPoolMember,
} from '../src/doubao-pool.ts'
import { mergePoolProbe } from '../src/doubao-pool-store.ts'

const NOW = 1_000_000_000_000

function probe(
  outcome: DoubaoPoolProbe['outcome'],
  overrides: Partial<DoubaoPoolProbe> = {},
): DoubaoPoolProbe {
  return { outcome, atMs: NOW, ...overrides }
}

function member(id: string, p?: DoubaoPoolProbe): DoubaoPoolMember {
  return { account: { id, accountName: `账号 ${id}` }, ...(p === undefined ? {} : { probe: p }) }
}

describe('outcomeOfKind', () => {
  it('maps Doubao error kinds to pool outcomes', () => {
    expect(outcomeOfKind('quota_exhausted')).toBe('quota-exhausted')
    expect(outcomeOfKind('session_dead')).toBe('session-dead')
    expect(outcomeOfKind('rate_limited')).toBe('rate-limited')
    expect(outcomeOfKind('network')).toBe('network')
    expect(outcomeOfKind('content_blocked')).toBe('content-blocked')
    expect(outcomeOfKind('context_overflow')).toBe('context-overflow')
    expect(outcomeOfKind('task_runtime_unavailable')).toBe('task-runtime-unavailable')
    expect(outcomeOfKind('upstream')).toBe('upstream')
  })
})

describe('exclusionOf', () => {
  it('untested and ok accounts are candidates', () => {
    expect(exclusionOf(undefined, NOW)).toBeUndefined()
    expect(exclusionOf(probe('ok'), NOW)).toBeUndefined()
  })

  it('session-dead is excluded with no cooldown', () => {
    expect(exclusionOf(probe('session-dead'), NOW)).toBe('session-dead')
    // 即使过了很久也不会自己恢复
    expect(exclusionOf(probe('session-dead'), NOW + 100 * 60 * 60_000)).toBe('session-dead')
  })

  it('quota-exhausted is excluded until cooldown elapses', () => {
    expect(exclusionOf(probe('quota-exhausted'), NOW)).toBe('quota-exhausted')
    expect(exclusionOf(probe('quota-exhausted'), NOW + 30 * 60_000 + 1)).toBeUndefined()
  })

  it('network uses a short cooldown', () => {
    expect(exclusionOf(probe('network'), NOW)).toBe('network')
    expect(exclusionOf(probe('network'), NOW + 60_000 + 1)).toBeUndefined()
  })

  it('content-blocked / context-overflow / task-runtime are NOT account failures', () => {
    expect(exclusionOf(probe('content-blocked'), NOW)).toBeUndefined()
    expect(exclusionOf(probe('context-overflow'), NOW)).toBeUndefined()
    expect(exclusionOf(probe('task-runtime-unavailable'), NOW)).toBeUndefined()
  })

  it('honours an explicit retryAtMs', () => {
    const p = probe('quota-exhausted', { retryAtMs: NOW + 5_000 })
    expect(exclusionOf(p, NOW)).toBe('quota-exhausted')
    expect(exclusionOf(p, NOW + 5_001)).toBeUndefined()
  })
})

describe('rankPool', () => {
  it('candidates outrank excluded accounts', () => {
    const ranked = rankPool([
      member('a', probe('quota-exhausted')),
      member('b', probe('ok')),
      member('c'),
    ], NOW)
    expect(ranked.map(r => r.account.id)).toEqual(['b', 'c', 'a'])
    expect(ranked[0].excludedBy).toBeUndefined()
    expect(ranked[2].excludedBy).toBe('quota-exhausted')
  })

  it('honours manual order among candidates', () => {
    const ranked = rankPool([
      member('a', probe('ok')),
      member('b', probe('ok')),
    ], NOW, ['b', 'a'])
    expect(ranked.map(r => r.account.id)).toEqual(['b', 'a'])
  })

  it('is total: same input always yields same order', () => {
    const members = [member('b', probe('ok')), member('a', probe('ok'))]
    const first = rankPool(members, NOW).map(r => r.account.id)
    const second = rankPool([...members].reverse(), NOW).map(r => r.account.id)
    expect(first).toEqual(second)
  })
})

describe('pickAccount', () => {
  it('picks the first candidate', () => {
    const picked = pickAccount([
      member('a', probe('quota-exhausted')),
      member('b', probe('ok')),
    ], NOW)
    expect(picked?.id).toBe('b')
  })

  it('returns undefined when no candidate', () => {
    expect(pickAccount([member('a', probe('session-dead'))], NOW)).toBeUndefined()
  })
})

describe('mergePoolProbe', () => {
  it('ok outcome drops the retryAtMs', () => {
    const merged = mergePoolProbe(
      probe('quota-exhausted', { retryAtMs: NOW + 60_000 }),
      probe('ok', { atMs: NOW + 1000 }),
    )
    expect(merged.outcome).toBe('ok')
    expect(merged.retryAtMs).toBeUndefined()
  })

  it('inherits accountName when the update omits it', () => {
    const merged = mergePoolProbe(
      probe('ok', { accountName: '旧名' }),
      probe('quota-exhausted', { atMs: NOW + 1000 }),
    )
    expect(merged.accountName).toBe('旧名')
  })

  it('inherits a future retryAtMs when the update omits it', () => {
    const merged = mergePoolProbe(
      probe('quota-exhausted', { retryAtMs: NOW + 60_000 }),
      probe('quota-exhausted', { atMs: NOW + 1000 }),
    )
    expect(merged.retryAtMs).toBe(NOW + 60_000)
  })

  it('a conclusive old result is not downgraded by a transient network failure', () => {
    const merged = mergePoolProbe(
      probe('quota-exhausted'),
      probe('network', { atMs: NOW + 1000, retryAtMs: NOW + 2000 }),
    )
    expect(merged.outcome).toBe('quota-exhausted')
  })
})
