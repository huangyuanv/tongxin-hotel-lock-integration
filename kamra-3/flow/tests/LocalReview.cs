// Optional Windows test host. No remote browser, host object, device or listener.
// Build only in a new, local test directory, using the project's own WebView2 SDK.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

class LocalReview {
    static Form window;
    static CoreWebView2Controller controller;
    static Timer start, watchdog;
    static int status = 1;
    static string folder = AppDomain.CurrentDomain.BaseDirectory;
    static bool stopped;

    [STAThread]
    static int Main(string[] args) {
        if (args.Length != 1 || !Regex.IsMatch(args[0], @"^(prior|flow)-[0-9]{2}\z")) return 2;
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);
        Application.EnableVisualStyles();
        window = new Form { ShowInTaskbar=false, FormBorderStyle=FormBorderStyle.None,
                            ClientSize=new Size(1280,880) };
        watchdog = new Timer { Interval = 50000 };
        watchdog.Tick += delegate { Stop("Timeout"); };
        watchdog.Start();
        start = new Timer { Interval = 10 };
        start.Tick += delegate { start.Stop(); Run(args[0]); };
        start.Start();
        Application.Run();
        if (controller != null) controller.Close();
        window.Dispose();
        return status;
    }

    static void Stop(string reason) {
        if (stopped) return;
        stopped = true;
        if (reason != null) Console.Error.WriteLine(reason);
        else status = 0;
        Application.ExitThread();
    }

    static async void Run(string group) {
        try {
            var dir = Path.Combine(folder, "pages", group);
            var file = Path.Combine(dir, "index.html");
            var page = new Uri(file).AbsoluteUri;
            var allowed = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (string name in new[] {"index.html", "app.js", "app.css", "fixture.js"}) {
                string path = Path.Combine(dir, name);
                if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
                    throw new IOException("Expected local fixture files");
                allowed.Add(path);
            }
            var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(folder, "test-profile"),
                new CoreWebView2EnvironmentOptions("--disable-background-networking --no-first-run"));
            controller = await env.CreateCoreWebView2ControllerAsync(window.Handle);
            controller.Bounds = window.ClientRectangle;
            controller.IsVisible = true;
            var view = controller.CoreWebView2;
            var settings = view.Settings;
            settings.AreDevToolsEnabled = false;
            settings.AreHostObjectsAllowed = false;
            settings.AreDefaultScriptDialogsEnabled = false;
            settings.IsWebMessageEnabled = true;
            settings.IsPasswordAutosaveEnabled = false;
            settings.IsGeneralAutofillEnabled = false;
            view.PermissionRequested += (s,e) => {e.State=CoreWebView2PermissionState.Deny;};
            view.DownloadStarting += (s,e) => {e.Cancel=true;};
            view.NewWindowRequested += (s,e) => {e.Handled=true;};
            view.NavigationStarting += (s,e) => {if(e.Uri!=page) e.Cancel=true;};
            view.AddWebResourceRequestedFilter("*",CoreWebView2WebResourceContext.All);
            view.WebResourceRequested += (s,e) => {
                var uri = new Uri(e.Request.Uri);
                if (uri.IsFile && !uri.IsUnc && allowed.Contains(uri.LocalPath)) return;
                e.Response = env.CreateWebResourceResponse(new MemoryStream(),403,"Local fixtures only","");
            };
            var loaded = new TaskCompletionSource<bool>();
            view.NavigationCompleted += (s,e) => loaded.TrySetResult(e.IsSuccess);
            view.WebMessageReceived += async (s,e) => {
                try {
                    if (e.Source!=page || e.WebMessageAsJson.Length>16000)
                        throw new IOException("Invalid local message");
                    Console.WriteLine("REQUEST " + e.WebMessageAsJson);
                    Console.Out.Flush();
                    string reply = await Task.Run(() => Console.ReadLine());
                    if (reply == null || reply.Length>16000) throw new IOException("Invalid reply");
                    view.PostWebMessageAsJson(reply);
                } catch (Exception ex) {
                    Stop(ex.GetType().Name);
                }
            };
            view.Navigate(page);
            if (!await loaded.Task) throw new IOException("Local page failed to open");
            while (!stopped) {
                await Task.Delay(100);
                var text = await view.ExecuteScriptAsync("window.__pageCheck || null");
                if (text == "null") continue;
                Console.WriteLine("RESULT " + text);
                Console.Out.Flush();
                Stop(null);
                break;
            }
        } catch (Exception ex) {
            Stop(ex.GetType().Name);
        }
    }
}
