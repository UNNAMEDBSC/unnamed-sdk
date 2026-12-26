# @unnamed/shield-sdk

UNNAMED 隐私交易 SDK（BSC 主网）：任何 BSC 代币隐私买/卖，持仓与盈亏无名。
价格公开，持仓无名。单笔金额/时间公开，不承诺隐藏金额。

## 安装
```bash
npm i @unnamed/shield-sdk   # 发布前可用本地路径 / git 依赖
```

## 快速开始（查价已上线，免 key）
```js
import { UnnamedClient, parseUnits, formatUnits, deepLink } from '@unnamed/shield-sdk';
const c = new UnnamedClient(); // https://relay.unnamed.meme
const q = await c.quote({ token: '0x55d3…7955', side: 'buy', amountWei: parseUnits('0.01') });
console.log(formatUnits(q.estimatedOutWei, q.decimals), q.symbol, q.route);
// 最快接入：按钮深链到官网自托管交易页
location.href = deepLink({ token, amount: '0.01', ref: 'your-terminal' });
```

## 存款 / 隐私买 / 卖 / 提现
证明在用户设备生成，票据秘密不出设备；中继只付 gas 广播，改不了证明绑定的参数。
```js
await c.deposit({ signer: window.ethereum, from, amountWei: parseUnits('0.04'), ownerId, blinding });
await c.buy({ prover, token, amountWei: parseUnits('0.01') });   // quote→证明→中继
await c.sell({ prover, token, amountWei: tokenWei });
await c.withdraw({ prover, amountWei: parseUnits('0.01'), recipient }); // 任意地址，免费
```
费率：存/提免费，买卖 1%（50% 回购销毁 / 10% 中继 / 40% 运营，链上桶口径）。

**prover 适配器（当前状态，如实说明）**：本包 v0.1 已实现查价、存款交易构造、
买卖/提现编排与中继提交、载荷校验；ZK 证明生成（票据树、Poseidon、Groth16
电路资产）目前在开源前端 `unnamed-frontend` 的 note core 里，尚未抽进本包。
接入方现在可走深链（半天）或用查价 API 自建卡片；嵌入式证明适配器是下一步，
接口已定版（见 `src/index.d.ts` 的 `ProverAdapter`），抽取后接入代码不用改。
票据秘密必须在发交易前落盘加密存储，凭证丢失 = 资金不可恢复。

## 文档与示例
- 终端接入文档：`docs/终端接入.md`
- Demo 页：`examples/demo.html`（本地起静态服务打开；只查价，不动资金）
- Node 查价：`npm run demo:quote`
- 测试：`npm test`
