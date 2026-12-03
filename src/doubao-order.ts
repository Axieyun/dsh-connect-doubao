/**
 * Manual account priority order — one definition, every surface reads it.
 *
 * 参考：dsh-connect-workbuddy 的 `client/manual-order.ts`。
 *
 * 这个模块存在的理由（workbuddy 踩过的坑）：如果每处列表各按各的方式排序，
 * 用户拖完顺序打开另一个视图会看到不一样的顺序，于是「两个列表都说自己是
 * 对的」，排序功能看起来像坏了。所以顺序只在这里定义一次，所有地方调用它。
 *
 * 与 workbuddy 的差异：workbuddy 把顺序存在 settings 的 regions[region].pool
 * 里；豆包是单区域，顺序存在 doubao-pool-order.json（与 probe store 分开，
 * 因为「用户偏好」和「观测事实」的写入时机不同 —— 前者用户点保存才写，
 * 后者插件随时写，混在一起会互相覆盖）。
 *
 * @module dsh-connect-doubao/order
 */
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { doubaoDataPath } from './doubao-paths.ts'

/** 磁盘格式版本。 */
const ORDER_FORMAT_VERSION = 1

/** 文件名。 */
const ORDER_FILENAME = 'doubao-pool-order.json'

interface OrderDocument {
  version: typeof ORDER_FORMAT_VERSION
  /** 用户拖出来的账号 id 顺序。 */
  orderAccountIds: string[]
}

function orderPath(): string {
  return doubaoDataPath(ORDER_FILENAME)
}

/**
 * 读已保存的手动顺序，或空数组。
 *
 * 防御式读取：文件可能不存在（从未用过这个功能）、可能损坏、可能是旧格式。
 * 每一种「不是字符串列表」的情况都读成空数组 —— 绝不让排序功能因存储问题崩掉。
 */
export function readManualOrder(): string[] {
  let raw: string
  try {
    raw = readFileSync(orderPath(), 'utf8')
  } catch {
    return []
  }
  try {
    const parsed = JSON.parse(raw) as Partial<OrderDocument>
    if (parsed.version !== ORDER_FORMAT_VERSION) return []
    if (!Array.isArray(parsed.orderAccountIds)) return []
    return parsed.orderAccountIds.filter((id): id is string => typeof id === 'string')
  } catch {
    return []
  }
}

/**
 * 保存手动顺序（原子写）。传空数组表示清除顺序。
 *
 * 从不抛异常：排序是偏好，写失败最多是「这次拖动下次启动后失效」，
 * 不该变成一次失败的操作。
 */
export function writeManualOrder(orderAccountIds: readonly string[]): void {
  const path = orderPath()
  try {
    mkdirSync(dirname(path), { recursive: true })
    const document: OrderDocument = {
      version: ORDER_FORMAT_VERSION,
      orderAccountIds: orderAccountIds.filter(id => typeof id === 'string' && id !== ''),
    }
    const temp = `${path}.${process.pid.toString()}.tmp`
    writeFileSync(temp, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 })
    renameSync(temp, path)
  } catch {
    // 吞掉：见函数注释。
  }
}

/**
 * 按 `orderIds` 重排 `accounts`，未列出的排在已列出的**之后**，
 * 并保持它们原本的相对顺序。
 *
 * 返回新数组，绝不修改输入 —— 调用方的数组通常是 React state，
 * 在其背后改动会让渲染不同步。
 *
 * `orderIds` 里已经不存在的 id 被忽略：池子可能在顺序仍提到它的时候
 * 移除了成员，那必须退化成「那个位置空着」，而不是把真实账号藏起来。
 *
 * 重复 id 只认第一次出现：值来自存储，一个重复不该让它之后的全部错位。
 */
export function applyManualOrder<T extends { readonly id: string }>(
  accounts: readonly T[],
  orderIds: readonly string[],
): T[] {
  if (orderIds.length === 0) return [...accounts]
  const rank = new Map<string, number>()
  for (const [index, id] of orderIds.entries()) {
    if (!rank.has(id)) rank.set(id, index)
  }
  const ordered: T[] = []
  const rest: T[] = []
  for (const account of accounts) {
    if (rank.has(account.id)) ordered.push(account)
    else rest.push(account)
  }
  // 只对已列出的那一段排序；未列出的保持调用方原序 —— 对它们而言，
  // 「宿主给的顺序」是能拿到的最好信号，凭空编一个更糟。
  ordered.sort((left, right) => (rank.get(left.id) ?? 0) - (rank.get(right.id) ?? 0))
  return [...ordered, ...rest]
}

/**
 * 把一个账号从 `from` 位置移到 `to` 位置，返回新的 id 顺序。
 *
 * 纯函数，供 UI 的拖拽处理器调用：它只算顺序，不碰存储 —— 用户确认
 * （或立即生效）由调用方决定。
 */
export function moveAccount(
  orderIds: readonly string[],
  accountId: string,
  toIndex: number,
): string[] {
  const next = [...orderIds]
  const fromIndex = next.indexOf(accountId)
  if (fromIndex === -1) return next
  const clamped = Math.max(0, Math.min(toIndex, next.length - 1))
  if (fromIndex === clamped) return next
  next.splice(fromIndex, 1)
  next.splice(clamped, 0, accountId)
  return next
}
