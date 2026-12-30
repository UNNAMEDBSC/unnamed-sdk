// Prover adapter layer: spend (trade) / withdraw proof generation on
// the user's device, extracted from the frontend ShieldRouter flow
// (src/adapters/shieldRouter.ts proveMulti + freshTree) and wired to
// the SDK's ProverAdapter interface (proveTrade / proveWithdraw).
//
// What runs where: circuit-input building (shield-notes.js), artifact
// loading (artifacts.js) and Groth16 proving (snarkjs, peer dependency
// supplied by the integrator) all run locally. Note secrets never
// leave the device; only { proof, publicSignals, ... } payloads are
// returned for relayer submission. Single-note spends only in this
// version: if no single note covers the amount, proving refuses
// (the website additionally splits across notes — not extracted yet).
import { loadArtifacts, releaseArtifactMemory, detectProverSupport } from './artifacts.js';
import {
  ShieldMerkleTree, buildTradeInput, buildWithdrawInput, FIELD_R,
} from './shield-notes.js';
import { keccak256Hex } from './keccak.js';
import { ownerId, randomField } from './poseidon2.js';

export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
export const DEFAULT_CIRCUITS = {
  spendWasmUrl: 'https://unnamed.meme/circuits/spend_split_multi.wasm',
  spendZkeyUrl: 'https://unnamed.meme/circuits/spend_multi_groth16_final.zkey',
  withdrawWasmUrl: 'https://unnamed.meme/circuits/withdraw_multi.wasm',
  withdrawZkeyUrl: 'https://unnamed.meme/circuits/withdraw_multi_groth16_final.zkey',
};

export class ProverError extends Error {
  constructor(message, code = 'PROVER_ERROR') {
    super(message); this.name = 'ProverError'; this.code = code;
  }
}

// ---- note-tree sync: GET /v1/notes/leaves?fromIndex=&limit= --------------
// Tolerated page shapes (server is the source of truth; be liberal):
//   { leaves: ["<dec>", ...], fromIndex?, nextIndex?|total?, root?|currentRoot? }
//   { leaves: [{ index, commitment|leaf }, ...], ... }
//   ["<dec>", ...]                       (bare array)
// Leaves must be contiguous from fromIndex; gaps throw instead of
// silently building a wrong tree.
export function parseLeavesPage(page, fromIndex = 0) {
  const raw = Array.isArray(page) ? page : page?.leaves;
  if (!Array.isArray(raw))
    throw new ProverError('leaves response has no leaves array', 'LEAVES_SHAPE');
  const leaves = raw.map((item, i) => {
    if (item != null && typeof item === 'object') {
      const idx = item.index ?? item.leafIndex;
      if (idx != null && Number(idx) !== fromIndex + i)
        throw new ProverError(
          `leaf index gap: expected ${fromIndex + i}, got ${idx}`, 'LEAVES_GAP');
      const v = item.commitment ?? item.leaf ?? item.value;
      if (v == null) throw new ProverError('leaf object has no commitment', 'LEAVES_SHAPE');
      return BigInt(v);
    }
    return BigInt(item);
  });
  const total = Array.isArray(page) ? null : page.nextIndex ?? page.total ?? page.leafCount ?? null;
  const root = Array.isArray(page) ? null : page.root ?? page.currentRoot ?? null;
  return {
    leaves,
    fromIndex: Array.isArray(page) ? fromIndex : page.fromIndex ?? fromIndex,
    total: total == null ? null : Number(total),
    root: root == null ? null : BigInt(root),
  };
}

/**
 * Sync the full note tree by paging /v1/notes/leaves.
 * fetchPage(fromIndex, limit) -> page (see parseLeavesPage shapes);
 * or pass an UnnamedClient as `client` (uses client.leaves).
 * Optional integrity anchors: expectedNextIndex / expectedRoot
 * (e.g. read from chain currentRoot()/nextIndex()) — when given,
 * a mismatch throws, so a lying/stale leaf source cannot pass.
 * Returns { tree, leaves, nextIndex, root }.
 */
