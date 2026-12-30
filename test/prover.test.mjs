import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import {
  UnnamedClient, createProver, createMemoryNoteStore, syncNoteTree,
  parseLeavesPage, makeDepositNote, ShieldMerkleTree, EMPTY_ROOT,
  loadArtifacts, sha256Hex, detectProverSupport, safariVersion,
  keccak256Hex, ownerId, parseUnits, SHIELD_ROUTER, ZERO_ADDRESS,
} from '../src/index.js';

const USDT = '0x55d398326f99059ff775485246999027b3197955';
const DEPOSITOR = '0x1111111111111111111111111111111111111111';

test('keccak256 known vectors (Ethereum variant)', () => {
  assert.equal(keccak256Hex('0x'),
    '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
  assert.equal(keccak256Hex('0x616263'), // "abc"
    '0x4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45');
});

test('poseidon2 matches frontend note core values', () => {
  // Cross-checked against frontend-live src/lib/poseidon2.ts (identical).
  assert.equal(ownerId(1n).toString(),
    '36872411076211769270748202165304211250398023138711591150898220584871185085042');
});

test('merkle tree: empty root, path recomputes root', async () => {
  assert.equal(new ShieldMerkleTree([]).root(), EMPTY_ROOT);
  const { merkleHash } = await import('../src/poseidon2.js');
  const leaves = [11n, 22n, 33n, 44n, 55n];
  const tree = new ShieldMerkleTree(leaves);
  for (let i = 0; i < leaves.length; i++) {
    const { pathElements, pathIndices, root } = tree.path(i);
    assert.equal(pathElements.length, 20);
    let node = leaves[i];
    for (let l = 0; l < 20; l++)
      node = pathIndices[l] === 0n ? merkleHash(node, pathElements[l])
                                   : merkleHash(pathElements[l], node);
    assert.equal(node, root);
    assert.equal(root, tree.root());
  }
});

test('leaves page shapes: strings, objects, bare array, gap refusal', () => {
  assert.deepEqual(parseLeavesPage({ leaves: ['1', '2'], nextIndex: 2 }, 0).leaves, [1n, 2n]);
  assert.deepEqual(
    parseLeavesPage({ leaves: [{ index: 5, commitment: '9' }] }, 5).leaves, [9n]);
  assert.deepEqual(parseLeavesPage(['7'], 0).leaves, [7n]);
  assert.throws(() => parseLeavesPage({ leaves: [{ index: 3, commitment: '9' }] }, 0),
    /leaf index gap/);
  assert.throws(() => parseLeavesPage({ nope: true }, 0), /no leaves array/);
});

test('syncNoteTree paginates /v1/notes/leaves shape and checks root', async () => {
  const all = ['101', '202', '303', '404', '505'];
  const root = new ShieldMerkleTree(all.map(BigInt)).root();
  const calls = [];
  const fetchPage = async (fromIndex, limit) => {
    calls.push([fromIndex, limit]);
    return { leaves: all.slice(fromIndex, fromIndex + limit), fromIndex, nextIndex: all.length };
  };
  const { tree, nextIndex } = await syncNoteTree({
    fetchPage, pageSize: 2, expectedNextIndex: 5, expectedRoot: root,
  });
  assert.equal(nextIndex, 5);
  assert.equal(tree.root(), root);
  assert.deepEqual(calls, [[0, 2], [2, 2], [4, 2]]);
  await assert.rejects(
    () => syncNoteTree({ fetchPage, pageSize: 2, expectedRoot: 999n }), /root does not match/);
  await assert.rejects(
    () => syncNoteTree({ fetchPage, pageSize: 2, expectedNextIndex: 6 }), /incomplete/);
});

// ---- mock groth16: derives public signals from circuit input fields ----
const mockGroth16 = (order) => ({
  fullProve: async (input) => {
    order?.push('prove');
    const publicSignals = input.tradeParamsHash
      ? [input.root, input.nullifierHash, input.assetInId, input.amountX,
         input.changeCommitment, input.outOriginCommit, input.tradeParamsHash,
         input.assetOutId, input.channelId, input.routeHash]
      : [input.root, input.nullifierHash, input.recipient, input.amountW,
         input.changeCommitment, input.assetId];
    return { proof: {}, publicSignals };
  },
  exportSolidityCallData: async (_proof, publicSignals) =>
    JSON.stringify([
      Array(4).fill('1'), Array(8).fill('2'), Array(4).fill('3'), publicSignals,
    ]).slice(1, -1),
});

function fixture(order) {
  const note = makeDepositNote({
    routerAddress: SHIELD_ROUTER, depositor: DEPOSITOR,
    amountWei: parseUnits('0.04'), originSalt: 424242n,
  });
  note.index = 0; note.status = 'unspent';
  const leaves = [note.commitment, '12345', '67890'];
  const store = createMemoryNoteStore([note]);
  const origSave = store.savePending;
  store.savePending = async (op) => { order?.push('persist'); return origSave(op); };
  const prover = createProver({
    noteStore: store,
    routerAddress: SHIELD_ROUTER,
    fetchPage: async (from, limit) => ({
      leaves: leaves.slice(from, from + limit), fromIndex: from, nextIndex: leaves.length,
    }),
    groth16: mockGroth16(order),
    loadArtifactsImpl: async () => [new Uint8Array([1]), new Uint8Array([2])],
  });
  return { note, store, prover };
}

test('proveTrade (mock prover): payload shape, pending persisted before proving', async () => {
  const order = [];
  const { store, prover } = fixture(order);
  const payload = await prover.proveTrade({
    quote: { channelId: 4, extraData: '0xabcd', minAmountOutWei: '999' },
    token: USDT, side: 'buy', amountWei: parseUnits('0.01'),
  });
  assert.equal(payload.proof.length, 16);
  assert.equal(payload.publicSignals.length, 10);
  assert.equal(payload.token, USDT);
  assert.equal(payload.minAmountOut, '999');
  assert.equal(payload.extraData, '0xabcd');
  assert.match(payload.outOwnerId, /^\d+$/);
  assert.deepEqual(order, ['persist', 'prove']); // secrets saved before proving
  assert.equal(store.state.pending.length, 1);
  assert.equal(store.state.pending[0].changeNote.amount, parseUnits('0.03').toString());
});

test('proveWithdraw (mock prover): BNB zero-token payload, 6 signals', async () => {
  const { prover } = fixture();
  const payload = await prover.proveWithdraw({
    amountWei: parseUnits('0.015'), recipient: DEPOSITOR,
  });
  assert.equal(payload.publicSignals.length, 6);
  assert.equal(payload.token, ZERO_ADDRESS);
  assert.equal(payload.amountW, parseUnits('0.015').toString());
  assert.equal(payload.changeNote.amount, parseUnits('0.025').toString());
});

test('client.trade/withdraw strip local secrets from relayer wire payload', async () => {
  const { prover } = fixture();
  const sent = [];
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname;
    if (path === '/v1/quote')
      return { ok: true, status: 200, json: async () => ({
        channelId: 1, extraData: '0x', minAmountOutWei: '5', estimatedOutWei: '6' }) };
    sent.push([path, JSON.parse(init.body)]);
    return { ok: true, status: 200, json: async () => ({ txHash: '0xabc' }) };
  };
  const c = new UnnamedClient({ fetchImpl });
  await c.buy({ prover, token: USDT, amountWei: parseUnits('0.01') });
  await c.withdraw({ prover, amountWei: parseUnits('0.01'), recipient: DEPOSITOR });
  const wire = JSON.stringify(sent);
  assert.ok(!wire.includes('ownerSecret'), 'note secret must never reach relayer');
  assert.ok(!wire.includes('pending') && !wire.includes('outTemplate'));
  assert.deepEqual(Object.keys(sent[0][1]).sort(),
    ['extraData', 'minAmountOut', 'outBlinding', 'outOwnerId', 'proof',
     'publicSignals', 'routerAddress', 'token']);
  assert.deepEqual(Object.keys(sent[1][1]).sort(),
    ['amountW', 'proof', 'publicSignals', 'recipient', 'routerAddress', 'token']);
});

