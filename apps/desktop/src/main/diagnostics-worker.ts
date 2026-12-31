import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import brokerPath from './pipe-broker.ps1?asset'
import { runSyntheticProbe } from './synthetic-probe'
runSyntheticProbe(brokerPath, join(dirname(fileURLToPath(import.meta.url)), 'hook-helper.js'), process.argv[2])
  .then(result => { process.stdout.write(JSON.stringify(result) + '\n') })
  .catch(() => { process.exitCode = 1 })
