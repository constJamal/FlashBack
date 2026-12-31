import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'
import { mkdir, open, readFile, unlink, link, realpath, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { deflateRaw, inflateRaw } from 'node:zlib'
import { promisify } from 'node:util'

const compress = promisify(deflateRaw), decompress = promisify(inflateRaw)
const MAX_BLOB = 16 * 1024 * 1024

// Internal primitive only. Key wrapping, project containment, encrypted manifests,
// retention and crash recovery must be implemented before real data is captured.
export class EncryptedVault {
  private constructor(private readonly root: string, private readonly key: Buffer, private readonly readOnly = false) {}
  static async open(root: string, key: Buffer, readOnly = false): Promise<EncryptedVault> {
    if (key.length !== 32) throw new Error('Vault key must be 32 bytes')
    if (!readOnly) await mkdir(root, { recursive: true })
    if ((await lstat(root)).isSymbolicLink()) throw new Error('Vault directory must not be a link')
    return new EncryptedVault(await realpath(root), Buffer.from(key), readOnly)
  }
  private id(content: Buffer): string { return createHmac('sha256', this.key).update('flashback-blob-v1\0').update(content).digest('hex') }
  async put(content: Buffer): Promise<string> {
    if (this.readOnly) throw new Error('Read-only vault')
    if (content.length > MAX_BLOB) throw new Error('Blob exceeds size limit')
    const id = this.id(content)
    try { if ((await this.get(id)).equals(content)) return id; throw new Error('Content mismatch') }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    // The content ID is always calculated from the original bytes, so old and
    // new encodings deduplicate together. Keep the old format for raw data.
    const packed = await compress(content)
    const compressed = packed.length + 4 < content.length
    const length = Buffer.alloc(4)
    length.writeUInt32BE(content.length)
    const payload = compressed ? Buffer.concat([length, packed]) : content
    const magic = Buffer.from(compressed ? 'FBV2' : 'FBV1')
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce)
    cipher.setAAD(compressed ? Buffer.concat([magic, Buffer.from(id, 'hex')]) : Buffer.from(id, 'hex'))
    const encrypted = Buffer.concat([magic, nonce, cipher.update(payload), cipher.final(), cipher.getAuthTag()])
    const temporary = join(this.root, `.pending-${randomBytes(16).toString('hex')}`)
    try {
      const handle = await open(temporary, 'wx', 0o600)
      try { await handle.writeFile(encrypted); await handle.sync() } finally { await handle.close() }
      try { await link(temporary, join(this.root, id)) }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; if (!(await this.get(id)).equals(content)) throw new Error('Content mismatch') }
    } finally { await unlink(temporary).catch(() => {}) }
    return id
  }
  async get(id: string): Promise<Buffer> {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid blob identifier')
    const path = join(this.root, id)
    const info = await lstat(path)
    if (!info.isFile() || info.isSymbolicLink() || info.size < 32 || info.size > MAX_BLOB + 32) throw new Error('Invalid blob')
    const bytes = await readFile(path)
    const magic = bytes.subarray(0, 4).toString()
    if (magic !== 'FBV1' && magic !== 'FBV2') throw new Error('Invalid blob')
    const cipher = createDecipheriv('aes-256-gcm', this.key, bytes.subarray(4, 16))
    cipher.setAAD(magic === 'FBV2' ? Buffer.concat([bytes.subarray(0, 4), Buffer.from(id, 'hex')]) : Buffer.from(id, 'hex'))
    cipher.setAuthTag(bytes.subarray(-16))
    const payload = Buffer.concat([cipher.update(bytes.subarray(16, -16)), cipher.final()])
    let content = payload
    if (magic === 'FBV2') {
      if (payload.length < 5) throw new Error('Invalid compressed blob')
      const size = payload.readUInt32BE(0)
      if (!size || size > MAX_BLOB || payload.length >= size) throw new Error('Invalid compressed size')
      content = await decompress(payload.subarray(4), { maxOutputLength: size })
      if (content.length !== size) throw new Error('Invalid decompressed size')
    }
    if (this.id(content) !== id) throw new Error('Blob integrity failure')
    return content
  }
}
