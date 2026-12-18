# @t3foundry/tasra-sdk/app/browser

Generated from public TypeScript exports.

[SDK reference](README.md) · [Task guides](../README.md) · [Errors](../errors.md)

## Classes

Clients, adapters and error classes.

<details>
<summary>Browse 1 classes</summary>

- [StoreLockedError](#storelockederror)

</details>

### StoreLockedError

A state lock is already held and requires reconciliation before manual removal.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/app/store-errors.ts#L6)

Import: `import {StoreLockedError} from '@t3foundry/tasra-sdk/app/browser'`

```ts
declare class StoreLockedError {
    constructor(key: string);
}
```

- ` readonly key: string; ` — Store entry whose exclusive lock could not be acquired.

- ` readonly retryable: boolean; ` — `false` when retrying the identical request cannot succeed.

- ` name: string; `

- ` message: string; `

- ` stack?: string; `

- ` cause?: unknown; `

## Functions

Operations you can import and call.

<details>
<summary>Browse 3 functions</summary>

- [createBrowserAgentTransport](#createbrowseragenttransport)
- [createBrowserRelayTransport](#createbrowserrelaytransport)
- [createIndexedDbStore](#createindexeddbstore)

</details>

### createBrowserAgentTransport

Browser transport for an approved verifier-agent: authenticated discovery, session creation and
polling (the poll secret travels only to that session's GET, or with a proof to its
status-refresh route), and session-grant refresh and revoke, with the same route, method,
bearer and bound checks as the Node transport.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/app/browser.ts#L222)

Import: `import {createBrowserAgentTransport} from '@t3foundry/tasra-sdk/app/browser'`

```ts
declare function createBrowserAgentTransport(options?: BrowserTransportOptions): SessionAgentTransport & StatusRefreshTransport;
```

| Parameter | Type | Description |
|---|---|---|
| ` options? ` | ` BrowserTransportOptions ` | Fetch override, approved private hosts and request deadline. |

Returns: ` SessionAgentTransport & StatusRefreshTransport `.

### createBrowserRelayTransport

Browser transport for registered relayers: discovery, forward, raw, voucher intents and status,
with `relayExchange` reporting busy refusals and their `Retry-After`.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/app/browser.ts#L237)

Import: `import {createBrowserRelayTransport} from '@t3foundry/tasra-sdk/app/browser'`

```ts
declare function createBrowserRelayTransport(options?: BrowserTransportOptions): RelayTransport;
```

| Parameter | Type | Description |
|---|---|---|
| ` options? ` | ` BrowserTransportOptions ` | Fetch override, approved private hosts and request deadline. |

Returns: ` RelayTransport `.

### createIndexedDbStore

Durable private state for browser applications: IndexedDB records committed with strict
durability before `save` resolves, and Web Locks (exclusive, shared by every tab, worker and
extension service worker of this origin) for `withLock`. Values must be plain data (strings,
finite numbers, booleans, bigints, Uint8Array, arrays and plain objects).

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/app/browser.ts#L67)

Import: `import {createIndexedDbStore} from '@t3foundry/tasra-sdk/app/browser'`

```ts
declare function createIndexedDbStore(options?: IndexedDbStoreOptions): ApplicationStore & Required<Pick<ApplicationStore, 'claim'>>;
```

| Parameter | Type | Description |
|---|---|---|
| ` options? ` | ` IndexedDbStoreOptions ` | Database name, factory/lock overrides and lock-wait behavior. |

Returns: ` ApplicationStore & Required<Pick<ApplicationStore, 'claim'>> `.

## Types

Options, data structures and return types.

<details>
<summary>Browse 3 types</summary>

- [ApplicationStore](#applicationstore)
- [BrowserTransportOptions](#browsertransportoptions)
- [IndexedDbStoreOptions](#indexeddbstoreoptions)

</details>

### ApplicationStore

Implementations must save atomically and exclusively lock across processes/tabs.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/app/ready-slot.ts#L41)

```ts
export interface ApplicationStore {
    load<T>(key: string): Promise<T | undefined>;
    save(key: string, value: unknown): Promise<void>;
    withLock<T>(key: string, operation: () => Promise<T>): Promise<T>;
    list?(prefix: string): Promise<string[]>;
    claim?(key: string): Promise<boolean>;
}
```

Fields:

- **` load `**: Load a saved value, or return undefined when the key does not exist. Reject when it cannot be read: an unreadable record that reads as absent can make a retry repeat a payment.
- **` save `**: Atomically persist private state before resolving.
- **` withLock `**: Exclusively serialize work for the key across all participating processes or tabs.
- **` list `**: Optional: keys starting with `prefix`, in any order, for an application's own maintenance of its records. The SDK's flows never need it.
- **` claim `**: Atomically and durably create the record `key`, as `{claimed: true}`, only if it does not exist, across all participating processes or tabs. Resolves true for exactly one caller, false when the key already exists. Required with a relay, which claims the name of an operation before anything is signed for it; optional otherwise, for an application's own one-use claims.

### BrowserTransportOptions

Options shared by the browser transports.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/app/browser.ts#L136)

```ts
export interface BrowserTransportOptions {
    fetch?: typeof fetch;
    allowedPrivateHosts?: readonly string[];
    timeoutMs?: number;
}
```

Fields:

- **` fetch `**: Fetch implementation (default global fetch).
- **` allowedPrivateHosts `**: Exact loopback names or private IP literals the application approves (e.g. `localhost` during local development).
- **` timeoutMs `**: Absolute per-request deadline in ms (default 30000).

### IndexedDbStoreOptions

Options for [createIndexedDbStore](#createindexeddbstore).

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/app/browser.ts#L32)

```ts
export interface IndexedDbStoreOptions {
    name?: string;
    indexedDB?: IDBFactory;
    locks?: LockManager;
    failIfLocked?: boolean;
}
```

Fields:

- **` name `**: Database name; one per application and deployment (default `tasra-sdk-state`).
- **` indexedDB `**: IndexedDB factory (default `globalThis.indexedDB`).
- **` locks `**: Web Locks manager (default `navigator.locks`). Required: tabs must share exclusive locks.
- **` failIfLocked `**: Fail with StoreLockedError instead of waiting when another tab holds the lock (default false: wait).
