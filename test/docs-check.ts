import {readFileSync, readdirSync, existsSync, statSync} from 'node:fs'
import {dirname, relative, resolve} from 'node:path'

const root = resolve(import.meta.dirname, '..')
const markdown = (directory: string): string[] => readdirSync(directory).flatMap(name => {
  const file = resolve(directory, name)
  return statSync(file).isDirectory() ? markdown(file) : name.endsWith('.md') ? [file] : []
})
const files = [resolve(root, 'README.md'), resolve(root, 'CONTRIBUTING.md'), ...markdown(resolve(root, 'docs'))]
const withoutCode = (text: string) => text.replace(/^```[^\n]*\n[\s\S]*?^```\s*$/gm, '')
function anchors(file: string): Set<string> {
  const content = withoutCode(readFileSync(file, 'utf8'))
  const result = new Set([...content.matchAll(/<a\s+id="([^"]+)"/g)].map(match => match[1]!))
  const seen = new Map<string, number>()
  for (const match of content.matchAll(/^#{1,6}\s+(.+)$/gm)) {
    const base = match[1]!.trim().toLowerCase().replace(/[^\p{L}\p{N}\-_ ]/gu, '').replaceAll(' ', '-')
    const count = seen.get(base) ?? 0
    result.add(count ? `${base}-${count}` : base)
    seen.set(base, count + 1)
  }
  return result
}
const failures: string[] = []
for (const file of files) {
  const content = withoutCode(readFileSync(file, 'utf8'))
  for (const match of content.matchAll(/\]\(([^)]+)\)/g)) {
    const target = match[1]!
    if (/^[a-z]+:/i.test(target)) continue
    const [path, anchor] = target.split('#')
    const destination = path ? resolve(dirname(file), path) : file
    if (!existsSync(destination)) failures.push(`${file}: missing ${target}`)
    else if (anchor && destination.endsWith('.md') && !anchors(destination).has(anchor)) failures.push(`${file}: missing anchor ${target}`)
  }
}
for (const [doc, marker, example] of [
  ['docs/getting-started.md', 'connect-network-example', 'examples/connect-network.ts'],
  ['docs/fuji.md', 'connect-fuji-example', 'examples/connect-fuji.ts'],
  ['docs/signing.md', 'slot-address-example', 'examples/slot-address.ts'],
  ['docs/create-slot.md', 'learning-create-slot-example', 'examples/learning-create-slot.ts'],
  ['docs/read-slot.md', 'learning-read-slot-example', 'examples/learning-read-slot.ts'],
  ['docs/manage-slot.md', 'learning-renew-slot-example', 'examples/learning-renew-slot.ts'],
  ['docs/manage-slot.md', 'learning-cancel-slot-example', 'examples/learning-cancel-slot.ts'],
  ['docs/access-control.md', 'learning-authorize-example', 'examples/learning-authorize.ts'],
  ['docs/signing-and-encryption.md', 'learning-sign-example', 'examples/learning-sign.ts'],
]) {
  const snippet = readFileSync(resolve(root, doc!), 'utf8').match(new RegExp(`<!-- ${marker} -->\\s*\x60\x60\x60ts\\n([\\s\\S]*?)\x60\x60\x60`))?.[1]
  if (snippet?.trim() !== readFileSync(resolve(root, example!), 'utf8').trim()) failures.push(`${doc}: tutorial differs from ${example}`)
}
// Every SDK import specifier a reader may copy must resolve through package.json
// `exports`: the scoped package root or one of its exported subpaths. This covers
// import/export/require syntax (fenced or inline) and bare specifiers named in
// inline code or bold, such as module tables. Other packages and relative paths
// are out of scope.
const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {name: string; exports: Record<string, unknown>}
const allowedSpecifiers = new Set(Object.keys(manifest.exports).map(key => key === '.' ? manifest.name : `${manifest.name}/${key.slice(2)}`))
const sdkSpecifier = /^(?:@[\w.-]+\/)?tasra-sdk(?:\/|$)|^@t3foundry\//
const specifierFiles = [...files, ...markdown(resolve(root, 'skills-bundle'))]
for (const file of specifierFiles) {
  const content = readFileSync(file, 'utf8')
  const named = [
    ...[...content.matchAll(/\b(?:from|import|require)\s*\(?\s*(['"])([^'"\n]+)\1/g)].map(match => match[2]!),
    ...[...content.matchAll(/(`+|\*\*)\s*((?:@[\w.-]+\/)?tasra-sdk(?:\/[\w./-]*)?)\s*\1/g)].map(match => match[2]!),
  ]
  for (const specifier of new Set(named)) {
    if (sdkSpecifier.test(specifier) && !allowedSpecifiers.has(specifier)) {
      failures.push(`${relative(root, file)}: import specifier '${specifier}' is not ${manifest.name} or an exported subpath`)
    }
  }
}
const published = JSON.parse(readFileSync(resolve(root, 'publication.json'), 'utf8')) as {files: string[]}
for (const name of published.files.filter(name => /\.(?:md|ts|html|json)$/.test(name))) {
  const content = readFileSync(resolve(root, name), 'utf8')
  if (/\bADR[- ]?\d+|local[ -]fleet/i.test(content)) failures.push(`${name}: internal deployment or decision-document reference in published content`)
}
if (failures.length) throw new Error(failures.join('\n'))
console.log(`Documentation links/anchors: ${files.length} pages checked; tutorial sources match.`)
