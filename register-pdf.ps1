# Registers Liseuse for PDF files for the current user (no admin rights needed):
# it then appears in "Ouvrir avec" for .pdf files and can be chosen as the default app.
# Windows does not let a script set the default app itself: the user picks it once.
$ErrorActionPreference = 'Stop'
$app = Split-Path -Parent $MyInvocation.MyCommand.Path
$exe = Join-Path $app 'node_modules\electron\dist\electron.exe'
if (-not (Test-Path $exe)) { throw "Electron introuvable : lance d'abord npm install dans $app" }

$classes = 'HKCU:\Software\Classes'
$progId = "$classes\Liseuse.PDF"
$command = "`"$exe`" `"$app`" `"%1`""

New-Item -Path "$progId\shell\open\command" -Force | Out-Null
Set-ItemProperty -Path $progId -Name '(default)' -Value 'Document PDF'
Set-ItemProperty -Path $progId -Name 'FriendlyTypeName' -Value 'Document PDF'
New-Item -Path "$progId\DefaultIcon" -Force | Out-Null
Set-ItemProperty -Path "$progId\DefaultIcon" -Name '(default)' -Value "`"$exe`",0"
Set-ItemProperty -Path "$progId\shell\open\command" -Name '(default)' -Value $command
New-Item -Path "$progId\Application" -Force | Out-Null
Set-ItemProperty -Path "$progId\Application" -Name 'ApplicationName' -Value 'Liseuse'

# Name shown in "Ouvrir avec" for electron.exe, and the command used when it is picked there.
$appKey = "$classes\Applications\electron.exe"
New-Item -Path "$appKey\shell\open\command" -Force | Out-Null
Set-ItemProperty -Path $appKey -Name 'FriendlyAppName' -Value 'Liseuse'
Set-ItemProperty -Path "$appKey\shell\open\command" -Name '(default)' -Value $command
New-Item -Path "$appKey\SupportedTypes" -Force | Out-Null
Set-ItemProperty -Path "$appKey\SupportedTypes" -Name '.pdf' -Value ''

New-Item -Path "$classes\.pdf\OpenWithProgids" -Force | Out-Null
Set-ItemProperty -Path "$classes\.pdf\OpenWithProgids" -Name 'Liseuse.PDF' -Value ([byte[]]@()) -Type Binary

# Tell Explorer that file associations changed.
Add-Type -Namespace Win32 -Name Shell -MemberDefinition '[DllImport("shell32.dll")] public static extern void SHChangeNotify(int e, int f, IntPtr a, IntPtr b);'
[Win32.Shell]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)
Write-Host 'Liseuse enregistrée pour les PDF.'
