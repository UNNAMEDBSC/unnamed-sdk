export const DEFAULT_BASE_URL: string;
export const BSC_CHAIN_ID: number;
export const SHIELD_ROUTER: string;
export const ZERO_ADDRESS: string;
export const SELECTORS: { deposit: string; trade: string; withdraw: string };
export function isAddress(a: unknown): boolean;
export class UnnamedError extends Error {
  constructor(message: string, o?: { code?: string; status?: number | null; retryable?: boolean });
  code: string; status: number | null; retryable: boolean;
}
export function parseUnits(value: string, decimals?: number): bigint;
export function formatUnits(wei: bigint | string, decimals?: number): string;
export function buildDepositCalldata(ownerId: bigint | string, blinding: bigint | string): string;
export function deepLink(o?: { action?: string; token?: string; amount?: string; ref?: string; site?: string }): string;

export interface Quote {
  token: string; symbol: string; decimals: number; side: string; channelId: number; route: string;
  amountInWei: string; serviceFeeWei: string; estimatedOutWei: string; minAmountOutWei: string;
  extraData: string; alternatives: unknown[]; expiresAt: number; [k: string]: unknown;
}

/** Stored note form (bigints as decimal strings; safe for JSON/vault).
 *  Contains secrets — persist encrypted on the user's device only. */
export interface ShieldNote {
  id: string;
  chainId?: number;
  routerAddress: string;
  token: string | null;
  symbol?: string;
  decimals?: number;
  amount: string;
  ownerSecret: string;
  blinding: string;
  originType: 0 | 1;
  origin: string;
  originBlinding: string | null;
  originSecret: string | null;
  originSalt: string;
  depositAddress: string;
  index: number | null;
  commitment: string;
  status: 'pending' | 'unspent' | 'spent';
  createdAt: number;
  source: string;
}
export interface ShieldPendingOp {
  id: string;
  kind: 'trade' | 'withdraw' | 'transfer';
  chainId?: number;
  routerAddress: string;
  createdAt: number;
  spentNoteId: string;
  changeNote: ShieldNote | null;
  outTemplate: Omit<ShieldNote, 'amount' | 'index' | 'commitment'> | null;
  txHash: string | null;
}

export interface TradePayload {
  proof: string[];            // 16 decimal strings
  publicSignals: string[];    // 10 decimal strings
  token: string;
  minAmountOut: string;
  outOwnerId: string;
  outBlinding: string;
  extraData: string;
  // local bookkeeping (stripped before relayer submission):
  pending?: ShieldPendingOp;
  changeNote?: ShieldNote;
  outTemplate?: Omit<ShieldNote, 'amount' | 'index' | 'commitment'>;
  spentNoteId?: string;
}
export interface WithdrawPayload {
  proof: string[];            // 16 decimal strings
  publicSignals: string[];    // 6 decimal strings
  token: string;              // zero address = BNB
  recipient: string;
  amountW: string;
  pending?: ShieldPendingOp;
  changeNote?: ShieldNote | null;
  spentNoteId?: string;
}

export type ProgressFn = (label: string, fraction: number | null) => void;

export interface ProverAdapter {
  proveTrade(a: {
    quote: Quote; token: string; side: 'buy' | 'sell'; amountWei: bigint;
    note?: ShieldNote; onProgress?: ProgressFn;
    onPending?: (op: ShieldPendingOp) => Promise<void> | void;
    tokenSymbol?: string; tokenDecimals?: number;
  }): Promise<TradePayload>;
  proveWithdraw(a: {
    amountWei: bigint; recipient: string; token: string;
    note?: ShieldNote; onProgress?: ProgressFn;
    onPending?: (op: ShieldPendingOp) => Promise<void> | void;
  }): Promise<WithdrawPayload>;
}

export interface NoteStore {
  listNotes(): ShieldNote[];
  /** Must durably persist before resolving; proving aborts on failure. */
  savePending(op: ShieldPendingOp): Promise<void> | void;
  flush?(): Promise<void> | void;
}

export interface CircuitUrls {
  spendWasmUrl: string; spendZkeyUrl: string;
  withdrawWasmUrl: string; withdrawZkeyUrl: string;
}
export const DEFAULT_CIRCUITS: CircuitUrls;

export class ProverError extends Error {
  constructor(message: string, code?: string);
  code: string;
}

export interface Groth16Like {
  fullProve(input: Record<string, string | string[]>, wasm: Uint8Array, zkey: Uint8Array):
    Promise<{ proof: unknown; publicSignals: string[] }>;
  exportSolidityCallData(proof: unknown, publicSignals: string[]): Promise<string>;
}

export interface ProverOptions {
  client?: UnnamedClient;
  fetchPage?: (fromIndex: number, limit: number) => Promise<unknown>;
  noteStore?: NoteStore;
  circuits?: Partial<CircuitUrls>;
  groth16?: Groth16Like;
  snarkjsLoader?: () => Promise<{ groth16: Groth16Like }>;
  loadArtifactsImpl?: (requests: ArtifactRequest[]) => Promise<Uint8Array[]>;
  getPoolState?: () => Promise<{ nextIndex: number; currentRoot: bigint | string }>;
  chainId?: number;
  routerAddress?: string;
  pageSize?: number;
}

