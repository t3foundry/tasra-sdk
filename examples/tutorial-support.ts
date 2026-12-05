/** Shared manifest loading and fresh identities for the runnable examples. */
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {TasraClient, type CredentialPolicyOptions, type IssueCredentialOptions, type TasraIdentity} from '@t3foundry/tasra-sdk/app'
import {createFileStore} from '@t3foundry/tasra-sdk/app/node'
import {loadNetwork} from './network.js'
import {proveServerRefusal as refuse} from './tutorial-negative.js'

export async function createTutorial(name: string, type: string, role: string, names = ['alice', 'bob', 'mallory']) {
  // 1. Load public network configuration and save fresh keys before funding.
  const network = loadNetwork()
  const options = {manifest: network.deployment, verifierAgentUrl: network.verifierAgentUrl}
  const configured = new TasraClient(options)
  const {verifierAgentUrl} = configured
  if (!(await configured.check()).ready || !verifierAgentUrl) throw new Error('Network registries or verifier configuration are unavailable')
  const health = await fetch(verifierAgentUrl + '/health', {signal: AbortSignal.timeout(10_000)})
  if (!health.ok) throw new Error(`Verifier health: HTTP ${health.status}`)
  mkdirSync('.tasra', {recursive: true, mode: 0o700})
  const directory = mkdtempSync(resolve('.tasra', name + '-'))
  const store = createFileStore(directory), wallet = configured.wallets.create()
  await store.save('creator-key', wallet.exportPrivateKey())
  await store.save('network-pin', network.deployment.provenance!.manifestSha256)
  const tasra = new TasraClient({...options, wallet, store})
  // Send AVAX for setup gas; usage credit is deposited separately after slot creation.
  console.log(`Creator: ${wallet.address} on chain ${tasra.deployment.chainId}.`)
  console.log('Fund this address with at least 0.05 AVAX for demo gas. Fuji faucet: https://core.app/tools/testnet-faucet/?subnet=c&token=c. Waiting up to 15 minutes.')
  const deadline = Date.now() + 15 * 60_000
  while (await tasra.chain.client.getBalance({address: wallet.address}) < 5n * 10n ** 16n) {
    if (Date.now() >= deadline) throw new Error(`Creator funding timed out. Preserve private state in ${directory}.`)
    await new Promise(resolve => setTimeout(resolve, 5000))
  }

  // Pause before use so the developer explicitly buys TSRA and credits this slot.
  const awaitUsageCredit = async (slotId: `0x${string}`) => {
    await store.save('slot-id', slotId)
    console.log(`Slot created: ${slotId}. Fund its TSRA usage credit in a second terminal.`)
    console.log(`npx tsx fund-slot.ts ${JSON.stringify(directory)} status --slot ${slotId}`)
    console.log('Follow the funding guide to buy TSRA with EURC, then deposit TSRA into this slot. Waiting up to 15 minutes.')
    const deadline = Date.now() + 15 * 60_000
    while (await tasra.chain.readers.settlement.balanceOf(slotId) === 0n) {
      if (Date.now() >= deadline) throw new Error(`Slot credit timed out. Preserve private state in ${directory}.`)
      await new Promise(resolve => setTimeout(resolve, 5000))
    }
    console.log('Slot has TSRA credit; operations still require enough credit for their network charges.')
  }

  // 2. One reused issuer with a revocation list; fresh people for every run.
  const {issuer, issue} = await tutorialIssuer(tasra)
  const users = Object.fromEntries(await Promise.all(names.map(async name => {
    const identity = tasra.identities.create()
    const credential = await issue({holder: identity, type, claims: {role}})
    return [name, {identity, credential}] as [string, {identity: TasraIdentity; credential: string}]
  })))
  await store.save('identity-keys', {issuer: issuer.exportPrivateKey(),
    users: Object.fromEntries(Object.entries(users).map(([name, user]) => [name, user.identity.exportPrivateKey()]))})
  await store.save('credentials', Object.fromEntries(Object.entries(users).map(([name, user]) => [name, user.credential])))
  const policy = (allowed: string[], identityScope?: CredentialPolicyOptions['identityScope']) => tasra.credentials.policy({
    issuer, type, subjects: allowed.map(name => users[name]!.identity.did), claims: {role: [role]}, identityScope,
  })
  const authorize = (name: string) => tasra.credentials.authorize({verifierAgentUrl, signer: wallet.signer,
    identity: users[name]!.identity, credentials: [users[name]!.credential]})
  // Public evidence is deliberately separate from the SDK's private durable journals.
  const save = (file: string, value: unknown) => writeFileSync(resolve(directory, file),
    JSON.stringify(value, (_, value: unknown) => typeof value === 'bigint' ? value.toString() : value, 2) + '\n', {mode: 0o600})
  const proveServerRefusal = (slotId: `0x${string}`, name: string, action: 'sign' | 'ibe-extract' | 'decrypt',
    payload: {message?: Uint8Array; identity?: string; payloadDigest?: Uint8Array}, queryId = 'access') =>
    refuse(tasra, wallet.signer, slotId, users[name]!.identity, users[name]!.credential, {action, ...payload}, queryId)
  console.log(`Fresh creator and identities ready. Private state: ${directory}`)
  return {tasra, wallet, issuer, issue, users, store, directory, save, policy, authorize, proveServerRefusal, awaitUsageCredit}
}

