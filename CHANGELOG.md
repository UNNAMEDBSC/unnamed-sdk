# Changelog

## 0.2.0 — 2026-12-30

- 证明适配层抽入本包：Poseidon2、Merkle 票据树、spend/withdraw
  电路输入构造，证明在用户设备本地生成，票据秘密不出设备。
- wasm/zkey 加载：优先 `.gz` + `DecompressionStream` 解压，
  SHA-256 校验后写入 Cache Storage；无 manifest / 无解压 API /
  校验失败时回退原始文件，原始文件校验失败拒绝证明。
- `/v1/notes/leaves` 票据树同步：分页拉取、连续性校验，
  可选链上 `nextIndex`/`currentRoot` 锚点校验。
- `detectProverSupport()`：Safari < 16.4 不能本地证明，
  返回深链降级建议。
- 子路径导出：`./prover`、`./artifacts`、`./shield-notes`；
  `snarkjs` 为可选 peer 依赖，仅本地证明需要。
- 边界：单票据花费（无覆盖票据时拒绝证明）；屏蔽转账 /
  固定面额 / 发射台等独立池子不在本包内；加密 `noteStore`
  由接入方实现，凭证丢失 = 资金不可恢复。
- 测试 18/18（mock 证明器 + 接口形状 + 加载策略）；
  真 wasm/zkey 本地证明已跑通（spend / withdraw，不上链）。

## 0.1.0 — 2026-12-26

- 首版：查价、存款、隐私买/卖、提现客户端与深链；
  证明生成未抽入（需接入方自备 prover）。
