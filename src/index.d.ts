export const DEFAULT_BASE_URL: string;
export const BSC_CHAIN_ID: number;
export const SHIELD_ROUTER: string;
export const SELECTORS: { deposit: string; trade: string; withdraw: string };
export function isAddress(a: unknown): boolean;
export class UnnamedError extends Error { code: string; status: number | null; retryable: boolean; }
export function parseUnits(value: string, decimals?: number): bigint;
export function formatUnits(wei: bigint | string, decimals?: number): string;
export function buildDepositCalldata(ownerId: bigint | string, blinding: bigint | string): string;
export function deepLink(o?: { action?: string; token?: string; amount?: string; ref?: string; site?: string }): string;
export interface Quote { token: string; symbol: string; decimals: number; side: string; channelId: number; route: string;
  amountInWei: string; serviceFeeWei: string; estimatedOutWei: string; minAmountOutWei: string;
  extraData: string; alternatives: unknown[]; expiresAt: number; [k: string]: unknown }
export interface ProverAdapter {
  proveTrade(a: { quote: Quote; token: string; side: 'buy' | 'sell'; amountWei: bigint }): Promise<Record<string, unknown>>;
  proveWithdraw(a: { amountWei: bigint; recipient: string; token: string }): Promise<Record<string, unknown>>;
}
export class UnnamedClient {
  constructor(o?: { baseUrl?: string; fetchImpl?: typeof fetch; timeoutMs?: number });
  health(): Promise<any>; config(): Promise<any>; poolStats(): Promise<any>;
  leaves(fromIndex?: number, limit?: number): Promise<any>;
  quote(a: { token: string; side?: 'buy' | 'sell'; amountWei: bigint | string; slippageBps?: number }): Promise<Quote>;
  deposit(a: { signer: any; from?: string; amountWei: bigint | string; ownerId: bigint | string; blinding: bigint | string; router?: string }): Promise<string>;
  submitTrade(payload: Record<string, unknown>): Promise<any>;
  submitWithdraw(payload: Record<string, unknown>): Promise<any>;
  trade(a: { prover: ProverAdapter; token: string; side?: 'buy' | 'sell'; amountWei: bigint | string; slippageBps?: number }): Promise<any>;
  buy(a: { prover: ProverAdapter; token: string; amountWei: bigint | string; slippageBps?: number }): Promise<any>;
  sell(a: { prover: ProverAdapter; token: string; amountWei: bigint | string; slippageBps?: number }): Promise<any>;
  withdraw(a: { prover: ProverAdapter; amountWei: bigint | string; recipient: string; token?: string }): Promise<any>;
}
export function validateTradePayload(p: Record<string, unknown>): true;
export function validateWithdrawPayload(p: Record<string, unknown>): true;
export default UnnamedClient;
