import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

const wrappingKey = Buffer.alloc(32, 7) // Disposable test-only wrapping key.
export const testProtector = {
  available: async () => true,
  encrypt: async (value: string) => { const nonce = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', wrappingKey, nonce); return Buffer.concat([nonce, cipher.update(value, 'utf8'), cipher.final(), cipher.getAuthTag()]) },
  decrypt: async (bytes: Buffer) => { const cipher = createDecipheriv('aes-256-gcm', wrappingKey, bytes.subarray(0, 12)); cipher.setAuthTag(bytes.subarray(-16)); return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString('utf8') }
}
