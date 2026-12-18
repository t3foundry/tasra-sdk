// EIP-2612 `permit` for the relayer's raw route: an allowance granted by signature, so the owner
// never sends (or pays for) an `approve` transaction.
//
// A permit is not a forwarded call: the token does not trust the forwarder, and the signature in
// the calldata is the whole authorisation. It is replay-safe on chain, because the token spends the
// owner's permit nonce once. This module signs the permit, builds the raw call and supplies the
// proof of its outcome from the token's own state.

import {concat, domainSeparator, encodeFunctionData, hashStruct, hashTypedData, keccak256, parseAbi, parseAbiItem, recoverAddress, type Account, type Address, type Chain, type Hex, type Transport, type WalletClient} from 'viem'
import type {TasraChainClient} from './client.js'
import {lastBlockInLifetime, scope, type RelayAbortableSigner, type RelayFinality} from './registeredRelay.js'
import {assertRawAttempt, type RelayRawAttempt, type RelayRawCall, type RelayRawOutcome, type RelayRawOutcomeProof} from './relayRaw.js'

/** EIP-712 domain name and version of `TasraToken`'s permit. */
export const TASRA_TOKEN_PERMIT_DOMAIN: {readonly name: string; readonly version: string} = Object.freeze({name: 'Tasra Network Token', version: '1'})

/** The EIP-2612 surface a permit relay reads and calls. */
export const erc20PermitAbi = parseAbi([
  'function nonces(address owner) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function DOMAIN_SEPARATOR() view returns (bytes32)',
  'function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s)',
])
const permitTypes = {Permit: [
  {name: 'owner', type: 'address'}, {name: 'spender', type: 'address'}, {name: 'value', type: 'uint256'},
  {name: 'nonce', type: 'uint256'}, {name: 'deadline', type: 'uint256'},
]} as const
const approvalEvent = parseAbiItem('event Approval(address indexed owner, address indexed spender, uint256 value)')
const ADDRESS = /^0x[0-9a-fA-F]{40}$/
const WORD = /^0x[0-9a-fA-F]{64}$/
const U256_MAX = (1n << 256n) - 1n
/** Blocks of history a spent permit nonce is explained from, and the size of one log request: the forwarded reconciliation's own bounds. */
const SCAN_WINDOW = 10_000n, SCAN_CHUNK = 2_000n
const lower = (value: string) => value.toLowerCase()
const permitData = (p: SignedPermit): Hex => encodeFunctionData({abi: erc20PermitAbi, functionName: 'permit', args: [p.owner, p.spender, BigInt(p.value), BigInt(p.deadline), p.v, p.r, p.s]})
const wellFormed = (permit: SignedPermit): boolean => !!permit && typeof permit === 'object' && ADDRESS.test(permit.token) && ADDRESS.test(permit.owner) && ADDRESS.test(permit.spender) &&
  typeof permit.value === 'string' && /^\d{1,78}$/.test(permit.value) && typeof permit.nonce === 'string' && /^\d{1,78}$/.test(permit.nonce) &&
  Number.isSafeInteger(permit.deadline) && permit.deadline >= 0 && (permit.v === 27 || permit.v === 28) && WORD.test(permit.r) && WORD.test(permit.s)
const FINALITIES: readonly RelayFinality[] = ['latest', 'safe', 'finalized']

/**
 * The newest transaction in which the token itself logged `Approval(owner, spender)` for exactly
 * the permitted amount, in the given blocks (both inclusive), or nothing: no such log there, or
 * more than 10000 blocks to read. The log is the token's own word that the allowance was set to
 * that amount in a transaction that succeeded, whoever sent it and through whatever contract: a
 * signed permit can be submitted by anyone who sees it. The blocks are read newest first, in
 * requests of 2000, and the reading stops at the first request that holds such a log.
 * @param chain Trusted chain reader.
 * @param permit The signed permit.
 * @param fromBlock First block to read.
 * @param toBlock Last block to read.
 */
export async function permitTransaction(chain: TasraChainClient, permit: SignedPermit, fromBlock: bigint, toBlock: bigint): Promise<Hex | undefined> {
  if (toBlock - fromBlock > SCAN_WINDOW) return undefined
  const {token, owner, spender} = permit, value = BigInt(permit.value)
  for (let to = toBlock; to >= fromBlock; to -= SCAN_CHUNK) {
    const logs = await chain.client.getLogs({address: token, event: approvalEvent, args: {owner, spender},
      fromBlock: to - SCAN_CHUNK + 1n > fromBlock ? to - SCAN_CHUNK + 1n : fromBlock, toBlock: to, strict: true})
    // A permit's own log carries the permitted amount. A node answers in chain order: the last such log is the newest.
    let found: Hex | undefined
    for (const log of logs) if (log.args.value === value) found = log.transactionHash
    if (found !== undefined) return found
  }
  return undefined
}