export interface Prover extends ProverAdapter {
  proveSpend: ProverAdapter['proveTrade'];
  proveCircuit(kind: 'spend' | 'withdraw', input: Record<string, string | string[]>,
    onProgress?: ProgressFn): Promise<{ proof16: string[]; publicSignals: string[] }>;
  syncTree(): Promise<{ tree: ShieldMerkleTree; leaves: bigint[]; nextIndex: number; root: bigint }>;
  support(): ProverSupport;
}
export function createProver(opts?: ProverOptions): Prover;
export function createMemoryNoteStore(initialNotes?: ShieldNote[]):
  NoteStore & { state: { notes: ShieldNote[]; pending: ShieldPendingOp[] } };

export interface LeavesPage {
  leaves: bigint[]; fromIndex: number; total: number | null; root: bigint | null;
}
export function parseLeavesPage(page: unknown, fromIndex?: number): LeavesPage;
export function syncNoteTree(o?: {
  client?: UnnamedClient;
  fetchPage?: (fromIndex: number, limit: number) => Promise<unknown>;
  pageSize?: number;
  expectedNextIndex?: number;
  expectedRoot?: bigint | string;
  maxPages?: number;
}): Promise<{ tree: ShieldMerkleTree; leaves: bigint[]; nextIndex: number; root: bigint }>;

// ---- artifacts ----
export interface ArtifactRequest { url: string; label: string }
export interface ProverSupport {
  supported: boolean; gzip: boolean; reasons: string[]; fallback: 'deeplink' | null;
}
export function loadArtifacts(requests: ArtifactRequest[], o?: {
  fetchImpl?: typeof fetch; cachesImpl?: unknown; baseUrl?: string;
  onProgress?: ProgressFn; gunzipImpl?: (bytes: Uint8Array) => Promise<Uint8Array>;
}): Promise<Uint8Array[]>;
export function prefetchArtifacts(requests: ArtifactRequest[], o?: object): void;
export function releaseArtifactMemory(urls: string[], baseUrl?: string): void;
export function detectProverSupport(env?: unknown): ProverSupport;
export function safariVersion(userAgent?: string): [number, number] | null;
export function gzipSupported(env?: unknown): boolean;
export function gunzip(bytes: Uint8Array, impl?: unknown): Promise<Uint8Array>;
export function sha256Hex(bytes: Uint8Array): Promise<string>;

// ---- note core ----
export const SHIELD_DEPTH: number;
export const EMPTY_ROOT: bigint;
export const FIELD_R: bigint;
export class ShieldMerkleTree {
  constructor(leaves?: bigint[]);
  leaves: bigint[];
  readonly size: number;
  root(): bigint;
  path(index: number): { pathElements: bigint[]; pathIndices: bigint[]; root: bigint };
}
export function makeDepositNote(a: {
  chainId?: number; routerAddress: string; depositor: string;
  amountWei: bigint; originSalt: bigint;
}): ShieldNote;
export function buildTradeInput(a: {
  note: ShieldNote; tree: ShieldMerkleTree; amountX: bigint;
  tokenOut: string | null; tokenOutSymbol?: string; tokenOutDecimals?: number;
  channelId: bigint; routeHash: bigint; minAmountOut: bigint;
}): {
  input: Record<string, string | string[]>; publicSignals: bigint[];
  changeNote: ShieldNote;
  outTemplate: Omit<ShieldNote, 'amount' | 'index' | 'commitment'>;
  outOwnerId: bigint; outBlinding: bigint;
};
export function buildWithdrawInput(a: {
  note: ShieldNote; tree: ShieldMerkleTree; recipient: string; amountW: bigint;
}): {
  input: Record<string, string | string[]>; publicSignals: bigint[];
  changeNote: ShieldNote | null;
};
export function finalizeOutNote(
  template: Omit<ShieldNote, 'amount' | 'index' | 'commitment'>,
  amountY: bigint, index: number): ShieldNote;
export function commitmentOfFields(
  token: string | null, amount: bigint, ownerSecret: bigint,
  blinding: bigint, origin: bigint): bigint;
export function assetIdForToken(token: string | null): bigint;
export function ownerId(secret: bigint): bigint;
export function randomField(): bigint;
export function keccak256Hex(hex: string): string;

// ---- client ----
export class UnnamedClient {
  constructor(o?: { baseUrl?: string; fetchImpl?: typeof fetch; timeoutMs?: number });
  health(): Promise<any>; config(): Promise<any>; poolStats(): Promise<any>;
  leaves(fromIndex?: number, limit?: number): Promise<any>;
  quote(a: { token: string; side?: 'buy' | 'sell'; amountWei: bigint | string; slippageBps?: number }): Promise<Quote>;
  deposit(a: { signer: any; from?: string; amountWei: bigint | string; ownerId: bigint | string; blinding: bigint | string; router?: string }): Promise<string>;
  submitTrade(payload: TradePayload): Promise<any>;
  submitWithdraw(payload: WithdrawPayload): Promise<any>;
  trade(a: { prover: ProverAdapter; token: string; side?: 'buy' | 'sell'; amountWei: bigint | string; slippageBps?: number }): Promise<any>;
  buy(a: { prover: ProverAdapter; token: string; amountWei: bigint | string; slippageBps?: number }): Promise<any>;
  sell(a: { prover: ProverAdapter; token: string; amountWei: bigint | string; slippageBps?: number }): Promise<any>;
  withdraw(a: { prover: ProverAdapter; amountWei: bigint | string; recipient: string; token?: string }): Promise<any>;
}
export function validateTradePayload(p: Record<string, unknown>): true;
export function validateWithdrawPayload(p: Record<string, unknown>): true;
export default UnnamedClient;
