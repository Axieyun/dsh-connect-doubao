/**
 * The account pool's RUNTIME store: measured facts, on disk, outside settings.
 *
 * 参考：dsh-connect-workbuddy 的 `account-pool-store.ts`。
 *
 * 存的是**观测结果**而非凭据：文件里不含任何 token/cookie。观测数据由插件
 * 高频写入、且不是用户偏好，所以必须落在自己的文件里，不能进 settings
 * （否则用户点一次「保存」会用几分钟前的草稿覆盖掉定时器刚写的结果）。
 *
 * 读写**从不抛异常给调用方**：池是增强功能，一个损坏的观测文件绝不能让
 * 卡片或 host 启动失败 —— 最坏情况是「回到未测试」。
 *
 * @module dsh-connect-doubao/pool-store
 */
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { doubaoDataPath } from './doubao-paths.ts'
import type { DoubaoPoolProbe } from './doubao-pool.ts'

/** 磁盘格式版本；读者拒绝其它版本。 */
const STORE_FORMAT_VERSION = 1

/** 文件名。 */
const POOL_STORE_FILENAME = 'doubao-pool.json'

/** 磁盘上实际写的文档。 */
interface PoolDocument {
  version: typeof STORE_FORMAT_VERSION
  /** accountId → 它最近的测量。 */
  probes: Record<string, DoubaoPoolProbe>
}

function poolStorePath(): string {
  return doubaoDataPath(POOL_STORE_FILENAME)
}

/** 一个解析值看起来像一条存储的测量。 */
function isProbe(value: unknown): value is DoubaoPoolProbe {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Record<string, unknown>
  return typeof candidate['outcome'] === 'string'
    && typeof candidate['atMs'] === 'number'
    && (candidate['retryAtMs'] === undefined || typeof candidate['retryAtMs'] === 'number')
    && (candidate['message'] === undefined || typeof candidate['message'] === 'string')
    && (candidate['accountName'] === undefined || typeof candidate['accountName'] === 'string')
    && (candidate['source'] === undefined || typeof candidate['source'] === 'string')
}

/**
 * 读所有账号的观测结果。
 *
 * 不含任何凭据。缺失/不可读/格式错/版本不符的文件都返回空 —— 四者都表示
 * 「还没测过」，这是合法状态，卡片渲染成「未测试」。
 */
export function readPoolProbes(): Record<string, DoubaoPoolProbe> {
  let raw: string
  try {
    raw = readFileSync(poolStorePath(), 'utf8')
  } catch {
    return {}
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {}
  }
  if (typeof parsed !== 'object' || parsed === null) return {}
  const document = parsed as Partial<PoolDocument>
  if (document.version !== STORE_FORMAT_VERSION) return {}
  if (typeof document.probes !== 'object' || document.probes === null) return {}
  const probes: Record<string, DoubaoPoolProbe> = {}
  for (const [accountId, probe] of Object.entries(document.probes)) {
    if (accountId === '' || !isProbe(probe)) continue
    probes[accountId] = probe
  }
  return probes
}

/**
 * 合并一条新测量到已有记录。
 *
 * 一个账号有两个写入方（用户点测试 / 真实请求失败），合并规则必须明确，
 * 否则一条更新会悄悄抹掉另一条写入方记录的事实（workbuddy 踩过的坑）。
 *
 * 规则：
 *   - `ok` 成功永远不带冷却（旧的 retryAtMs 不继承到成功上）。
 *   - 显示的 accountName 在更新没带时继承旧值（账号可能后来退出登录，
 *     但旧测量看到的显示名仍是真的）。
 *   - retryAtMs 在更新没带、且旧值仍在未来时继承（更新没带时间不是「说没有」）。
 */
export function mergePoolProbe(
  existing: DoubaoPoolProbe | undefined,
  update: DoubaoPoolProbe,
): DoubaoPoolProbe {
  if (existing === undefined) return update
  const merged = update.accountName === undefined && existing.accountName !== undefined
    ? { ...update, accountName: existing.accountName }
    : update
  if (update.outcome === 'ok') {
    const { retryAtMs: _dropped, ...rest } = merged
    return rest
  }
  // 结论性的旧结果（额度耗尽 / 登录失效）不该被一次瞬时网络失败降级覆盖。
  const conclusive = existing.outcome === 'quota-exhausted'
    || existing.outcome === 'session-dead'
  if (conclusive && update.outcome === 'network' && update.retryAtMs !== undefined) {
    return existing
  }
  if (update.retryAtMs !== undefined) return merged
  if (existing.retryAtMs === undefined || existing.retryAtMs <= update.atMs) return merged
  return { ...merged, retryAtMs: existing.retryAtMs }
}

/**
 * 原子地合并写入测量。
 *
 * 从不抛异常：写失败只丢最新的测量，调用方结果仍返回给用户。
 */
export function writePoolProbes(updates: Readonly<Record<string, DoubaoPoolProbe>>): void {
  if (Object.keys(updates).length === 0) return
  const path = poolStorePath()
  try {
    mkdirSync(dirname(path), { recursive: true })
    const existing = readPoolProbes()
    const merged: Record<string, DoubaoPoolProbe> = { ...existing }
    for (const [accountId, update] of Object.entries(updates)) {
      merged[accountId] = mergePoolProbe(existing[accountId], update)
    }
    const document: PoolDocument = { version: STORE_FORMAT_VERSION, probes: merged }
    const temp = `${path}.${process.pid.toString()}.tmp`
    writeFileSync(temp, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 })
    renameSync(temp, path)
  } catch {
    // 故意吞掉：池降级成「刚测过但没记住」，绝不变成失败的操作。
  }
}

/**
 * 删除一个账号的观测记录（账号被移除时调用）。
 */
export function clearPoolProbe(accountId: string): void {
  const probes = readPoolProbes()
  if (probes[accountId] === undefined) return
  delete probes[accountId]
  const path = poolStorePath()
  try {
    const document: PoolDocument = { version: STORE_FORMAT_VERSION, probes }
    const temp = `${path}.${process.pid.toString()}.tmp`
    writeFileSync(temp, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 })
    renameSync(temp, path)
  } catch {
    // 吞掉：删除失败最多留下一条孤立记录，不影响选号。
  }
}
