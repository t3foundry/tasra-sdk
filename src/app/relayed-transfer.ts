// A named, durable call carried by the relayer: `wallet.transfer` for an account that sends nothing.
//
// The call is signed as a forward request and the relayer pays its gas. The transaction's name is the
// name of the relayed operation, and its record is in the application store: calling again with the
// same name resumes or observes that one request.

import {keccak256, toHex, type Address, type Hex} from 'viem'
import {createRegisteredRelaySubmitter} from '../chain/registeredRelay.js'
import {relayStoreOf} from '../chain/relayOperation.js'
import {TasraError} from '../errors.js'
import type {TasraApplication} from './client.js'
import type {ApplicationRelayConfig, ApplicationStore} from './ready-slot.js'
import type {TasraWallet, WalletTransactionJournal} from './wallet.js'

/**
 * Submit one named contract call through the relayer and return its journal, in the shape and under
 * the store key `wallet.transfer` uses: a name identifies one transaction whichever way it went.
 * @param app Application client for the deployment.
 * @param wallet Account the call is forwarded for; it signs the forward request and sends nothing.
 * @param relay Approved relay configuration; `store` keeps its records.
 * @param name Durable name of the transaction.
 * @param call Target contract, exact calldata and the label the relayer sees.
 * @param store Private atomic store.
 */
export async function relayedTransfer(app: Pick<TasraApplication, 'deployment' | 'chain'>, wallet: TasraWallet, relay: ApplicationRelayConfig, name: string,
  call: {to: Address; data: Hex; label: string}, store: ApplicationStore): Promise<WalletTransactionJournal> {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(name)) throw new TasraError('Invalid transaction name')
  const chainId = app.deployment.chainId, address = wallet.address
  const id = keccak256(toHex(JSON.stringify([chainId, address.toLowerCase(), name]))).slice(2)
  const key = `transfer-${id}`
  const same = (to: string, data: string) => to.toLowerCase() === call.to.toLowerCase() && data.toLowerCase() === call.data.toLowerCase()
  return store.withLock(`wallet-${chainId}-${address}`, async () => {
    const saved = await store.load<WalletTransactionJournal>(key)
    if (saved) {
      if (!same(saved.request.to, saved.request.data ?? '0x') || (saved.request.value ?? 0n) !== 0n) throw new TasraError('Transaction name already identifies a different request')
      // A journal under this name is observed, as a transfer's is: nothing is signed or sent again.
      return wallet.waitForTransaction(saved, {persist: journal => store.save(key, journal)})
    }
    const relayed = await createRegisteredRelaySubmitter(app.chain, {...relay, store: relayStoreOf(store)}, wallet.wallet).submit(call.to, call.data, {operation: name, label: call.label})
    const receipt = await app.chain.client.getTransactionReceipt({hash: relayed.txHash})
    const journal: WalletTransactionJournal = {schemaVersion: 1, chainId, from: address, request: {to: call.to, data: call.data}, phase: 'confirmed', hash: relayed.txHash, receipt, relay: relayed}
    await store.save(key, journal)
    return journal
  })
}
