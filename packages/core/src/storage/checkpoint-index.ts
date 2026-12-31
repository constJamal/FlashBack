import { validatePolicy, type StoragePolicy } from './storage-policy'
import { branchMap, branchReferences, nextBranch, validateBranch, validBranchName, type Branch } from '../history/branches'
import { readRestoreJournal } from '../restore/journal'
export type CaptureDetails = { groupId?: string; source?: 'manual' | 'safety'; policy?: StoragePolicy; status: 'complete' | 'complete-with-warnings'; skipped: Array<{ path: string; reason: string }>; size: number }
export type Checkpoint = { id: string; parent: string | null; files: Record<string, string>; deleted: string[]; createdAt: string; pinned: boolean; version: 1; branch?: Branch; unknownAfterRestore?: string } & Partial<CaptureDetails>
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, lstat, readFile, open, rename, unlink, realpath } from 'node:fs/promises'
import { join } from 'node:path'

// Prototype only: safe multi-process locking, crash recovery and authenticated
// schema validation must be completed before allowing real project capture.
const locks = new Map<string, Promise<void>>()
export class CheckpointIndex {
  private constructor(private root: string, private key: Buffer, private entries: Checkpoint[], private readOnly = false) {}
  static async open(root: string, key: Buffer, readOnly = false): Promise<CheckpointIndex> {
    if (key.length !== 32) throw new Error('Invalid key')
    if (!readOnly) await mkdir(root, { recursive: true })
    if ((await lstat(root)).isSymbolicLink()) throw new Error('Invalid directory')
    root = await realpath(root)
    let entries: Checkpoint[] = []
    const path = join(root, 'index.enc')
    let info
    try { info = await lstat(path) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    if (info) {
      if (!info.isFile() || info.isSymbolicLink() || info.size < 32 || info.size > 16 * 1024 * 1024) throw new Error('Invalid index')
      const data = await readFile(path)
      if (data.subarray(0, 4).toString() !== 'FBI1') throw new Error('Invalid index')
      const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(4, 16))
      decipher.setAAD(Buffer.from('flashback-index-v1'))
      decipher.setAuthTag(data.subarray(-16))
      const value = JSON.parse(Buffer.concat([decipher.update(data.subarray(16, -16)), decipher.final()]).toString('utf8'))
      if (!Array.isArray(value)) throw new Error('Invalid index')
      for (const entry of value) {
        if (entry?.policy !== undefined) validatePolicy(entry.policy)
        if (entry?.source !== undefined && !['manual', 'safety'].includes(entry.source)) throw new Error('Invalid checkpoint source')
        if (entry?.branch !== undefined) validateBranch(entry.branch)
        if (entry?.unknownAfterRestore !== undefined && !/^[a-f0-9-]{36}$/.test(entry.unknownAfterRestore)) throw new Error('Invalid history link')
      }
      entries = value
    }
    return new CheckpointIndex(root, Buffer.from(key), entries, readOnly)
  }
  async commit(files: Record<string, string>, details?: CaptureDetails, beforePublish?: () => Promise<void>): Promise<Checkpoint> {
    if (this.readOnly) throw new Error('Read-only history')
    const lockKey = process.platform === 'win32' ? this.root.toLowerCase() : this.root
    const prior = locks.get(lockKey) ?? Promise.resolve()
    const next = prior.then(() => this.commitLocked(files, details, beforePublish))
    const released = next.then(() => {}, () => {})
    locks.set(lockKey, released)
    void released.then(() => { if (locks.get(lockKey) === released) locks.delete(lockKey) })
    return next
  }
  private async commitLocked(files: Record<string, string>, details?: CaptureDetails, beforePublish?: () => Promise<void>): Promise<Checkpoint> {
    for (const [path, id] of Object.entries(files)) {
      const components = path.split('/')
      if (!path || path.length > 4096 || /[\\:\x00-\x1f]/.test(path) || components.some(part => !part || part === '.' || part === '..' || part === '__proto__' || part === 'constructor' || part === 'prototype' || /[. ]$/.test(part)) || !/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid file record')
    }
    this.entries = (await CheckpointIndex.open(this.root, this.key)).entries
    const id = randomUUID()
    const journal = await readRestoreJournal(join(this.root, '..'), this.key)
    const ancestry = nextBranch(this.entries, journal, id, details?.source === 'safety')
    const previous = this.entries.find(entry => entry.id === ancestry.parent)
    if (details?.groupId !== undefined && !/^[a-zA-Z0-9_.:-]{1,128}$/.test(details.groupId)) throw new Error('Invalid capture group')
    if (details?.policy !== undefined) validatePolicy(details.policy)
    if (details?.source !== undefined && !['manual', 'safety'].includes(details.source)) throw new Error('Invalid checkpoint source')
    if (details && (!['complete', 'complete-with-warnings'].includes(details.status) || !Number.isSafeInteger(details.size) || details.size < 0 || !Array.isArray(details.skipped) || details.skipped.some(item => typeof item.path !== 'string' || typeof item.reason !== 'string'))) throw new Error('Invalid capture details')
    const checkpoint: Checkpoint = { version: 1, id, parent: previous?.id ?? null, ...(ancestry.branch ? { branch: ancestry.branch } : {}), ...(ancestry.unknownAfterRestore ? { unknownAfterRestore: ancestry.unknownAfterRestore } : {}), createdAt: new Date().toISOString(), pinned: false, files: { ...files }, deleted: previous ? Object.keys(previous.files).filter(path => !(path in files)) : [], ...(details ? structuredClone(details) : {}) }
    const next = [...this.entries, checkpoint]
    await this.writeEntries(next, beforePublish)
    this.entries = next
    return structuredClone(checkpoint)
  }
  async setPinned(id: string, pinned: boolean): Promise<void> {
    if (this.readOnly) throw new Error('Read-only history')
    if (typeof id !== 'string' || typeof pinned !== 'boolean') throw new Error('Invalid pin request')
    this.entries = (await CheckpointIndex.open(this.root, this.key)).entries
    if (!this.entries.some(entry => entry.id === id)) throw new Error('Checkpoint not found')
    const next = this.entries.map(entry => entry.id === id ? { ...entry, pinned } : entry)
    await this.writeEntries(next)
    this.entries = next
  }
  /** Caller holds the storage queue. Renaming changes metadata only. */
  async renameBranch(id: string, name: string, beforePublish?: () => Promise<void>): Promise<void> {
    if (this.readOnly || !validBranchName(name)) throw new Error('Invalid branch name')
    this.entries = (await CheckpointIndex.open(this.root, this.key)).entries
    const branches = branchMap(this.entries)
    if (![...branches.values()].some(b => b?.id === id) ||
      [...branches.values()].some(b => b && b.id !== id && b.name.toLowerCase() === name.toLowerCase())) throw new Error('Invalid branch')
    const next = this.entries.map(entry => {
      const branch = branches.get(entry.id)
      return branch?.id === id ? { ...entry, branch: { ...branch, name } } : entry
    })
    await this.writeEntries(next, beforePublish); this.entries = next
  }
  /** Caller holds the desktop storage queue and has verified every record. */
  async removeForCleanup(ids: string[], expected: Checkpoint[]): Promise<void> {
    if (this.readOnly) throw new Error('Read-only history')
    const current = (await CheckpointIndex.open(this.root, this.key)).entries
    if (JSON.stringify(current) !== JSON.stringify(expected)) throw new Error('Cleanup preview changed')
    const removed = new Set(ids)
    const protectedIds = new Set(branchReferences(current, await readRestoreJournal(join(this.root, '..'), this.key)))
    if (removed.size !== ids.length || ids.some(id => protectedIds.has(id) || !current.some(entry => entry.id === id)) || current.some(entry => removed.has(entry.id) && entry.pinned) || current.some(entry => !removed.has(entry.id) && entry.parent !== null && removed.has(entry.parent))) throw new Error('Invalid cleanup selection')
    const next = current.filter(entry => !removed.has(entry.id))
    await this.writeEntries(next)
    this.entries = next
  }
  private async writeEntries(next: Checkpoint[], beforePublish?: () => Promise<void>): Promise<void> {
    const plain = Buffer.from(JSON.stringify(next))
    if (plain.length > 15 * 1024 * 1024) throw new Error('Index size limit')
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce)
    cipher.setAAD(Buffer.from('flashback-index-v1'))
    const encrypted = Buffer.concat([Buffer.from('FBI1'), nonce, cipher.update(plain), cipher.final(), cipher.getAuthTag()])
    const temporary = join(this.root, `.index-${randomBytes(16).toString('hex')}`)
    try {
      const file = await open(temporary, 'wx', 0o600)
      try { await file.writeFile(encrypted); await file.sync() } finally { await file.close() }
      await beforePublish?.()
      await rename(temporary, join(this.root, 'index.enc'))
    } finally { await unlink(temporary).catch(() => {}) }
  }
  async list(): Promise<Checkpoint[]> { return structuredClone(this.entries) }
}

