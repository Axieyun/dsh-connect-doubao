/**
 * The account roster: which Doubao accounts this machine knows about.
 *
 * 与 pool-store 分开：pool-store 存的是「观测结果」（额度/冷却），这里存的
 * 是「有哪些账号」这个事实。两者都不含凭据 —— 凭据是每个账号一个 dpapi 文件，
 * 由 doubao-auth.ts 管理。
 *
 * 参考：dsh-connect-workbuddy 的账号清单（`store.accounts()`）。
 *
 * @module dsh-connect-doubao/accounts
 */
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { doubaoDataPath } from './doubao-paths.ts'

/** 磁盘格式版本。 */
const ROSTER_FORMAT_VERSION = 1

/** 文件名。 */
const ROSTER_FILENAME = 'doubao-accounts.json'

export interface DoubaoAccountRecord {
  /** 稳定账号 id。 */
  id: string
  /** 显示名。 */
  accountName: string
  /** 是否默认账号（旧版单账号迁移来的）。 */
  default?: boolean
}

interface RosterDocument {
  version: typeof ROSTER_FORMAT_VERSION
  accounts: DoubaoAccountRecord[]
}

function rosterPath(): string {
  return doubaoDataPath(ROSTER_FILENAME)
}

/** 默认账号 id：旧版单账号迁移来的是这个。 */
export const DEFAULT_ACCOUNT_ID = 'default'

/** 读账号清单。从不抛异常：读失败 = 空清单。 */
export function readAccountRoster(): DoubaoAccountRecord[] {
  let raw: string
  try {
    raw = readFileSync(rosterPath(), 'utf8')
  } catch {
    return []
  }
  try {
    const parsed = JSON.parse(raw) as Partial<RosterDocument>
    if (parsed.version !== ROSTER_FORMAT_VERSION) return []
    if (!Array.isArray(parsed.accounts)) return []
    return parsed.accounts.filter(a => (
      typeof a.id === 'string'
      && a.id !== ''
      && typeof a.accountName === 'string'
    ))
  } catch {
    return []
  }
}

/** 写账号清单（原子）。从不抛异常。 */
function writeAccountRoster(accounts: DoubaoAccountRecord[]): void {
  const path = rosterPath()
  try {
    mkdirSync(dirname(path), { recursive: true })
    const document: RosterDocument = { version: ROSTER_FORMAT_VERSION, accounts }
    const temp = `${path}.${process.pid.toString()}.tmp`
    writeFileSync(temp, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 })
    renameSync(temp, path)
  } catch {
    // 吞掉：清单写失败最多丢一次新增，不影响已有账号。
  }
}

/** 新增一个账号（或更新显示名）。 */
export function upsertAccount(account: DoubaoAccountRecord): void {
  const accounts = readAccountRoster()
  const existing = accounts.find(a => a.id === account.id)
  if (existing) {
    existing.accountName = account.accountName
  } else {
    accounts.push(account)
  }
  writeAccountRoster(accounts)
}

/** 移除一个账号。 */
export function removeAccount(accountId: string): void {
  writeAccountRoster(readAccountRoster().filter(a => a.id !== accountId))
}

/** 生成一个合法的账号 id（时间戳派生，避免非法字符）。 */
export function newAccountId(): string {
  return `acct-${Date.now().toString(36)}`
}

/**
 * 向后兼容迁移：旧版单账号的登录态（doubao-credentials-browser.dpapi）
 * 若存在但还没登记到账号清单里，把它登记为默认账号 `default`。
 *
 * 幂等：已经登记过就什么都不做。只在插件启动时调用一次。
 *
 * 需要 `hasBrowserCredentials` 探活，因此这里接收一个探活函数，避免
 * 在本模块 import doubao-auth（那会拉进 DPAPI/child_process，纯 store
 * 不该有那层依赖）。
 */
export function ensureDefaultAccount(hasDefaultCredential: () => boolean): void {
  const accounts = readAccountRoster()
  if (accounts.some(a => a.id === DEFAULT_ACCOUNT_ID)) return
  if (!hasDefaultCredential()) return
  upsertAccount({ id: DEFAULT_ACCOUNT_ID, accountName: '默认账号', default: true })
}