export async function syncNoteTree({
  client, fetchPage, pageSize = 1000, expectedNextIndex, expectedRoot, maxPages = 10000,
} = {}) {
  const fetchFn = fetchPage ?? (client ? (f, l) => client.leaves(f, l) : null);
  if (!fetchFn) throw new ProverError('syncNoteTree needs client or fetchPage', 'MISSING_SOURCE');
  const leaves = [];
  let total = expectedNextIndex ?? null;
  let serverRoot = null;
  for (let page = 0; page < maxPages; page++) {
    const parsed = parseLeavesPage(await fetchFn(leaves.length, pageSize), leaves.length);
    if (parsed.fromIndex !== leaves.length)
      throw new ProverError(
        `leaves page starts at ${parsed.fromIndex}, expected ${leaves.length}`, 'LEAVES_GAP');
    leaves.push(...parsed.leaves);
    if (parsed.total != null && expectedNextIndex == null) total = parsed.total;
    if (parsed.root != null) serverRoot = parsed.root;
    if (total != null && leaves.length >= total) break;
    if (parsed.leaves.length < pageSize) break; // short page = end (no total given)
    if (parsed.leaves.length === 0) break;
  }
  if (total != null && leaves.length !== total)
    throw new ProverError(
      `Leaf list incomplete (${leaves.length}/${total}) — source still syncing, retry`, 'LEAVES_INCOMPLETE');
  const tree = new ShieldMerkleTree(leaves);
  const root = tree.root();
  const wantRoot = expectedRoot != null ? BigInt(expectedRoot) : serverRoot;
  if (wantRoot != null && root !== wantRoot)
    throw new ProverError(
      'Local Merkle root does not match expected root — data source out of sync, retry', 'ROOT_MISMATCH');
  return { tree, leaves, nextIndex: leaves.length, root };
}

/** In-memory note store for tests/examples ONLY. Production integrators
 *  must persist notes + pending ops encrypted on the user's device
 *  (credential loss = funds unrecoverable). */
export function createMemoryNoteStore(initialNotes = []) {
  const state = { notes: [...initialNotes], pending: [] };
  return {
    state,
    listNotes: () => state.notes,
    savePending: async (op) => { state.pending.push(op); },
    flush: async () => {},
  };
}

const isZeroAddr = (a) => !a || a.toLowerCase() === ZERO_ADDRESS;

/**
 * createProver({
 *   client,            // UnnamedClient (leaves sync) — or fetchPage
 *   fetchPage,         // (fromIndex, limit) => Promise<page>
 *   noteStore,         // { listNotes(), savePending(op), flush?() } (required
 *                      //  unless onPending is passed per call)
 *   circuits,          // artifact URLs (default DEFAULT_CIRCUITS)
 *   groth16,           // injected snarkjs groth16 (tests / bundlers)
 *   snarkjsLoader,     // () => Promise<snarkjs> (default: import('snarkjs'))
 *   loadArtifactsImpl, // injected artifact loader (tests)
 *   getPoolState,      // () => Promise<{nextIndex, currentRoot}> chain anchor
 *   chainId, routerAddress, pageSize,
 * }) -> { proveTrade, proveSpend, proveWithdraw, proveCircuit, syncTree, support }
 */
