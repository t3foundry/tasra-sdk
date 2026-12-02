// Integrity of the separately published agent skills (`skills-bundle/`, npm `@t3foundry/tasra-skills`).
//
// Skills are shipped code for coding agents: a SKILL.md whose frontmatter does not parse is not
// loaded, a link that does not resolve sends the agent nowhere, and an import of a name the SDK does
// not export is copied into an application that then fails to compile. These checks run offline
// against the source tree (no build, no network).
import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs'
import {dirname, join, relative, resolve, sep} from 'node:path'
import ts from 'typescript'
import {parse as parseYaml} from 'yaml'
import {describe, expect, it} from 'vitest'

const root = resolve(import.meta.dirname, '../..')
const bundle = join(root, 'skills-bundle')
const skillsDirectory = join(bundle, 'skills')
const SDK = '@t3foundry/tasra-sdk'

const walk = (directory: string): string[] => readdirSync(directory).flatMap(name => {
  const file = join(directory, name)
  return statSync(file).isDirectory() ? (name === 'node_modules' ? [] : walk(file)) : [file]
})
const markdownFiles = walk(bundle).filter(file => file.endsWith('.md'))
const skillFolders = readdirSync(skillsDirectory).filter(name => statSync(join(skillsDirectory, name)).isDirectory()).sort()
const show = (file: string) => relative(root, file)

/** Fenced code blocks, with the line their body starts on. */
function codeBlocks(file: string): {lang: string; body: string; line: number}[] {
  const blocks: {lang: string; body: string; line: number}[] = []
  const lines = readFileSync(file, 'utf8').split('\n')
  for (let index = 0; index < lines.length; index++) {
    const open = /^(\s*)(`{3,}|~{3,})\s*([\w-]*)/.exec(lines[index]!)
    if (!open) continue
    const fence = open[2]!, start = index + 1
    let end = start
    while (end < lines.length && !lines[end]!.trimStart().startsWith(fence)) end++
    blocks.push({lang: open[3]!.toLowerCase(), body: lines.slice(start, end).join('\n'), line: start + 1})
    index = end
  }
  return blocks
}
const withoutCode = (text: string) => text.replace(/^\s*(```|~~~)[^\n]*\n[\s\S]*?^\s*\1[^\n]*$/gm, '')

describe('skills bundle: SKILL.md frontmatter', () => {
  it('has a skill folder for every bundle.json entry and vice versa', () => {
    const manifest = JSON.parse(readFileSync(join(bundle, 'bundle.json'), 'utf8')) as {skills: string[]}
    expect([...manifest.skills].sort()).toEqual(skillFolders)
  })

  for (const name of skillFolders) {
    it(`${name}/SKILL.md parses as YAML with name and description`, () => {
      const file = join(skillsDirectory, name, 'SKILL.md')
      expect(existsSync(file), `${show(file)} is missing`).toBe(true)
      const text = readFileSync(file, 'utf8')
      const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text)
      expect(match, `${show(file)} has no frontmatter block`).not.toBeNull()
      let data: unknown
      try { data = parseYaml(match![1]!, {strict: true, uniqueKeys: true}) } catch (error) {
        throw new Error(`${show(file)}: frontmatter is not valid YAML: ${(error as Error).message}`, {cause: error})
      }
      expect(data, `${show(file)}: frontmatter must be a mapping`).toBeTypeOf('object')
      const fields = data as Record<string, unknown>
      expect(fields.name, `${show(file)}: name`).toBe(name)
      expect(typeof fields.description === 'string' && fields.description.trim().length > 0, `${show(file)}: description`).toBe(true)
    })
  }
})

