import { createCheckpoint } from '../src/capture/checkpoint-operation'

const [project, store, encoded, stage] = process.argv.slice(2)
const pause = async () => { process.stdout.write('READY\n'); await new Promise(() => { setInterval(() => {}, 1000) }) }
const hooks = stage === 'blob' ? { afterBlob: pause } : stage === 'verify' ? { afterVerify: pause } : { beforePublish: pause }
await createCheckpoint(project, store, Buffer.from(encoded, 'hex'), hooks)