test('prover refusals: no covering note, no note store, signal mismatch', async () => {
  const { prover } = fixture();
  await assert.rejects(() => prover.proveWithdraw({
    amountWei: parseUnits('1'), recipient: DEPOSITOR }), /No single note/);

  const { note: noteForNoStore } = fixture();
  const noStore = createProver({
    fetchPage: async () => ({ leaves: [noteForNoStore.commitment], nextIndex: 1 }),
    groth16: mockGroth16(), loadArtifactsImpl: async () => [new Uint8Array(), new Uint8Array()],
  });
  const { note } = fixture();
  await assert.rejects(() => noStore.proveWithdraw({
    amountWei: parseUnits('0.01'), recipient: DEPOSITOR, note: noteForNoStore }), /must be persisted/);

  const badSignals = createProver({
    noteStore: createMemoryNoteStore([note]), routerAddress: SHIELD_ROUTER,
    fetchPage: async (f, l) => ({ leaves: [note.commitment].slice(f, f + l), nextIndex: 1 }),
    groth16: {
      fullProve: async () => ({ proof: {}, publicSignals: Array(6).fill('0') }),
      exportSolidityCallData: async (_p, ps) =>
        JSON.stringify([Array(4).fill('1'), Array(8).fill('2'), Array(4).fill('3'), ps]).slice(1, -1),
    },
    loadArtifactsImpl: async () => [new Uint8Array(), new Uint8Array()],
  });
  await assert.rejects(() => badSignals.proveWithdraw({
    amountWei: parseUnits('0.01'), recipient: DEPOSITOR }), /do not match/);
});

