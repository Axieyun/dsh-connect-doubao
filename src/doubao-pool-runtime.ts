/**
 * The account pool's RUNTIME state: which account is active, and failover.
 *
 * 参考：dsh-connect-workbuddy 的 account-pool-run.ts。doubao 与 workbuddy 不同，
 * 没有 OAuth 的 token 刷新，账号的「凭证」就是每个账号一个 dpapi 文件
 * （doubao-auth.ts），所以这里的运行时只负责「选号」这一件事：
 *
 *   - 当前激活账号（手动选，或 failover 自动切）
 *   - 手动顺序（用户拖拽的偏好）
 *   - 失败后换号（额度用尽 / 登录失效 → 记 probe → 换下一个候选）
 *
 * 纯模块级状态，不依赖 DSH ctx，因为 streamChat 是无 ctx 的纯函数。
 *
 * @module dsh-connect-doubao/pool-runtime
 */
import {
  pickAccount,
  rankPool,
  outcomeOfKind,
  type DoubaoPoolAccount,
  type DoubaoPoolMember,
  type DoubaoPoolProbe,
} from './doubao-pool.ts'
import {
  readPoolProbes,
  writePoolProbes,
  clearPoolProbe,
} from './doubao-pool-store.ts'
import { readAccountRoster, DEFAULT_ACCOUNT_ID } from './doubao-accounts.ts'
import { readManualOrder, writeManualOrder } from './doubao-order.ts'
import type { DoubaoErrorKind } from './doubao-upstream.ts'

/**
 * 当前激活的账号 id。undefined 表示「未显式选择，用自动选号」。
 */
let activeAccountId: string | undefined

/**
 * 用户手动排序的账号 id 列表。undefined 表示「未排序，用默认顺序」。
 */
let manualOrder: string[] | undefined

/**
 * 上次 failover 是否已换过号（防止一个请求在同一账号池里无限换号）。
 * 每次「新的顶层请求」应该重置它 —— 但 streamChat 是纯函数，所以这里用
 * 一个简单的「单次选号已尝试的账号集合」来防止同一轮内重复换到已试过的号。
 */
const triedInCurrentTurn = new Set<string>()

/**
 * 读取当前池成员（账号清单 + 各自 probe）。
 */
export function poolMembers(): DoubaoPoolMember[] {
  const probes = readPoolProbes()
  return readAccountRoster().map(account => {
    const probe = probes[account.id]
    return {
      account: { id: account.id, accountName: account.accountName },
      ...(probe === undefined ? {} : { probe }),
    }
  })
}

/**
 * 当前该用的账号，或 undefined（池为空）。
 *
 * 显式激活优先，其次自动选号（rankPool 的第一个候选）。
 */
export function currentAccount(): DoubaoPoolAccount | undefined {
  const members = poolMembers()
  if (members.length === 0) return undefined
  if (activeAccountId !== undefined) {
    const active = members.find(m => m.account.id === activeAccountId)
    if (active !== undefined) return active.account
    // 激活的账号已不在清单里（被删了），回退自动选号。
  }
  return pickAccount(members, Date.now(), currentManualOrder())
}

/**
 * 显式设置激活账号。传 undefined 回到自动选号。
 */
export function setActiveAccount(accountId: string | undefined): void {
  activeAccountId = accountId
}

/**
 * 设置手动顺序。传 undefined 或空数组表示清除。
 *
 * 同时写入磁盘：顺序是用户偏好，重启后必须还在（workbuddy 的
 * `orderAccountIds` 就是持久化的）。写盘失败不影响本次会话的排序。
 */
export function setManualOrder(accountIds: readonly string[] | undefined): void {
  const next = accountIds === undefined ? undefined : [...accountIds]
  manualOrder = next
  writeManualOrder(next ?? [])
}

/**
 * 当前生效的手动顺序。
 *
 * 内存里没有时从磁盘读 —— 这样重启后第一份 poolView 就能拿到用户排好的顺序，
 * 而不是要等用户再拖一次。
 */
export function currentManualOrder(): string[] {
  if (manualOrder !== undefined) return manualOrder
  const saved = readManualOrder()
  manualOrder = saved.length > 0 ? saved : undefined
  return saved
}

/**
 * 记录一次失败并返回「是否还有下一个候选可换」。
 *
 * 只在「账号级失败」时记录并换号（额度用尽、登录失效、网络）。单条消息的
 * 问题（内容审核、上下文超限、风控滑块）不换号。
 */
export function recordFailure(accountId: string, kind: DoubaoErrorKind): boolean {
  const probe: DoubaoPoolProbe = {
    outcome: outcomeOfKind(kind),
    atMs: Date.now(),
    source: 'live-request',
  }
  if (isAccountLevelFailure(kind)) {
    writePoolProbes({ [accountId]: probe })
  }
  // 标记这个账号本轮已试过，防止换回来。
  triedInCurrentTurn.add(accountId)
  return true
}

/**
 * 一轮开始：清空「已试过」集合。
 *
 * 顶层入口（chat 的首个请求）调用；同一轮内的 failover 复用这个集合。
 */
export function beginTurn(): void {
  triedInCurrentTurn.clear()
}

/**
 * 换下一个候选账号（排除本轮已试过的）。
 *
 * 返回 undefined 表示池里没有别的候选了。
 */
export function nextCandidate(): DoubaoPoolAccount | undefined {
  const members = poolMembers()
  const now = Date.now()
  const ranked = rankPool(members, now, currentManualOrder())
  const candidate = ranked.find(row => (
    row.excludedBy === undefined && !triedInCurrentTurn.has(row.account.id)
  ))
  if (candidate === undefined) return undefined
  activeAccountId = candidate.account.id
  return candidate.account
}

/**
 * 是否「账号级失败」——值得换号的失败。
 *
 * 额度用尽、频率限流、登录失效、网络、上游是账号级的；内容审核、上下文超限、
 * 风控滑块、工作任务运行时不达是「这条消息/这个环境」的问题，换号无用。
 */
function isAccountLevelFailure(kind: DoubaoErrorKind): boolean {
  switch (kind) {
    case 'quota_exhausted':
    case 'session_dead':
    case 'network':
    case 'upstream':
      return true
    /**
     * 频率限流是账号级的：这个号被限了，换个号还能答 —— 账户池的核心场景。
     * （workbuddy：「rate-limited 是唯一为了它才做这个功能的状态」。）
     * 与风控滑块区分开：后者换号无效，另一个号很可能也被打上标记。
     */
    case 'frequency_limited':
      return true
    case 'rate_limited':
    case 'content_blocked':
    case 'context_overflow':
    case 'task_runtime_unavailable':
      return false
    default:
      return false
  }
}

/**
 * 移除一个账号时，清掉它的 probe 和（若激活）激活态。
 */
export function forgetAccount(accountId: string): void {
  clearPoolProbe(accountId)
  triedInCurrentTurn.add(accountId)
  if (activeAccountId === accountId) activeAccountId = undefined
}

/**
 * 重置全部**内存**运行时状态（测试 / 重载用）。
 *
 * 不写盘：磁盘上的手动顺序是用户偏好，重载插件不该顺手把它清掉。
 */
export function resetPoolRuntime(): void {
  activeAccountId = undefined
  manualOrder = undefined
  triedInCurrentTurn.clear()
}

/**
 * 导出默认账号 id，供其他模块复用。
 */
export { DEFAULT_ACCOUNT_ID }
