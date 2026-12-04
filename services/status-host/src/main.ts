// Entry point: `node services/status-host/src/main.ts` (Node 24 runs the TypeScript directly).
import {loadConfig} from './config.ts'
import {createStatusHost} from './server.ts'

const config = loadConfig(process.env)
const {server} = await createStatusHost(config)
server.listen(config.port, '0.0.0.0', () => {
  console.log(`status-host: serving ${config.publicUrl}/v1/lists/ on :${config.port} (data ${config.dataDir})`)
})
const stop = () => server.close(() => process.exit(0))
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
