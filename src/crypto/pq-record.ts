import {sha256} from '@noble/hashes/sha256'
import {randomBytes} from '@noble/hashes/utils'
import {base64Encode,base64Decode} from './envelope.js'
import {bytesToHex,hexToBytes} from './hex.js'
import {concat} from './pq.js'
import {decodePqDataHeader,decodePqRoster,pqRosterBytes,pqRosterCommitment,encryptPqData,decryptPqData,rewrapPqData,pqDataHeaderDigest,type PqContribution} from './pq-data.js'
import {decryptionBinding,postQuantumIbeContentDigest,type PostQuantumRecipient} from './recipient.js'
import type {PqDataRecipients,PqRecipientMetadata} from '../chain/pqData.js'
import type {IbeDecryptionShare,IbeVerifyingShares} from './ibe.js'

/** Durable, JSON-safe encrypted record, including original roster and key generations.
 * Persist the entire object. It contains no plaintext or private key.
 * Encryption is permissionless: authenticate record origin separately. Key-generation
 * metadata tampering can deny recovery, as can deletion or whole-record replacement.
 */
export interface PostQuantumRecord {
  /** Versioned bounded-record profile. */
  profile:'pq-record-v1'
  /** Base64 canonical header, binding both wrapping halves and the policy. */
  header:string
  /** Base64 original roster, checked against the header commitment. */
  roster:string
  /** Original key generations and IDs; persist all entries. */
  keys:PqRecipientMetadata[]
  /** Base64 12-byte body nonce. */
  nonce:string
  /** Base64 authenticated body ciphertext, up to 1 MiB plus tag. */
  ciphertext:string
}
function parse(record:PostQuantumRecord) {
  if (!record || record.profile!=='pq-record-v1' || Object.keys(record).sort().join(',')!=='ciphertext,header,keys,nonce,profile,roster' || typeof record.header!=='string' || record.header.length>109228 || typeof record.roster!=='string' || record.roster.length>133336 || typeof record.nonce!=='string' || record.nonce.length!==16 || typeof record.ciphertext!=='string' || record.ciphertext.length>1398124 || !Array.isArray(record.keys) || record.keys.length>50) throw new Error('invalid PQ record')
  const encoded=base64Decode(record.header),header=decodePqDataHeader(encoded),roster=decodePqRoster(base64Decode(record.roster))
  if(bytesToHex(pqRosterCommitment(roster))!==bytesToHex(header.envelope.roster) || roster.chainId!==header.context.chainId || roster.epoch!==header.context.epoch || bytesToHex(roster.registry)!==bytesToHex(header.context.registry) || bytesToHex(roster.slot)!==bytesToHex(header.context.slot) || record.keys.length!==roster.members.size)throw new Error('PQ record roster mismatch')
  const seen=new Set<number>(),generations=new Map<number,number>()
  for(const k of record.keys){
    if(!k || Object.keys(k).sort().join(',')!=='keyGeneration,keyId,operator' || !roster.members.has(k.operator)||seen.has(k.operator)||!Number.isSafeInteger(k.keyGeneration)||k.keyGeneration<0||typeof k.keyId!=='string'||k.keyId.length>66)throw new Error('invalid original PQ key metadata')
    const keyId=sha256(concat(new TextEncoder().encode('keykeeper:pq-data-key-id:v1'),roster.members.get(k.operator)!))
    if(bytesToHex(keyId)!==bytesToHex(hexToBytes(k.keyId)))throw new Error('original PQ key ID mismatch')
    seen.add(k.operator);generations.set(k.operator,k.keyGeneration)
  }
  const nonce=base64Decode(record.nonce),ciphertext=base64Decode(record.ciphertext)
  if(nonce.length!==12||ciphertext.length<16||ciphertext.length>1024*1024+16)throw new Error('invalid PQ record body')
  return {data:{header:encoded,nonce,ciphertext},header,roster,generations}
}
/** Validate a saved record and recover public metadata for headroom/discovery.
 * @param record - Complete persisted record.
 */
