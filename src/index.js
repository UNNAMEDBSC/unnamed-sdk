// @unnamed/shield-sdk — zero-dependency ESM client (snarkjs is an
// optional peer, only needed for local proving).
// Read/quote path talks to the live relay API. Write path orchestrates
// deposit (wallet-signed) and proof-bound trade/withdraw submission.
// Proof generation: createProver() in ./prover.js (extracted note core
// + artifact loader); a custom ProverAdapter can still be injected.

export const DEFAULT_BASE_URL = 'https://relay.unnamed.meme';
export const BSC_CHAIN_ID = 56;
export const SHIELD_ROUTER = '0x26c032bda064b5a96b21bd3db29266119adfb253';
export const SELECTORS = {
  deposit: '0xe2bbb158', // deposit(uint256,uint256)
  trade: '0xf404950d',
  withdraw: '0x5f65b9f2',
};

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
export const isAddress = (a) => typeof a === 'string' && ADDRESS_RE.test(a);

export class UnnamedError extends Error {
  constructor(message, { code = 'UNKNOWN', status = null, retryable = false } = {}) {
    super(message); this.name = 'UnnamedError'; this.code = code; this.status = status; this.retryable = retryable;
  }
}

/** Parse a decimal string into wei (bigint). No floats accepted. */
export function parseUnits(value, decimals = 18) {
  if (typeof value !== 'string' || !/^\d+(\.\d+)?$/.test(value.trim()))
    throw new UnnamedError(`invalid amount: ${value}`, { code: 'INVALID_AMOUNT' });
  const [whole, frac = ''] = value.trim().split('.');
  if (frac.length > decimals) throw new UnnamedError('too many decimal places', { code: 'INVALID_AMOUNT' });
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, '0') || '0');
}
export function formatUnits(wei, decimals = 18) {
  const v = BigInt(wei); const base = 10n ** BigInt(decimals);
  const whole = v / base; const frac = (v % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
}
const word = (v) => BigInt(v).toString(16).padStart(64, '0');

/** Calldata for ShieldRouter.deposit(ownerId, blinding). Value = amountWei. */
export function buildDepositCalldata(ownerId, blinding) {
  return SELECTORS.deposit + word(ownerId) + word(blinding);
}

/** Deep link into the self-custodial web app (fastest terminal integration). */
export function deepLink({ action = 'buy', token, amount, ref, site = 'https://unnamed.meme' } = {}) {
  if (token && !isAddress(token)) throw new UnnamedError('invalid token address', { code: 'INVALID_ADDRESS' });
  const q = new URLSearchParams({ action });
  if (token) q.set('token', token.toLowerCase());
  if (amount != null) q.set('amount', String(amount));
  if (ref) q.set('ref', String(ref));
  return `${site}/#/trade?${q}`;
}

export class UnnamedClient {
  constructor({ baseUrl = DEFAULT_BASE_URL, fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
    if (!fetchImpl) throw new UnnamedError('no fetch available (Node >=18 or pass fetchImpl)');
    this.baseUrl = baseUrl.replace(/\/+$/, ''); this.fetch = fetchImpl; this.timeoutMs = timeoutMs;
  }
  async #get(path) {
    const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), this.timeoutMs);
    try {
      const r = await this.fetch(this.baseUrl + path, { signal: ctrl.signal });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new UnnamedError(body.error || `HTTP ${r.status}`,
        { code: body.code || 'HTTP_ERROR', status: r.status, retryable: r.status === 429 || r.status >= 503 });
      return body;
    } finally { clearTimeout(t); }
  }
  async #post(path, payload) {
    const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), Math.max(this.timeoutMs, 60000));
    try {
      const r = await this.fetch(this.baseUrl + path, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload), signal: ctrl.signal,
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok || !body.txHash) throw new UnnamedError(body.error || `HTTP ${r.status}`,
        { code: body.code || 'RELAY_ERROR', status: r.status, retryable: r.status >= 503 });
      return body;
    } finally { clearTimeout(t); }
  }
  health() { return this.#get('/v1/health'); }
  config() { return this.#get('/v1/config'); }
  poolStats() { return this.#get('/v1/pool/stats'); }
  leaves(fromIndex = 0, limit = 1000) { return this.#get(`/v1/notes/leaves?fromIndex=${fromIndex}&limit=${limit}`); }

  /** Quote a private buy/sell. amountWei: bigint|string wei of input asset
   *  (BNB for buy, token for sell). Returns route, fee split, minOut and
   *  extraData which MUST be passed through unchanged into the proof. */
  quote({ token, side = 'buy', amountWei, slippageBps } = {}) {
    if (!isAddress(token)) throw new UnnamedError('invalid token address', { code: 'INVALID_ADDRESS' });
    if (!['buy', 'sell'].includes(side)) throw new UnnamedError('side must be buy|sell', { code: 'INVALID_REQUEST' });
    const amt = BigInt(amountWei);
    if (amt <= 0n) throw new UnnamedError('amount must be > 0', { code: 'INVALID_AMOUNT' });
    const q = new URLSearchParams({ token: token.toLowerCase(), side, amountInWei: amt.toString() });
    if (slippageBps != null) q.set('slippageBps', String(slippageBps));
    return this.#get(`/v1/quote?${q}`);
  }

  /** Deposit BNB into the privacy pool via the user's wallet.
   *  signer: EIP-1193 provider or { sendTransaction(tx) }.
   *  ownerId/blinding come from the note vault / prover adapter;
   *  the note secret MUST be persisted before this is called. */
  async deposit({ signer, from, amountWei, ownerId, blinding, router = SHIELD_ROUTER } = {}) {
    const amt = BigInt(amountWei);
    if (amt <= 0n) throw new UnnamedError('amount must be > 0', { code: 'INVALID_AMOUNT' });
    if (ownerId == null || blinding == null)
      throw new UnnamedError('ownerId and blinding required (from note vault)', { code: 'MISSING_NOTE' });
    const tx = { to: router, value: '0x' + amt.toString(16), data: buildDepositCalldata(ownerId, blinding) };
    if (from) tx.from = from;
    if (signer?.request) return signer.request({ method: 'eth_sendTransaction', params: [tx] });
    if (signer?.sendTransaction) return signer.sendTransaction({ ...tx, value: amt });
    throw new UnnamedError('signer must be EIP-1193 provider or {sendTransaction}', { code: 'MISSING_SIGNER' });
  }

  /** Submit a proof-bound trade/withdraw to the relayer (relayer pays gas,
   *  cannot alter proof-bound params). Payload shapes mirror the live
   *  frontend: POST /relay/trade | /relay/withdraw. */
  // Whitelist wire fields: prover results also carry local bookkeeping
  // (pending/changeNote/outTemplate with note secrets) which must
  // NEVER be sent to the relayer.
  submitTrade(payload) {
    validateTradePayload(payload);
    const { proof, publicSignals, token, minAmountOut, outOwnerId, outBlinding, extraData = '0x' } = payload;
    return this.#post('/relay/trade', { routerAddress: SHIELD_ROUTER, proof, publicSignals, token, minAmountOut, outOwnerId, outBlinding, extraData });
  }
  submitWithdraw(payload) {
    validateWithdrawPayload(payload);
    const { proof, publicSignals, token = '0x0000000000000000000000000000000000000000', recipient, amountW } = payload;
    return this.#post('/relay/withdraw', { routerAddress: SHIELD_ROUTER, proof, publicSignals, token, recipient, amountW });
  }

  /** Full private buy/sell: quote -> prover.proveTrade -> relayer submit.
   *  prover adapter interface: proveTrade({quote, token, side, amountWei})
   *    => { proof[16], publicSignals[10], token, minAmountOut, outOwnerId, outBlinding, extraData }
   *  The out-note secret must be persisted by the prover/vault BEFORE submit. */
  async trade({ prover, token, side = 'buy', amountWei, slippageBps } = {}) {
    if (!prover?.proveTrade) throw new UnnamedError(
      'prover adapter required: proof generation runs on the user device; see README', { code: 'MISSING_PROVER' });
    const quote = await this.quote({ token, side, amountWei, slippageBps });
    const payload = await prover.proveTrade({ quote, token: token.toLowerCase(), side, amountWei: BigInt(amountWei) });
    if ((payload.extraData ?? '0x') !== (quote.extraData ?? '0x'))
      throw new UnnamedError('extraData mismatch: quote route must pass through unchanged', { code: 'ROUTE_MISMATCH' });
    const res = await this.submitTrade(payload);
    return { ...res, quote };
  }
  buy(args) { return this.trade({ ...args, side: 'buy' }); }
  sell(args) { return this.trade({ ...args, side: 'sell' }); }

  /** Withdraw to any address (free). prover.proveWithdraw({amountWei, recipient, token})
   *    => { proof[16], publicSignals[6], token, recipient, amountW } */
  async withdraw({ prover, amountWei, recipient, token = '0x0000000000000000000000000000000000000000' } = {}) {
    if (!isAddress(recipient)) throw new UnnamedError('invalid recipient', { code: 'INVALID_ADDRESS' });
    if (!prover?.proveWithdraw) throw new UnnamedError('prover adapter required', { code: 'MISSING_PROVER' });
    const payload = await prover.proveWithdraw({ amountWei: BigInt(amountWei), recipient, token });
    return this.submitWithdraw(payload);
  }
}

const isDecArray = (a, n) => Array.isArray(a) && a.length === n && a.every((x) => /^\d+$/.test(String(x)));
export function validateTradePayload(p = {}) {
  if (!isDecArray(p.proof, 16)) throw new UnnamedError('proof must be 16 decimal strings', { code: 'INVALID_PROOF' });
  if (!isDecArray(p.publicSignals, 10)) throw new UnnamedError('publicSignals must be 10 decimal strings', { code: 'INVALID_PROOF' });
  if (!isAddress(p.token)) throw new UnnamedError('invalid token', { code: 'INVALID_ADDRESS' });
  for (const k of ['minAmountOut', 'outOwnerId', 'outBlinding'])
    if (p[k] == null || !/^\d+$/.test(String(p[k]))) throw new UnnamedError(`${k} required (decimal string)`, { code: 'INVALID_PROOF' });
  return true;
}
export function validateWithdrawPayload(p = {}) {
  if (!isDecArray(p.proof, 16)) throw new UnnamedError('proof must be 16 decimal strings', { code: 'INVALID_PROOF' });
  if (!isDecArray(p.publicSignals, 6)) throw new UnnamedError('publicSignals must be 6 decimal strings', { code: 'INVALID_PROOF' });
  if (!isAddress(p.recipient)) throw new UnnamedError('invalid recipient', { code: 'INVALID_ADDRESS' });
  if (p.token != null && !isAddress(p.token)) throw new UnnamedError('invalid token', { code: 'INVALID_ADDRESS' });
  if (p.amountW == null || !/^\d+$/.test(String(p.amountW))) throw new UnnamedError('amountW required', { code: 'INVALID_PROOF' });
  return true;
}
export default UnnamedClient;

export {
  createProver, createMemoryNoteStore, syncNoteTree, parseLeavesPage,
  ProverError, DEFAULT_CIRCUITS, ZERO_ADDRESS,
} from './prover.js';
export {
  loadArtifacts, prefetchArtifacts, releaseArtifactMemory,
  detectProverSupport, safariVersion, gzipSupported, gunzip, sha256Hex,
} from './artifacts.js';
export {
  ShieldMerkleTree, SHIELD_DEPTH, EMPTY_ROOT, makeDepositNote,
  buildTradeInput, buildWithdrawInput, finalizeOutNote,
  commitmentOfFields, assetIdForToken,
} from './shield-notes.js';
export { ownerId, randomField, FIELD_R } from './poseidon2.js';
export { keccak256Hex } from './keccak.js';
