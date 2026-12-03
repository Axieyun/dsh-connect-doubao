/**
 * The Doubao account pool: which local account should be billed, and why.
 *
 * 参考：dsh-connect-workbuddy 的 `account-pool.ts`。本模块只做**纯逻辑**
 * （排除判定、打分、排序、选号），不碰网络、不碰文件系统，以便单测钉住规则。
 *
 * 与 workbuddy 的差异：
 *   - Doubao 没有「积分/额度余额」的多账号排名依据（额度读取在 doubao-quota.ts），
 *     所以排名只用「可用性 + 用户手动顺序 + 账号 id」。
 *   - Doubao 的错误分类是 {@link DoubaoErrorKind}（见 doubao-upstream.ts），
 *     映射成池的 exclusion 理由。
 *
 * @module dsh-connect-doubao/pool
 */
import type { DoubaoErrorKind } from './doubao-upstream.ts'

/**
 * 一个账号最近一次测量的结果，决定它在池里能不能用。
 *
 * `undefined` 表示「从未测过」，这是「候选」（能用），区别于任何测过的失败。
 */
export interface DoubaoPoolProbe {
  outcome: DoubaoPoolProbeOutcome
  /** 测量时刻，epoch ms。 */
  atMs: number
  /** 上游给出的恢复时刻（若有）。 */
  retryAtMs?: number
  /** 上游原文（脱敏后），给卡片解释「为什么出池」。 */
  message?: string
  /** 测量时的账号显示名（账号可能后来退出登录）。 */
  accountName?: string
  /** 谁写的这条测量：用户点测试，还是真实请求失败。 */
  source?: 'test-batch' | 'live-request'
}

/**
 * 池里一个账号的观测结果分类。
 *
 * 由 {@link DoubaoErrorKind} 映射而来，加上池自己需要的类别。
 */
export type DoubaoPoolProbeOutcome =
  | 'ok'
  | 'rate-limited'        // 710022004 风控滑块 —— 账号级风控，换号无效
  | 'frequency-limited'   // 频率限流 —— **换号有效的核心场景**
  | 'quota-exhausted'     // 额度用尽（429 / 5小时 / 周额度）
  | 'session-dead'        // 登录态失效（710012001 / 401 / 403）
  | 'network'             // 传输失败（瞬时）
  | 'upstream'            // 其他上游错误
  | 'content-blocked'     // 内容审核（单条消息，不影响账号）
  | 'task-runtime-unavailable' // 工作任务运行时不达
  | 'context-overflow'    // 请求体超限（不是账号问题）

/** 为什么一个账号被排除出池。 */
export type DoubaoPoolExclusion =
  | 'rate-limited'
  | 'frequency-limited'
  | 'quota-exhausted'
  | 'session-dead'
  | 'network'
  | 'upstream'

/** 池成员：账号 + 它最近的测量。 */
export interface DoubaoPoolMember {
  account: DoubaoPoolAccount
  probe?: DoubaoPoolProbe
}

/** 池里的一个账号。 */
export interface DoubaoPoolAccount {
  /** 稳定账号 id（dpapi 文件名派生）。 */
  id: string
  /** 显示名。 */
  accountName: string
}

/** 排序后的账号：打分 + 是否可服务。 */
export interface DoubaoPoolRanked {
  account: DoubaoPoolAccount
  /** 是否此刻可被计费。 */
  excludedBy?: DoubaoPoolExclusion
}

/**
 * 上游没说恢复时间时，账号离池多久。
 *
 * 保守的兜底，不是测量：适用于所有「没给 retry 时间」的失败。既避免立刻
 * 重新计费同一账号（会再撞同一条限制），也避免因为一次没说清的事件把
 * 好账号永久丢弃。
 */
export const POOL_UNKNOWN_COOLDOWN_MS = 30 * 60_000

/**
 * 传输失败（network）的短冷却：瞬时网络抖动不该把账号晾 30 分钟。
 */
export const NETWORK_COOLDOWN_MS = 60_000

