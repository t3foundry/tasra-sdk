import {readFileSync} from 'node:fs'
import {expect, test, vi} from 'vitest'
import {ed25519} from '@noble/curves/ed25519'
import {sha256} from '@noble/hashes/sha256'
import {encodePacked, keccak256, type Hex} from 'viem'
import {readPqDataRecipients, readPqDataHeadroom} from '../../src/chain/pqData.js'
import type {TasraChainClient} from '../../src/chain/client.js'
import {generateHybridKeypair, concat, be64, HYBRID_RECIPIENT_SUITE} from '../../src/crypto/pq.js'
import {base64Encode} from '../../src/crypto/envelope.js'
import {bytesToHex, hexToBytes} from '../../src/crypto/hex.js'
import {requireAuthenticatedRoster} from '../../src/internal/pqRosterTrust.js'

const v = JSON.parse(readFileSync(new URL('../ibe-vectors.json', import.meta.url), 'utf8')) as {mpk: string; verifying_shares: {identifier:number; g2:string; g1:string}[]}
const slot = ('0x' + '22'.repeat(32)) as Hex, registry = ('0x' + '44'.repeat(20)) as Hex
const utf8 = (s:string) => new TextEncoder().encode(s)
async function setup() {
  const keys = await Promise.all(v.verifying_shares.map(() => generateHybridKeypair()))
  const identity = keys.map((_,i) => new Uint8Array(32).fill(i+1))
  const operators = keys.map((_,i) => ('0x'+(i+1).toString(16).padStart(40,'0')) as Hex)
  const slotState = {exists:true,cancelled:false,mode:1,publicKey:v.mpk,epoch:0n,committeeVersion:7n,threshold:{k:2,n:3}}
  let substitute = false, missing = -1, changed = false, wrongId = false, retired = false, age = 0
  const chain = {addresses:{KeyRegistry:registry},client:{getChainId:async()=>43112},readers:{
    keyRegistry:{getKeySlot:async()=>({...slotState,committeeVersion:changed?8n:7n}),assignedNodes:async()=>operators},
    nodeRegistry:{nodeOf:async(op:string)=>{const i=operators.indexOf(op as Hex);return{url:`https://keeper-${i}.example`,pubkey:bytesToHex(ed25519.getPublicKey(identity[i]!))}},operatorIdOf:async(op:string)=>BigInt(wrongId?99:v.verifying_shares[operators.indexOf(op as Hex)]!.identifier)},
  }} as unknown as TasraChainClient
  const fetchImpl: typeof fetch = async input => {
    const url = new URL(String(input)), i = Number(/keeper-(\d+)/.exec(url.hostname)![1]), share = v.verifying_shares[i]!
    if(url.pathname.endsWith('/bls-share-report')) {
      const verifying = bytesToHex(concat(hexToBytes(share.g2),hexToBytes(share.g1))) as Hex
      const hash=hexToBytes(keccak256(encodePacked(['string','uint64','bytes32','uint64','uint64','uint32','address','bytes'],['keykeeper-committee/keeper-share-report/v1',43112n,slot,0n,7n,share.identifier,operators[i]!,verifying])))
      return Response.json({slot_id:slot,epoch:0,committee_version:7,identifier:share.identifier,operator:operators[i],pubkey:bytesToHex(ed25519.getPublicKey(identity[i]!)),verifying_share:verifying,signature:bytesToHex(ed25519.sign(hash,identity[i]!))})
    }
    if(i===missing)return new Response('unavailable',{status:503})
    const publicKey=keys[i]!.publicKey, keyId=bytesToHex(sha256(concat(utf8('keykeeper:pq-data-key-id:v1'),publicKey)))
    const issued=Math.floor(Date.now()/1000)-age, size=new Uint8Array(4);new DataView(size.buffer).setUint32(0,publicKey.length)
    const msg=concat(utf8('keykeeper:pq-data-key-status-attestation:v1'),be64(43112),hexToBytes(registry),new Uint8Array([share.identifier>>>8,share.identifier&255]),be64(0),be64(issued),size,publicKey,new Uint8Array([retired?0:1]))
    const signer=substitute?new Uint8Array(32).fill(99):identity[i]!
    return Response.json({suite:HYBRID_RECIPIENT_SUITE,chain_id:43112,registry,operator_id:share.identifier,generation:0,key_id:keyId,public_key:base64Encode(publicKey),issued_at:issued,signer:bytesToHex(ed25519.getPublicKey(signer)),signature:bytesToHex(ed25519.sign(msg,signer)),current:!retired})
  }
  return {chain,fetchImpl,keys,setRetired(){retired=true},setAge(seconds:number){age=seconds},setSubstitute(){substitute=true},setMissing(i:number){missing=i},setChanged(){changed=true},setWrongId(){wrongId=true},destroy(){keys.forEach(k=>k.destroy())}}
}
test('discovery authenticates registration; roster mutation invalidates write authority',async()=>{
  const f=await setup()
  try{
    const result=await readPqDataRecipients(f.chain,slot,{fetchImpl:f.fetchImpl})
    expect(result.roster.members.size).toBe(3)
    expect(()=>requireAuthenticatedRoster(result.roster)).not.toThrow()
    const original=structuredClone(result.roster)
    expect(()=>requireAuthenticatedRoster(original)).toThrow('authenticated chain discovery')
    const generations=new Map([...result.recipients.values()].map(m=>[m.operator,m.keyGeneration]))
    const full=await readPqDataHeadroom(f.chain,original,generations,{fetchImpl:f.fetchImpl})
    expect(full.headroom).toBe(1)
    f.setMissing(0)
    const reduced=await readPqDataHeadroom(f.chain,original,generations,{fetchImpl:f.fetchImpl})
    expect(reduced.headroom).toBe(0)
    expect(reduced.failures).toHaveLength(1)
    await expect(readPqDataRecipients(f.chain,slot,{fetchImpl:f.fetchImpl})).rejects.toThrow('HTTP 503')
    result.roster.threshold=1
    expect(()=>requireAuthenticatedRoster(result.roster)).toThrow('remain unchanged')
  }finally{f.destroy()}
})
test.each(['substitute','identifier','membership'] as const)('discovery refuses %s substitution',async kind=>{
  const f=await setup()
  try{
    if(kind==='substitute')f.setSubstitute()
    if(kind==='identifier')f.setWrongId()
    const fetchImpl: typeof fetch=async(input,init)=>{const r=await f.fetchImpl(input,init);if(kind==='membership'&&String(input).includes('/v1/pq/'))f.setChanged();return r}
    await expect(readPqDataRecipients(f.chain,slot,{fetchImpl})).rejects.toThrow()
  }finally{f.destroy()}
})

