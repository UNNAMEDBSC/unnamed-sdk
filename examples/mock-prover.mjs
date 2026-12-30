// Offline example: prover adapter shape with a MOCK groth16.
// No network, no wallet, no real proof — shows the wiring only.
// Real use: install snarkjs, drop groth16/loadArtifactsImpl/fetchPage
// mocks, pass a real UnnamedClient + an encrypted note store.
// Run: node examples/mock-prover.mjs
import {
  createProver, createMemoryNoteStore, makeDepositNote,
  parseUnits, formatUnits, SHIELD_ROUTER,
} from '../src/index.js';

const USDT = '0x55d398326f99059ff775485246999027b3197955';
const ME = '0x1111111111111111111111111111111111111111';

// A note as it would exist after a 0.04 BNB deposit + tree sync.
const note = makeDepositNote({
  routerAddress: SHIELD_ROUTER, depositor: ME,
  amountWei: parseUnits('0.04'), originSalt: 123456789n,
});
note.index = 0;
note.status = 'unspent';
const leaves = [note.commitment, '111', '222'];

const mockGroth16 = {
  fullProve: async (input) => ({
    proof: {},
    publicSignals: input.tradeParamsHash
      ? [input.root, input.nullifierHash, input.assetInId, input.amountX,
         input.changeCommitment, input.outOriginCommit, input.tradeParamsHash,
         input.assetOutId, input.channelId, input.routeHash]
      : [input.root, input.nullifierHash, input.recipient, input.amountW,
         input.changeCommitment, input.assetId],
  }),
  exportSolidityCallData: async (_p, ps) =>
    JSON.stringify([Array(4).fill('1'), Array(8).fill('2'), Array(4).fill('3'), ps]).slice(1, -1),
};

const store = createMemoryNoteStore([note]); // tests/examples only
const prover = createProver({
  noteStore: store,
  routerAddress: SHIELD_ROUTER,
  fetchPage: async (from, limit) => ({
    leaves: leaves.slice(from, from + limit), fromIndex: from, nextIndex: leaves.length,
  }),
  groth16: mockGroth16,
  loadArtifactsImpl: async () => [new Uint8Array([1]), new Uint8Array([2])],
});

console.log('support:', prover.support());
const { nextIndex, root } = await prover.syncTree();
console.log(`tree synced: ${nextIndex} leaves, root=${root.toString().slice(0, 18)}…`);

const buy = await prover.proveTrade({
  quote: { channelId: 1, extraData: '0x', minAmountOutWei: '1000' },
  token: USDT, side: 'buy', amountWei: parseUnits('0.01'),
});
console.log(`proveTrade ok: proof[${buy.proof.length}] signals[${buy.publicSignals.length}] ` +
  `change=${formatUnits(buy.changeNote.amount)} BNB pendingPersisted=${store.state.pending.length === 1}`);

const wd = await prover.proveWithdraw({
  amountWei: parseUnits('0.015'), recipient: ME,
});
console.log(`proveWithdraw ok: proof[${wd.proof.length}] signals[${wd.publicSignals.length}] ` +
  `amountW=${formatUnits(wd.amountW)} BNB change=${formatUnits(wd.changeNote.amount)} BNB`);
console.log('mock only — payloads above are NOT valid on-chain proofs');
