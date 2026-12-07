// Vitest wrapper for test/committee.owner-signature.ts — see test/_runSuite.ts for why.
import {test} from 'vitest'
import {runSuite} from '../_runSuite.ts'

test('committee.owner-signature', () => runSuite(() => import('../committee.owner-signature.ts')))
