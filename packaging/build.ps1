param([switch]$UpgradeFixture)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$work = Join-Path $tempRoot ('flashback-package-' + [Guid]::NewGuid().ToString('N'))
$release = Join-Path $root 'release'
if ($UpgradeFixture) { $release = Join-Path $release 'test-fixtures' }
$version = if ($UpgradeFixture) { '0.9.0' } else { '1.0.1' }
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
function Get-Sha256([string]$path) {
  $sha = [Security.Cryptography.SHA256]::Create()
  $stream = [IO.File]::OpenRead($path)
  try { return ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-', '').ToLowerInvariant() }
  finally { $stream.Dispose(); $sha.Dispose() }
}
if (-not (Test-Path -LiteralPath $csc)) { throw 'Windows .NET Framework compiler unavailable.' }
New-Item -ItemType Directory -Path $work, $release -Force | Out-Null
try {
  Add-Type -AssemblyName System.Drawing
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $icon = Join-Path $work 'flashback.ico'
  $bitmap = New-Object Drawing.Bitmap 256,256
  $graphics = [Drawing.Graphics]::FromImage($bitmap)
  $graphics.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $graphics.Clear([Drawing.Color]::FromArgb(255, 31, 64, 65))
  $brush = New-Object Drawing.SolidBrush ([Drawing.Color]::FromArgb(255, 180, 231, 209))
  $graphics.FillRectangle($brush, 52, 63, 113, 113)
  $brush.Dispose()
  $brush = New-Object Drawing.SolidBrush ([Drawing.Color]::FromArgb(255, 64, 130, 120))
  $graphics.FillRectangle($brush, 91, 101, 113, 93)
  $brush.Dispose(); $graphics.Dispose()
  $png = New-Object IO.MemoryStream
  $bitmap.Save($png, [Drawing.Imaging.ImageFormat]::Png); $bitmap.Dispose()
  $writer = New-Object IO.BinaryWriter ([IO.File]::Create($icon))
  $writer.Write([uint16]0); $writer.Write([uint16]1); $writer.Write([uint16]1)
  $writer.Write([byte]0); $writer.Write([byte]0); $writer.Write([byte]0); $writer.Write([byte]0)
  $writer.Write([uint16]1); $writer.Write([uint16]32); $writer.Write([uint32]$png.Length); $writer.Write([uint32]22)
  $writer.Write($png.ToArray()); $writer.Dispose(); $png.Dispose()

  $runtime = Join-Path $work 'runtime'
  Copy-Item -LiteralPath (Join-Path $root 'node_modules\electron\dist') -Destination $runtime -Recurse
  Rename-Item -LiteralPath (Join-Path $runtime 'electron.exe') -NewName 'FlashbackCore.exe'
  Remove-Item -LiteralPath (Join-Path $runtime 'resources\default_app.asar')
  $app = Join-Path $runtime 'resources\app'
  New-Item -ItemType Directory -Path $app | Out-Null
  Copy-Item -LiteralPath (Join-Path $root 'out') -Destination (Join-Path $app 'out') -Recurse
  Copy-Item -LiteralPath $icon -Destination (Join-Path $app 'flashback.ico')
  [IO.File]::WriteAllText((Join-Path $app 'package.json'), ('{"name":"flashback","version":"' + $version + '","type":"module","main":"out/main/index.js"}'))
  $probe = New-Object Diagnostics.ProcessStartInfo
  $probe.FileName = Join-Path $runtime 'FlashbackCore.exe'
  $probe.Arguments = '"' + (Join-Path $app 'out\main\flashback-cli.js') + '" --help'
  $probe.UseShellExecute = $false; $probe.CreateNoWindow = $true
  $probe.RedirectStandardOutput = $true; $probe.RedirectStandardError = $true
  $probe.EnvironmentVariables['ELECTRON_RUN_AS_NODE'] = '1'
  $probe.EnvironmentVariables['PATH'] = (Join-Path $env:WINDIR 'System32')
  $child = [Diagnostics.Process]::Start($probe)
  try {
    $output = $child.StandardOutput.ReadToEnd()
    $errors = $child.StandardError.ReadToEnd()
    $child.WaitForExit()
    if ($child.ExitCode -ne 0 -or -not $output.Contains('flashback undo')) { throw 'Bundled runtime CLI check failed.' }
  } finally { $child.Dispose() }
  $runtimeZip = Join-Path $work 'runtime.zip'
  [IO.Compression.ZipFile]::CreateFromDirectory($runtime, $runtimeZip, [IO.Compression.CompressionLevel]::Fastest, $false)

  function Build-Launcher([string]$mode, [string]$output, [string]$payload, [string]$hash) {
    $meta = Join-Path $work 'Payload.cs'
    [IO.File]::WriteAllText($meta, ('public static class Payload { public const string Hash = "' + $hash + '"; }'))
    $defines = if ($UpgradeFixture) { $mode + ';UPGRADE_FIXTURE' } else { $mode }
    $options = @('/nologo', '/target:winexe', ('/define:' + $defines), ('/out:' + $output), ('/win32icon:' + $icon),
      '/reference:System.Windows.Forms.dll', '/reference:Microsoft.CSharp.dll',
      '/reference:System.IO.Compression.dll', '/reference:System.IO.Compression.FileSystem.dll')
    if ($payload) { $options += '/resource:' + $payload + ',Flashback.Payload.zip' }
    & $csc @options (Join-Path $PSScriptRoot 'Launcher.cs') $meta
    if ($LASTEXITCODE -ne 0) { throw 'Launcher compilation failed.' }
  }
  $stage = Join-Path $work 'installer'
  New-Item -ItemType Directory -Path $stage | Out-Null
  $runtimeHash = Get-Sha256 $runtimeZip
  Build-Launcher 'PORTABLE' (Join-Path $stage 'Flashback.exe') $runtimeZip $runtimeHash
  Build-Launcher 'UNINSTALL' (Join-Path $stage 'Flashback-Uninstall.exe') '' $runtimeHash
  [IO.File]::WriteAllText((Join-Path $stage 'flashback.cmd'), "@echo off`r`n`"%~dp0Flashback.exe`" --cli %*`r`n")
  $installerZip = Join-Path $work 'installer.zip'
  [IO.Compression.ZipFile]::CreateFromDirectory($stage, $installerZip, [IO.Compression.CompressionLevel]::Fastest, $false)
  $installerHash = Get-Sha256 $installerZip
  Build-Launcher 'SETUP' (Join-Path $release 'Flashback-Setup.exe') $installerZip $installerHash
  Copy-Item -LiteralPath (Join-Path $stage 'Flashback.exe') -Destination (Join-Path $release 'Flashback-Portable.exe') -Force
  $checksums = foreach ($name in @('Flashback-Setup.exe', 'Flashback-Portable.exe')) {
    $file = Join-Path $release $name
    (Get-Sha256 $file) + '  ' + $name
  }
  [IO.File]::WriteAllLines((Join-Path $release 'SHA256SUMS.txt'), $checksums)
} finally {
  $full = [IO.Path]::GetFullPath($work)
  if ($full.StartsWith($tempRoot, [StringComparison]::OrdinalIgnoreCase) -and
      [IO.Path]::GetFileName($full) -match '^flashback-package-[a-f0-9]{32}$') {
    Remove-Item -LiteralPath $full -Recurse -Force -ErrorAction SilentlyContinue
  }
}
