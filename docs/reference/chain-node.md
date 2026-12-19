# @t3foundry/tasra-sdk/chain/node

Generated from public TypeScript exports.

[SDK reference](README.md) · [Task guides](../README.md) · [Errors](../errors.md)

## Functions

Operations you can import and call.

<details>
<summary>Browse 6 functions</summary>

- [createNodeAgentTransport](#createnodeagenttransport)
- [createNodeAgentWalletFetch](#createnodeagentwalletfetch)
- [createNodeRelayTransport](#createnoderelaytransport)
- [createNodeServiceDiscoveryTransport](#createnodeservicediscoverytransport)
- [createNodeServiceStatusTransport](#createnodeservicestatustransport)
- [isPublicServiceAddress](#ispublicserviceaddress)

</details>

### createNodeAgentTransport

Everything a client sends to an approved verifier-agent, on one guarded connection policy:
discovery, session creation and polling (a session secret can only travel to a session GET, or
with a proof to that session's status-refresh route) and session-grant refresh and revoke (no
bearer; the session-key signature authorizes them).

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/node.ts#L93)

Import: `import {createNodeAgentTransport} from '@t3foundry/tasra-sdk/chain/node'`

```ts
declare function createNodeAgentTransport(policy?: ServiceTransportPolicy): SessionAgentTransport & StatusRefreshTransport;
```

| Parameter | Type | Description |
|---|---|---|
| ` policy? ` | ` ServiceTransportPolicy ` | Explicit private-host exceptions and additional trusted certificate roots. |

Returns: ` SessionAgentTransport & StatusRefreshTransport `.

### createNodeAgentWalletFetch

Wallet protocol requests restricted to the selected session and approved DID, with socket checks.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/node.ts#L110)

Import: `import {createNodeAgentWalletFetch} from '@t3foundry/tasra-sdk/chain/node'`

```ts
declare function createNodeAgentWalletFetch(session: Pick<RegisteredAgentSession, 'profile' | 'requestUri' | 'sessionId'>, policy?: ServiceTransportPolicy): typeof fetch;
```

| Parameter | Type | Description |
|---|---|---|
| ` session ` | ` Pick<RegisteredAgentSession, 'profile' \| 'requestUri' \| 'sessionId'> ` | Authenticated session whose request, response and DID URLs are allowed. |
| ` policy? ` | ` ServiceTransportPolicy ` | Explicit private-host exceptions and additional trusted certificate roots. |

Returns: ` typeof fetch `.

### createNodeRelayTransport

Discovery and relay traffic use the same socket-bound destination and TLS policy.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/node.ts#L79)

Import: `import {createNodeRelayTransport} from '@t3foundry/tasra-sdk/chain/node'`

```ts
declare function createNodeRelayTransport(policy?: ServiceTransportPolicy): RelayTransport;
```

| Parameter | Type | Description |
|---|---|---|
| ` policy? ` | ` ServiceTransportPolicy ` | Explicit private-host exceptions and additional trusted certificate roots. |

Returns: ` RelayTransport `.

### createNodeServiceDiscoveryTransport

Create a bounded HTTPS transport that validates destinations at socket connection time.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/node.ts#L63)

Import: `import {createNodeServiceDiscoveryTransport} from '@t3foundry/tasra-sdk/chain/node'`

```ts
declare function createNodeServiceDiscoveryTransport(policy?: ServiceTransportPolicy): ServiceDiscoveryTransport;
```

| Parameter | Type | Description |
|---|---|---|
| ` policy? ` | ` ServiceTransportPolicy ` | Explicit private-host exceptions and additional trusted certificate roots. |

Returns: ` ServiceDiscoveryTransport `.

### createNodeServiceStatusTransport

Public readiness and relay-policy observations, with the same socket/TLS policy.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/node.ts#L71)

Import: `import {createNodeServiceStatusTransport} from '@t3foundry/tasra-sdk/chain/node'`

```ts
declare function createNodeServiceStatusTransport(policy?: ServiceTransportPolicy): ServiceDiscoveryTransport;
```

| Parameter | Type | Description |
|---|---|---|
| ` policy? ` | ` ServiceTransportPolicy ` | Explicit private-host exceptions and additional trusted certificate roots. |

Returns: ` ServiceDiscoveryTransport `.

### isPublicServiceAddress

Conservative globally routable destinations; special-purpose exceptions require explicit policy.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/node.ts#L43)

Import: `import {isPublicServiceAddress} from '@t3foundry/tasra-sdk/chain/node'`

```ts
declare function isPublicServiceAddress(address: string): boolean;
```

| Parameter | Type | Description |
|---|---|---|
| ` address ` | ` string ` | IPv4 or IPv6 address resolved for the service destination. |

Returns: ` boolean `.

## Types

Options, data structures and return types.

<details>
<summary>Browse 1 types</summary>

- [ServiceTransportPolicy](#servicetransportpolicy)

</details>

### ServiceTransportPolicy

Caller-approved destination and certificate policy for Node.js service transports.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/node.ts#L52)

```ts
export interface ServiceTransportPolicy {
    allowedPrivateHosts?: readonly string[];
    ca?: string | Buffer | (string | Buffer)[];
}
```

Fields:

- **` allowedPrivateHosts `**: Exact, canonical hostnames/IPs only. Application configuration, never downloaded metadata.
- **` ca `**: Additional deployment CA roots. Certificate and hostname verification remain mandatory.
