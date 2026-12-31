param([switch]$UpgradeFixture)
$ErrorActionPreference = 'Stop'
$release = Join-Path (Resolve-Path (Join-Path $PSScriptRoot '..')).Path 'release'
if ($UpgradeFixture) { $release = Join-Path $release 'test-fixtures' }
$lines = [IO.File]::ReadAllLines((Join-Path $release 'SHA256SUMS.txt'))
foreach ($name in @('Flashback-Setup.exe', 'Flashback-Portable.exe')) {
  $file = Join-Path $release $name
  $sha = [Security.Cryptography.SHA256]::Create()
  $stream = [IO.File]::OpenRead($file)
  try { $hash = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() }
  finally { $stream.Dispose(); $sha.Dispose() }
  if ($lines -notcontains ($hash + '  ' + $name)) { throw ('Checksum mismatch: ' + $name) }
  $process = Start-Process -FilePath $file -ArgumentList '--verify' -WindowStyle Hidden -Wait -PassThru
  if ($process.ExitCode -ne 0) { throw ('Embedded payload mismatch: ' + $name) }
  Write-Output ($name + ' verified')
}
