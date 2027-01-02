import { normalizeCodex } from '../../adapters/src/codex'
import { normalizeClaude } from '../../adapters/src/claude'
import { sendEvent } from './pipe-client'

async function main() {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of process.stdin) {
    const buffer = Buffer.from(chunk)
    bytes += buffer.length
    if (bytes > 1024 * 1024) throw new Error('Input limit')
    chunks.push(buffer)
  }
  const raw = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  const event = process.env.FLASHBACK_SOURCE === 'claude'
    ? normalizeClaude(raw, process.env.FLASHBACK_PROJECT_ID ?? '', process.env.FLASHBACK_PROJECT_ROOT)
    : normalizeCodex(raw, process.env.FLASHBACK_PROJECT_ID ?? '', process.env.FLASHBACK_EXPECTED_SAMPLE, process.env.FLASHBACK_PROJECT_ROOT)
  if (!event) return
  const receipt = await sendEvent(process.env.FLASHBACK_PIPE ?? '', process.env.FLASHBACK_TOKEN ?? '', event, process.env.FLASHBACK_REQUIRE_DURABLE === '1' ? 24000 : 2000)
  if (receipt.status === 'rejected' || process.env.FLASHBACK_REQUIRE_DURABLE === '1' && !receipt.durable) throw new Error('Capture unavailable')
  if (event.type === 'prompt.started' && receipt.durable && receipt.memoryContext)
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: receipt.memoryContext } }))
}

function warn() {
  const message = 'Flashback capture unavailable; this action is not protected.'
  if (process.env.FLASHBACK_REQUIRE_DURABLE === '1') process.stdout.write(JSON.stringify({ systemMessage: message }))
  else process.stderr.write(message + '\n')
}
const timeout = setTimeout(() => { warn(); process.exit(0) }, process.env.FLASHBACK_REQUIRE_DURABLE === '1' ? 25000 : 4000)
main().then(() => { clearTimeout(timeout) }).catch(() => {
  clearTimeout(timeout)
  warn()
  process.exitCode = 0
})


