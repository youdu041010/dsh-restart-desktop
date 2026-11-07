# launch-restarter.ps1 -- create an orphaned restarter process.
#
# Why WMI: the Electron main process lives in a Chromium job object with kill-on-close,
# so anything it spawns dies with it. Win32_Process.Create puts the new process under
# WmiPrvSE.exe instead, so the restarter outlives the app it is about to restart.
#
# ASCII only: cmd/PS read this file as ANSI.
# NOTE: Win32_Process.Create takes a full command line -- the first token must be the
# executable. A command line that starts with arguments returns 9 (path not found).
param(
  [Parameter(Mandatory = $true)][int]$AppPid,
  [Parameter(Mandatory = $true)][int]$HostPid,
  [Parameter(Mandatory = $true)][string]$Exe,
  [Parameter(Mandatory = $true)][string]$Script,
  [Parameter(Mandatory = $true)][string]$Log,
  [int]$DelayMs = 2500
)

$ErrorActionPreference = 'Stop'

$pwsh = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path -LiteralPath $pwsh)) { $pwsh = 'powershell.exe' }

$argline = '"{0}" -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "{1}" -AppPid {2} -HostPid {3} -Exe "{4}" -Log "{5}" -DelayMs {6}' -f `
  $pwsh, $Script, $AppPid, $HostPid, $Exe, $Log, $DelayMs

try {
  $result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $argline }
} catch {
  Write-Output ('ERR ' + $_.Exception.Message)
  exit 1
}

if ($null -eq $result -or $result.ReturnValue -ne 0) {
  $code = 0
  if ($null -ne $result) { $code = $result.ReturnValue }
  Write-Output ('ERR return=' + $code)
  exit 1
}

Write-Output ('PID ' + $result.ProcessId)
