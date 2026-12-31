type Version = { core: number[]; pre: string[] }
export function parseVersion(value: unknown): Version | null {
  if (typeof value !== 'string' || value.length > 100) return null
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value)
  if (!match) return null
  const core = match.slice(1, 4).map(Number), pre = match[4]?.split('.') ?? []
  if (core.some(n => !Number.isSafeInteger(n)) || pre.some(p => /^0\d+$/.test(p))) return null
  return { core, pre }
}
export function newerVersion(candidate: string, current: string): boolean {
  const a = parseVersion(candidate), b = parseVersion(current)
  if (!a || !b) return false
  for (let i = 0; i < 3; i++) if (a.core[i] !== b.core[i]) return a.core[i] > b.core[i]
  if (!a.pre.length || !b.pre.length) return !a.pre.length && !!b.pre.length
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i], y = b.pre[i]
    if (x === undefined || y === undefined) return x !== undefined
    if (x === y) continue
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y)
    if (nx && ny) return BigInt(x) > BigInt(y)
    if (nx !== ny) return !nx
    return x > y
  }
  return false
}
export function validRepository(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?\/[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$/.test(value) && !value.endsWith('.git')
}
export function releaseInfo(raw: unknown, repo: string, current: string) {
  if (!validRepository(repo) || !raw || typeof raw !== 'object') return null
  const data = raw as { tag_name?: unknown; draft?: unknown; prerelease?: unknown }
  if (data.draft || data.prerelease || typeof data.tag_name !== 'string' || !newerVersion(data.tag_name, current)) return null
  return { version: data.tag_name, url: 'https://github.com/' + repo + '/releases/tag/' + encodeURIComponent(data.tag_name) }
}
