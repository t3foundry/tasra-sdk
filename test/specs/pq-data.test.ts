import {readFileSync} from 'node:fs'
import {expect, test} from 'vitest'
import {sha256} from '@noble/hashes/sha256'
import {encryptPqData, decryptPqData, rewrapPqData, decodePqDataHeader, type PqRoster, type PqDataContext} from '../../src/crypto/pq-data.js'
import {generateHybridKeypair, concat, type HybridKeypair} from '../../src/crypto/pq.js'
import {hexToBytes} from '../../src/crypto/hex.js'
import {markAuthenticatedRoster} from '../../src/internal/pqRosterTrust.js'
import {sealPostQuantumRecord, inspectPostQuantumRecord, postQuantumRecordBinding, openPostQuantumRecord, rewrapPostQuantumRecord} from '../../src/crypto/pq-record.js'
import {createPostQuantumDecryptionRecipient} from '../../src/crypto/recipient.js'
import {base64Decode} from '../../src/crypto/envelope.js'
import {bytesToHex} from '../../src/crypto/hex.js'
import type {PqDataRecipients} from '../../src/chain/pqData.js'

const v = JSON.parse(readFileSync(new URL('../ibe-vectors.json', import.meta.url), 'utf8')) as {
  mpk: string; identity: string
  shares: {identifier: number; d_i: string}[]
  verifying_shares: {identifier: number; g2: string}[]
}
const utf8 = (s: string) => new TextEncoder().encode(s)
const context: PqDataContext = {chainId: 43112n, registry: new Uint8Array(20).fill(1), slot: new Uint8Array(32).fill(2), epoch: 0n, documentId: new Uint8Array(32).fill(3), identity: v.identity, authorization: {kind: 'confidentiality-only'}}
const classical = v.shares.map(s => ({identifier: s.identifier, value: hexToBytes(s.d_i)}))
const verifying = new Map(v.verifying_shares.map(s => [s.identifier, hexToBytes(s.g2)]))
async function setup(ids = [11, 23, 37]) {
  const keys = new Map<number, HybridKeypair>()
  for (const id of ids) keys.set(id, await generateHybridKeypair())
  const roster: PqRoster = {...context, committeeVersion: 0n, threshold: 2, members: new Map([...keys].map(([id, key]) => [id, key.publicKey]))}
  return {keys, roster: markAuthenticatedRoster(roster), destroy() {keys.forEach(k => k.destroy())}}
}
async function originalShares(header: Uint8Array, keys: Map<number, HybridKeypair>) {
  const e = decodePqDataHeader(header).envelope
  return Promise.all(e.shares.filter(s => keys.has(s.operator)).map(async s => {
    const aad = concat(utf8('keykeeper:pq-envelope-share:v1'), e.roster, e.id, e.context, new Uint8Array([s.operator >>> 8, s.operator & 255]), s.commitment)
    return {operator: s.operator, bytes: await keys.get(s.operator)!.open(aad, s.sealed)}
  }))
}
test('data needs both classical and distinct PQ contributions; rewrap preserves body', async () => {
  const old = await setup(), next = await setup([11, 49, 61])
  next.roster.committeeVersion = 1n
  markAuthenticatedRoster(next.roster)
  const contributions: {bytes: Uint8Array}[] = []
  try {
    const plaintext = utf8('ADR-0078 full client round trip')
    const data = await encryptPqData(context, old.roster, hexToBytes(v.mpk), plaintext)
    const pq = await originalShares(data.header, old.keys); contributions.push(...pq)
    expect(decryptPqData(data, old.roster, verifying, classical, pq.slice(0, 2))).toEqual(plaintext)
    expect(() => decryptPqData(data, old.roster, verifying, classical, pq.slice(0, 1))).toThrow()
    expect(() => decryptPqData(data, old.roster, verifying, [], pq)).toThrow()
    expect(() => decryptPqData(data, old.roster, verifying, classical, [pq[0]!, pq[0]!])).toThrow()
    const originalBody = sha256(data.ciphertext)
    const candidate = await rewrapPqData(data.header, old.roster, next.roster, hexToBytes(v.mpk), verifying, classical, pq)
    const nextPq = await originalShares(candidate, next.keys); contributions.push(...nextPq)
    expect(decryptPqData({...data, header: candidate}, next.roster, verifying, classical, nextPq)).toEqual(plaintext)
    expect(sha256(data.ciphertext)).toEqual(originalBody)
    expect(() => decryptPqData({...data, header: candidate}, next.roster, verifying, classical, pq)).toThrow()
    expect(decryptPqData(data, old.roster, verifying, classical, pq)).toEqual(plaintext)
    const tampered = data.header.slice(); tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 1
    expect(() => decryptPqData({...data, header: tampered}, old.roster, verifying, classical, pq)).toThrow()
  } finally {contributions.forEach(c => c.bytes.fill(0)); old.destroy(); next.destroy()}
})

