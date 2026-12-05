import {writeFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {savedCreator, store, tasra} from './learning-context.js'

// Restore the issuer whose rule was committed when this slot was created.
const issuerKey = await store.load<Uint8Array>('issuer-key')
if (!issuerKey) throw new Error('Complete the create-slot lesson first')
const issuer = tasra.identities.create({seed: issuerKey})
const alice = await store.withLock('alice', async () => {
  const identity = tasra.identities.create({seed: await store.load<Uint8Array>('alice-key')})
  await store.save('alice-key', identity.exportPrivateKey())
  return identity
})
// Production-posture networks (Fuji) refuse a credential without a revocation status. The issuer
// hosts its own list: with TASRA_STATUS_LIST_URL set, name a bit of it and write the signed list,
// which you serve at that URL (Content-Type application/jwt) before presenting the credential.
let status
const statusListUrl = process.env.TASRA_STATUS_LIST_URL
if (statusListUrl) {
  const list = await tasra.statusLists.open({issuer, url: statusListUrl, store})
  status = await list.allocate(alice.did)
  const listFile = resolve('.tasra', 'first-slot', 'status-list.jwt')
  writeFileSync(listFile, await list.sign(), {mode: 0o644})
  console.log(`Revocation list for ${statusListUrl} written to ${listFile}; serve it at that URL.`)
}
const credential = tasra.credentials.issue({
  issuer, holder: alice, type: 'urn:my-app:member', claims: {name: 'Alice'}, status,
})
const creator = await savedCreator()
if (!tasra.verifierAgentUrl) throw new Error('The network manifest must advertise a verifier agent')

// Prepare the callback; credentials are presented only when an operation calls it.
export const authorize = tasra.credentials.authorize({
  verifierAgentUrl: tasra.verifierAgentUrl, signer: creator.signer,
  identity: alice, credentials: [credential],
})
console.log('Alice has a membership credential ready for the signing lesson.')