/**
 * The transaction that gave the allowance in force at `upTo`: the newest one, in the 10000 blocks
 * up to that block, in which the token logged `Approval(owner, spender)`, when the amount it set
 * covers `atLeast`. Nothing when no such log is found there or the newest one set less. The token
 * logs an approval when an allowance is set, by `approve` or by a permit, and not when it is spent.
 * A log that is found names a transaction the chain shows; one that is not found decides nothing.
 * @param chain Trusted chain reader.
 * @param allowance Token, owner and spender of the allowance.
 * @param atLeast Amount the allowance must have been set to at least.
 * @param upTo Last block to read.
 */
export async function allowanceTransaction(chain: TasraChainClient, allowance: {token: Address; owner: Address; spender: Address}, atLeast: bigint, upTo: bigint): Promise<Hex | undefined> {
  const first = upTo > SCAN_WINDOW ? upTo - SCAN_WINDOW : 0n
  for (let to = upTo; to >= first; to -= SCAN_CHUNK) {
    const logs = await chain.client.getLogs({address: allowance.token, event: approvalEvent, args: {owner: allowance.owner, spender: allowance.spender},
      fromBlock: to - SCAN_CHUNK + 1n > first ? to - SCAN_CHUNK + 1n : first, toBlock: to, strict: true})
    // A node answers in chain order: the last log is the newest, and it is the one that set the allowance.
    const newest = logs.at(-1)
    if (newest) return newest.args.value >= atLeast ? newest.transactionHash : undefined
  }
  return undefined
}

/** One signed permit, JSON-safe: enough to rebuild its outcome proof after a restart. */
export interface SignedPermit {
  /** Token whose allowance the permit sets. */
  token: Address
  /** Account granting the allowance. */
  owner: Address
  /** Account receiving the allowance. */
  spender: Address
  /** Exact allowance in base units, as decimal text. */
  value: string
  /** The owner's permit nonce the signature spends, as decimal text. */
  nonce: string
  /** Unix seconds after which the token refuses the permit. */
  deadline: number
  /** Recovery identifier, 27 or 28. */
  v: number
  /** Signature `r`. */
  r: Hex
  /** Signature `s`. */
  s: Hex
}

/** What to permit and under which token domain. */
export interface PermitRelayParams {
  /** EIP-2612 token. */
  token: Address
  /** Account to receive the allowance. The relayer sponsors a permit only for a spender it also sponsors. */
  spender: Address
  /** Exact allowance in base units. */
  value: bigint
  /** Exact Unix seconds after which the token refuses the permit; also when an unexecuted permit is proven void. */
  deadline: number
  /** Token's EIP-712 domain name and version; `TasraToken`'s when omitted. */
  domain?: {name: string; version: string}
  /** Label for the relay recovery record. */
  label?: string
  /** Abortable replacement for the wallet's `signTypedData`. */
  signer?: RelayAbortableSigner
  /** Ends the signing step. Without an abortable `signer` the wallet may still produce a signature afterwards; it is never used. */
  signal?: AbortSignal
}

/** A raw relay call carrying a signed permit, ready for a raw relay submitter. */
export interface PermitRelayCall extends RelayRawCall {
  /** The signed permit, for the application's own record. */
  permit: SignedPermit
}

/**
 * What is stored for one relayed permit, JSON-safe: the signed raw request and the permit in its
 * calldata. Together they settle the permit from the chain after a restart, with nothing else in
 * memory. One record is kept for one owner on one token and chain: the last permit signed.
 */
export interface RelayPermitRecord {
  /** The signed raw request, as the relayer received it. */
  attempt: RelayRawAttempt
  /** The signed permit the request carries. */
  permit: SignedPermit
}

/** The owner, token and chain whose last relayed permit a store is asked for. */
export interface RelayPermitIntent {
  /** Chain of the token. */
  chainId: number
  /** Token whose permit nonce the owner's permits share. */
  token: Address
  /** Account that signs the permits. */
  owner: Address
}

