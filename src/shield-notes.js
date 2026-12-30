// Multi-asset note core for the ShieldRouter privacy trading pool,
// extracted from the open-source frontend (src/lib/shield-notes.ts).
// Scope of this extraction: deposit-note construction, Merkle tree
// (depth 20), spend (trade) and withdraw circuit-input builders.
// NOT extracted here: shielded-transfer / fixed-denomination /
// dividend / launchpad note builders (separate pools & circuits).
//
// One Merkle tree, many assets: assetId 0 = BNB,
// assetId(token) = H([24, tokenAddress, 0]). Circuits:
// spend_split_multi (10 public signals), withdraw_multi (6).
// Note secrets never leave the device; only proofs + public signals
// are submitted (via relayer, or wallet self-submit with a warning).
import {
  FIELD_R,
  assetIdOf,
  merkleHash,
  noteCommitment,
  nullifierHash,
  originCommit,
  originSecret,
  originTag,
  ownerId,
  randomField,
  tradeParamsHashMulti,
} from './poseidon2.js';

export const SHIELD_DEPTH = 20;
export { FIELD_R };

const newId = () => Date.now().toString(36) + '-' + Math.random().toString(16).slice(2, 10);

export const assetIdForToken = (token) => (token ? assetIdOf(token) : 0n);

export function commitmentOfFields(token, amount, ownerSecret, blinding, origin) {
  return noteCommitment(assetIdForToken(token), amount, ownerId(ownerSecret), blinding, origin);
}

/** Fresh BNB deposit note. Persist it (encrypted) BEFORE sending the
 *  deposit tx; the note secret is the only way to spend the deposit. */
export function makeDepositNote({ chainId = 56, routerAddress, depositor, amountWei, originSalt }) {
  const ownerSecret = randomField();
  const blinding = randomField();
  const origin = originTag(depositor);
  return {
    id: newId(),
    chainId,
    routerAddress: routerAddress.toLowerCase(),
    token: null,
    amount: amountWei.toString(),
    ownerSecret: ownerSecret.toString(),
    blinding: blinding.toString(),
    originType: 0,
    origin: origin.toString(),
    originBlinding: null,
    originSecret: null,
    originSalt: originSalt.toString(),
    depositAddress: depositor.toLowerCase(),
    index: null,
    commitment: commitmentOfFields(null, amountWei, ownerSecret, blinding, origin).toString(),
    status: 'pending',
    createdAt: Date.now(),
    source: 'deposit',
  };
}

function originSecretOf(note) {
  if (note.originSecret != null) return BigInt(note.originSecret);
  if (note.originType === 0) return originSecret(BigInt(note.origin), BigInt(note.originSalt));
  throw new Error('type-1 note missing stored originSecret');
}

const ZEROS = (() => {
  const z = [0n];
  for (let i = 0; i < SHIELD_DEPTH; i++) z.push(merkleHash(z[i], z[i]));
  return z;
})();
/** Root of the empty tree (depth 20). */
export const EMPTY_ROOT = ZEROS[SHIELD_DEPTH];

export class ShieldMerkleTree {
  constructor(leaves = []) {
    this.leaves = leaves.slice();
  }
  get size() {
    return this.leaves.length;
  }
  root() {
    if (this.leaves.length === 0) return ZEROS[SHIELD_DEPTH];
    let nodes = this.leaves.slice();
    for (let l = 0; l < SHIELD_DEPTH; l++) {
      const next = [];
      for (let i = 0; i < nodes.length; i += 2) {
        const left = nodes[i];
        const right = i + 1 < nodes.length ? nodes[i + 1] : ZEROS[l];
        next.push(merkleHash(left, right));
      }
      nodes = next;
    }
    return nodes[0];
  }
  path(index) {
    if (index < 0 || index >= this.leaves.length) throw new Error('path index out of range');
    const pathElements = [];
    const pathIndices = [];
    let nodes = this.leaves.slice();
    let idx = index;
    for (let l = 0; l < SHIELD_DEPTH; l++) {
      const bit = idx & 1;
      pathIndices.push(BigInt(bit));
      const siblingIdx = bit === 0 ? idx + 1 : idx - 1;
      pathElements.push(siblingIdx < nodes.length ? nodes[siblingIdx] : ZEROS[l]);
      const next = [];
      for (let i = 0; i < nodes.length; i += 2) {
        const left = nodes[i];
        const right = i + 1 < nodes.length ? nodes[i + 1] : ZEROS[l];
        next.push(merkleHash(left, right));
      }
      nodes = next;
      idx >>= 1;
    }
    return { pathElements, pathIndices, root: nodes[0] };
  }
}

