# Redline Regression Gate（红测→修复→绿测→真机）

## 强制顺序
1. 红测：先新增/调整测试，稳定复现问题（必须先失败）
2. 修复：仅改唯一真源
3. 绿测：同一测试转绿，防回归
4. 真机：仅做最终验收，不作为唯一验证手段

## 本地 daemon-mirror 回放 harness（已退役）
- 旧 Node daemon `daemon-mirror-lab.ts` 与证据生成链已随 #244 退役，依赖 gitignored 回放证据的 `terminal-buffer-replay.evidence.test.ts` 只会静默 skip，已删除。
- 当前 L2 实证：`pnpm run verify:empirical`（verify-zterm real daemon-lite + isolated tmux）；L5 证据新鲜度：`pnpm run verify:l5`（缺证据/证据过期 fail）。

## 4 条核心红线（必跑）
1. tab 持久化：`src/lib/open-tab-persistence.test.ts`
2. tab 恢复一致性：`src/lib/open-tab-restore.test.ts`
3. buffer-sync drop 门禁：`src/contexts/session-context-transport-runtime.test.ts`
4. 输入到达→本地刷新：`src/lib/session-render-gate.test.ts`

## 执行命令
```bash
pnpm test:redline:fast   # 开发阶段快速门禁
pnpm test:redline        # 提交前完整门禁
```

## CI 要求
- CI 必须执行 `pnpm test:redline`
- 任一 redline 失败，禁止发布 APK / 更新包
