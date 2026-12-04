using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace PdfWorkbench
{
    static class Program
    {
        // One window per user: a second launch (e.g. opening another PDF from File Explorer)
        // hands its files to the window that's already open, which shows them as new tabs.
        public static readonly string InstanceId = "PDFWorkbench-" + Environment.UserName;

        [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int processId);

        [STAThread]
        static void Main(string[] args)
        {
            var files = args.Where(File.Exists).Select(Path.GetFullPath).ToList();
            using (var mutex = new Mutex(true, InstanceId, out bool first))
            {
                if (!first && HandOff(files)) return;
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new MainForm(files));
            }
        }

        /// <summary>Send our files to the running window. Returns false if it couldn't be reached.</summary>
        static bool HandOff(List<string> files)
        {
            AllowSetForegroundWindow(-1);  // let the running window come to the front
            var deadline = DateTime.Now.AddSeconds(8);
            while (DateTime.Now < deadline)
            {
                try
                {
                    using (var pipe = new NamedPipeClientStream(".", InstanceId, PipeDirection.Out))
                    {
                        pipe.Connect(1000);
                        using (var w = new StreamWriter(pipe))
                        {
                            w.WriteLine(files.Count == 0 ? "" : string.Join("\n", files));
                            w.Flush();
                        }
                    }
                    return true;
                }
                catch { Thread.Sleep(200); }   // the first window may still be starting up
            }
            return false;
        }
    }

    public class MainForm : Form
    {
        const string HostName = "pdfworkbench.example";
        static readonly string DataDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PDF Workbench");

        readonly WebView2 web = new WebView2();
        readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        readonly List<string> pendingFiles;
        string lastFolder;
        bool dirty, closeConfirmed, pageReady;

        public MainForm(List<string> files)
        {
            pendingFiles = new List<string>(files);
            lastFolder = files.Count > 0 ? Path.GetDirectoryName(files[0])
                                         : Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
            Text = "PDF Workbench";
            StartPosition = FormStartPosition.CenterScreen;
            var area = Screen.PrimaryScreen.WorkingArea;
            Size = new Size(Math.Min(1400, area.Width - 80), Math.Min(940, area.Height - 60));
            MinimumSize = new Size(640, 420);
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
            web.Dock = DockStyle.Fill;
            web.DefaultBackgroundColor = Color.FromArgb(0x1b, 0x1c, 0x1f);
            Controls.Add(web);
            // The listener starts once the window exists; later launches retry until it's up.
            Load += async (s, e) => { StartInstanceListener(); await InitAsync(); };
            FormClosing += OnFormClosing;
        }

        async Task InitAsync()
        {
            try
            {
                var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(DataDir, "WebView2"));
                await web.EnsureCoreWebView2Async(env);
            }
            catch (WebView2RuntimeNotFoundException)
            {
                MessageBox.Show(this,
                    "PDF Workbench needs the Microsoft Edge WebView2 Runtime, which is normally part of Windows 11.\n\n" +
                    "Install it from Microsoft (search \"WebView2 Runtime\") and start PDF Workbench again.",
                    "PDF Workbench", MessageBoxButtons.OK, MessageBoxIcon.Error);
                closeConfirmed = true; Close(); return;
            }

            var core = web.CoreWebView2;
            var root = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "wwwroot");
            core.SetVirtualHostNameToFolderMapping(HostName, root, CoreWebView2HostResourceAccessKind.Deny);
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsZoomControlEnabled = false;      // Ctrl+wheel zooms the document, not the UI
            core.Settings.AreBrowserAcceleratorKeysEnabled = false; // no browser shortcuts like F5/Ctrl+R
            core.Settings.IsBuiltInErrorPageEnabled = true;
            core.DocumentTitleChanged += (s, e) => Text = string.IsNullOrEmpty(core.DocumentTitle) ? "PDF Workbench" : core.DocumentTitle;
            core.WebMessageReceived += OnWebMessage;
            core.NewWindowRequested += (s, e) => e.Handled = true; // stay a single window
            core.NavigationStarting += (s, e) =>
            {
                // Never leave the app's own pages (e.g. if a link is clicked)
                if (!e.Uri.StartsWith("https://" + HostName + "/", StringComparison.OrdinalIgnoreCase)) e.Cancel = true;
            };
            core.Navigate("https://" + HostName + "/index.html");
        }

        void Send(object msg) => web.CoreWebView2?.PostWebMessageAsJson(json.Serialize(msg));

        void SendFiles(IEnumerable<string> paths, bool append)
        {
            var files = new List<object>();
            foreach (var p in paths)
            {
                try { files.Add(new { name = Path.GetFileName(p), data = Convert.ToBase64String(File.ReadAllBytes(p)) }); }
                catch (Exception ex) { Send(new { type = "error", message = "Could not read " + Path.GetFileName(p) + ": " + ex.Message }); }
            }
            if (files.Count == 0) return;
            lastFolder = Path.GetDirectoryName(Path.GetFullPath(paths.First()));
            Send(new { type = "file", append, files });
        }

        void OnWebMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            Dictionary<string, object> m;
            try { m = json.Deserialize<Dictionary<string, object>>(e.WebMessageAsJson); }
            catch { return; }
            var type = m.TryGetValue("type", out var t) ? t as string : null;
            switch (type)
            {
                case "ready":
                    pageReady = true;
                    if (pendingFiles.Count > 0) { SendFiles(pendingFiles.ToList(), false); pendingFiles.Clear(); }
                    break;
                case "dirty":
                    dirty = m["value"] is bool b && b;
                    break;
                case "open-link":
                    if (m.TryGetValue("url", out var rawUrl) && Uri.TryCreate(rawUrl as string, UriKind.Absolute, out var link)
                        && (link.Scheme == Uri.UriSchemeHttp || link.Scheme == Uri.UriSchemeHttps)
                        && !string.IsNullOrEmpty(link.Host) && string.IsNullOrEmpty(link.UserInfo))
                    {
                        try { Process.Start(new ProcessStartInfo(link.AbsoluteUri) { UseShellExecute = true }); }
                        catch (Exception ex) { Send(new { type = "error", message = "Could not open the link: " + ex.Message }); }
                    }
                    break;
                case "open":
                    {
                        bool append = m.TryGetValue("append", out var a) && a is bool ab && ab;
                        using (var dlg = new OpenFileDialog
                        {
                            Filter = "PDF documents (*.pdf)|*.pdf|All files (*.*)|*.*",
                            Multiselect = true,
                            InitialDirectory = lastFolder,
                            Title = append ? "Add pages from PDFs" : "Open PDFs (each opens in its own tab)"
                        })
                        {
                            if (dlg.ShowDialog(this) == DialogResult.OK) SendFiles(dlg.FileNames, append);
                        }
                        break;
                    }
                case "save":
                    {
                        var name = m["name"] as string ?? "document.pdf";
                        var tabId = m.TryGetValue("tabId", out var tid) ? tid as string : null;
                        using (var dlg = new SaveFileDialog
                        {
                            Filter = "PDF document (*.pdf)|*.pdf",
                            FileName = name,
                            InitialDirectory = lastFolder,
                            OverwritePrompt = true,
                            Title = "Save PDF"
                        })
                        {
                            try
                            {
                                if (dlg.ShowDialog(this) != DialogResult.OK) { Send(new { type = "save-error", tabId, message = "Save cancelled" }); break; }
                                File.WriteAllBytes(dlg.FileName, Convert.FromBase64String((string)m["data"]));
                                lastFolder = Path.GetDirectoryName(dlg.FileName);
                                Send(new { type = "saved", name = Path.GetFileName(dlg.FileName), tabId });
                            }
                            catch (Exception ex)
                            {
                                MessageBox.Show(this, "Could not save the file:\n\n" + ex.Message, "PDF Workbench", MessageBoxButtons.OK, MessageBoxIcon.Error);
                                Send(new { type = "save-error", tabId, message = "Could not save: " + ex.Message });
                            }
                        }
                        break;
                    }
                case "print":
                    {
                        try
                        {
                            var dir = Path.Combine(Path.GetTempPath(), "PDF Workbench");
                            Directory.CreateDirectory(dir);
                            var path = Path.Combine(dir, "print-" + Guid.NewGuid().ToString("N") + ".pdf");
                            File.WriteAllBytes(path, Convert.FromBase64String((string)m["data"]));
                            new PrintForm(path, web.CoreWebView2.Environment).Show(this);
                        }
                        catch (Exception ex) { Send(new { type = "error", message = "Could not print: " + ex.Message }); }
                        break;
                    }
            }
        }

        /// <summary>Listens for files handed over by later launches of the app.</summary>
        void StartInstanceListener()
        {
            var t = new Thread(() =>
            {
                while (true)
                {
                    try
                    {
                        using (var server = new NamedPipeServerStream(Program.InstanceId, PipeDirection.In, 1))
                        {
                            server.WaitForConnection();
                            string text;
                            using (var r = new StreamReader(server)) text = r.ReadToEnd();
                            var paths = text.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries)
                                            .Where(p => File.Exists(p) && p.EndsWith(".pdf", StringComparison.OrdinalIgnoreCase))
                                            .ToList();
                            if (IsHandleCreated) BeginInvoke((Action)(() => ReceiveFiles(paths)));
                        }
                    }
                    catch { Thread.Sleep(500); }
                }
            }) { IsBackground = true, Name = "instance-listener" };
            t.Start();
        }

        void ReceiveFiles(List<string> paths)
        {
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Activate();
            if (paths.Count == 0) return;
            if (pageReady) SendFiles(paths, false); else pendingFiles.AddRange(paths);
        }

        void OnFormClosing(object sender, FormClosingEventArgs e)
        {
            if (!dirty || closeConfirmed) return;
            var r = MessageBox.Show(this, "Some open documents have unsaved changes. Close PDF Workbench without saving them?", "PDF Workbench",
                MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2);
            if (r != DialogResult.Yes) e.Cancel = true;
        }
    }

    /// <summary>Shows the finished PDF in Edge's built-in viewer and opens the print dialog.</summary>
    public class PrintForm : Form
    {
        readonly WebView2 web = new WebView2();
        readonly string path;

        public PrintForm(string pdfPath, CoreWebView2Environment env)
        {
            path = pdfPath;
            Text = "Print – PDF Workbench";
            Size = new Size(1000, 800);
            StartPosition = FormStartPosition.CenterParent;
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
            web.Dock = DockStyle.Fill;
            Controls.Add(web);
            Load += async (s, e) =>
            {
                await web.EnsureCoreWebView2Async(env);
                bool shown = false;
                web.CoreWebView2.NavigationCompleted += async (s2, e2) =>
                {
                    if (shown) return; shown = true;
                    await Task.Delay(400);
                    try { web.CoreWebView2.ShowPrintUI(CoreWebView2PrintDialogKind.Browser); } catch { }
                };
                web.CoreWebView2.Navigate(new Uri(path).AbsoluteUri);
            };
            FormClosed += (s, e) => { try { File.Delete(path); } catch { } };
        }
    }
}
