/* Moresic for Windows: a small native program around Microsoft's WebView2, the browser engine that Windows keeps up to date.

     App.cs       start, stop, tray, notifications, and what the page may ask of Windows
     Brain.cs     the Python part, and what it may ask of this one
     Login.cs     the lasting YouTube Music login
     Windows.cs   the windows and the web views in them
     Taskbar.cs   the buttons under the taskbar picture, and other calls into Windows

   It is built on WebView2 and not on Electron because YouTube only keeps sending music to browsers it recognises. */

using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Win32;

[assembly: AssemblyTitle("Moresic")]
[assembly: AssemblyProduct("Moresic")]
[assembly: AssemblyVersion("5.0.0.0")]
[assembly: AssemblyFileVersion("5.0.0.0")]

namespace Moresic;

static class Program
{
    public static readonly string Folder = AppDomain.CurrentDomain.BaseDirectory;
    public static readonly string Home = Environment.GetEnvironmentVariable("MORESIC_HOME") is { Length: > 0 } h ? h : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Moresic");
    public static readonly string Key = NewKey();

    static string NewKey() { var b = new byte[24]; using (var r = RandomNumberGenerator.Create()) r.GetBytes(b); return Text.Hex(b); }

    [STAThread]
    static void Main(string[] args)
    {
        Directory.CreateDirectory(Home);
        var name = "Moresic-" + Text.Sha256(Path.GetFullPath(Home).ToLowerInvariant()).Substring(0, 16);
        using var only = new Mutex(true, name, out var first);
        using var wake = new EventWaitHandle(false, EventResetMode.AutoReset, name + "-show");
        using var end = new EventWaitHandle(false, EventResetMode.AutoReset, name + "-quit");
        if (args.Contains("--quit"))   // the installer asks a running copy to close, and waits for it
        {
            if (!first) { end.Set(); try { only.WaitOne(8000); } catch (AbandonedMutexException) { } }
            return;
        }
        if (!first) { Native.AllowSetForegroundWindow(-1); wake.Set(); return; }   // it runs already: bring that one forward

        ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
        Native.SetCurrentProcessExplicitAppUserModelID("app.moresic.desktop");
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
        Application.ThreadException += (_, e) => Log.Write("app: " + e.Exception);
        AppDomain.CurrentDomain.UnhandledException += (_, e) => Log.Write("app: " + e.ExceptionObject);
        TaskScheduler.UnobservedTaskException += (_, e) => { Log.Write("app: " + e.Exception); e.SetObserved(); };

        if (!Runtime.Ready()) return;
        var app = new Shell(args);
        ThreadPool.RegisterWaitForSingleObject(wake, (_, _) => app.Later(app.ShowMain), null, -1, false);
        ThreadPool.RegisterWaitForSingleObject(end, (_, _) => app.Later(() => _ = app.Quit()), null, -1, false);
        Application.Run(app);
        only.ReleaseMutex();
    }
}

/* Windows 11 always has WebView2. On an older Windows it may be missing, and Microsoft's own small installer adds it. */
static class Runtime
{
    static bool Have() { try { return CoreWebView2Environment.GetAvailableBrowserVersionString() is { Length: > 0 }; } catch (WebView2RuntimeNotFoundException) { return false; } }

