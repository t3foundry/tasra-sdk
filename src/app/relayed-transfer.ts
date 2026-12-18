// A named, durable call carried by the relayer: `wallet.transfer` for an account that sends nothing.
//
// The call is signed as a forward request and the relayer pays its gas. The signed request is saved
// in the application store under the transaction's name BEFORE any relayer receives it, so calling
// again with the same name resumes or observes that one request. A second request is signed only
// once the chain shows the first can no longer execute.

import {keccak256, toHex, type Address, type Hex} from 'viem'
import {createRegisteredRelaySubmitter, type RelayAttempt} from '../chain/registeredRelay.js'
import type {RelayConfig} from '../chain/write.js'
import {TasraError} from '../errors.js'
import type {TasraApplication} from './client.js'
import type {ApplicationStore} from './ready-slot.js'
import type {TasraWallet, WalletTransactionJournal} from './wallet.js'

/**
 * Submit one named contract call through the relayer and return its journal, in the shape and under
 * the store key `wallet.transfer` uses: a name identifies one transaction whichever way it went.
 * @param app Application client for the deployment.
 * @param wallet Account the call is forwarded for; it signs the forward request and sends nothing.
 * @param relay Approved relay configuration. Its own attempt persistence is replaced by the store's record for this name.
 * @param name Durable name of the transaction.
 * @param call Target contract, exact calldata and the label the relayer sees.
 * @param store Private atomic store.
 */
export async function relayedTransfer(app: Pick<TasraApplication, 'deployment' | 'chain'>, wallet: TasraWallet, relay: RelayConfig, name: string,
  call: {to: Address; data: Hex; label: string}, store: ApplicationStore): Promise<WalletTransactionJournal> {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(name)) throw new TasraError('Invalid transaction name')
  const chainId = app.deployment.chainId, address = wallet.address
  const id = keccak256(toHex(JSON.stringify([chainId, address.toLowerCase(), name]))).slice(2)
  const key = `transfer-${id}`, attemptKey = `relay-attempt-${id}`
  const same = (to: string, data: string) => to.toLowerCase() === call.to.toLowerCase() && data.toLowerCase() === call.data.toLowerCase()
  const different = () => new TasraError('Transaction name already identifies a different request')
  return store.withLock(`wallet-${chainId}-${address}`, async () => {
    const saved = await store.load<WalletTransactionJournal>(key)
    if (saved) {
      if (!same(saved.request.to, saved.request.data ?? '0x') || (saved.request.value ?? 0n) !== 0n) throw different()
      // A journal under this name is observed, as a transfer's is: nothing is signed or sent again.
      return wallet.waitForTransaction(saved, {persist: journal => store.save(key, journal)})
    }
    const attempt = await store.load<RelayAttempt>(attemptKey)
    if (attempt && !same(attempt.request.to, attempt.request.data)) throw different()
    const submitter = createRegisteredRelaySubmitter(app.chain, {...relay,
      persistAttempt: record => store.save(attemptKey, record), resumeAttempt: () => store.load<RelayAttempt>(attemptKey)}, wallet.wallet)
    const relayed = await submitter.submit(call.to, call.data, call.label)
    const receipt = await app.chain.client.getTransactionReceipt({hash: relayed.txHash})
    const journal: WalletTransactionJournal = {schemaVersion: 1, chainId, from: address, request: {to: call.to, data: call.data}, phase: 'confirmed', hash: relayed.txHash, receipt, relay: relayed}
    await store.save(key, journal)
    return journal
  })
}
