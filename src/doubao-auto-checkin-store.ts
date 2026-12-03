/**
 * 自动签到进度的落盘。
 *
 * 参考：dsh-connect-workbuddy 的 `auto-checkin-store.ts` —— 存的是
 * **今天签到到哪一步**，因此文件里不含任何 token、不含账号名。
 *
 * 自动签到是增强功能：一个损坏的进度文件绝不能让插件启动失败，
 * 也不能让卡片渲染不出来。所以读失败一律当成「今天还没开始」。
 *
 * @module dsh-connect-doubao/pro-auto-checkin-store
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { doubaoDataPath } from './doubao-paths.ts'
import { emptyAutoCheckinState, localDayKey, type AutoCheckinState } from './doubao-auto-checkin.ts'

/** 本 build 能读的文件版本。 */
export const AUTO_CHECKIN_STORE_VERSION = 1

const FILE_NAME = 'doubao-auto-checkin.json'

interface StoreDocument {
  version: number
  state: AutoCheckinState
}

/** 进度文件路径。 */
export function autoCheckinStorePath(): string {
  return doubaoDataPath(FILE_NAME)
}

/** 校验从磁盘读到的状态，任何不合规都判为「没有状态」。 */
function parseState(raw: unknown): AutoCheckinState | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  const day = record['day']
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined
  const done = Array.isArray(record['doneAccountIds'])
    ? record['doneAccountIds'].filter((id): id is string => typeof id === 'string')
    : []
  const scopeSize = typeof record['scopeSize'] === 'number' && Number.isFinite(record['scopeSize'])
    ? Math.max(0, Math.trunc(record['scopeSize']))
    : 0
  const failures = typeof record['failures'] === 'number' && Number.isFinite(record['failures'])
    ? Math.max(0, Math.trunc(record['failures']))
    : 0
  const lastAttemptAtMs = typeof record['lastAttemptAtMs'] === 'number' && Number.isFinite(record['lastAttemptAtMs'])
    ? record['lastAttemptAtMs']
    : undefined
  const lastError = typeof record['lastError'] === 'string' ? record['lastError'].slice(0, 300) : undefined
  return {
    day,
    doneAccountIds: done,
    scopeSize,
    failures,
    ...lastAttemptAtMs === undefined ? {} : { lastAttemptAtMs },
    ...lastError === undefined ? {} : { lastError },
  }
}

/**
 * 读今天的进度。
 *
 * 跨天时不返回旧状态 —— 由调用方用 {@link emptyAutoCheckinState} 建新的，
 * 免得「昨天的完成记录」在今天冒充进度。
 */
export function readAutoCheckinState(nowMs: number = Date.now()): AutoCheckinState {
  const today = localDayKey(nowMs)
  let text: string
  try {
    text = readFileSync(autoCheckinStorePath(), 'utf8')
  } catch {
    return emptyAutoCheckinState(today)
  }
  try {
    const parsed = JSON.parse(text) as Partial<StoreDocument>
    if (parsed.version !== AUTO_CHECKIN_STORE_VERSION) return emptyAutoCheckinState(today)
    const state = parseState(parsed.state)
    if (state === undefined) return emptyAutoCheckinState(today)
    // 换天了：旧状态作废，但保留 scopeSize 让卡片第一屏就有个合理分母
    if (state.day !== today) return { ...emptyAutoCheckinState(today), scopeSize: state.scopeSize }
    return state
  } catch {
    return emptyAutoCheckinState(today)
  }
}

/**
 * 写进度（原子写）。
 *
 * 从不抛错：这里只影响「今天签到到哪一步」的记忆，写失败最多让下一次 tick
 * 多试一遍（幂等，无害），不该变成一次失败的操作。
 */
export function writeAutoCheckinState(state: AutoCheckinState): void {
  const path = autoCheckinStorePath()
  try {
    mkdirSync(dirname(path), { recursive: true })
    const document: StoreDocument = { version: AUTO_CHECKIN_STORE_VERSION, state }
    const temp = `${path}.${process.pid.toString()}.tmp`
    writeFileSync(temp, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 })
    renameSync(temp, path)
  } catch {
    // 吞掉：见函数注释
  }
}