    public static bool Ready()
    {
        if (Have()) return true;
        if (MessageBox.Show("Moresic needs Microsoft Edge WebView2, a free part of Windows that is missing here.\n\nInstall it from Microsoft now? It takes about a minute.", "Moresic", MessageBoxButtons.OKCancel, MessageBoxIcon.Information) != DialogResult.OK) return false;
        try
        {
            var file = Path.Combine(Path.GetTempPath(), "MicrosoftEdgeWebview2Setup.exe");
            using (var web = new WebClient()) web.DownloadFile("https://go.microsoft.com/fwlink/p/?LinkId=2124703", file);
            using var setup = System.Diagnostics.Process.Start(file, "/install"); setup.WaitForExit();
        }
        catch (Exception e) { Log.Write("webview2: " + e); }
        if (Have()) return true;
        MessageBox.Show("WebView2 could not be installed. Check your internet connection and start Moresic again.", "Moresic", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        return false;
    }
}

static class Log
{
    static readonly object gate = new();
    static readonly string file = Path.Combine(Program.Home, "moresic.log");
    static bool looked;
    public static void Write(string text)
    {
        lock (gate)
            try
            {
                if (!looked) { looked = true; if (File.Exists(file) && new FileInfo(file).Length > 2_000_000) { File.Delete(file + ".old"); File.Move(file, file + ".old"); } }
                File.AppendAllText(file, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss.fff} {text.TrimEnd()}\n");
            }
            catch (IOException) { }
    }
}

static class Text
{
    static readonly JavaScriptSerializer json = new() { MaxJsonLength = int.MaxValue };
    public static string Json(object what) { lock (json) return json.Serialize(what); }
    public static Dictionary<string, object> Read(string text) { lock (json) return json.DeserializeObject(text) as Dictionary<string, object> ?? new(); }
    public static string Hex(byte[] b) => string.Concat(b.Select(x => x.ToString("x2")));
    public static string Sha256(string text) { using var h = SHA256.Create(); return Hex(h.ComputeHash(Encoding.UTF8.GetBytes(text))); }
    public static string Str(this IDictionary<string, object> d, string key) => d != null && d.TryGetValue(key, out var v) ? v as string ?? "" : "";
    public static bool Yes(this IDictionary<string, object> d, string key) => d != null && d.TryGetValue(key, out var v) && v is true;
    public static int Int(this IDictionary<string, object> d, string key, int other = 0) { try { return d != null && d.TryGetValue(key, out var v) && v != null ? Convert.ToInt32(v) : other; } catch (Exception) { return other; } }
}

/* Small things to remember between starts: where the window was, the look, which Google account of several. */
sealed class Kept
{
    readonly string file = Path.Combine(Program.Home, "desktop.json");
    readonly Dictionary<string, object> all;
    public Kept() { try { all = Text.Read(File.ReadAllText(file)); } catch (Exception) { all = new(); } }
    public Dictionary<string, object> All => all;
    public string Str(string key) => all.Str(key);
    public void Set(params (string, object)[] changes)
    {
        foreach (var (k, v) in changes) all[k] = v;
        try { File.WriteAllText(file + ".tmp", Text.Json(all)); File.Delete(file); File.Move(file + ".tmp", file); } catch (Exception e) { Log.Write(e.Message); }
    }
}

sealed class Shell : ApplicationContext
{
    readonly Control ui = new();   // carries work back to the window thread
    public readonly Kept Kept = new();
    public readonly Brain Brain;
    public CoreWebView2Environment Env;
    public Login Login;
    public bool Quitting;
    readonly MainWindow main;
    readonly TaskCompletionSource<bool> loginReady = new();
    MiniWindow mini;
    View room;
    NotifyIcon tray;
    Dictionary<string, object> playing = new(), options = new() { ["close_to_tray"] = true };
    readonly string importFrom;

    public Shell(string[] args)
    {
        _ = ui.Handle;
        importFrom = args.FirstOrDefault(a => a.StartsWith("--import="))?.Substring(9).Trim('"');
        Brain = new Brain(this);
        if (importFrom == null) Brain.Start();
        main = new MainWindow(this);
        if (!args.Contains("--hidden")) main.Show();
        DrawTray();
        _ = Open();
    }

    public void Later(Action what) { try { ui.BeginInvoke(what); } catch (InvalidOperationException) { } }
    public Task<T> OnUi<T>(Func<Task<T>> what)
    {
        var done = new TaskCompletionSource<T>();
        Later(async () => { try { done.SetResult(await what()); } catch (Exception e) { done.SetException(e); } });
        return done.Task;
    }

