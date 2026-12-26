import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UnnamedClient, parseUnits, formatUnits, deepLink, buildDepositCalldata, validateTradePayload } from '../src/index.js';

const USDT = '0x55d398326f99059ff775485246999027b3197955';
const mockFetch = (routes) => async (url, init) => {
  const path = new URL(url).pathname + new URL(url).search;
  for (const [k, v] of Object.entries(routes))
    if (path.startsWith(k)) return { ok: v.status ? v.status < 400 : true, status: v.status || 200, json: async () => v.body };
  return { ok: false, status: 404, json: async () => ({ error: 'not found', code: 'NOT_FOUND' }) };
};

test('parse/format units, no floats', () => {
  assert.equal(parseUnits('0.01'), 10000000000000000n);
  assert.equal(formatUnits(4574112965634529577n), '4.574112965634529577');
  assert.throws(() => parseUnits('1e-2')); assert.throws(() => parseUnits('-1'));
});
test('deep link + deposit calldata', () => {
  assert.match(deepLink({ token: USDT, amount: '0.01', ref: 'gmgn' }), /unnamed\.meme\/#\/trade\?action=buy&token=0x55d3/);
  const cd = buildDepositCalldata(1n, 2n);
  assert.equal(cd.length, 10 + 128); assert.ok(cd.startsWith('0xe2bbb158'));
});
test('quote validation + passthrough', async () => {
  const c = new UnnamedClient({ fetchImpl: mockFetch({ '/v1/quote': { body: { symbol: 'USDT', extraData: '0x', estimatedOutWei: '1' } } }) });
  const q = await c.quote({ token: USDT, amountWei: parseUnits('0.01') });
  assert.equal(q.symbol, 'USDT');
  assert.throws(() => c.quote({ token: 'bad', amountWei: 1n }));
});
test('trade requires prover, checks extraData', async () => {
  const c = new UnnamedClient({ fetchImpl: mockFetch({
    '/v1/quote': { body: { extraData: '0xabcd' } },
    '/relay/trade': { body: { txHash: '0xabc' } } }) });
  await assert.rejects(() => c.buy({ token: USDT, amountWei: 1n }), /prover adapter/);
  const bad = { proveTrade: async () => ({ proof: Array(16).fill('1'), publicSignals: Array(10).fill('1'),
    token: USDT, minAmountOut: '1', outOwnerId: '1', outBlinding: '1', extraData: '0x' }) };
  await assert.rejects(() => c.buy({ prover: bad, token: USDT, amountWei: 1n }), /extraData mismatch/);
  const good = { proveTrade: async () => ({ ...await bad.proveTrade(), extraData: '0xabcd' }) };
  assert.equal((await c.buy({ prover: good, token: USDT, amountWei: 1n })).txHash, '0xabc');
});
test('payload validation + deposit signer', async () => {
  assert.throws(() => validateTradePayload({ proof: ['1'] }));
  const c = new UnnamedClient({ fetchImpl: mockFetch({}) });
  let sent; const signer = { request: async ({ params }) => { sent = params[0]; return '0xhash'; } };
  assert.equal(await c.deposit({ signer, amountWei: parseUnits('0.01'), ownerId: 1n, blinding: 2n }), '0xhash');
  assert.equal(sent.value, '0x2386f26fc10000');
  await assert.rejects(() => c.withdraw({ amountWei: 1n, recipient: USDT }), /prover adapter/);
});
test('error mapping retryable', async () => {
  const c = new UnnamedClient({ fetchImpl: mockFetch({ '/v1/health': { status: 429, body: { error: 'slow', code: 'RATE_LIMITED' } } }) });
  await assert.rejects(() => c.health(), (e) => e.code === 'RATE_LIMITED' && e.retryable);
});
