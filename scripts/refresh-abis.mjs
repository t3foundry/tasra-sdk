#!/usr/bin/env node
// Refresh vendored contract ABIs from Foundry build artifacts.
//
//   node scripts/refresh-abis.mjs <contracts/out> <Contract> [<Contract> ...]
//   node scripts/refresh-abis.mjs <contracts/out> --check <Contract> [...]
//
// For each named contract, the `abi` field of <out>/<Contract>.sol/<Contract>.json replaces the
// array in src/chain/abis/<camelName>.ts. The file's header comments, its doc comment and its
// export name are kept; only the ABI data changes, written as `JSON.stringify(abi, null, 2)`, so
// the same artifact always produces the same file. `--check` writes nothing and exits 1 when a
// vendored ABI differs from its artifact. ABIs are never edited by hand.
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ABI_DIR = path.join(ROOT, 'src/chain/abis')

const [out, ...rest] = process.argv.slice(2)
const check = rest.includes('--check')
const contracts = rest.filter(a => a !== '--check')
if (!out || !contracts.length) {
  console.error('usage: node scripts/refresh-abis.mjs <contracts/out> [--check] <Contract> [...]')
  process.exit(2)
}

/** Read a file, naming what was missing instead of a bare ENOENT. Read once: no separate exists check. */
function readOrExplain(file, what) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch (e) {
    if (e?.code === 'ENOENT') throw new Error(`${what} at ${file}`, {cause: e})
    throw e
  }
}

let drift = 0
for (const name of contracts) {
  const artifact = path.join(out, `${name}.sol`, `${name}.json`)
  const target = path.join(ABI_DIR, `${name[0].toLowerCase()}${name.slice(1)}.ts`)
  const abi = JSON.parse(readOrExplain(artifact, `${name}: no artifact`)).abi
  if (!Array.isArray(abi)) throw new Error(`${name}: artifact has no abi array`)

  const current = readOrExplain(target, `${name}: no vendored ABI`)
  const start = current.search(/^export const \w+ = \[$/m)
  if (start < 0) throw new Error(`${name}: ${target} has no "export const <name> = [" line`)
  const head = current.slice(0, current.indexOf('[', start))
  const next = `${head}${JSON.stringify(abi, null, 2)} as const\n`

  if (next === current) {
    console.log(`${name}: unchanged (${abi.length} entries)`)
  } else if (check) {
    drift++
    console.log(`${name}: DIFFERS from ${artifact}`)
  } else {
    fs.writeFileSync(target, next)
    console.log(`${name}: refreshed (${abi.length} entries) -> ${path.relative(ROOT, target)}`)
  }
}
process.exit(drift ? 1 : 0)
