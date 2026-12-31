export const testedVersions = { codex: ['0.180.0-alpha.5'], claude: ['2.1.104'] } as const
export function testedVersion(source: 'codex' | 'claude', output: string): string | null {
  const version = output.match(/(?:^|\s)(\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?)(?=\s|$)/)?.[1]
  return version && (testedVersions[source] as readonly string[]).includes(version) ? version : null
}
