import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'
import { readAgentHistory } from '../agent/history'
import { CheckpointIndex, type Checkpoint } from '../storage/checkpoint-index'
import { EncryptedVault } from '../storage/encrypted-vault'
import { readStoragePolicy } from '../storage/storage-policy'
import { checkedPath, validRestorePath } from '../restore/paths'
import { assertPathAllowed, policiesSince } from '../restore/storage-guard'
import { hashBytes } from '../restore/preview'

export type TurnFile = {
  path: string
  before: string | null
  after: string | null
  current: Buffer | null
  expected: string | null
  comparison: 'unchanged-since-turn' | 'already-reverted' | 'conflict' | 'unavailable'
  problem?: string
  structural?: boolean
}
export type TurnPlan = {
  turn: string
  before: string
  after: string
  files: TurnFile[]
}

/** Bounded, checked read. A missing file is distinct from an unreadable file. */
async function readCurrent(project: string, name: string): Promise<Buffer | null> {
  const full = await checkedPath(project, name)
  let initial
  try { initial = await lstat(full) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  if (!initial.isFile() || initial.isSymbolicLink() || initial.nlink !== 1 || initial.size > 16 * 1024 * 1024) throw new Error('Unsupported file')
  const handle = await open(full, 'r')
  try {
    const start = await handle.stat()
    if (start.dev !== initial.dev || start.ino !== initial.ino || start.size !== initial.size) throw new Error('File changed')
    const bytes = Buffer.alloc(start.size + 1)
    let offset = 0
    while (offset < bytes.length) {
      const read = await handle.read(bytes, offset, bytes.length - offset, offset)
      if (!read.bytesRead) break
      offset += read.bytesRead
    }
    const end = await handle.stat()
    await checkedPath(project, name)
    const final = await lstat(full)
    if (offset !== start.size || start.dev !== end.dev || start.ino !== end.ino ||
      end.dev !== final.dev || end.ino !== final.ino || start.size !== end.size ||
      end.size !== final.size || start.mtimeMs !== end.mtimeMs || end.mtimeMs !== final.mtimeMs ||
      start.ctimeMs !== end.ctimeMs || final.nlink !== 1) throw new Error('File changed')
    return bytes.subarray(0, offset)
  } finally { await handle.close() }
}

function sameCapture(a: Checkpoint, b: Checkpoint) {
  const files = (c: Checkpoint) => JSON.stringify(Object.entries(c.files).sort())
  const skipped = (c: Checkpoint) => JSON.stringify((c.skipped ?? []).slice().sort((x, y) => x.path.localeCompare(y.path)))
  return files(a) === files(b) && skipped(a) === skipped(b)
}

/** Resolve only a unique, completed, fully attributed turn. Never writes. */
export async function planSelectiveTurn(project: string, store: string, key: Buffer, id: string): Promise<TurnPlan> {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(id)) throw new Error('Invalid turn')
  const history = await readAgentHistory(store, key)
  const matches = history.sessions.flatMap(s => s.turns.filter(t => t.id === id))
  const turn = matches[0]
  if (matches.length !== 1 || !turn || turn.status !== 'complete' || !turn.endedAt ||
    !turn.before || !turn.after || turn.reasons.length || !turn.actions.length) throw new Error('Turn is incomplete or ambiguous')
  const overlaps = history.sessions.flatMap(s => s.turns).some(t => t !== turn &&
    Date.parse(t.startedAt) < Date.parse(turn.endedAt!) && (!t.endedAt || Date.parse(t.endedAt) > Date.parse(turn.startedAt)))
  if (overlaps) throw new Error('Overlapping turns cannot be selectively rewound')
  const entries = await (await CheckpointIndex.open(join(store, 'index'), key, true)).list()
  const get = (checkpoint: string | null) => {
    const entry = entries.find(e => e.id === checkpoint)
    if (!entry) throw new Error('Required checkpoint unavailable')
    return entry
  }
  const before = get(turn.before), after = get(turn.after)
  let state = before
  for (const action of turn.actions) {
    if (!action.endedAt || !action.before || !action.after || !sameCapture(state, get(action.before)))
      throw new Error('Unattributed changes during the turn')
    state = get(action.after)
  }
  if (!sameCapture(state, after)) throw new Error('Unattributed changes during the turn')
  const vault = await EncryptedVault.open(join(store, 'blobs'), key, true)
  const policies = [await readStoragePolicy(store, key), ...policiesSince(entries, before.id)]
  const changed = [...new Set([...Object.keys(before.files), ...Object.keys(after.files)])]
    .filter(path => before.files[path] !== after.files[path]).sort()
  if (changed.length > 1000) throw new Error('Selective rewind exceeds the 1000-file planning limit')
  const removed = changed.filter(p => before.files[p] && !after.files[p])
  const added = changed.filter(p => after.files[p] && !before.files[p])
  const renameCandidates = new Set<string>()
  const addedByBlob = new Map<string, string[]>()
  for (const next of added) addedByBlob.set(after.files[next], [...(addedByBlob.get(after.files[next]) ?? []), next])
  for (const old of removed) for (const next of addedByBlob.get(before.files[old]) ?? []) {
    renameCandidates.add(old); renameCandidates.add(next)
  }
  const files: TurnFile[] = []
  let total = 0
  for (const path of changed) {
    const item: TurnFile = { path, before: before.files[path] ?? null, after: after.files[path] ?? null, current: null, expected: null, comparison: 'unavailable' }
    files.push(item)
    // Authentication failures must abort the whole plan.
    for (const blob of [item.before, item.after]) if (blob) {
      const content = await vault.get(blob)
      total += content.length
      if (total > 128 * 1024 * 1024) throw new Error('Selective rewind exceeds the 128 MiB planning limit')
    }
    try {
      if (!validRestorePath(path)) throw new Error('Unsupported path')
      if ([...(before.skipped ?? []), ...(after.skipped ?? [])].some(s => s.path === '.' || path === s.path || path.startsWith(s.path + '/')))
        throw new Error('Capture skipped this path')
      await assertPathAllowed(project, path, policies)
      for (const blob of [item.before, item.after]) if (blob) {
        const content = await vault.get(blob)
        await assertPathAllowed(project, path, policies, content.length)
      }
      item.current = await readCurrent(project, path)
      total += item.current?.length ?? 0
      item.expected = item.current === null ? null : hashBytes(item.current)
      const same = async (blob: string | null) => blob === null ? item.current === null :
        item.current !== null && item.current.equals(await vault.get(blob))
      // Divergent files require review until the line merge proves independence.
      item.comparison = await same(item.after) ? 'unchanged-since-turn' : await same(item.before) ? 'already-reverted' : 'conflict'
      if (renameCandidates.has(path)) item.structural = true
    } catch { item.problem = 'File is excluded, unavailable, or unsafe to read' }
    if (total > 128 * 1024 * 1024) throw new Error('Planning limit exceeded')
  }
  return { turn: id, before: before.id, after: after.id, files }
}