    async Task Open()
    {
        try
        {
            var flags = "--autoplay-policy=no-user-gesture-required --auto-accept-this-tab-capture --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";
#if TEST
            flags += " " + Environment.GetEnvironmentVariable("MORESIC_FLAGS");
#endif
            Env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Program.Home, "browser"), new CoreWebView2EnvironmentOptions(flags));
            await main.Fill();
            Login = new Login(this, main.View.Web);
            loginReady.SetResult(true);
            if (importFrom != null) { try { await BringOver(importFrom); } catch (Exception e) { Log.Write("import: " + e.Message); } if (!Brain.Running) Brain.Start(); }
            var home = $"http://localhost:{await Brain.Ready}/";
            main.View.LetIn(home);
#if TEST
            if (Environment.GetEnvironmentVariable("MORESIC_SCRIPT") is { Length: > 0 } script)
            {
                await main.View.Go(home);
                try { Log.Write("TEST done " + Text.Json(await main.View.Run("(async()=>{" + File.ReadAllText(script) + "\n})()"))); } catch (Exception e) { Log.Write("TEST failed " + e.Message); }
                await Quit(); return;
            }
#endif
            main.View.Web.Navigate(home);
        }
        catch (Exception e)
        {
            Log.Write("start: " + e);
            MessageBox.Show($"Moresic could not start.\n\n{e.Message}\n\nThe reason is written down in {Path.Combine(Program.Home, "moresic.log")}.", "Moresic", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            await Quit();
        }
    }

    /* ---------- what the Python part may ask ---------- */
    public async Task<object> Answer(string name, Dictionary<string, object> body)
    {
        await loginReady.Task;
        switch (name)
        {
            case "state": return new { signed_in = await Login.SignedIn(), signing_in = Login.SigningIn, account = await Login.Ident() };
            case "headers": return await Login.Headers();
            case "cookies": Login.Store(body); return new { ok = true };
            case "renew": return new { ok = await Login.Visit(true) };
            case "signin": _ = Login.SignIn(main); return new { ok = true };
            case "cancel": Login.Cancel(); return new { ok = true };
            case "import": return new { ok = await Login.Import(body.Str("cookie"), body.Str("authuser"), body.TryGetValue("cookies", out var all) ? all as object[] : null) };
            case "signout": await Login.SignOut(); return new { ok = true };
            default: throw new Exception("Unknown request.");
        }
    }
    public async void LoginChanged() { try { await Brain.Call("/api/auth/changed"); } catch (Exception e) { Log.Write("login: " + e.Message); } Command("account"); }

    /* ---------- what the page may ask ---------- */
    public async Task<object> Ask(string name, object[] args)
    {
        var first = args.Length > 0 ? args[0] : null;
        var map = first as Dictionary<string, object>;
        switch (name)
        {
            case "playing": NowPlaying(map); break;
            case "command":
                if ("open".Equals(first)) ShowMain(); else if ("mini".Equals(first)) ToggleMini(); else Command((string)first, args.Length > 1 ? args[1] : null);
                break;
            case "look": if (first is "day" or "night") { Kept.Set(("look", first)); main.Look((string)first); } break;
            case "options": options = map; StartWithWindows(map.Yes("start_with_windows")); break;
            case "window": main.Do((string)first); break;
            case "folder": System.Diagnostics.Process.Start("explorer.exe", $"\"{Program.Home}\""); break;
            case "quit": _ = Quit(); break;
            case "shape": return await Shape(map);
            case "bring":
                using (var pick = new FolderBrowserDialog { Description = "Choose the folder of the old Moresic", ShowNewFolderButton = false })
                    return pick.ShowDialog(main) == DialogResult.OK ? await BringOver(pick.SelectedPath) : null;
#if TEST
            case "test": return await Test.Do(this, main, room, mini, args);
#endif
        }
        return null;
    }
    public void Command(string name, object value = null) => main.View?.Tell("command", name, value);

    void NowPlaying(Dictionary<string, object> now)
    {
        bool song = now.Str("title") != playing.Str("title") || now.Str("artists") != playing.Str("artists"), state = now.Yes("playing") != playing.Yes("playing");
        playing = now;
        mini?.View?.Tell("playing", now);
        if (song || state) { DrawTray(); main.Buttons.Draw(now.Str("title") != "", now.Yes("playing")); }
        if (song && now.Str("title") != "") _ = Announce(now);
    }