test('new writes refuse retired or stale attestations, while original keys remain readable',async()=>{
  const f=await setup()
  try {
    const result=await readPqDataRecipients(f.chain,slot,{fetchImpl:f.fetchImpl})
    const generations=new Map([...result.recipients.values()].map(m=>[m.operator,m.keyGeneration]))
    f.setAge(301)
    await expect(readPqDataRecipients(f.chain,slot,{fetchImpl:f.fetchImpl})).rejects.toThrow('recent active')
    expect((await readPqDataHeadroom(f.chain,result.roster,generations,{fetchImpl:f.fetchImpl})).available).toBe(3)
    f.setAge(0);f.setRetired()
    await expect(readPqDataRecipients(f.chain,slot,{fetchImpl:f.fetchImpl})).rejects.toThrow('recent active')
    expect((await readPqDataHeadroom(f.chain,result.roster,generations,{fetchImpl:f.fetchImpl})).available).toBe(3)
    const now=Date.now();vi.spyOn(Date,'now').mockReturnValue(now+301_000)
    expect(()=>requireAuthenticatedRoster(result.roster)).toThrow('recent authenticated')
  }finally{vi.restoreAllMocks();f.destroy()}
})

test('compatibility checks agent and every active verifier; missing or oversized profiles refuse', async () => {
  const {checkPqDataCompatibility} = await import('../../src/chain/pqData.js')
  const ops = ['0x'+'01'.repeat(20), '0x'+'02'.repeat(20)]
  const chain = {client:{getChainId:async()=>43112},readers:{nodeRegistry:{activeOperators:async()=>ops}},
    readMany:async(_registry:string,method:string)=>method==='hasTag'?[true,true]:ops.map((_,i)=>({url:`https://verifier-${i}.example`,pubkey:'0x'+'01'.repeat(32)})),
  } as unknown as TasraChainClient
  const urls: string[] = []
  const fetchImpl: typeof fetch = async input => {
    urls.push(String(input))
    return Response.json({profiles:['adr78-confidentiality-v1'],pq_release_authorization:false})
  }
  await checkPqDataCompatibility(chain,'https://agent.example',{fetchImpl})
  expect(urls.sort()).toEqual(['https://agent.example/v1/pq/capabilities','https://verifier-0.example/v1/pq/capabilities','https://verifier-1.example/v1/pq/capabilities'])
  await expect(checkPqDataCompatibility(chain,'https://agent.example',{fetchImpl:async()=>new Response('',{status:404})})).rejects.toThrow('HTTP 404')
  await expect(checkPqDataCompatibility(chain,'https://agent.example',{fetchImpl:async()=>Response.json({profiles:[],pq_release_authorization:false})})).rejects.toThrow('unsupported')
  await expect(checkPqDataCompatibility(chain,'https://agent.example',{fetchImpl:async()=>new Response('x'.repeat(4097))})).rejects.toThrow('4096')
})
