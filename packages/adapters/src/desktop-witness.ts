import type { HookEvent } from './contracts'
import { createHash } from 'node:crypto'

export function createDesktopWitness(options: { sessionId: string; readSample: () => Promise<Buffer>; expectedBefore?: Buffer; expectedAfter?: Buffer }) {
  const before = new Map<string, Buffer>()
  let pairedActions = 0
  let changedActions = 0
  let unpairedAfter = 0
  let ambiguousActions = 0
  const ambiguous = new Set<string>()
  let lastChange: { before: Buffer; after: Buffer; actionId: string; turnId: string } | undefined
  let bytesMatch = false
  const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
  const expectedMatches = () => Boolean(lastChange && (!options.expectedBefore || options.expectedBefore.equals(lastChange.before)) && (!options.expectedAfter || options.expectedAfter.equals(lastChange.after)))
  async function verifyCurrentFile() {
    bytesMatch = Boolean(lastChange && lastChange.after.equals(await options.readSample()))
  }
  return {
    async observe(event: HookEvent) {
      if (event.sessionId !== options.sessionId) throw new Error('Wrong desktop session')
      if (!event.type.startsWith('action.')) return
      if (event.toolName !== 'apply_patch' || event.targetMatched !== true) return
      if (!event.turnId || !event.actionId) throw new Error('Missing action identity')
      const key = `${event.turnId}:${event.actionId}`
      const bytes = await options.readSample()
      if (bytes.length > 65536) throw new Error('Sample limit')
      if (event.type === 'action.before') {
        if (before.size >= 64) throw new Error('Pending-action limit')
        if (before.size) { for (const pending of before.keys()) ambiguous.add(pending); ambiguous.add(key) }
        before.set(key, Buffer.from(bytes))
      } else {
        const prior = before.get(key)
        if (!prior) { unpairedAfter++; return }
        before.delete(key); pairedActions++
        if (ambiguous.delete(key)) { ambiguousActions++; await verifyCurrentFile(); return }
        if (!prior.equals(bytes)) {
          changedActions++
          lastChange = { before: prior, after: Buffer.from(bytes), actionId: event.actionId, turnId: event.turnId }
        }
        await verifyCurrentFile()
      }
    },
    verifyCurrentFile,
    report() {
      return {
        verified: changedActions > 0 && bytesMatch && expectedMatches(),
        pairedActions, changedActions, unpairedAfter, ambiguousActions, pendingActions: before.size,
        bytesMatch, expectedMatches: expectedMatches(), sessionMatches: true,
        ...(lastChange ? { actionId: lastChange.actionId, turnId: lastChange.turnId, beforeHash: hash(lastChange.before), afterHash: hash(lastChange.after), beforeBytes: lastChange.before.length, afterBytes: lastChange.after.length } : {})
      }
    }
  }
}
