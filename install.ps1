# Builds PDF Workbench and installs it for the current user (no admin rights needed):
#   - program files in  %LOCALAPPDATA%\Programs\PDF Workbench
#   - Start menu and desktop shortcuts
#   - "Open with > PDF Workbench" for .pdf files, and an entry in Settings > Default apps
#   - an uninstaller listed in Settings > Apps > Installed apps
# Run:  powershell -ExecutionPolicy Bypass -File install.ps1
$ErrorActionPreference = 'Stop'
$src = $PSScriptRoot
$dest = Join-Path $env:LOCALAPPDATA 'Programs\PDF Workbench'
$exe = Join-Path $dest 'PDFWorkbench.exe'

Write-Host 'Building...'
$build = Join-Path $src 'app\bin\Release'
dotnet build (Join-Path $src 'app\PdfWorkbench.csproj') -c Release -o $build --nologo -v quiet
if ($LASTEXITCODE -ne 0) { throw 'Build failed' }

Write-Host "Installing to $dest"
$running = Get-Process PDFWorkbench -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe }
if ($running) {
    Write-Host 'Closing the running copy of PDF Workbench...'
    $running | Stop-Process -Force
    $running | Wait-Process -Timeout 15 -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 800   # let the WebView2 helper processes release their files
}
New-Item -ItemType Directory -Force $dest | Out-Null
Copy-Item (Join-Path $build '*') $dest -Recurse -Force
Copy-Item (Join-Path $src 'uninstall.ps1') $dest -Force

# Shortcuts
$shell = New-Object -ComObject WScript.Shell
foreach ($dir in @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop'))) {
    $lnk = $shell.CreateShortcut((Join-Path $dir 'PDF Workbench.lnk'))
    $lnk.TargetPath = $exe; $lnk.WorkingDirectory = $dest; $lnk.IconLocation = "$exe,0"
    $lnk.Description = 'Offline PDF reader and editor'; $lnk.Save()
}

# File association (current user only)
$cls = 'HKCU:\Software\Classes'
$progId = 'PDFWorkbench.Document'
New-Item -Force "$cls\$progId\DefaultIcon" | Out-Null
Set-ItemProperty "$cls\$progId" '(default)' 'PDF Document'
Set-ItemProperty "$cls\$progId\DefaultIcon" '(default)' "`"$exe`",0"
New-Item -Force "$cls\$progId\shell\open\command" | Out-Null
Set-ItemProperty "$cls\$progId\shell\open\command" '(default)' "`"$exe`" `"%1`""
New-Item -Force "$cls\.pdf\OpenWithProgids" | Out-Null
New-ItemProperty -Force "$cls\.pdf\OpenWithProgids" -Name $progId -Value '' -PropertyType String | Out-Null
New-Item -Force "$cls\Applications\PDFWorkbench.exe\shell\open\command" | Out-Null
Set-ItemProperty "$cls\Applications\PDFWorkbench.exe" 'FriendlyAppName' 'PDF Workbench'
Set-ItemProperty "$cls\Applications\PDFWorkbench.exe\shell\open\command" '(default)' "`"$exe`" `"%1`""
New-Item -Force "$cls\Applications\PDFWorkbench.exe\SupportedTypes" | Out-Null
New-ItemProperty -Force "$cls\Applications\PDFWorkbench.exe\SupportedTypes" -Name '.pdf' -Value '' -PropertyType String | Out-Null

# Show up in Settings > Default apps
$cap = 'HKCU:\Software\PDF Workbench\Capabilities'
New-Item -Force "$cap\FileAssociations" | Out-Null
Set-ItemProperty $cap 'ApplicationName' 'PDF Workbench'
Set-ItemProperty $cap 'ApplicationDescription' 'Offline PDF reader and editor'
Set-ItemProperty $cap 'ApplicationIcon' "`"$exe`",0"
Set-ItemProperty "$cap\FileAssociations" '.pdf' $progId
New-Item -Force 'HKCU:\Software\RegisteredApplications' | Out-Null
Set-ItemProperty 'HKCU:\Software\RegisteredApplications' 'PDF Workbench' 'Software\PDF Workbench\Capabilities'

# Uninstall entry (Settings > Apps)
$un = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PDFWorkbench'
New-Item -Force $un | Out-Null
$size = [int]((Get-ChildItem $dest -Recurse -File | Measure-Object Length -Sum).Sum / 1KB)
$vals = @{
    DisplayName = 'PDF Workbench'; DisplayVersion = '1.0.0'; Publisher = 'PDF Workbench'
    DisplayIcon = "`"$exe`",0"; InstallLocation = $dest
    UninstallString = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$dest\uninstall.ps1`""
}
foreach ($k in $vals.Keys) { Set-ItemProperty $un $k $vals[$k] }
New-ItemProperty -Force $un -Name EstimatedSize -Value $size -PropertyType DWord | Out-Null
New-ItemProperty -Force $un -Name NoModify -Value 1 -PropertyType DWord | Out-Null
New-ItemProperty -Force $un -Name NoRepair -Value 1 -PropertyType DWord | Out-Null

# Tell Explorer that file associations changed
Add-Type -Namespace Win32 -Name Shell -MemberDefinition '[DllImport("shell32.dll")] public static extern void SHChangeNotify(int e, uint f, IntPtr a, IntPtr b);'
[Win32.Shell]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)

Write-Host 'PDF Workbench is installed. Find it in the Start menu or on your desktop.'
