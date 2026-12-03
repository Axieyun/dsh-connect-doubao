import { defineConfig } from 'vitest/config'

// Scope the suite to this plugin's own tests. Without an explicit include,
// vitest walks the whole tree and picks up the locally cloned marketplace
// repo (awesome-dsh-plugin/, gitignored) whose node:test scripts and missing
// js-yaml dependency are not ours to run — they failed the release gate.
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // Isolate the persisted risk-control circuit and throttle from the real
    // account; see tests/setup-env.ts for why.
    setupFiles: ['tests/setup-env.ts'],
    exclude: ['**/node_modules/**', '**/lib/**', 'awesome-dsh-plugin/**', '.pr/**'],
    // 默认 5s 对会起本地 shim / 走 DPAPI / 发真实请求的用例不够：在慢盘或
    // 慢网络上它们稳定超时，而不是断言失败（实测放宽到 20s 后 11/11 通过）。
    // 这是环境预算，不是把断言放水 —— 断言本身没有变化。
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
})
