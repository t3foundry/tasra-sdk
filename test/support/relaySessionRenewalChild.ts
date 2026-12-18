// Child process for "a renewal nobody waits for must not keep a process alive"
// (test/specs/chain.relay-session.test.ts).
//
// Usage: node --import tsx relaySessionRenewalChild.ts
// It presents once, moves its clock to where a renewal ahead of the voucher's end is due, starts
// that renewal against a relayer that never answers, prints `renewal started` and has nothing left
// to do. The process must then end by itself: the renewal's limit is a timer nothing waits for.
import {sha256, type Hex} from 'viem'
import {createRelaySession, relaySessionDigest} from '../../src/chain/relaySession.js'
import type {RelayVoucher, RelayVoucherIntent} from '../../src/chain/relayVoucher.js'
import {sessionKeyThumbprint, type SessionKeyJwk} from '../../src/committee/session-grant.js'
import {requestHash} from '../../src/oid4vp/binding.js'
import {bytesToHex, hexToBytes} from '../../src/crypto/hex.js'

const hash = (byte: string) => `0x${byte.repeat(32)}` as Hex
const CHAIN_ID = 31337, slot = hash('77'), holder = `0x${'55'.repeat(20)}` as const
const wallClock = Date.now.bind(Date)
let ahead = 0
Date.now = () => wallClock() + ahead
const seconds = () => Math.floor(Date.now() / 1000)

const intentFor = (digest: Hex): RelayVoucherIntent => ({
  operation: {chain_id: CHAIN_ID, slot_id: slot, action: 'relay', payload_digest: sha256(digest), description: 'Sponsor this relay session', exp: seconds() + 300},
  operation_sig: `0x${'aa'.repeat(65)}`, delegation: {chain_id: CHAIN_ID, slot_ids: [slot], actions: ['relay'], delegate: holder, nonce: 1, exp: seconds() + 400, signature: `0x${'bb'.repeat(65)}`},
  message_hex: digest, sponsorship_slot: slot})
const voucherFor = (digest: Hex): RelayVoucher => ({
  compound_token: {token_type: 'JWT', seed: hash('01'), epoch: 1, slot_id: slot, vp_hash: hash('02'), holder_hash: hash('03'), rule_hash: hash('04'),
    request_hash: bytesToHex(requestHash(CHAIN_ID, hexToBytes(slot), 'relay', hexToBytes(sha256(digest)))), binding: 'holder_key', verifier_indexes: [0], iat: seconds(), exp: seconds() + 300,
    signatures: [{verifier_index: 0, signature: `0x${'ab'.repeat(64)}`}]},
  verifier_proofs: [{verifier_index: 0, operator: holder, pubkey: hash('05'), proof: []}]})

const session = createRelaySession({chainId: CHAIN_ID, slotId: slot, authorize: async ({sessionDigest}) => voucherFor(sessionDigest)})
const answered = async (body: Uint8Array): Promise<Uint8Array> => {
  const key = (JSON.parse(new TextDecoder().decode(body)) as {session_key: SessionKeyJwk}).session_key
  const digest = bytesToHex(relaySessionDigest(CHAIN_ID, hexToBytes(slot), sessionKeyThumbprint(key))) as Hex
  return new TextEncoder().encode(JSON.stringify(intentFor(digest)))
}
await session.acquire({intent: answered, signal: new AbortController().signal})
// Ten seconds before the voucher's last usable moment: it can still be sent, and its renewal is due.
ahead = 286_000
const unanswered = (): Promise<Uint8Array> => { process.stdout.write('renewal started\n'); return new Promise<Uint8Array>(() => {}) }
if (!session.current({intent: unanswered})) throw new Error('the voucher should still be usable')
