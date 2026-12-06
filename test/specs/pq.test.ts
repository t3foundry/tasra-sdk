import {expect, test} from 'vitest'
import {generateHybridKeypair, sealHybrid} from '../../src/crypto/pq.js'

test('hybrid layers open only for the original recipient and exact context', async () => {
  const key = await generateHybridKeypair()
  const other = await generateHybridKeypair()
  const context = new Uint8Array([1, 2, 3])
  const message = new Uint8Array([4, 5, 6])
  try {
    const sealed = await sealHybrid(key.publicKey, context, message)
    expect(await key.open(context, sealed)).toEqual(message)
    await expect(other.open(context, sealed)).rejects.toThrow()
    await expect(key.open(new Uint8Array([1, 2, 4]), sealed)).rejects.toThrow()
    for (const index of [0, 31, 32, 1119]) {
      const bad = {enc: sealed.enc.slice(), ciphertext: sealed.ciphertext}
      bad.enc[index] = bad.enc[index]! ^ 1
      await expect(key.open(context, bad)).rejects.toThrow()
    }
    key.destroy()
    await expect(key.open(context, sealed)).rejects.toThrow('destroyed')
  } finally {key.destroy(); other.destroy()}
})

test('noncanonical ML-KEM coefficients and oversized messages are refused', async () => {
  const key = await generateHybridKeypair()
  try {
    const bad = key.publicKey
    bad[32] = 255; bad[33] = bad[33]! | 15
    await expect(sealHybrid(bad, new Uint8Array(), new Uint8Array())).rejects.toThrow()
    await expect(sealHybrid(key.publicKey, new Uint8Array(), new Uint8Array(65537))).rejects.toThrow()
  } finally {key.destroy()}
})