    /* ---------- the sound room ---------- */
    /* The main page lends its sound (static/js/lend.js) to an unseen page that shapes it and plays it. */
    Task<object> shaping = Task.FromResult<object>(null);
    Task<object> Shape(Dictionary<string, object> want) => shaping = After(shaping, want);
    async Task<object> After(Task<object> before, Dictionary<string, object> want)
    {
        await before;
        try
        {
            if (!want.Yes("on"))
            {
                if (room != null) { await main.View.Run("hush()"); room.Close(); room = null; }
                return new { on = false };
            }
            if (room == null)
            {
                var r = await View.Open(this, new HiddenWindow(), Color.Black);
                r.LetIn(main.View.Home);
                await r.Go(main.View.Home + "static/room.html");
                room = r;
            }
            await main.View.Run("lend()");
            return await room.Run($"shape({Text.Json(want)})");
        }
        catch (Exception e)
        {
            Log.Write("sound room: " + e.Message);
            try { await main.View.Run("hush()"); } catch (Exception) { }
            room?.Close(); room = null;
            return new { on = false, error = e.Message };
        }
    }

    /* ---------- tray and notifications ---------- */
    public void ShowMain() { if (!main.Visible) main.Show(); if (main.WindowState == FormWindowState.Minimized) main.WindowState = main.WasMaximized ? FormWindowState.Maximized : FormWindowState.Normal; main.Activate(); }
    public Dictionary<string, object> Playing => playing;
    public async void ToggleMini()
    {
        if (mini != null) { mini.Close(); return; }
        var m = mini = new MiniWindow(this);
        m.FormClosed += (_, _) => { if (mini == m) mini = null; };
        try { await m.Fill(main.View.Home); } catch (Exception e) { Log.Write("small player: " + e.Message); if (mini == m) m.Close(); }
    }

    void DrawTray()
    {
        if (tray == null)
        {
            tray = new NotifyIcon { Icon = new Icon(Pictures.App, SystemInformation.SmallIconSize), Visible = true };
            tray.MouseClick += (_, e) => { if (e.Button == MouseButtons.Left) { if (main.Visible && main.WindowState != FormWindowState.Minimized && Native.WasFront(main.Handle)) main.Hide(); else ShowMain(); } };
            tray.BalloonTipClicked += (_, _) => ShowMain();
        }
        string title = playing.Str("title"), text = title == "" ? "Moresic" : $"{title}\n{playing.Str("artists")}";
        tray.Text = text.Length > 63 ? text.Substring(0, 62) + "…" : text;
        var menu = new ContextMenuStrip { ShowImageMargin = false };
        void Add(string label, Action run, bool on = true) => menu.Items.Add(new ToolStripMenuItem(label.Replace("&", "&&"), null, (_, _) => run()) { Enabled = on });
        Add(title == "" ? "Nothing is playing" : title.Length > 48 ? title.Substring(0, 47) + "…" : title, () => { }, false);
        menu.Items.Add(new ToolStripSeparator());
        Add(playing.Yes("playing") ? "Pause" : "Play", () => Command("toggle"), title != ""); Add("Next", () => Command("next"), title != ""); Add("Previous", () => Command("previous"), title != "");
        menu.Items.Add(new ToolStripSeparator());
        Add("Small player", ToggleMini); Add("Open Moresic", ShowMain); Add("Quit", () => _ = Quit());
        var old = tray.ContextMenuStrip; tray.ContextMenuStrip = menu; if (old is { Visible: false }) old.Dispose();
    }

    async Task Announce(Dictionary<string, object> now)
    {
        if (!options.Yes("notify") || !now.Yes("playing") || Form.ActiveForm == main || mini != null) return;
        Bitmap art = null;
        try
        {
            var data = await Task.Run(() => { using var web = new WebClient(); return web.DownloadData(System.Text.RegularExpressions.Regex.Replace(now.Str("thumb"), @"=w\d+-h\d+", "=w240-h240")); });
            art = new Bitmap(new MemoryStream(data));
        }
        catch (Exception) { /* the app's own picture will do */ }
        if (now == playing || now.Str("title") == playing.Str("title")) Native.Notify(tray, now.Str("title"), now.Str("artists"), art);
        art?.Dispose();
    }
    public bool ClosesToTray => options.Yes("close_to_tray");
    public void SayStillHere()
    {
        if (Kept.All.Yes("toldTray")) return;
        Kept.Set(("toldTray", true));
        Native.Notify(tray, "Moresic is still here", "It waits by the clock. Right-click it there to quit, or change this in Settings.", null);
    }