/**
 * The proof of a permit's outcome, read at ONE block. It always ends: a spent nonce is final, and
 * so is a passed deadline.
 *
 * For a permit, `void` means that it can no longer take effect, not that it never ran: a permit
 * only sets an allowance, and the new permit a `void` leads to sets it again to the amount wanted.
 *
 * - The owner's permit nonce has moved past the signed one and the allowance equals the permitted
 *   amount: `executed`.
 * - The nonce has moved and the allowance differs: the token's `Approval(owner, spender)` logs are
 *   read over the permit's own lifetime, from the attempt's `fromBlock` to the last block whose
 *   time is not past the permit deadline (the token refuses the permit in every later block),
 *   whatever the age of the record. A log for exactly the permitted amount: `executed` (the
 *   allowance was used or changed since), whoever sent that transaction. No such log found:
 *   `void`, because a spent nonce cannot run again; the detail says that the log was not found,
 *   which does not show whether the permit ran.
 * - The nonce has moved, the allowance differs and the lifetime holds more than 10000 blocks (or
 *   starts after the block read): `void`, with a detail saying that the lifetime was not searched.
 *   The permit may have run and its allowance been used since; either way it can no longer set
 *   the allowance.
 * - The nonce has not moved and the block's time is past the permit deadline: `void`, the token
 *   refuses the permit in every later block.
 * - Otherwise `undecided`: the permit can still run.
 *
 * `void` rests on what the chain shows at the block read: a spent nonce, or an unused nonce past
 * the deadline. It never rests on a log that was not found; that only leaves `executed` unproven.
 *
 * A log for the permitted amount is also what a direct `approve` of that amount, or another permit
 * for it, leaves. Reading `executed` for it is safe for the same reason: the allowance was set to
 * the amount wanted, and the call that spends it reads the allowance itself.
 * @param chain Trusted chain reader.
 * @param permit The signed permit, as `signPermitRelayCall` returned it.
 */
export function permitOutcomeProof(chain: TasraChainClient, permit: SignedPermit): RelayRawOutcomeProof {
  if (!wellFormed(permit)) throw new Error('Invalid permit')
  const {token, owner, spender} = permit, value = BigInt(permit.value), signed = BigInt(permit.nonce), deadline = BigInt(permit.deadline), data = permitData(permit)
  return async ({attempt, finality}) => {
    // The answer is about this permit only: another request has another proof.
    if (lower(attempt?.request?.to ?? '') !== lower(token) || lower(attempt.request.data) !== lower(data) || !/^\d{1,30}$/.test(attempt.fromBlock)) throw new Error('The permit outcome proof was asked about another request')
    const head = await chain.client.getBlock({blockTag: finality})
    if (!head.hash) throw new Error('Permit outcome block has no hash')
    // Both values at the block just read, never at two different heads.
    const [nonce, allowance] = await Promise.all([
      chain.client.readContract({address: token, abi: erc20PermitAbi, functionName: 'nonces', args: [owner], blockNumber: head.number}),
      chain.client.readContract({address: token, abi: erc20PermitAbi, functionName: 'allowance', args: [owner, spender], blockNumber: head.number})])
    const at = {blockNumber: head.number.toString(), blockHash: head.hash}
    if (nonce > signed) {
      if (allowance === value) return {state: 'executed', ...at}
      // The nonce is spent and the allowance is another amount: this permit ran and the allowance
      // moved on, or something else spent the nonce. The token's own log tells which. Either way a
      // spent nonce cannot run again, so the answer is final and the signer is released.
      const start = BigInt(attempt.fromBlock)
      // The token takes the permit only in a block whose time is not past its deadline: its approval is logged there or nowhere.
      const end = start > head.number || head.timestamp <= deadline ? head.number
        : await lastBlockInLifetime(async blockNumber => (await chain.client.getBlock({blockNumber})).timestamp, deadline, start, head.number - 1n)
      if (start > head.number || end - start > SCAN_WINDOW) {
        return {state: 'void', ...at, detail: 'The permit nonce is spent, so this permit can no longer set the allowance. Its lifetime holds more blocks than are searched and was not searched: the permit may have run and its allowance been used since'}
      }
      if (await permitTransaction(chain, permit, start, end) !== undefined) return {state: 'executed', ...at}
      return {state: 'void', ...at, detail: 'The permit nonce is spent, so this permit can no longer set the allowance, and the allowance is not the permitted amount. The token\'s log of its approval was not found in the blocks of its lifetime, which does not show whether it ran; only a new permit can set the allowance'}
    }
    // Not executed up to this block (the nonce has not passed the signed one), and refused in every later one.
    if (head.timestamp > deadline) return {state: 'void', ...at}
    return {state: 'undecided', ...at}
  }
}