test.each([30, 50])('headers at %i recipients fit the 80 KiB binary budget', async count => {
  const peers = await setup(Array.from({length: count}, (_, i) => i + 1))
  try {
    const data = await encryptPqData(context, peers.roster, hexToBytes(v.mpk), new Uint8Array())
    expect(data.header.length).toBeLessThan(80 * 1024)
    expect(decodePqDataHeader(data.header).envelope.shares).toHaveLength(count)
  } finally {peers.destroy()}
})

test('durable record survives JSON storage and rewrap; substituted metadata and stale enrollment refuse', async () => {
  const old = await setup(), next = await setup([11, 49, 61])
  const recipient = await createPostQuantumDecryptionRecipient()
  const contributions: {bytes: Uint8Array}[] = []
  const discovered = (peers: typeof old): PqDataRecipients => ({
    roster: peers.roster, masterPublicKey: hexToBytes(v.mpk),
    sharing: {} as PqDataRecipients['sharing'], // Encryption uses the authenticated roster + MPK only.
    recipients: new Map([...peers.roster.members].map(([operator, key]) => [`https://keeper-${operator}.example`, {
      operator, keyGeneration: 7, keyId: bytesToHex(sha256(concat(utf8('keykeeper:pq-data-key-id:v1'), key))),
    }])),
  })
  try {
    const plaintext = utf8('durable optional PQ record')
    const record = JSON.parse(JSON.stringify(await sealPostQuantumRecord(discovered(old), v.identity, plaintext))) as Awaited<ReturnType<typeof sealPostQuantumRecord>>
    const inspected = inspectPostQuantumRecord(record)
    expect([...inspected.generations.values()]).toEqual([7, 7, 7])
    expect(postQuantumRecordBinding(record, recipient).decryption.pq_header_digest).toBeDefined()
    const pq = await originalShares(base64Decode(record.header), old.keys); contributions.push(...pq)
    expect(openPostQuantumRecord(record, verifying, classical, pq)).toEqual(plaintext)
    const candidate = await rewrapPostQuantumRecord(record, discovered(next), verifying, classical, pq)
    expect(candidate.ciphertext).toBe(record.ciphertext)
    expect(candidate.nonce).toBe(record.nonce)
    expect(inspectPostQuantumRecord(candidate).context).toEqual(inspected.context)
    const nextPq = await originalShares(base64Decode(candidate.header), next.keys); contributions.push(...nextPq)
    expect(openPostQuantumRecord(candidate, verifying, classical, nextPq)).toEqual(plaintext)
    expect(openPostQuantumRecord(record, verifying, classical, pq)).toEqual(plaintext)
    const corrupted = structuredClone(record); corrupted.keys[0]!.keyId = '00'.repeat(32)
    expect(() => inspectPostQuantumRecord(corrupted)).toThrow('key ID mismatch')
    expect(() => inspectPostQuantumRecord({...record, roster: candidate.roster})).toThrow('roster mismatch')
    markAuthenticatedRoster(old.roster, Date.now() - 1)
    await expect(sealPostQuantumRecord(discovered(old), v.identity, plaintext)).rejects.toThrow('recent authenticated')
  } finally {contributions.forEach(c => c.bytes.fill(0)); recipient.destroy(); old.destroy(); next.destroy()}
})