    void StartWithWindows(bool on)
    {
#if !TEST
        try
        {
            using var run = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run");
            if (on) run.SetValue("Moresic", $"\"{Application.ExecutablePath}\" --hidden"); else run.DeleteValue("Moresic", false);
        }
        catch (Exception e) { Log.Write("start with Windows: " + e.Message); }
#endif
    }

    /* ---------- moving in from the first Moresic ---------- */
    /* Settings, listening log, snapshots, key and login of the Python-only Moresic. The old folder is only read. */
    async Task<object> BringOver(string from)
    {
        if (!File.Exists(Path.Combine(from, "app.py")) && !Directory.Exists(Path.Combine(from, "data"))) throw new Exception("That does not look like a Moresic folder.");
        if (Path.GetFullPath(from).TrimEnd('\\').Equals(Path.GetFullPath(Program.Home).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase)) throw new Exception("That is the folder Moresic uses now.");
        var got = new List<string>();
        void Bring(string name, string what)
        {
            string a = Path.Combine(from, name), b = Path.Combine(Program.Home, name);
            if (!File.Exists(a) && !Directory.Exists(a)) return;
            if (what != null) Copy(b, b + ".before-import");
            Copy(a, b);
            if (what != null) got.Add(what);
        }
        Bring(".env", "your OpenAI key");
        foreach (var (name, what) in new[] { ("settings.json", "settings"), ("plays.jsonl", "listening history"), ("auto.json", "auto playlists"), ("snapshots", "undo history"), ("backups", "backups") }) Bring(Path.Combine("data", name), what);
        Bring(".cache", null);
        if (Brain.Running) await Brain.Restart(); else Brain.Start();   // it reads everything again
        if (!await Login.SignedIn())
            try
            {   // the old sign-in window's profile has the whole login; browser.json only a part, which works while it is fresh
                var state = (await Brain.Call("/api/auth/bring", new { folder = from })).Str("state");
                if (state != "ok" && File.Exists(Path.Combine(from, "browser.json")))
                {
                    var old = Text.Read(File.ReadAllText(Path.Combine(from, "browser.json"))).ToDictionary(x => x.Key.ToLowerInvariant(), x => x.Value);
                    if (old.Str("cookie") != "" && await Login.Import(old.Str("cookie"), old.Str("x-goog-authuser"))) state = (await Brain.Call("/api/auth/changed")).Str("state");
                }
                Log.Write("the old sign-in: " + state);
                if (state == "ok") got.Add("your YouTube Music sign-in");
            }
            catch (Exception e) { Log.Write("import: " + e.Message); }
        Log.Write("brought over: " + string.Join(", ", got));
        return got;
    }
    static void Copy(string a, string b)
    {
        if (File.Exists(a)) { Directory.CreateDirectory(Path.GetDirectoryName(b)); File.Copy(a, b, true); }
        else if (Directory.Exists(a)) foreach (var f in Directory.GetFiles(a, "*", SearchOption.AllDirectories)) { var to = b + f.Substring(a.Length); Directory.CreateDirectory(Path.GetDirectoryName(to)); File.Copy(f, to, true); }
    }

    public async Task Quit()
    {
        if (Quitting) return;
        Quitting = true;
        if (tray != null) tray.Visible = false;
        Command("leaving"); await Task.Delay(250);   // lets the page note the song that was playing
        main.Hide();
        var gone = new TaskCompletionSource<bool>();
        if (Env != null) Env.BrowserProcessExited += (_, _) => gone.TrySetResult(true); else gone.SetResult(true);
        mini?.Close(); room?.Close(); Login?.Dispose(); main.End();
        Brain.Stop();
        await Task.WhenAny(gone.Task, Task.Delay(4000));   // the browser engine puts its files away
        tray?.Dispose();
        ExitThread();
    }
}
