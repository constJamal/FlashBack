param(
  [ValidateSet('Protect', 'Forward')][string]$Mode,
  [string]$Binding
)
$ErrorActionPreference = 'Stop'
$entropy = [Text.Encoding]::UTF8.GetBytes('Flashback/DesktopCaptureProbe/v1')
try {
  Add-Type -AssemblyName System.Security.Cryptography.ProtectedData
  if ($Mode -eq 'Protect') {
    $text = [Console]::In.ReadToEnd()
    if ($text.Length -gt 8192) { throw 'Binding limit' }
    $data = [Text.Encoding]::UTF8.GetBytes($text)
    $protected = [Security.Cryptography.ProtectedData]::Protect($data, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
    [Console]::Out.Write([Convert]::ToBase64String($protected))
    exit 0
  }
  $encrypted = [IO.File]::ReadAllBytes($Binding)
  if ($encrypted.Length -gt 16384) { throw 'Binding limit' }
  $plain = [Security.Cryptography.ProtectedData]::Unprotect($encrypted, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
  $config = [Text.Encoding]::UTF8.GetString($plain) | ConvertFrom-Json
  # ConvertFrom-Json on recent PowerShell versions produces a UTC DateTime.
  # Casting preserves its Kind; Parse(DateTime.ToString()) loses UTC and shifts expiry.
  if ([DateTimeOffset]::UtcNow -gt [DateTimeOffset]$config.expiresAt) { exit 0 }
  $builder = [Text.StringBuilder]::new()
  $buffer = [char[]]::new(4096)
  while (($read = [Console]::In.Read($buffer, 0, $buffer.Length)) -gt 0) {
    if ($builder.Length + $read -gt 1048576) { throw 'Hook input limit' }
    [void]$builder.Append($buffer, 0, $read)
  }
  $inputText = $builder.ToString()
  $event = $inputText | ConvertFrom-Json
  $inputKeys = @()
  if ($event.tool_input -is [pscustomobject]) { $inputKeys = @($event.tool_input.PSObject.Properties.Name | Select-Object -First 12) }
  $delivery = @{ observedAt = [DateTimeOffset]::UtcNow.ToString('o'); eventName = [string]$event.hook_event_name; toolName = [string]$event.tool_name; sessionMatches = ($event.session_id -eq $config.sessionId); inputKeys = $inputKeys } | ConvertTo-Json -Compress
  $deliveryBytes = [Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($delivery), $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
  [IO.File]::WriteAllBytes($Binding + '.delivery.dpapi', $deliveryBytes)
  if ($event.session_id -ne $config.sessionId) { exit 0 }
  $start = [Diagnostics.ProcessStartInfo]::new()
  $start.FileName = $config.nodeExe
  [void]$start.ArgumentList.Add($config.helper)
  $start.UseShellExecute = $false
  $start.CreateNoWindow = $true
  $start.RedirectStandardInput = $true
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  $allowed = @('PATH','PATHEXT','SYSTEMROOT','WINDIR','COMSPEC','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA','PROGRAMFILES','PROGRAMFILES(X86)')
  foreach ($key in @($start.Environment.Keys)) { if ($key.ToUpperInvariant() -notin $allowed) { [void]$start.Environment.Remove($key) } }
  $start.Environment['FLASHBACK_PIPE'] = $config.pipe
  $start.Environment['FLASHBACK_TOKEN'] = $config.token
  $start.Environment['FLASHBACK_PROJECT_ID'] = 'desktop-probe'
  $start.Environment['FLASHBACK_EXPECTED_SAMPLE'] = $config.sample
  $child = [Diagnostics.Process]::Start($start)
  $child.StandardInput.Write($inputText)
  $child.StandardInput.Close()
  if (-not $child.WaitForExit(5000)) { $child.Kill($true); throw 'Helper timeout' }
  if ($child.ExitCode -ne 0) { throw 'Helper unavailable' }
} catch {
  if ($Mode -eq 'Protect') { exit 1 }
  [Console]::Error.WriteLine('Flashback desktop probe unavailable; no capture proof recorded.')
} finally {
  if ($null -ne $child) { $child.Dispose() }
  if ($null -ne $plain) { [Array]::Clear($plain, 0, $plain.Length) }
}
# Observe-only test hook. It never approves, blocks, rewrites or fabricates a tool action.
exit 0
