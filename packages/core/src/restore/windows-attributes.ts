import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join } from 'node:path'

// Node does not expose every Windows reparse attribute. Query the Windows
// runtime through a fixed, private stdin/stdout protocol. Paths are never commands.
const script = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$slash = [string][char]92
while ($null -ne ($line = [Console]::ReadLine())) {
  try {
    $paths = $line | ConvertFrom-Json
    $safe = $true
    foreach ($p in $paths) {
      $extended = if ($p.StartsWith($slash + $slash)) {
        $slash + $slash + '?' + $slash + 'UNC' + $slash + $p.Substring(2)
      } else { $slash + $slash + '?' + $slash + $p }
      $attributes = [IO.File]::GetAttributes($extended)
      if (($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { $safe = $false; break }
    }
    if ($safe) { [Console]::WriteLine('1') } else { [Console]::WriteLine('0') }
  } catch { [Console]::WriteLine('E') }
}
`
const encoded = Buffer.from(script, 'utf16le').toString('base64')
type Request = { resolve: () => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
type Worker = { child: ChildProcessWithoutNullStreams; requests: Request[]; idle?: NodeJS.Timeout }
let worker: Worker | undefined

function getWorker(): Worker {
  if (worker) return worker
  const executable = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const child = spawn(executable, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { windowsHide: true, stdio: 'pipe' })
  const active: Worker = { child, requests: [] }
  worker = active
  const stop = () => {
    if (worker === active) worker = undefined
    clearTimeout(active.idle)
    for (const request of active.requests.splice(0)) {
      clearTimeout(request.timer); request.reject(new Error('Path attributes unavailable'))
    }
    child.kill()
  }
  child.on('error', stop)
  child.on('close', stop)
  child.stdin.on('error', stop)
  createInterface({ input: child.stdout }).on('line', line => {
    const request = active.requests.shift()
    if (!request) { stop(); return }
    clearTimeout(request.timer)
    if (line === '1') request.resolve()
    else request.reject(new Error('Unsupported Windows path'))
    if (!active.requests.length) {
      active.idle = setTimeout(stop, 1000)
      active.idle.unref()
    }
  })
  return active
}
export async function rejectWindowsReparsePoints(paths: string[]): Promise<void> {
  if (process.platform !== 'win32' || !paths.length) return
  const active = getWorker()
  clearTimeout(active.idle)
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { active.child.kill(); reject(new Error('Path attributes unavailable')) }, 15000)
    active.requests.push({ resolve, reject, timer })
    active.child.stdin.write(JSON.stringify(paths) + '\n')
  })
}
