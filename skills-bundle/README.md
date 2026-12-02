# Agent skills for @t3foundry/tasra-sdk

Each folder is one [agent skill](https://agentskills.io): a `SKILL.md` that a coding
agent loads when the task matches its description. One format serves every agent; the
installers differ only in where they copy the folder.

## Install into your project

Installing the SDK does **not** install skills into your agent, and the SDK package does not
contain them. They ship in this separate package, `@t3foundry/tasra-skills`, whose installer
copies the whole skill folders — not just the `SKILL.md` — into the directory your agent
discovers (`.agents/skills` by default):

```sh
npx @t3foundry/tasra-skills@latest init
```

Or if you're using a specific agent
```sh
npx @t3foundry/tasra-skills@latest init --target <destination-folder>
```

The directory name varies by agent; check yours for where it looks for project
skills. Review existing folders before copying so you keep local customisations, and
start a new session if the installed skills do not appear. Ask the agent to use
`tasra-getting-started`, then the skill for your task.

**After each SDK upgrade, refresh the skills by reexecuting the installation.** 

Keep local modifications in separate skills, or review their diff before replacing one. Record
`node -p "require('@t3foundry/tasra-sdk/package.json').version"` alongside the copied set.

Installing these instructions needs no private checkout, global installer or platform
credentials. Skills do not configure a network or grant access to anything.

## The set

| Skill | Use it when |
|---|---|
| [tasra-getting-started](skills/tasra-getting-started/SKILL.md) | npm installation, deployment configuration and choosing a complete app |
| [tasra-create-slot](skills/tasra-create-slot/SKILL.md) | durable creation, provisioning and uncertain-transaction recovery |
| [tasra-credentials-and-sessions](skills/tasra-credentials-and-sessions/SKILL.md) | operation authorizers, holder binding and credential lifetime; existing JWT sessions when needed |
| [tasra-sessions-and-delegation](skills/tasra-sessions-and-delegation/SKILL.md) | who may open a decrypt session, open versus delegated requests, per-signer quotas, the open-session phishing risk |
| [tasra-dcql-rules](skills/tasra-dcql-rules/SKILL.md) | writing, validating and evaluating a slot's access rule |
| [tasra-rego-rules](skills/tasra-rego-rules/SKILL.md) | a Rego policy (`kk_oauth` envelope) for an OAuth slot: write, lint, test, commit |
| [tasra-handle-errors](skills/tasra-handle-errors/SKILL.md) | refusals, cancellation, readiness polling and uncertain-outcome reconciliation |
| [tasra-sign](skills/tasra-sign/SKILL.md) | public EVM address, viem signing, shared accounts, document signatures, FROST signing |
| [tasra-encryption](skills/tasra-encryption/SKILL.md) | typed BLS KEM encryption/decryption, encrypted notes, share provenance |
| [tasra-ibe-extraction](skills/tasra-ibe-extraction/SKILL.md) | encrypting to an identity, identity-scoped extraction, `ibe-extract` approvals, receipts |
| [tasra-chain](skills/tasra-chain/SKILL.md) | address books, the read client, on-chain discovery, events |
| [tasra-committee-path](skills/tasra-committee-path/SKILL.md) | native FROST approval quorum, resume and advanced committee operations |
| [tasra-oid4vp-wallet-and-verifier-agent](skills/tasra-oid4vp-wallet-and-verifier-agent/SKILL.md) | OpenID4VP wallets, the Verifier Agent, credential issuance |

Skills cite documentation included in the SDK package, so an agent can read the full
text under `node_modules/@t3foundry/tasra-sdk/` and the exact types
from `node_modules/@t3foundry/tasra-sdk/dist/**/*.d.ts`.

## First verified application

Start with `tasra-getting-started`, then load only the skill for the requested task.
Install with `npm install @t3foundry/tasra-sdk@latest`. The application interface is
`@t3foundry/tasra-sdk/app`. The installed SDK includes the guides this bundle cites, under
`node_modules/@t3foundry/tasra-sdk/docs/`: the application guide (`application-api.md`),
shared account (`shared-account.md`), encrypted notes (`encrypted-notes.md`), document
signatures (`document-signing.md`) and native approvals (`native-approvals.md`).

Each skill leads with the modern workflow. Longer `references/advanced.md` files
preserve existing specialized and compatibility APIs; read them when the task needs
those capabilities. They are not fallback authorization routes after a refusal.
Copy the whole folder so these references remain available.

`docs/`, `examples/` and `dist/` paths in skill text refer to the installed SDK root,
not the directory where the skill was copied. The skills contain no private setup
knowledge. The SDK package ships compiled JavaScript with type declarations, guides and
examples; it does not ship `src/`. The selected network
must support the application’s requested key modes and authorization routes.

Deployment records live in [tasra-releases](https://github.com/t3foundry/tasra-releases),
not the npm package. Fuji's `networks/testnet/current.json` points to
`deployments/tasra-fuji-v1.json` and supplies its checksum. Use `tasra-chain` to
bootstrap from one reviewed repository revision, then discover the slot's keepers.
A verified manifest and successful registry read establish configuration and
connectivity. Test protected operations separately before claiming compatibility.
