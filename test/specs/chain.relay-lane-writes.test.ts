import {beforeEach, expect, it} from 'vitest'
import {forgetRelayLanes, relayWriteEnded, trackRelayWrite} from '../../src/internal/relayLanes.js'

beforeEach(forgetRelayLanes)

it('a store write starts only after the earlier one to the same key has ended, whether it succeeded or not', async () => {
  const among = {}, order: string[] = []
  let end = () => {}
  const first = trackRelayWrite(among, 'k', () => new Promise<void>((_, reject) => { order.push('first starts'); end = () => { order.push('first ends'); reject(new Error('connection closed')) } }))
  const second = trackRelayWrite(among, 'k', async () => { order.push('second') })
  await trackRelayWrite(among, 'other', async () => { order.push('other key') })
  await new Promise(resolve => setTimeout(resolve, 5))
  expect(order).toEqual(['first starts', 'other key'])
  end()
  await expect(first).rejects.toThrow('connection closed')
  await second
  await relayWriteEnded(among, 'k')
  expect(order).toEqual(['first starts', 'other key', 'first ends', 'second'])
})