export function createProver(opts = {}) {
  const circuits = { ...DEFAULT_CIRCUITS, ...(opts.circuits ?? {}) };
  const chainId = opts.chainId ?? 56;
  const routerAddress = opts.routerAddress?.toLowerCase() ?? null;

  async function groth16() {
    if (opts.groth16) return opts.groth16;
    const loader = opts.snarkjsLoader ?? (() => import('snarkjs'));
    let snarkjs;
    try {
      snarkjs = await loader();
    } catch {
      throw new ProverError(
        'snarkjs not available: install the snarkjs peer dependency or inject groth16',
        'MISSING_SNARKJS');
    }
    return snarkjs.groth16 ?? snarkjs.default?.groth16;
  }

  async function proveCircuit(kind, input, onProgress) {
    const support = detectProverSupport();
    if (!support.supported && !opts.groth16)
      throw new ProverError(
        `Local proving unsupported here (${support.reasons.join('; ')}). ` +
        'Degrade to the deep link instead of attempting a proof.',
        'UNSUPPORTED_ENV');
    const requests = kind === 'spend'
      ? [{ url: circuits.spendWasmUrl, label: 'trade wasm' },
         { url: circuits.spendZkeyUrl, label: 'trade zkey' }]
      : [{ url: circuits.withdrawWasmUrl, label: 'withdraw wasm' },
         { url: circuits.withdrawZkeyUrl, label: 'withdraw zkey' }];
    const load = opts.loadArtifactsImpl ?? ((reqs) => loadArtifacts(reqs, { onProgress }));
    const [wasm, zkey] = await load(requests);
    onProgress?.('Generating ZK proof locally…', null);
    const g = await groth16();
    let proof, publicSignals;
    try {
      ({ proof, publicSignals } = await g.fullProve(input, wasm, zkey));
    } finally {
      if (!opts.loadArtifactsImpl) releaseArtifactMemory(requests.map((r) => r.url));
    }
    const calldata = await g.exportSolidityCallData(proof, publicSignals);
    const parsed = JSON.parse('[' + calldata + ']');
    // exportSolidityCallData returns 0x-hex words; the relayer payload
    // (and SDK validators) use decimal strings — normalize here.
    const dec = (v) => BigInt(v).toString();
    return {
      proof16: [...parsed[0], ...parsed[1], ...parsed[2]].map(dec),
      publicSignals: parsed[3].map(dec),
    };
  }

  async function syncTree() {
    let expectedNextIndex, expectedRoot;
    if (opts.getPoolState) {
      const st = await opts.getPoolState();
      expectedNextIndex = st.nextIndex;
      expectedRoot = st.currentRoot ?? st.root;
    }
    return syncNoteTree({
      client: opts.client, fetchPage: opts.fetchPage,
      pageSize: opts.pageSize, expectedNextIndex, expectedRoot,
    });
  }

  function pickNote(token, amountWei) {
    const want = token ? token.toLowerCase() : null;
    const notes = opts.noteStore?.listNotes?.() ?? [];
    return notes
      .filter((n) =>
        (n.chainId ?? 56) === chainId &&
        (!routerAddress || n.routerAddress === routerAddress) &&
        n.status === 'unspent' && n.index != null &&
        (n.token ?? null) === want && BigInt(n.amount) >= amountWei)
      .sort((a, b) => (BigInt(a.amount) < BigInt(b.amount) ? -1 : 1))[0] ?? null;
  }

  // Persist change/output secrets BEFORE proving/submitting; abort if
  // storage fails. Without a store (or per-call onPending) we refuse:
  // submitting first and saving later can strand the output note.
  async function persistPending(op, onPending) {
    if (onPending) { await onPending(op); return; }
    if (opts.noteStore?.savePending) {
      await opts.noteStore.savePending(op);
      await opts.noteStore.flush?.();
      return;
    }
    throw new ProverError(
      'noteStore.savePending (or onPending) required: output/change secrets ' +
      'must be persisted before the proof is submitted', 'MISSING_NOTE_STORE');
  }

  function checkSignals(built, got, kind) {
    const want = built.publicSignals.map(String);
    if (got.length !== want.length || got.some((v, i) => v !== want[i]))
      throw new ProverError(
        `${kind} circuit public signals do not match the built input ` +
        '(artifact / circuit mismatch — refusing to submit)', 'SIGNAL_MISMATCH');
  }

  /** ProverAdapter.proveTrade. quote: SDK /v1/quote response
   *  (channelId, extraData, minAmountOutWei). Returns the relayer
   *  payload plus { pending, changeNote, outTemplate, spentNoteId }
   *  for local bookkeeping (stripped before submission by the client). */
  async function proveTrade({ quote, token, side = 'buy', amountWei, note, onProgress, onPending, tokenSymbol, tokenDecimals } = {}) {
    if (!quote || quote.channelId == null)
      throw new ProverError('quote with channelId required', 'MISSING_QUOTE');
    const amountX = BigInt(amountWei);
    const isBuy = side === 'buy';
    const spent = note ?? pickNote(isBuy ? null : token, amountX);
    if (!spent)
      throw new ProverError(
        `No single ${isBuy ? 'Shielded BNB' : 'token'} note covers this amount ` +
        '(single-note spend; deposit more or reduce the amount)', 'NO_NOTE');
    const minAmountOut = quote.minAmountOutWei != null
      ? BigInt(quote.minAmountOutWei)
      : (BigInt(quote.estimatedOutWei) * 9500n) / 10000n;
    if (minAmountOut <= 0n) throw new ProverError('quote minAmountOut is zero', 'BAD_QUOTE');
    const extraData = quote.extraData ?? '0x';
    const routeHash = BigInt(keccak256Hex(extraData)) % FIELD_R;
    onProgress?.('Syncing note tree…', null);
    const { tree } = await syncTree();
    const built = buildTradeInput({
      note: spent, tree, amountX,
      tokenOut: isBuy ? token : null,
      tokenOutSymbol: isBuy ? tokenSymbol : undefined,
      tokenOutDecimals: isBuy ? tokenDecimals : undefined,
      channelId: BigInt(quote.channelId), routeHash, minAmountOut,
    });
    const pending = {
      id: built.changeNote.id + '-op', kind: 'trade', chainId,
      routerAddress: spent.routerAddress, createdAt: Date.now(),
      spentNoteId: spent.id, changeNote: built.changeNote,
      outTemplate: built.outTemplate, txHash: null,
    };
    await persistPending(pending, onPending);
    const { proof16, publicSignals } = await proveCircuit('spend', built.input, onProgress);
    checkSignals(built, publicSignals, 'spend');
    return {
      proof: proof16, publicSignals, token: token.toLowerCase(),
      minAmountOut: minAmountOut.toString(),
      outOwnerId: built.outOwnerId.toString(),
      outBlinding: built.outBlinding.toString(),
      extraData,
      pending, changeNote: built.changeNote,
      outTemplate: built.outTemplate, spentNoteId: spent.id,
    };
  }

  /** ProverAdapter.proveWithdraw. token: zero address = BNB. */
  async function proveWithdraw({ amountWei, recipient, token = ZERO_ADDRESS, note, onProgress, onPending } = {}) {
    const amountW = BigInt(amountWei);
    const noteToken = isZeroAddr(token) ? null : token.toLowerCase();
    const spent = note ?? pickNote(noteToken, amountW);
    if (!spent)
      throw new ProverError('No single note covers this withdrawal amount', 'NO_NOTE');
    onProgress?.('Syncing note tree…', null);
    const { tree } = await syncTree();
    const built = buildWithdrawInput({ note: spent, tree, recipient, amountW });
    const pending = {
      id: spent.id + '-wd-' + Date.now().toString(36), kind: 'withdraw', chainId,
      routerAddress: spent.routerAddress, createdAt: Date.now(),
      spentNoteId: spent.id, changeNote: built.changeNote,
      outTemplate: null, txHash: null,
    };
    await persistPending(pending, onPending);
    const { proof16, publicSignals } = await proveCircuit('withdraw', built.input, onProgress);
    checkSignals(built, publicSignals, 'withdraw');
    return {
      proof: proof16, publicSignals, token: noteToken ?? ZERO_ADDRESS,
      recipient, amountW: amountW.toString(),
      pending, changeNote: built.changeNote, spentNoteId: spent.id,
    };
  }

  return {
    proveTrade,
    proveSpend: proveTrade, // circuit-name alias
    proveWithdraw,
    proveCircuit,
    syncTree,
    support: () => detectProverSupport(),
  };
}

export { makeDepositNote, finalizeOutNote, ShieldMerkleTree } from './shield-notes.js';
export { ownerId, randomField };
