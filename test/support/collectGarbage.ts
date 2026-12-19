import {setFlagsFromString} from 'node:v8'
import {runInNewContext} from 'node:vm'

setFlagsFromString('--expose_gc')
const collect = runInNewContext('gc') as () => void

/** Runs the garbage collector a few times, as it may run at any moment of a wait. */
export function collectGarbage(): void {
  for (let i = 0; i < 5; i++) collect()
}