export function inspectPostQuantumRecord(record:PostQuantumRecord) {
  const {header,roster,generations}=parse(record)
  return {context:header.context,roster,generations}
}
/** Encrypt at most 1 MiB with authenticated current recipients and a fresh DEK.
 * @param recipients - Recent authenticated chain discovery.
 * @param identity - Exact IBE identity accepted by the access rule.
 * @param plaintext - At most 1 MiB of application data.
 */
export async function sealPostQuantumRecord(recipients:PqDataRecipients,identity:string,plaintext:Uint8Array):Promise<PostQuantumRecord> {
  const r=recipients.roster
  const keys=[...recipients.recipients.values()].map(k=>({...k})).sort((a,b)=>a.operator-b.operator)
  const roster=base64Encode(pqRosterBytes(r))
  const data=await encryptPqData({chainId:r.chainId,registry:r.registry,slot:r.slot,epoch:r.epoch,documentId:randomBytes(32),identity,authorization:{kind:'confidentiality-only'}},r,recipients.masterPublicKey,plaintext)
  const record:PostQuantumRecord={profile:'pq-record-v1',header:base64Encode(data.header),roster,keys,nonce:base64Encode(data.nonce),ciphertext:base64Encode(data.ciphertext)}
  parse(record)
  return record
}
/** Bind the complete saved header to a fresh client recipient before holder authorization.
 * @param record - Complete saved record.
 * @param client - Fresh client-held hybrid response recipient.
 */
export function postQuantumRecordBinding(record:PostQuantumRecord,client:PostQuantumRecipient) {
  const parsed=parse(record),digest=pqDataHeaderDigest(parsed.data.header),epoch=Number(parsed.header.context.epoch)
  if(!Number.isSafeInteger(epoch))throw new Error('epoch exceeds SDK safe integer range')
  const binding=decryptionBinding(postQuantumIbeContentDigest(new TextEncoder().encode(parsed.header.context.identity),digest),epoch,client)
  binding.decryption.pq_header_digest=bytesToHex(digest)
  return binding
}
/** Open locally after collecting both contribution types. Caller clears the contributions.
 * @param record - Complete saved record.
 * @param verifying - Authenticated BLS G2 verifying shares.
 * @param classical - Independently verified classical extraction contributions.
 * @param pq - Original PQ contributions, checked against their commitments.
 */
export function openPostQuantumRecord(record:PostQuantumRecord,verifying:IbeVerifyingShares,classical:IbeDecryptionShare[],pq:PqContribution[]):Uint8Array {
  const parsed=parse(record)
  return decryptPqData(parsed.data,parsed.roster,verifying,classical,pq)
}
/** Produce a candidate record under fresh recipients, preserving the body and policy.
 * Open the candidate through its new recipients before atomically replacing the saved record.
 * This verification is a second authorized, metered quorum release. Canonical BLS key
 * rotation cannot be repaired by rewrapping; only same-key-epoch membership changes apply.
 * @param record - Original record, retained until the candidate is verified.
 * @param recipients - Fresh authenticated discovery under the same BLS key epoch.
 * @param verifying - Authenticated BLS G2 verifying shares.
 * @param classical - Authorized classical contributions for the original record.
 * @param pq - Authorized original PQ contributions.
 */
export async function rewrapPostQuantumRecord(record:PostQuantumRecord,recipients:PqDataRecipients,verifying:IbeVerifyingShares,classical:IbeDecryptionShare[],pq:PqContribution[]):Promise<PostQuantumRecord> {
  const snapshot=structuredClone(record),parsed=parse(snapshot)
  const roster=base64Encode(pqRosterBytes(recipients.roster)),keys=[...recipients.recipients.values()].map(k=>({...k})).sort((a,b)=>a.operator-b.operator)
  const header=await rewrapPqData(parsed.data.header,parsed.roster,recipients.roster,recipients.masterPublicKey,verifying,classical,pq)
  const candidate={...snapshot,header:base64Encode(header),roster,keys}
  parse(candidate)
  return candidate
}
