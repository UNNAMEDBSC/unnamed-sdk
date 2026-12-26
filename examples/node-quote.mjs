import { UnnamedClient, parseUnits, formatUnits, deepLink } from '../src/index.js';
const c = new UnnamedClient();
const USDT = '0x55d398326f99059ff775485246999027b3197955';
console.log('health', await c.health());
const q = await c.quote({ token: USDT, side: 'buy', amountWei: parseUnits('0.01') });
console.log(`0.01 BNB -> ~${formatUnits(q.estimatedOutWei, q.decimals)} ${q.symbol} via ${q.route} (channel ${q.channelId}), fee ${formatUnits(q.serviceFeeWei)} BNB`);
console.log('pool', await c.poolStats());
console.log('deep link', deepLink({ token: USDT, amount: '0.01', ref: 'terminal-demo' }));
