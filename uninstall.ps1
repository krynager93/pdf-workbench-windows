# Removes PDF Workbench for the current user. Your PDF files are not touched.
$dest = Join-Path $env:LOCALAPPDATA 'Programs\PDF Workbench'
Get-Process PDFWorkbench -ErrorAction SilentlyContinue | Stop-Process -Force
foreach ($dir in @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop'))) {
    Remove-Item (Join-Path $dir 'PDF Workbench.lnk') -Force -ErrorAction SilentlyContinue
}
$cls = 'HKCU:\Software\Classes'
Remove-Item "$cls\PDFWorkbench.Document" -Recurse -Force -ErrorAction SilentlyContinue
Remove-ItemProperty "$cls\.pdf\OpenWithProgids" -Name 'PDFWorkbench.Document' -ErrorAction SilentlyContinue
Remove-Item "$cls\Applications\PDFWorkbench.exe" -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item 'HKCU:\Software\PDF Workbench' -Recurse -Force -ErrorAction SilentlyContinue
Remove-ItemProperty 'HKCU:\Software\RegisteredApplications' -Name 'PDF Workbench' -ErrorAction SilentlyContinue
Remove-Item 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PDFWorkbench' -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item (Join-Path $env:LOCALAPPDATA 'PDF Workbench') -Recurse -Force -ErrorAction SilentlyContinue
# The script lives in the install folder, so delete that folder after this script exits
Start-Process cmd.exe -WindowStyle Hidden -ArgumentList "/c timeout /t 2 >nul & rmdir /s /q `"$dest`""
Write-Host 'PDF Workbench has been uninstalled.'
