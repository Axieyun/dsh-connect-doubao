/**
 * 决定输入框读数是否属于当前会话。
 *
 * 参考：dsh-connect-workbuddy 的 `client/ComposerCreditsGate.tsx`（其源头是
 *   dingminhua/dsh-connect-trae 的 `client/ComposerPointsGate.tsx`）——
 *   从 Host 自己的 `modelSelection` 投影读「本会话当前用哪个 provider」来决定
 *   要不要渲染，以及 `next` 优先于 `lastUsed` 的判定。这是把读数放到输入框
 *   而不是侧栏的核心机制。
 *
 * 为什么用投影而不是本插件自己的 state：投影是模型选择器写入的、下一个请求
 * 真正会用的那个值，所以读数不可能与生效的模型不一致。`next` 压过 `lastUsed`
 * 因为「已经选了但还没发送」仍是 composer 显示给用户的选择 —— 与 shell 自己
 * 的优先级一致。
 *
 * 为什么是 composer 行而不是侧栏底部：侧栏底部是**单条 root 作用域的行**，
 * 所有 bundle 共用，两个连接器插件各停一行就会抢同一份宽度（参考项目实测：
 * 它那一行被挤成截图里的一个「Tr」）。composer 行是按会话且按 provider 划的，
 * 同一时刻只有一个插件的读数相关，不会重叠。
 *
 * 与 {@link DoubaoComposerCredits} 分开，好让「要不要显示」这个判断能在没有
 * Host 的情况下单测：入口会 import 浏览器专属的 DSH 包，测试环境加载不了，
 * 而本模块只依赖 React 与一个窄投影形状。
 *
 * @module dsh-connect-doubao/client-composer-credits-gate
 */
import { useMemo } from 'react'
import type { ReactElement } from 'react'
import { DoubaoComposerCredits } from './ComposerCredits.tsx'

/** The slice of the `modelSelection` projection this decision needs. */
export interface ModelSelectionProjectionLike {
  lastUsed?: { provider?: unknown } | null
  next?: { provider?: unknown } | null
}

/**
 * 本会话当前指向的 provider 路由。
 *
 * `next` 赢过 `lastUsed`：一次已经落地但还没发送的切换，仍是 composer 正在
 * 显示的那个选择。
 */
export function selectedProviderOf(projection: ModelSelectionProjectionLike | undefined): string | undefined {
  const candidate = projection?.next ?? projection?.lastUsed
  const provider = (candidate as { provider?: unknown } | null | undefined)?.provider
  return typeof provider === 'string' && provider !== '' ? provider : undefined
}

/**
 * 该 provider 是否属于本插件。
 *
 * 只认 `doubao-pro` —— 精确匹配而不是前缀/包含，因为旧版 `dsh-connect-doubao`
 * 同时装着，它用的是 `doubao`；用前缀匹配会让本插件的读数出现在旧版的会话里。
 */
export function isDoubaoProProvider(provider: string | undefined): boolean {
  return provider === 'doubao-pro'
}

/** Props the composer slot hands the gate. */
export interface ComposerCreditsGateProps {
  /** `modelSelection` 投影；宿主不提供时为 undefined。 */
  useProjection?: (name: 'modelSelection') => ModelSelectionProjectionLike | undefined
}

export function DoubaoComposerCreditsGate({ useProjection }: ComposerCreditsGateProps): ReactElement | null {
  // 投影可能缺失（宿主线不同 / 尚未 populate）——那种情况下不显示，
  // 而不是显示一个可能属于别人的余额。
  const projection = useProjection?.('modelSelection')
  const provider = selectedProviderOf(projection)
  const visible = useMemo(() => isDoubaoProProvider(provider), [provider])
  return <DoubaoComposerCredits visible={visible} />
}
