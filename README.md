# PDF Workbench for Windows

An offline PDF viewer and editor with tabs, text annotations, highlighting, image signatures, initials and stamps. In Read mode, you can fill existing text fields and open links.

## Install on Windows

Download the source ZIP from **Code → Download ZIP**, extract it, and open PowerShell in the extracted folder. With the Windows x64 .NET SDK installed, run:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
```

The installer builds the app and installs it for your Windows account. Launch **PDF Workbench** from the Start menu. If the build reports missing .NET Framework 4.8 reference assemblies, install the [.NET Framework 4.8 Developer Pack](https://dotnet.microsoft.com/en-us/download/dotnet-framework/net48). If the app asks for WebView2, install the [Evergreen Runtime](https://developer.microsoft.com/en-us/microsoft-edge/webview2/). The first build uses NuGet for the WebView2 SDK. PDF editing runs locally.

Use **Save** to create an edited copy. Image signatures are visual marks. Saved copies keep the form fillable, along with bookmarks and document properties. When PDFs are merged, filled-in values become page content.

## Test

`node --test` runs the editor's tests in Chromium. They need Node 20 or newer and Playwright (`npm install -g playwright`, then `npx playwright install chromium`; set `NODE_PATH` to `npm root -g` if Node can't find it).

## Bundled libraries

- PDF.js 3.11.174 ([Apache 2.0](lib/PDFJS-LICENSE.txt)). PDF loading sets `isEvalSupported: false` as recommended in [Mozilla’s advisory for CVE-2024-4367](https://github.com/mozilla/pdf.js/security/advisories/GHSA-wgrm-67xf-hhpq).
- pdf-lib 1.17.1 ([MIT](lib/PDF-LIB-LICENSE.txt)).
