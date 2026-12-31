import { openOrCreateKey } from '../src/storage/key-store'
import { testProtector } from './key-crash-protector'

const [root, stage] = process.argv.slice(2)
const pause = async () => { process.stdout.write('READY\n'); await new Promise(() => { setInterval(() => {}, 1000) }) }
const hooks = stage === 'open' ? { afterOpen: pause } : stage === 'write' ? { afterWrite: pause } : { afterLink: pause }
await openOrCreateKey(root, testProtector, hooks)
