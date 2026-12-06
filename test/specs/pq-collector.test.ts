import {readFileSync} from 'node:fs'
import {expect, test} from 'vitest'
import {sha256} from '@noble/hashes/sha256'
import {generateHybridKeypair, sealHybrid, concat, be64} from '../../src/crypto/pq.js'
import {createPostQuantumDecryptionRecipient, recipientPayloadDigest, postQuantumIbeContentDigest} from '../../src/crypto/recipient.js'
import {decodePqDataHeader, pqDataHeaderDigest, pqReleaseContext, type PqRoster} from '../../src/crypto/pq-data.js'
import {collectSealedPartials, type SealedRequestOpts} from '../../src/decryption/sealed.js'
import {requestHash} from '../../src/oid4vp/binding.js'
import {bytesToHex, hexToBytes} from '../../src/crypto/hex.js'
import {base64Encode} from '../../src/crypto/envelope.js'

const v=JSON.parse(readFileSync(new URL('../fixtures/pq/rust-data.json',import.meta.url),'utf8')) as {
  header:string;request_hash:string; keys:{operator:number;seed:string;public_key:string}[]
  shares:{operator:number;verifying_share:string;classical_value:string;pq:{enc:string;ciphertext:string}}[]
}
const utf8=(s:string)=>new TextEncoder().encode(s)
test.each([false,true])('PQ collector uses both thresholds and refuses omitted PQ replies (omit=%s)',async omit=>{
  const encoded=hexToBytes(v.header),h=decodePqDataHeader(encoded)
  const fixtureClient=await generateHybridKeypair(hexToBytes(v.keys[5]!.seed)), client=await createPostQuantumDecryptionRecipient()
  const opened=new Map<number,Uint8Array>(),partials:{value:Uint8Array;pqContribution?:Uint8Array}[]=[]
  const called:string[]=[]
  const roster:PqRoster={...h.context,committeeVersion:0n,threshold:3,members:new Map(v.keys.slice(0,5).map(k=>[k.operator,hexToBytes(k.public_key)]))}
  try{
    for(const s of v.shares)opened.set(s.operator,await fixtureClient.open(pqReleaseContext(encoded,s.operator,hexToBytes(v.request_hash)),{enc:hexToBytes(s.pq.enc),ciphertext:hexToBytes(s.pq.ciphertext)}))
    const digest=recipientPayloadDigest(postQuantumIbeContentDigest(utf8(h.context.identity),pqDataHeaderDigest(encoded)),0,client.recipient)
    const hash=requestHash(43112,h.context.slot,'ibe-extract',digest)
    const opts:SealedRequestOpts={chainId:43112,ciphertextEpoch:0,threshold:1,recipient:client,nodeUrls:[...v.shares.map(s=>`https://keeper-${s.operator}.example`),'https://joiner.example'],
      verifyingShares:new Map(v.shares.map(s=>[s.operator,hexToBytes(s.verifying_share)])),
      committeeToken:{token_type:'JWT',slot_id:bytesToHex(h.context.slot),request_hash:bytesToHex(hash),binding:'holder_key',seed:'00'.repeat(32),epoch:7,vp_hash:'01'.repeat(32),holder_hash:'02'.repeat(32),rule_hash:'03'.repeat(32),iat:0,exp:9999999999,verifier_indexes:[],signatures:[]},
      pqData:{header:encoded,roster,recipients:new Map(v.keys.slice(0,5).map(k=>[`https://keeper-${k.operator}.example`,{operator:k.operator,keyGeneration:0,keyId:bytesToHex(sha256(concat(utf8('keykeeper:pq-data-key-id:v1'),hexToBytes(k.public_key))))}]))},
      fetchImpl:async(input,init)=>{
        const url=String(input);called.push(url)
        const id=Number(/keeper-(\d+)/.exec(url)![1]),s=v.shares.find(s=>s.operator===id)!
        const body=JSON.parse(String(init?.body)) as {pq_data:{header:string;key_generation:number};recipient:{public_key:string}}
        expect(body.pq_data.header).toBe(base64Encode(encoded));expect(body.pq_data.key_generation).toBe(0)
        const publicKey=hexToBytes(body.recipient.public_key),vs=hexToBytes(s.verifying_share)
        const sealed=await sealHybrid(publicKey,concat(hash,new Uint8Array([id>>>8,id&255]),be64(0),vs),hexToBytes(s.classical_value))
        const pq=await sealHybrid(publicKey,pqReleaseContext(encoded,id,hash),opened.get(id)!)
        const wire=(s:{enc:Uint8Array;ciphertext:Uint8Array})=>({enc:base64Encode(s.enc),ciphertext:base64Encode(s.ciphertext)})
        return Response.json({identifier:id,epoch:0,key_slot_id:bytesToHex(h.context.slot),verifying_share:base64Encode(vs),sealed_share:wire(sealed),...(!omit?{pq_sealed_share:wire(pq)}:{})})
      },
    }
    if(omit)await expect(collectSealedPartials(opts,'ibe-extract',utf8(h.context.identity))).rejects.toThrow('threshold not met')
    else{
      const result=await collectSealedPartials(opts,'ibe-extract',utf8(h.context.identity));partials.push(...result)
      expect(result).toHaveLength(3)
      for(const p of result)expect(p.pqContribution).toEqual(opened.get(p.identifier))
    }
    expect(called).toHaveLength(5)
    expect(called.some(u=>u.includes('joiner'))).toBe(false)
  }finally{partials.forEach(p=>{p.value.fill(0);p.pqContribution?.fill(0)});opened.forEach(p=>p.fill(0));fixtureClient.destroy();client.destroy()}
})
