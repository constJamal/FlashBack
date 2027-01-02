import { expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { observedCommits } from '../src/main/git-observation'

it('observes multiple local commits without changing Git or working files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-memory-git-')), run = promisify(execFile)
  const git = (...args: string[]) => run('git.exe', ['-c', 'core.hooksPath=' + join(root, 'no-hooks'),
    '-c', 'commit.gpgSign=false', '-C', root, ...args], { windowsHide: true })
  try {
    expect(await observedCommits(root)).toEqual([])
    await git('init')
    const commit = async (text: string) => {
      await writeFile(join(root, 'sample.txt'), text)
      await git('add', 'sample.txt')
      await git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'test')
    }
    await commit('one'); const first = (await git('rev-parse', 'HEAD')).stdout.trim()
    await commit('two'); const second = (await git('rev-parse', 'HEAD')).stdout.trim()
    expect(await observedCommits(root)).toEqual([second, first])
    expect((await git('rev-parse', 'HEAD')).stdout.trim()).toBe(second)
    expect(await readFile(join(root, 'sample.txt'), 'utf8')).toBe('two')
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
})
