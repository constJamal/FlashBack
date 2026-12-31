param([ValidateSet('Protect','Forward','ReadControl')][string]$Mode, [string]$Binding)
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$entropy = [Text.Encoding]::UTF8.GetBytes('Flashback/AgentBinding/v1')
try {
  Add-Type -AssemblyName System.Security
  if ($Mode -eq 'Protect') {
    $text = [Console]::In.ReadToEnd()
    if ($text.Length -gt 16384) { throw 'Input limit' }
    $bytes = [Text.Encoding]::UTF8.GetBytes($text)
    $encrypted = [Security.Cryptography.ProtectedData]::Protect($bytes, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
    [Console]::Out.Write([Convert]::ToBase64String($encrypted))
    [Array]::Clear($bytes, 0, $bytes.Length)
    exit 0
  }
  $encrypted = [IO.File]::ReadAllBytes($Binding)
  if ($encrypted.Length -gt 32768) { throw 'Binding limit' }
  $plain = [Security.Cryptography.ProtectedData]::Unprotect($encrypted, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
  if ($Mode -eq 'ReadControl') { [Console]::Out.Write([Text.Encoding]::UTF8.GetString($plain)); exit 0 }
  $config = [Text.Encoding]::UTF8.GetString($plain) | ConvertFrom-Json
  $builder = [Text.StringBuilder]::new()
  $buffer = [char[]]::new(4096)
  while (($read = [Console]::In.Read($buffer, 0, $buffer.Length)) -gt 0) {
    if ($builder.Length + $read -gt 1048576) { throw 'Input limit' }
    [void]$builder.Append($buffer, 0, $read)
  }
  $start = [Diagnostics.ProcessStartInfo]::new()
  $start.FileName = $config.nodeExe
  if ($config.helper.Contains('"')) { throw 'Invalid helper path' }
  $start.Arguments = '"' + $config.helper + '"'
  $start.UseShellExecute = $false
  $start.CreateNoWindow = $true
  $start.RedirectStandardInput = $true
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  $allowed = @('PATH','PATHEXT','SYSTEMROOT','WINDIR','COMSPEC','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA','PROGRAMFILES','PROGRAMFILES(X86)')
  foreach ($key in @($start.EnvironmentVariables.Keys)) { if ($key.ToUpperInvariant() -notin $allowed) { [void]$start.EnvironmentVariables.Remove($key) } }
  $start.EnvironmentVariables['ELECTRON_RUN_AS_NODE'] = '1'
  $start.EnvironmentVariables['FLASHBACK_PIPE'] = $config.pipe
  $start.EnvironmentVariables['FLASHBACK_TOKEN'] = $config.token
  $start.EnvironmentVariables['FLASHBACK_PROJECT_ID'] = $config.projectId
  $start.EnvironmentVariables['FLASHBACK_PROJECT_ROOT'] = $config.root
  $start.EnvironmentVariables['FLASHBACK_SOURCE'] = $config.source
  $start.EnvironmentVariables['FLASHBACK_REQUIRE_DURABLE'] = '1'
  $child = [Diagnostics.Process]::Start($start)
  $child.StandardInput.Write($builder.ToString())
  $child.StandardInput.Close()
  $output = $child.StandardOutput.ReadToEndAsync()
  $errors = $child.StandardError.ReadToEndAsync()
  if (-not $child.WaitForExit(26000)) { $child.Kill(); throw 'Timeout' }
  if ($child.ExitCode -ne 0) { throw 'Unavailable' }
  [Console]::Out.Write($output.GetAwaiter().GetResult())
} catch {
  if ($Mode -eq 'Protect') { exit 1 }
  [Console]::Out.Write('{"systemMessage":"Flashback capture unavailable; this action is not protected."}')
} finally {
  if ($null -ne $child) { $child.Dispose() }
  if ($null -ne $plain) { [Array]::Clear($plain, 0, $plain.Length) }
}
