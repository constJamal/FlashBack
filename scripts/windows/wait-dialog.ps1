param(
  [Parameter(Mandatory = $true)][string]$Title,
  [Parameter(Mandatory = $true)][string]$Button,
  [string]$Message = '',
  [string]$Folder = ''
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class DialogFocus {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
}
'@
$root = [System.Windows.Automation.AutomationElement]::RootElement
$deadline = [DateTime]::UtcNow.AddSeconds(60)
while ([DateTime]::UtcNow -lt $deadline) {
  $windows = $root.FindAll([System.Windows.Automation.TreeScope]::Children,
    [System.Windows.Automation.Condition]::TrueCondition)
  foreach ($window in $windows) {
    try {
      if ($window.Current.Name -ne $Title) { continue }
      $elements = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants,
        [System.Windows.Automation.Condition]::TrueCondition)
      if ($Message -and -not (@($elements | Where-Object { $_.Current.Name -eq $Message }).Count)) { continue }
      if ($Folder) {
        [DialogFocus]::SetForegroundWindow([IntPtr]$window.Current.NativeWindowHandle) | Out-Null
        [System.Windows.Forms.SendKeys]::SendWait('^l')
        $escaped = [regex]::Replace($Folder, '([+^%~(){}\[\]])', '{$1}')
        [System.Windows.Forms.SendKeys]::SendWait($escaped)
        [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
        Start-Sleep -Milliseconds 800
        $Folder = ''
      }
      foreach ($element in $elements) {
        if ($element.Current.Name -ne $Button -or -not $element.Current.IsEnabled) { continue }
        $pattern = $null
        if ($element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
          $pattern.Invoke()
          exit 0
        }
      }
    } catch [System.Windows.Automation.ElementNotAvailableException] { }
  }
  Start-Sleep -Milliseconds 250
}
throw "Expected dialog or button did not appear."