describe('skills bundle: links and packaging claims', () => {
  it('resolves every relative markdown link inside the published bundle', () => {
    const failures: string[] = []
    for (const file of markdownFiles) {
      for (const match of withoutCode(readFileSync(file, 'utf8')).matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
        const target = match[1]!
        if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) continue
        const destination = resolve(dirname(file), decodeURIComponent(target.split('#')[0]!))
        // The bundle is published on its own, so a link that leaves it cannot resolve for a reader.
        if (!(destination + sep).startsWith(bundle + sep)) failures.push(`${show(file)}: ${target} points outside skills-bundle/`)
        else if (!existsSync(destination)) failures.push(`${show(file)}: missing ${target}`)
      }
    }
    expect(failures).toEqual([])
  })

  it('lists every skill folder in the README table', () => {
    const readme = readFileSync(join(bundle, 'README.md'), 'utf8')
    const listed = [...readme.matchAll(/^\|\s*\[([\w-]+)\]\(skills\/([\w-]+)\/SKILL\.md\)/gm)]
    for (const [, label, folder] of listed) expect(label, 'README row label matches its folder').toBe(folder)
    expect(listed.map(match => match[2]).sort()).toEqual(skillFolders)
  })

  it('keeps bundle.json and package.json versions in agreement', () => {
    const manifest = JSON.parse(readFileSync(join(bundle, 'bundle.json'), 'utf8')) as {version: string}
    const pkg = JSON.parse(readFileSync(join(bundle, 'package.json'), 'utf8')) as {version: string}
    expect(manifest.version).toBe(pkg.version)
  })

  it('does not claim the SDK package ships the skills', () => {
    const sdk = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {files: string[]}
    const shipsSkills = sdk.files.some(pattern => /^(?:skills|skills-bundle)(?:\/|$)/.test(pattern))
    if (shipsSkills) return
    for (const file of markdownFiles) {
      expect(readFileSync(file, 'utf8'), `${show(file)} claims ${SDK} ships skills/`).not.toMatch(/node_modules\/@t3foundry\/tasra-sdk\/skills/)
    }
  })

  it('cites only paths the installed SDK package contains', () => {
    const sdk = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {files: string[]}
    const failures: string[] = []
    for (const file of walk(bundle).filter(name => /\.(?:md|json)$/.test(name))) {
      for (const [, cited] of readFileSync(file, 'utf8').matchAll(/node_modules\/@t3foundry\/tasra-sdk\/([\w./*-]+)/g)) {
        const path = cited!.replace(/[.,]+$/, '')
        if (path === 'package.json') continue
        if (path.startsWith('dist/')) {
          // dist/ is built from src/ and shipped as *.js + *.d.ts; check the source it is built from.
          const literal = path.split('/').filter(segment => !segment.includes('*')).join('/').replace(/^dist/, 'src')
          const source = literal.endsWith('.d.ts') ? literal.replace(/\.d\.ts$/, '.ts') : literal
          if (!/\.(?:d\.ts|js)$|\*/.test(path) && !path.endsWith('/')) failures.push(`${show(file)}: ${path} is not a shipped dist/ file`)
          else if (!existsSync(join(root, source))) failures.push(`${show(file)}: ${path} has no source ${source}`)
          continue
        }
        const shipped = sdk.files.some(entry => entry === path || (path.endsWith('/') && entry.startsWith(path)))
        if (!shipped || !existsSync(join(root, path))) failures.push(`${show(file)}: ${path} is not in ${SDK}'s package files`)
      }
    }
    expect(failures).toEqual([])
  })

  it('publishes no personal e-mail addresses', () => {
    // RFC 2606 / 6761 reserved domains are placeholders, not addresses.
    const reserved = /@(?:[\w-]+\.)*(?:example\.(?:com|org|net)|example|test|invalid|localhost)\b/i
    const failures = walk(bundle).filter(file => /\.(?:md|json|js|mjs|cjs|ts)$/.test(file)).flatMap(file =>
      [...readFileSync(file, 'utf8').matchAll(/[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b/gi)]
        .map(match => match[0]).filter(address => !reserved.test(address)).map(address => `${show(file)}: ${address}`))
    expect(failures).toEqual([])
  })
})

// ── code blocks against the public exports ───────────────────────────────────────────────────

const sdkPackage = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {exports: Record<string, string | {types?: string}>}
/** Public specifier → source entry (derived from package.json `exports`, so a new subpath is covered). */
const entries = new Map(Object.entries(sdkPackage.exports).flatMap(([key, value]) => {
  const types = typeof value === 'object' ? value.types : undefined
  if (!types) return []
  const source = join(root, types.replace(/^\.\/dist\//, 'src/').replace(/\.d\.ts$/, '.ts'))
  return [[key === '.' ? SDK : `${SDK}/${key.slice(2)}`, source] as const]
}))
const CODE = new Set(['ts', 'typescript', 'tsx', 'js', 'javascript', 'mjs', 'jsx'])
const snippets = markdownFiles.flatMap(file => codeBlocks(file).filter(block => CODE.has(block.lang)).map((block, index) => ({
  file, line: block.line, lang: block.lang,
  // One virtual ES module per block under the repository root (`"type": "module"`), so top-level
  // await is legal and `node_modules` resolves third-party imports. Nothing is written to disk.
  path: join(root, '.skill-snippets', `${relative(bundle, file).replaceAll(/[\\/]/g, '__')}.${index}.${block.lang.startsWith('j') ? 'js' : 'ts'}`),
  source: `${block.body}\nexport {}\n`,
})))

const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext,
  lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'], types: ['node'], strict: true, noEmit: true, skipLibCheck: true,
  esModuleInterop: true, resolveJsonModule: true, allowJs: true, checkJs: false, allowImportingTsExtensions: true,
  baseUrl: root, paths: Object.fromEntries([...entries].map(([specifier, source]) => [specifier, [relative(root, source)]])),
}
const virtual = new Map(snippets.map(snippet => [snippet.path, snippet.source]))
const host = ts.createCompilerHost(options)
const readFile = host.readFile.bind(host), fileExists = host.fileExists.bind(host), getSourceFile = host.getSourceFile.bind(host)
host.readFile = file => virtual.get(resolve(file)) ?? readFile(file)
host.fileExists = file => virtual.has(resolve(file)) || fileExists(file)
host.getSourceFile = (file, language, ...rest) => {
  const text = virtual.get(resolve(file))
  return text === undefined ? getSourceFile(file, language, ...rest) : ts.createSourceFile(file, text, language, true)
}
const program = ts.createProgram([...entries.values(), ...snippets.map(snippet => snippet.path)], options, host)
const checker = program.getTypeChecker()
const exportsOf = new Map([...entries].map(([specifier, source]) => {
  const file = program.getSourceFile(source)
  const symbol = file && checker.getSymbolAtLocation(file)
  return [specifier, new Set(symbol ? checker.getExportsOfModule(symbol).map(item => item.name) : [])]
}))
const publicNames = new Set([...exportsOf.values()].flatMap(names => [...names]))

describe('skills bundle: code blocks name real exports', () => {
  it('derives export lists for every public entry point', () => {
    for (const [specifier, names] of exportsOf) expect(names.size, `${specifier} exports`).toBeGreaterThan(0)
    expect(snippets.length).toBeGreaterThan(0)
  })

  it(`imports only names exported by ${SDK} and its subpaths`, () => {
    const failures: string[] = []
    for (const snippet of snippets) {
      const file = program.getSourceFile(snippet.path)!
      const where = (node: ts.Node) => `${show(snippet.file)}:${snippet.line + file.getLineAndCharacterOfPosition(node.getStart()).line}`
      for (const statement of file.statements) {
        if (!(ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) || !statement.moduleSpecifier) continue
        const specifier = (statement.moduleSpecifier as ts.StringLiteral).text
        if (specifier !== SDK && !specifier.startsWith(`${SDK}/`)) continue
        const names = exportsOf.get(specifier)
        if (!names) { failures.push(`${where(statement)}: '${specifier}' is not a public entry point`); continue }
        const named: ts.ModuleExportName[] = []
        if (ts.isImportDeclaration(statement)) {
          const clause = statement.importClause
          if (clause?.name) failures.push(`${where(statement)}: '${specifier}' has no default export`)
          if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
            for (const element of clause.namedBindings.elements) named.push(element.propertyName ?? element.name)
          }
        } else if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
          for (const element of statement.exportClause.elements) named.push(element.propertyName ?? element.name)
        }
        for (const identifier of named) {
          if (!names.has(identifier.text)) failures.push(`${where(identifier)}: '${identifier.text}' is not exported by '${specifier}'`)
        }
      }
    }
    expect(failures).toEqual([])
  })

  // Type-level check. Blocks are illustrative fragments that use application variables (`tasra`,
  // `slotId`, ...) declared elsewhere, so an unresolved application name is tolerated. Everything
  // else the compiler reports is a defect: a missing export, a wrong argument shape, an unsound
  // cast, or an SDK name (function or type) used without being imported.
  it('type-checks every TypeScript block against the SDK sources', () => {
    const tolerated = new Set([2304, 2552, 2582, 2583, 2584, 1375, 1378, 7006, 7031, 18004])
    const failures: string[] = []
    for (const snippet of snippets) {
      if (!snippet.path.endsWith('.ts')) continue
      const file = program.getSourceFile(snippet.path)!
      const diagnostics = [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)]
      for (const diagnostic of diagnostics) {
        const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')
        const name = /^Cannot find name '([^']+)'/.exec(message)?.[1] ?? /^No value exists in scope for the shorthand property '([^']+)'/.exec(message)?.[1]
        if (tolerated.has(diagnostic.code) && !(name && publicNames.has(name))) continue
        const line = diagnostic.start === undefined ? 0 : file.getLineAndCharacterOfPosition(diagnostic.start).line
        failures.push(`${show(snippet.file)}:${snippet.line + line}: TS${diagnostic.code} ${message.split('\n')[0]}`)
      }
    }
    expect(failures).toEqual([])
  })
})