const s = (x) => x.toString();

function freshNote({ base, token, symbol, decimals, amount, oSecret, source }) {
  const ownerSecret = randomField();
  const blinding = randomField();
  const originBlinding = randomField();
  const origin = originCommit(oSecret, originBlinding);
  const note = {
    id: newId(),
    chainId: base.chainId ?? 56,
    routerAddress: base.routerAddress,
    token: token ? token.toLowerCase() : null,
    symbol,
    decimals,
    amount: (amount ?? 0n).toString(),
    ownerSecret: ownerSecret.toString(),
    blinding: blinding.toString(),
    originType: 1,
    origin: origin.toString(),
    originBlinding: originBlinding.toString(),
    originSecret: oSecret.toString(),
    originSalt: base.originSalt,
    depositAddress: base.depositAddress,
    index: null,
    commitment:
      amount == null
        ? '0'
        : commitmentOfFields(token, amount, ownerSecret, blinding, origin).toString(),
    status: 'pending',
    createdAt: Date.now(),
    source,
  };
  return { note, ownerSecret, blinding };
}

/** spend_split_multi circuit input. routeHash = keccak256(extraData)
 *  mod FIELD_R (see prover.js). Returns { input, publicSignals,
 *  changeNote, outTemplate, outOwnerId, outBlinding }. The change
 *  note + outTemplate secrets MUST be persisted before submission. */
export function buildTradeInput({
  note, tree, amountX, tokenOut, tokenOutSymbol, tokenOutDecimals,
  channelId, routeHash, minAmountOut,
}) {
  const noteAmount = BigInt(note.amount);
  if (amountX <= 0n || amountX > noteAmount) throw new Error('amountX out of range');
  if (note.index == null) throw new Error('note has no tree index yet — sync first');
  const assetInId = assetIdForToken(note.token);
  const assetOutId = assetIdForToken(tokenOut);
  const oSecret = originSecretOf(note);
  const change = freshNote({
    base: note, token: note.token, symbol: note.symbol, decimals: note.decimals,
    amount: noteAmount - amountX, oSecret, source: 'trade-change',
  });
  const out = freshNote({
    base: note, token: tokenOut, symbol: tokenOutSymbol, decimals: tokenOutDecimals,
    amount: null, oSecret, source: 'trade-out',
  });
  const { pathElements, pathIndices, root } = tree.path(note.index);
  const outOwnerId = ownerId(out.ownerSecret);
  const paramsHash = tradeParamsHashMulti(
    assetOutId, minAmountOut, outOwnerId, out.blinding, channelId, routeHash
  );
  const nullifier = nullifierHash(BigInt(note.ownerSecret), BigInt(note.commitment));
  const input = {
    root: s(root),
    nullifierHash: s(nullifier),
    assetInId: s(assetInId),
    amountX: s(amountX),
    changeCommitment: s(BigInt(change.note.commitment)),
    outOriginCommit: s(BigInt(out.note.origin)),
    tradeParamsHash: s(paramsHash),
    assetOutId: s(assetOutId),
    channelId: s(channelId),
    routeHash: s(routeHash),
    ownerSecret: note.ownerSecret,
    inAmount: note.amount,
    inBlinding: note.blinding,
    inOrigin: note.origin,
    inOriginType: s(BigInt(note.originType)),
    originSecretVal: s(oSecret),
    originAux: note.originType === 0 ? note.originSalt : note.originBlinding,
    pathElements: pathElements.map(s),
    pathIndices: pathIndices.map(s),
    changeOwnerId: s(ownerId(change.ownerSecret)),
    changeBlinding: s(change.blinding),
    changeOriginBlinding: change.note.originBlinding,
    outOriginBlinding: out.note.originBlinding,
    minAmountOut: s(minAmountOut),
    outOwnerId: s(outOwnerId),
    outBlinding: s(out.blinding),
  };
  const { amount: _a, index: _i, commitment: _c, ...outTemplate } = out.note;
  return {
    input,
    publicSignals: [
      root, nullifier, assetInId, amountX, BigInt(change.note.commitment),
      BigInt(out.note.origin), paramsHash, assetOutId, channelId, routeHash,
    ],
    changeNote: change.note,
    outTemplate,
    outOwnerId,
    outBlinding: out.blinding,
  };
}

