import { describe, expect, it } from 'vitest'
import { help, parseCommand, safeDisplay } from '../src/commands'
import { sendControl } from '../src/control-client'
import { resolve } from 'node:path'

describe('Flashback CLI', () => {
  it('parses supported commands and resolves the project', () => {
    expect(help).toContain('flashback undo')
    expect(parseCommand(['--help'])).toEqual({ command: 'help' })
    for (const command of ['status', 'history', 'undo', 'disconnect']) expect(parseCommand([command])).toEqual({ command })
    expect(parseCommand(['connect', '.', '--agent', 'claude'])).toEqual({ command: 'connect', project: resolve('.'), source: 'claude' })
    expect(() => parseCommand(['connect', '--agent', 'unknown'])).toThrow()
    expect(() => parseCommand(['undo', '--yes'])).toThrow()
    expect(safeDisplay('a\n\u001bb')).toBe('a  b')
  })
  it('rejects invalid local transport bindings before connecting', async () => {
    await expect(sendControl({ pipe: 'outside', token: 'bad' }, { command: 'status' })).rejects.toThrow()
  })
})
