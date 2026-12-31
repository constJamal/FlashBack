/** Do not forward unrelated credentials into prototype subprocesses. */
export function minimalEnvironment(): Record<string, string> {
  const allowed = new Set(['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)'])
  return Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => allowed.has(entry[0].toUpperCase()) && entry[1] !== undefined))
}
import { join } from 'node:path'

/** Windows PowerShell is included with supported Windows installations. */
export function windowsPowerShell() {
  return join(process.env.SystemRoot ?? process.env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}
