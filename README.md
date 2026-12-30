# @unnamed/shield-sdk

UNNAMED 隐私交易 SDK（BSC 主网）：任何 BSC 代币隐私买/卖，持仓不公开。
价格公开，持仓不公开。单笔金额/时间公开，不承诺隐藏金额。

## 安装
```bash
npm i @unnamed/shield-sdk snarkjs   # 发布前可用本地路径 / git 依赖；snarkjs 仅本地证明需要
```

## 三档接入（由浅到深）
1. **深链**：按钮跳官网自托管交易页，半天上线。
2. **API**：只读查价/池子接口自建卡片 + 深链完成交易，免 key。
3. **SDK**：本包内完成存/买/卖/提，证明在用户设备本地生成。

```js
import { UnnamedClient, createProver, parseUnits, formatUnits, deepLink } from '@unnamed/shield-sdk';
const c = new UnnamedClient(); // https://relay.unnamed.meme
const q = await c.quote({ token: '0x55d3…7955', side: 'buy', amountWei: parseUnits('0.01') });
console.log(formatUnits(q.estimatedOutWei, q.decimals), q.symbol, q.route);
// 最快接入：按钮深链到官网自托管交易页
location.href = deepLink({ token, amount: '0.01', ref: 'your-terminal' });
```

## 存款 / 隐私买 / 卖 / 提现（SDK 档）
证明在用户设备生成，票据秘密不出设备；中继只付 gas 广播，改不了证明绑定的参数。
```js
const prover = createProver({ client: c, noteStore, routerAddress: SHIELD_ROUTER });
await c.deposit({ signer: window.ethereum, from, amountWei: parseUnits('0.04'), ownerId, blinding });
await c.buy({ prover, token, amountWei: parseUnits('0.01') });   // 报价→同步票据树→本地证明→中继
await c.sell({ prover, token, amountWei: tokenWei });
await c.withdraw({ prover, amountWei: parseUnits('0.01'), recipient }); // 任意地址，免费
```
费率：存/提免费，买卖 1% 不叠加（链上拆分 50% 回购销毁 / 10% 中继 / 40% 运营桶，
含返佣口径 50/10/20/20 以 `/v1/config` 为准）。

**prover 适配层（v0.2.0）**：ZK 证明生成已从开源前端 note core 抽入本包——
Poseidon2、Merkle 票据树、spend/withdraw 电路输入、wasm/zkey 加载
（`.gz` 解压 + SHA-256 校验 + Cache Storage，无 `DecompressionStream` 回退原始文件）、
`/v1/notes/leaves` 票据树同步。Safari < 16.4 不能本地证明，
用 `detectProverSupport()` 检测并降级深链。单票据花费（无覆盖票据时拒绝证明）；
屏蔽转账/固定面额/发射台等独立池子不在本包内。票据秘密必须在发交易前
加密落盘，凭证丢失 = 资金不可恢复；`noteStore` 由接入方实现。
网站/SDK 为自托管（服务器不知持仓）；Telegram bot 为托管（服务器知账目），
两者口径不得混写。Groth16 证明层不是抗量子方案。

## 文档与示例
- 证明适配层：`docs/证明适配层.md`
- 终端接入文档：`docs/终端接入.md`
- 离线 mock 证明示例：`npm run demo:prover`（不联网、产物非有效证明）
- Demo 页：`examples/demo.html`（本地起静态服务打开；只查价，不动资金）
- Node 查价：`npm run demo:quote`
- 测试：`npm test`（mock 证明器 + 接口形状，不花真钱）
