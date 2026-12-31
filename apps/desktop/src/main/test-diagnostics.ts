import { app } from 'electron'

/** Opt-in diagnostics for disposable development runs. Never emit error text. */
export function probeFailure(stage: string, error: unknown) {
  if (app.isPackaged || process.env.FLASHBACK_TEST_DIAGNOSTICS !== '1') return
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  const safeCode = code && ['ENOENT', 'EACCES', 'EPERM', 'ENOSPC', 'EINVAL'].includes(code) ? code : 'unavailable'
  const message = error instanceof Error ? error.message : ''
  const category = /protection|encrypt|decrypt|key/i.test(message) ? 'protection' :
    /helper/i.test(message) ? 'helper' : /lock|access|permission/i.test(message) ? 'access' : 'other'
  console.error('[flashback-probe] ' + stage + ' ' + safeCode + ' ' + category)
}
