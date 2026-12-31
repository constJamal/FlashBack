import { expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applicationPaths } from '../src/main/profile'

it('uses fixed per-user profile and vault paths in packaged builds, ignoring overrides', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-profile-path-'))
  try {
    const appData = join(root, 'roaming'), local = join(root, 'local')
    expect(applicationPaths(true, appData, local, join(root, 'override'))).toEqual({ profile: join(appData, 'Flashback', 'profile'), vault: join(local, 'Flashback', 'vault') })
    expect(applicationPaths(false, appData, local, root)).toEqual({ profile: join(root, 'profile'), vault: join(root, 'Flashback', 'vault') })
    expect(() => applicationPaths(false, appData, local, tmpdir())).toThrow('temporary folder')
  } finally { await rm(root, { recursive: true, force: true }) }
})
