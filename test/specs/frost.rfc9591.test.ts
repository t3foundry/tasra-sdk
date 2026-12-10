// Vitest wrapper for test/frost.rfc9591.ts — see test/_runSuite.ts for why.
import {test} from 'vitest'
import {runSuite} from '../_runSuite.ts'

test('frost.rfc9591', () => runSuite(() => import('../frost.rfc9591.ts')))