/**
 * 频率限流的冷却。
 *
 * 上游说的是「过一会儿再来」，通常分钟级。给 30 分钟会白白闲置一个好号；
 * 给 1 分钟又可能立刻再撞同一条限制。取 5 分钟：比网络抖动长，比额度重置短。
 */
export const FREQUENCY_COOLDOWN_MS = 5 * 60_000

/**
 * 把 doubao 的错误分类映射成池的 outcome。
 */
export function outcomeOfKind(kind: DoubaoErrorKind): DoubaoPoolProbeOutcome {
  switch (kind) {
    case 'rate_limited': return 'rate-limited'
    // 频率限流单独成一类：它和风控滑块的结论相反（换号有效 vs 无效），
    // 冷却时长也不同（限流通常分钟级，风控要等到人工过滑块）。
    case 'frequency_limited': return 'frequency-limited'
    case 'quota_exhausted': return 'quota-exhausted'
    case 'session_dead': return 'session-dead'
    case 'network': return 'network'
    case 'content_blocked': return 'content-blocked'
    case 'task_runtime_unavailable': return 'task-runtime-unavailable'
    case 'context_overflow': return 'context-overflow'
    default: return 'upstream'
  }
}

/**
 * 一个账号此刻能否被计费。
 *
 * 返回排除理由，或 undefined 表示候选。顺序不能乱：
 *   - `session-dead` 无冷却：等待没用，必须重新登录。
 *   - `rate-limited` / `quota-exhausted` / `network` / `upstream` 看冷却是否已过。
 *   - `content-blocked` / `context-overflow` / `task-runtime-unavailable`
 *     是「单条消息」问题，不是账号问题 —— 不排除账号（候选）。
 *   - `ok` 和「未测过」都是候选。
 */
export function exclusionOf(
  probe: DoubaoPoolProbe | undefined,
  nowMs: number,
): DoubaoPoolExclusion | undefined {
  if (probe === undefined) return undefined
  switch (probe.outcome) {
    case 'ok':
      return undefined
    case 'session-dead':
      // 登录态失效：等再久也不会自己好，必须重登录。无冷却。
      return 'session-dead'
    case 'rate-limited':
      return retryDue(probe, nowMs) ? undefined : 'rate-limited'
    /**
     * 频率限流的冷却明显短于风控：
     *
     *   风控滑块（710022004）—— 必须人过滑块，等再久也没用，
     *     所以不用短冷却（沿用 POOL_UNKNOWN_COOLDOWN_MS）
     *   频率限流 —— 上游说的是「过一会儿再来」，通常分钟级。
     *     给它 30 分钟会白白闲置一个好号，而 1 分钟就回来又可能立刻再撞。
     *     取 5 分钟：比网络抖动长，比额度重置短。
     */
    case 'frequency-limited':
      return retryDue(probe, nowMs, FREQUENCY_COOLDOWN_MS) ? undefined : 'frequency-limited'
    case 'quota-exhausted':
      return retryDue(probe, nowMs) ? undefined : 'quota-exhausted'
    case 'network':
      return retryDue(probe, nowMs, NETWORK_COOLDOWN_MS) ? undefined : 'network'
    case 'upstream':
      return retryDue(probe, nowMs) ? undefined : 'upstream'
    // 单条消息的问题，不是账号的问题：账号仍是候选。
    case 'content-blocked':
    case 'context-overflow':
    case 'task-runtime-unavailable':
      return undefined
    default:
      return 'upstream'
  }
}

/**
 * 冷却是否已过（或从未设定）。
 */
function retryDue(
  probe: DoubaoPoolProbe,
  nowMs: number,
  fallbackMs: number = POOL_UNKNOWN_COOLDOWN_MS,
): boolean {
  const until = probe.retryAtMs ?? probe.atMs + fallbackMs
  return nowMs >= until
}

/**
 * 一个被排除的账号何时恢复为候选，epoch ms。
 *
 * 与 {@link retryDue} 同一套算术，保证两处不会对「何时回来」说法不一致。
 * `Infinity` 表示时间修不好这个账号（session-dead）。
 */