/**
 * The tutorials' credential issuer, REUSED across runs from `.tasra/issuer`, with a revocation list.
 * Production-posture networks (Fuji) refuse a credential without a revocation status. The issuer
 * hosts its own list: set TASRA_STATUS_LIST_URL to the HTTPS URL you serve it at, and every
 * credential names a bit of that list. The signed list is written to `.tasra/issuer/status-list.jwt`;
 * serve that file's bytes at the URL (Content-Type application/jwt) before a credential is
 * presented. Every verifier keeps a permanent record per issuer list, so the issuer and its ledger
 * are kept, never minted per run.
 */
export async function tutorialIssuer(tasra: TasraClient, directory = resolve('.tasra', 'issuer')) {
  const issuerStore = createFileStore(directory)
  const issuer: TasraIdentity = await issuerStore.withLock('issuer', async () => {
    const seed = await issuerStore.load<Uint8Array>('issuer-key')
    const identity = tasra.identities.create(seed ? {seed} : {})
    if (!seed) await issuerStore.save('issuer-key', identity.exportPrivateKey())
    return identity
  })
  type Issue = Omit<IssueCredentialOptions, 'issuer' | 'status'>
  const url = process.env.TASRA_STATUS_LIST_URL
  if (!url) {
    console.log('TASRA_STATUS_LIST_URL is not set; credentials carry no revocation status '
      + '(a production-posture network such as Fuji refuses them).')
    return {issuer, issue: async (options: Issue) => tasra.credentials.issue({...options, issuer})}
  }
  const list = await tasra.statusLists.open({issuer, url, store: issuerStore})
  // A freshly signed list (valid one day); the issuer serves it at its own URL.
  const listFile = resolve(directory, 'status-list.jwt')
  writeFileSync(listFile, await list.sign({ttlSecs: 86_400}), {mode: 0o644})
  console.log(`Issuer ${issuer.did.slice(0, 32)}... revocation list for ${list.url} written to ${listFile}; serve it at that URL.`)
  return {issuer, list, issue: async (options: Issue) =>
    tasra.credentials.issue({...options, issuer, status: await list.allocate(options.holder.did)})}
}

export function stopped(error: unknown) {
  const message = (error instanceof Error ? error.message : String(error)).replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+(?:~[\w.-]*)*/g, '[credential omitted]')
  console.error(`Stopped: ${message}`)
  process.exitCode = 1
}