/**
 * Sign an EIP-2612 permit for an exact amount and deadline and build the raw relay call that
 * submits it: `permit(owner, spender, value, deadline, v, r, s)` on the token, declared
 * replay-safe, with {@link permitOutcomeProof} as its outcome proof. The token's own
 * `DOMAIN_SEPARATOR()` must equal the domain signed here, so a wrong name or version is refused
 * before the wallet is asked. Pass `domain` for another EIP-2612 token.
 * @param chain Trusted chain reader.
 * @param wallet Account-bound and chain-bound wallet of the allowance's owner.
 * @param params Token, spender, exact amount and deadline, and signing options.
 */
export async function signPermitRelayCall(chain: TasraChainClient, wallet: WalletClient<Transport, Chain, Account>, params: PermitRelayParams): Promise<PermitRelayCall> {
  const {token, spender, value, deadline} = params, name = params.domain?.name ?? TASRA_TOKEN_PERMIT_DOMAIN.name, version = params.domain?.version ?? TASRA_TOKEN_PERMIT_DOMAIN.version
  if (!ADDRESS.test(token) || !ADDRESS.test(spender) || /^0x0{40}$/.test(spender) || typeof value !== 'bigint' || value < 0n || value > U256_MAX ||
      !Number.isSafeInteger(deadline) || deadline <= Math.floor(Date.now() / 1000) || typeof name !== 'string' || !name || name.length > 256 ||
      typeof version !== 'string' || !version || version.length > 32) throw new Error('Invalid permit request')
  const signal = params.signal ?? new AbortController().signal
  signal.throwIfAborted()
  const chainId = await chain.client.getChainId()
  if (chainId !== wallet.chain.id) throw new Error('Permit chain mismatch')
  const owner = wallet.account.address
  const domain = {name, version, chainId, verifyingContract: token}
  const separator = await chain.client.readContract({address: token, abi: erc20PermitAbi, functionName: 'DOMAIN_SEPARATOR'})
  if (separator.toLowerCase() !== domainSeparator({domain}).toLowerCase()) throw new Error('The token does not sign permits under this EIP-712 domain')
  const nonce = await chain.client.readContract({address: token, abi: erc20PermitAbi, functionName: 'nonces', args: [owner]})
  const typedData = {domain, types: permitTypes, primaryType: 'Permit' as const, message: {owner, spender, value, nonce, deadline: BigInt(deadline)}}
  const abortable = params.signer?.signTypedData?.bind(params.signer)
  signal.throwIfAborted()
  let abort = () => {}
  const signature = await Promise.race([
    abortable ? abortable(typedData, signal) : wallet.signTypedData({account: wallet.account, ...typedData}),
    new Promise<never>((_, reject) => { abort = () => reject(signal.reason); signal.addEventListener('abort', abort, {once: true}) }),
  ]).finally(() => signal.removeEventListener('abort', abort))
  // A recovery byte other than 0, 1, 27 or 28 has no signer: the recovery itself refuses it.
  const recovered = typeof signature === 'string' && /^0x[0-9a-fA-F]{130}$/.test(signature) ? await recoverAddress({hash: hashTypedData(typedData), signature}).catch(() => undefined) : undefined
  if (recovered === undefined || lower(recovered) !== lower(owner)) throw new Error('The permit signature is not by the wallet account')
  const r: Hex = `0x${signature.slice(2, 66)}`, s: Hex = `0x${signature.slice(66, 130)}`
  const recovery = parseInt(signature.slice(130), 16), v = recovery < 27 ? recovery + 27 : recovery
  const permit: SignedPermit = {token, owner, spender, value: value.toString(), nonce: nonce.toString(), deadline, v, r, s}
  return {to: token, data: permitData(permit), ...(params.label !== undefined ? {label: params.label} : {}), replaySafe: true, outcome: permitOutcomeProof(chain, permit), permit}
}