function recoversAtOf(
  probe: DoubaoPoolProbe | undefined,
  excludedBy: DoubaoPoolExclusion,
): number {
  if (probe === undefined) return Number.POSITIVE_INFINITY
  switch (excludedBy) {
    case 'rate-limited':
    case 'quota-exhausted':
    case 'upstream':
      return probe.retryAtMs ?? probe.atMs + POOL_UNKNOWN_COOLDOWN_MS
    case 'frequency-limited':
      return probe.retryAtMs ?? probe.atMs + FREQUENCY_COOLDOWN_MS
    case 'network':
      return probe.retryAtMs ?? probe.atMs + NETWORK_COOLDOWN_MS
    case 'session-dead':
      return Number.POSITIVE_INFINITY
    default:
      return Number.POSITIVE_INFINITY
  }
}

/**
 * 把池成员从好到坏排序。
 *
 * 规则（优先级从高到低）：
 *   1. 可用性 —— 只有此刻能被计费的账号是候选，永远排在排除的账号前面。
 *   2. 用户手动顺序 —— 用户拖拽排的序，打破「可用性相同」的平局。
 *   3. 账号 id —— 最终平局，使顺序全序（两个账号在所有键上都一样时，
 *      否则会保持调用方传入的顺序，同一次池在不同 run 间轮换不同）。
 *
 * 被排除的账号仍被返回（排在候选后面），卡片据此解释各自为什么出池。
 * 被排除的账号之间按「恢复时间近的先」排。
 */
export function rankPool(
  members: readonly DoubaoPoolMember[],
  nowMs: number,
  orderAccountIds?: readonly string[],
): DoubaoPoolRanked[] {
  const order = new Map<string, number>()
  for (const [index, id] of (orderAccountIds ?? []).entries()) {
    if (!order.has(id)) order.set(id, index)
  }
  const rows = members.map(member => {
    const excludedBy = exclusionOf(member.probe, nowMs)
    return {
      account: member.account,
      ...(excludedBy === undefined ? {} : { excludedBy }),
      _usable: excludedBy === undefined,
      _order: order.get(member.account.id) ?? Number.POSITIVE_INFINITY,
      _recoversAt: excludedBy === undefined
        ? Number.POSITIVE_INFINITY
        : recoversAtOf(member.probe, excludedBy),
    }
  })
  rows.sort((left, right) => {
    if (left._usable !== right._usable) return left._usable ? -1 : 1
    if (!left._usable && !right._usable && left._recoversAt !== right._recoversAt) {
      return left._recoversAt - right._recoversAt
    }
    if (left._order !== right._order) return left._order - right._order
    return left.account.id < right.account.id ? -1
      : left.account.id > right.account.id ? 1 : 0
  })
  return rows.map(({ account, excludedBy }) => ({
    account,
    ...(excludedBy === undefined ? {} : { excludedBy }),
  }))
}

/**
 * 该计费哪个账号，或 undefined 表示池里没有可用成员。
 *
 * 对 {@link rankPool} 的薄封装，让「谁现在服务」只在一个地方决定。
 */
export function pickAccount(
  members: readonly DoubaoPoolMember[],
  nowMs: number,
  orderAccountIds?: readonly string[],
): DoubaoPoolAccount | undefined {
  return rankPool(members, nowMs, orderAccountIds)
    .find(row => row.excludedBy === undefined)?.account
}

/**
 * 一个 latest-wins 守卫，供异步选号用（防止两个重叠的选号互相覆盖）。
 *
 * 对标 workbuddy 的 `createLatestWins`。
 */
export function createLatestWins<Key extends string>(): {
  begin(key: Key): () => boolean
} {
  const generations: Partial<Record<Key, number>> = {}
  return {
    begin(key: Key): () => boolean {
      const generation = (generations[key] ?? 0) + 1
      generations[key] = generation
      return () => generations[key] !== generation
    },
  }
}
