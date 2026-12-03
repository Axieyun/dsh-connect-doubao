# 账户池（Account Pool）改造设计

> dsh-connect-doubao 阶段二。参考 dsh-connect-workbuddy 的 account-pool 实现。

## 目标

让豆包插件支持**多账号**，额度不足时**自动换号（failover）**，并支持**国内区（doubao.com）+ 国际区（dola.com）双栈**。

## 现状（改造前）

```
单账号：
  - 一个 doubao-credentials-browser.dpapi 文件 = 一个登录态
  - 登录 = browserLogin() 扫码 → saveBrowserCredentials(pairs) 覆盖同一个文件
  - 请求 = loadDoubaoCredentials() 读同一个文件

单区域：
  - 只支持 doubao.com（国内）
  - dola.com（国际）完全没有
```

## 目标架构（改造后）

```
多账号 + 双区域：
  region: 'cn'（doubao.com）| 'global'（dola.com）

  每个 region 一个「账户池」：
    每个账号 = 一个独立 dpapi 文件（按 accountId 隔离）
    账户池 store = 账号列表 + 每个账号的 probe（额度/冷却/排除状态）

  路由选号：
    pickAccount(rankPool(...)) 选出当前该用的账号
    失败 → 记录 probe → failover 换下一个账号

  UI：
    账户池卡片：账号列表、切换、测试、状态（排除原因/冷却倒计时）
```

## 核心数据结构（对标 workbuddy）

```typescript
type DoubaoRegion = 'cn' | 'global'

// 账号（池成员）
interface DoubaoPoolAccount {
  id: string          // 稳定 id（dpapi 文件名派生）
  accountName: string // 显示名
  region: DoubaoRegion
}

// 探测结果（一个账号最近一次测试/失败）
interface DoubaoPoolProbe {
  outcome: 'ok' | 'rate-limited' | 'out-of-credit' | 'credential-rejected'
         | 'unavailable' | 'failed' | 'policy-rejected' | 'channel-rejected'
         | 'account-restricted' | 'not-found' | 'model-busy'
  atMs: number
  retryAtMs?: number   // 上游给的恢复时间
  message?: string     // 上游原文（脱敏）
  accountName?: string
  source?: 'test-batch' | 'live-request'
}
```

## 需要改的文件（预估）

| 文件 | 改动 |
|---|---|
| `doubao-region.ts`（新） | region 定义 + dola.com 的 API base |
| `doubao-auth.ts` | 单 dpapi → 按 accountId 多 dpapi；凭证函数加 accountId 参数 |
| `doubao-auth-browser.ts` | browserLogin 支持登录到指定 region/账号槽位 |
| `doubao-pool-store.ts`（新） | 账户池观测 store（对标 account-pool-store.ts） |
| `doubao-pool.ts`（新） | 纯逻辑：exclusionOf + rankPool + pickAccount（对标 account-pool.ts） |
| `doubao-status.ts` | 登录路由支持 region/accountId；新增 pool 路由 |
| `doubao-upstream.ts` | 请求路由：按 region 选 API base + 按池选账号 + failover |
| `client/` | 账户池卡片 UI |
| `doubao-config.ts` | 新增账户池配置字段 |

## 分阶段执行顺序

1. **region 双栈地基**：`DoubaoRegion` 类型 + dola.com API base 探测
2. **凭证多账号化**：`doubao-auth.ts` 的 dpapi 按 accountId 隔离
3. **账户池纯逻辑**：`doubao-pool.ts`（exclusionOf / rankPool / pickAccount）
4. **账户池 store**：`doubao-pool-store.ts`
5. **failover 路由**：`doubao-upstream.ts` 请求时选号 + 失败换号
6. **UI**：账户池卡片
7. build + 验证 + 提交

## 关键风险

- **dola.com 的 API 结构与 doubao.com 是否一致**：需先探明（登录、模型目录、计费接口）
- **DPAPI 多文件**：每个账号一个 dpapi 文件，文件名含 accountId
- **向后兼容**：现有单账号的 `doubao-credentials-browser.dpapi` 要能迁移成「默认账号」

## 国际区（dola.com）扩展点（已预留接口）

当前实现**只做国内区（doubao.com）**，但已为国际区预留了清晰的扩展点：

### 已预留的接口

| 位置 | 现状 | 扩展方式 |
|---|---|---|
| `DoubaoPoolAccount` | 无 region 字段 | 加 `region: 'cn' \| 'global'` |
| `doubao-auth.ts` 的 `browserCachePath(accountId)` | 单区域文件名 | 文件名加 region 前缀：`doubao-credentials-browser-<region>-<accountId>.dpapi` |
| `doubao-auth-browser.ts` 的 `browserProfileDir(accountId)` | 单区域 profile | 加 region 参数，profile 目录隔离 |
| `doubao-upstream.ts` 的 `CHAT_ENDPOINT` | 硬编码 doubao.com | 改为按 region 解析 API base |
| `doubao-catalog.ts` | doubao.com 目录 | dola.com 目录需要单独探测（`/api/v1/models` 已确认存在） |
| `doubao-pool-runtime.ts` | region-agnostic 选号 | 加 region 维度（每个 region 独立池） |

### 扩展步骤（未来）

1. 探明 dola.com 的登录 API + 模型目录 API（需国际账号登录态）
2. 定义 `DoubaoRegion = 'cn' | 'global'`
3. 凭证/profile/池全部加 region 维度
4. `streamChat` 按账号的 region 选 API base
5. UI 加 region 切换

### 为什么现在不做

dola.com 的 API 结构需要登录态才能探明，且与 doubao.com 的差异未知。
国内区账户池是完整可交付、可验证的功能；国际区是在此基础上的增量，
接口已预留，随时可扩展。

