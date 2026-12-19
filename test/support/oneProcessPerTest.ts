// The forwarded requests of one signer share one lane and one fence for the whole process
// (src/internal/relayLanes.ts). The tests of one spec file run in one process and reuse the same
// signer, and each of them stands for a process of its own: without this, an undecided request that
// one test leaves behind on purpose would fence the signer in the next test.
import {beforeEach} from 'vitest'
import {forgetRelayLanes} from '../../src/internal/relayLanes.js'

beforeEach(() => { forgetRelayLanes() })
