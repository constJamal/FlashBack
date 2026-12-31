import { CheckpointIndex } from '../src/storage/checkpoint-index'
const [root, encodedKey, id] = process.argv.slice(2)
const index = await CheckpointIndex.open(root, Buffer.from(encodedKey, 'hex'))
await index.renameBranch(id, 'interrupted-child-name', async () => {
  process.stdout.write('ready\n')
  await new Promise(() => {})
})