// ---- artifact loading: .gz + manifest integrity + raw fallback ----
async function artifactFixture({ gzOk = true, rawOk = true } = {}) {
  const raw = new TextEncoder().encode('fake-wasm-bytes-'.repeat(64));
  const gz = new Uint8Array(gzipSync(raw));
  const manifest = { version: 1, files: { 'a.wasm': {
    rawBytes: raw.length, gzBytes: gz.length, sha256: await sha256Hex(raw) } } };
  const hits = [];
  const fetchImpl = async (url) => {
    hits.push(url);
    const body = url.endsWith('circuits-manifest.json') ? null
      : url.endsWith('.gz') ? (gzOk ? gz : new Uint8Array([0, 1, 2]))
      : (rawOk ? raw : new Uint8Array([9, 9, 9]));
    return {
      ok: true, status: 200,
      json: async () => manifest,
      arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length),
      body: null,
    };
  };
  return { raw, hits, fetchImpl };
}

test('loadArtifacts: .gz download + decompress + sha256 verify', async () => {
  const { raw, hits, fetchImpl } = await artifactFixture();
  const [bytes] = await loadArtifacts(
    [{ url: 'https://cdn.example/circuits/a.wasm', label: 'wasm' }],
    { fetchImpl, cachesImpl: null });
  assert.deepEqual(bytes, raw);
  assert.ok(hits.some((u) => u.endsWith('a.wasm.gz')));
});

test('loadArtifacts: corrupt .gz falls back to raw; corrupt raw is refused', async () => {
  const bad1 = await artifactFixture({ gzOk: false });
  const [bytes] = await loadArtifacts(
    [{ url: 'https://cdn2.example/circuits/a.wasm', label: 'wasm' }],
    { fetchImpl: bad1.fetchImpl, cachesImpl: null });
  assert.deepEqual(bytes, bad1.raw);

  // distinct host: artifact memory cache is keyed by absolute URL
  const bad2 = await artifactFixture({ gzOk: false, rawOk: false });
  await assert.rejects(() => loadArtifacts(
    [{ url: 'https://bad.example/circuits/a.wasm', label: 'wasm' }],
    { fetchImpl: bad2.fetchImpl, cachesImpl: null }), /integrity/);
});

test('Safari <16.4 detection and deeplink fallback; Chrome UA not Safari', () => {
  const safari163 = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_3 like Mac OS X) ' +
    'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.3 Mobile/15E148 Safari/604.1';
  const safari164 = safari163.replaceAll('16_3', '16_4').replaceAll('16.3', '16.4');
  const chrome = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
  assert.deepEqual(safariVersion(safari163), [16, 3]);
  assert.equal(safariVersion(chrome), null);
  const env = (ua) => ({
    navigator: { userAgent: ua }, WebAssembly: {}, crypto: globalThis.crypto,
    DecompressionStream: globalThis.DecompressionStream,
  });
  const old = detectProverSupport(env(safari163));
  assert.equal(old.supported, false);
  assert.equal(old.fallback, 'deeplink');
  assert.equal(detectProverSupport(env(safari164)).supported, true);
  assert.equal(detectProverSupport(env(chrome)).supported, true);
});
