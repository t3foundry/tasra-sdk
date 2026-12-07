import {expect, it} from 'vitest'
import {assertLocalMeteredFleet} from '../fleet/_wallet-settings.ts'

const token = `0x${'11'.repeat(20)}` as const
const cfg = {chainId: 43112, rpcUrl: 'http://127.0.0.1:9650/ext/bc/C/rpc', raw: {KK_WALLET_EVIDENCE_DIR: '/nonexistent-evidence'},
  book: {Settlement: `0x${'22'.repeat(20)}`, TasraToken: token, KeyRegistry: `0x${'33'.repeat(20)}`}} as never
const writer = (version: string) => ({pub: {getChainId: async () => 43112,
  readContract: async ({functionName}: {functionName: string}) => functionName === 'token' ? token : version}}) as never

it('refuses a fleet that is not on Settlement v9 and names the version it found', async () => {
  await expect(assertLocalMeteredFleet(cfg, writer('7'))).rejects.toThrow(/requires Settlement version 9.*reports version "7"/)
  await expect(assertLocalMeteredFleet(cfg, writer('8'))).rejects.toThrow(/reports version "8"/)
  await expect(assertLocalMeteredFleet(cfg, writer('9'))).resolves.toMatchObject({directory: '/nonexistent-evidence'})
})