/** Fill in the output note once the Trade event gives amount + index. */
export function finalizeOutNote(template, amountY, index) {
  return {
    ...template,
    amount: amountY.toString(),
    index,
    commitment: commitmentOfFields(
      template.token, amountY, BigInt(template.ownerSecret),
      BigInt(template.blinding), BigInt(template.origin)
    ).toString(),
    status: 'unspent',
  };
}

/** withdraw_multi circuit input. Recipient is bound into the proof;
 *  any recipient address chosen by the note owner. */
export function buildWithdrawInput({ note, tree, recipient, amountW }) {
  const noteAmount = BigInt(note.amount);
  if (amountW <= 0n || amountW > noteAmount) throw new Error('amountW out of range');
  if (note.index == null) throw new Error('note has no tree index yet — sync first');
  const oSecret = originSecretOf(note);
  const changeAmount = noteAmount - amountW;
  let changeNote = null;
  let changeCommitment = 0n;
  let changeOwnerSecret = randomField();
  let changeBlinding = randomField();
  let changeOriginBlinding = randomField();
  if (changeAmount > 0n) {
    const change = freshNote({
      base: note, token: note.token, symbol: note.symbol, decimals: note.decimals,
      amount: changeAmount, oSecret, source: 'withdraw-change',
    });
    changeNote = change.note;
    changeCommitment = BigInt(change.note.commitment);
    changeOwnerSecret = change.ownerSecret;
    changeBlinding = change.blinding;
    changeOriginBlinding = BigInt(change.note.originBlinding);
  }
  const { pathElements, pathIndices, root } = tree.path(note.index);
  const nullifier = nullifierHash(BigInt(note.ownerSecret), BigInt(note.commitment));
  const assetId = assetIdForToken(note.token);
  const input = {
    root: s(root),
    nullifierHash: s(nullifier),
    recipient: s(BigInt(recipient)),
    amountW: s(amountW),
    changeCommitment: s(changeCommitment),
    assetId: s(assetId),
    ownerSecret: note.ownerSecret,
    inAmount: note.amount,
    inBlinding: note.blinding,
    inOrigin: note.origin,
    inOriginType: s(BigInt(note.originType)),
    originSecretVal: s(oSecret),
    originAux: note.originType === 0 ? note.originSalt : note.originBlinding,
    pathElements: pathElements.map(s),
    pathIndices: pathIndices.map(s),
    changeOwnerId: s(ownerId(changeOwnerSecret)),
    changeBlinding: s(changeBlinding),
    changeOriginBlinding: s(changeOriginBlinding),
  };
  return {
    input,
    publicSignals: [root, nullifier, BigInt(recipient), amountW, changeCommitment, assetId],
    changeNote,
  };
}
