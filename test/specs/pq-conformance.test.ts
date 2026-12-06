import {readFileSync} from 'node:fs'
import {expect, test} from 'vitest'
import {generateHybridKeypair, concat, be64} from '../../src/crypto/pq.js'
import {decodePqDataHeader, decodePqRoster, decryptPqData, pqDataHeaderDigest, pqRosterCommitment, pqRosterBytes, pqReleaseContext, type PqRoster} from '../../src/crypto/pq-data.js'
import {hexToBytes, bytesToHex} from '../../src/crypto/hex.js'

const v = JSON.parse(readFileSync(new URL('../fixtures/pq/rust-data.json', import.meta.url), 'utf8')) as {
  keys:{operator:number; seed:string; public_key:string}[]
  header:string; header_digest:string; roster:string; roster_commitment:string; nonce:string; ciphertext:string; plaintext:string; request_hash:string
  shares:{operator:number; verifying_share:string; classical_value:string; classical:{enc:string;ciphertext:string}; pq:{enc:string;ciphertext:string}}[]
}
test('shared stored-roster vectors reject invalid recipient keys at decode', () => {
  const vectors = JSON.parse(readFileSync(new URL('../fixtures/pq/roster-validation.json', import.meta.url), 'utf8')) as {valid:string;invalid:{name:string;roster:string}[]}
  const encoded = hexToBytes(vectors.valid)
  expect(pqRosterBytes(decodePqRoster(encoded))).toEqual(encoded)
  for (const vector of vectors.invalid) {
    expect(() => decodePqRoster(hexToBytes(vector.roster)), vector.name).toThrow()
  }
})
test('Rust data header, hybrid replies and data body open in TypeScript',async()=>{
  const encoded = hexToBytes(v.header), header = decodePqDataHeader(encoded)
  const roster:PqRoster = {...header.context,committeeVersion:0n,threshold:3,members:new Map(v.keys.slice(0,5).map(k=>[k.operator,hexToBytes(k.public_key)]))}
  expect(bytesToHex(pqDataHeaderDigest(encoded))).toBe('0x'+v.header_digest)
  expect(bytesToHex(pqRosterBytes(roster))).toBe('0x'+v.roster)
  expect(bytesToHex(pqRosterCommitment(roster))).toBe('0x'+v.roster_commitment)
  const client=await generateHybridKeypair(hexToBytes(v.keys[5]!.seed))
  const classical:{identifier:number;value:Uint8Array}[]=[], pq:{operator:number;bytes:Uint8Array}[]=[]
  const hash=hexToBytes(v.request_hash), verifying=new Map<number,Uint8Array>()
  try{
    expect(client.publicKey).toEqual(hexToBytes(v.keys[5]!.public_key))
    for(const share of v.shares.slice(0,3)){
      const vs=hexToBytes(share.verifying_share)
      const value=await client.open(concat(hash,new Uint8Array([share.operator>>>8,share.operator&255]),be64(0),vs),{enc:hexToBytes(share.classical.enc),ciphertext:hexToBytes(share.classical.ciphertext)})
      expect(value).toEqual(hexToBytes(share.classical_value))
      classical.push({identifier:share.operator,value});verifying.set(share.operator,vs.subarray(0,96))
      pq.push({operator:share.operator,bytes:await client.open(pqReleaseContext(encoded,share.operator,hash),{enc:hexToBytes(share.pq.enc),ciphertext:hexToBytes(share.pq.ciphertext)})})
    }
    expect(decryptPqData({header:encoded,nonce:hexToBytes(v.nonce),ciphertext:hexToBytes(v.ciphertext)},roster,verifying,classical,pq)).toEqual(hexToBytes(v.plaintext))
  }finally{classical.forEach(s=>s.value.fill(0));pq.forEach(s=>s.bytes.fill(0));client.destroy()}
})