/**
 * Check a stored permit record at the boundary, before anything is decided from it. Its request
 * must be a raw request of its own chain, signed by the permit's owner, to the permit's token, and
 * carry exactly the permit rebuilt from the stored fields; and the permit must be signed by its
 * owner for the stored nonce, because the calldata does not carry the nonce and the outcome is
 * read from it. The signature is checked as the token itself checks it: against the token's own
 * `DOMAIN_SEPARATOR()`, which `separatorOf` reads from the chain, so a record of any EIP-2612
 * token is judged under that token's domain and no domain name is needed. `expected` names what
 * the store was asked for: a record for another owner, token or chain is refused.
 */
export async function assertPermitRecord(record: RelayPermitRecord, expected: {chainId: number; token?: Address; owner?: Address}, separatorOf: (token: Address) => Promise<Hex>): Promise<void> {
  const permit = record?.permit, attempt = record?.attempt
  // Anything that is not a record has no well-formed permit.
  if (!attempt || typeof attempt !== 'object' || !wellFormed(permit)) throw new Error('Invalid stored permit record')
  if (attempt.chainId !== expected.chainId || expected.token !== undefined && lower(permit.token) !== lower(expected.token) ||
      expected.owner !== undefined && lower(permit.owner) !== lower(expected.owner)) throw new Error('The stored permit record is for another owner, token or chain')
  // The request: its own shape, envelope and signature, to this token, by this owner, with this permit as its calldata.
  await assertRawAttempt(attempt, {kind: 'raw', chainId: expected.chainId, signer: permit.owner, to: permit.token, data: permitData(permit), label: ''})
    .catch(() => { throw new Error('The stored permit record does not carry its own permit in a request signed by its owner') })
  // The EIP-712 digest the token computes for this permit: its own separator, then the permit as stored.
  const digest = keccak256(concat(['0x1901', await separatorOf(permit.token), hashStruct({types: permitTypes, primaryType: 'Permit',
    data: {owner: permit.owner, spender: permit.spender, value: BigInt(permit.value), nonce: BigInt(permit.nonce), deadline: BigInt(permit.deadline)}})]))
  const signer = await recoverAddress({hash: digest, signature: `0x${permit.r.slice(2)}${permit.s.slice(2)}${permit.v.toString(16)}`}).catch(() => undefined)
  // A signature that recovers to nobody is not the owner's either.
  if (signer?.toLowerCase() !== lower(permit.owner)) throw new Error('The stored permit record is not signed by its owner for its nonce')
}

/**
 * Read from the trusted chain what became of a stored relayed permit, without signing or sending
 * anything: after a restart, or from an application that holds the record and no write client.
 * `executed` and `void` are final and another permit may be signed; `undecided` means the permit
 * can still run, and no other permit of this owner on this token may be signed until it is decided
 * (at the latest when its deadline has passed). A write client asks the same question by itself
 * before it signs a permit.
 *
 * The record is checked first: it must carry its own permit in a request signed by its owner, on
 * the chain read, and the permit's signature must be the owner's under the token's own
 * `DOMAIN_SEPARATOR()`, read from that chain. A record that fails is refused with an error naming
 * the stored permit record. The token may be any EIP-2612 token.
 * @param chain Trusted reader for the chain of the token.
 * @param record The stored record, as `relay.raw.persistAttempt` received it.
 * @param timeoutMs Maximum duration in milliseconds; defaults to 30000.
 * @param options Block tag to read the outcome at; `latest` when omitted.
 */
export async function reconcileRelayedPermit(chain: TasraChainClient, record: RelayPermitRecord, timeoutMs = 30_000, options: {finality?: RelayFinality} = {}): Promise<RelayRawOutcome> {
  return settlePermitRecord(chain, record, {}, timeoutMs, options.finality ?? 'latest')
}

/** {@link reconcileRelayedPermit} for a caller that asked a store for one owner and token: a record for another is refused. */
export async function settlePermitRecord(chain: TasraChainClient, record: RelayPermitRecord, expected: {token?: Address; owner?: Address}, timeoutMs: number, finality: RelayFinality): Promise<RelayRawOutcome> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) throw new Error('Invalid reconciliation timeout')
  if (!FINALITIES.includes(finality)) throw new Error('Invalid relay finality')
  const budget = scope(timeoutMs)
  try {
    const chainId = await budget.run(() => chain.client.getChainId())
    await assertPermitRecord(record, {chainId, ...expected}, token => budget.run(() => chain.client.readContract({address: token, abi: erc20PermitAbi, functionName: 'DOMAIN_SEPARATOR'})))
    return await budget.run(() => permitOutcomeProof(chain, record.permit)({attempt: record.attempt, finality, signal: budget.signal}))
  } finally { budget.close() }
}
