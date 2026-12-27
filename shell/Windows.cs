using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

namespace Moresic;

/* A web view that fills a window. The plain controller is used and not the ready-made control, because that one puts the page
   to sleep when its window is hidden, and the music has to go on. */
sealed class View
{
    readonly Shell shell;
    readonly CoreWebView2Controller controller;
    public readonly Form Form;
    public readonly CoreWebView2 Web;
    public string Home = "";   // the only address that may stay in this view and talk to Windows

    public static async Task<View> Open(Shell shell, Form form, Color back)
    {
        var v = new View(shell, form, await shell.Env.CreateCoreWebView2ControllerAsync(form.Handle));
        v.controller.DefaultBackgroundColor = back;
        return v;
    }

    View(Shell shell, Form form, CoreWebView2Controller controller)
    {
        this.shell = shell; Form = form; this.controller = controller; Web = controller.CoreWebView2;
        controller.Bounds = form.ClientRectangle; controller.IsVisible = true; controller.AllowExternalDrop = true;
        form.SizeChanged += (_, _) => { if (form.WindowState != FormWindowState.Minimized && form.ClientSize.Width > 0) controller.Bounds = form.ClientRectangle; };
        form.Move += (_, _) => controller.NotifyParentWindowPositionChanged();
        form.Activated += (_, _) => { if (form.WindowState != FormWindowState.Minimized) controller.MoveFocus(CoreWebView2MoveFocusReason.Programmatic); };
        var s = Web.Settings;
        s.AreDevToolsEnabled = s.IsStatusBarEnabled = s.AreBrowserAcceleratorKeysEnabled = s.IsPasswordAutosaveEnabled = s.IsGeneralAutofillEnabled = s.IsPinchZoomEnabled = s.IsSwipeNavigationEnabled = false;
        Web.NewWindowRequested += (_, e) => { e.Handled = true; if (Home != "") Outside(e.Uri); else if (Uri.TryCreate(e.Uri, UriKind.Absolute, out var to) && (to.Host.EndsWith(".google.com") || to.Host.EndsWith(".youtube.com"))) Web.Navigate(e.Uri); };
        Web.PermissionRequested += (_, e) => { e.State = CoreWebView2PermissionState.Deny; e.SavesInProfile = false; };
        Web.ScreenCaptureStarting += (_, e) => { if (Home == "" || !e.OriginalSourceFrameInfo.Source.StartsWith(Home)) e.Cancel = true; };   // only the page itself may lend its sound
#if TEST
        Web.IsMuted = Environment.GetEnvironmentVariable("MORESIC_FLAGS")?.Contains("--mute-audio") != true;   // silent either way
#endif
    }

    static void Outside(string url) { if (url.StartsWith("https://") || url.StartsWith("http://")) Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }

    /* Moresic's own page: it gets the key and the bridge to Windows, and cannot be led away. */
    public void LetIn(string home)
    {
        Home = home;
        var c = Web.CookieManager.CreateCookie("moresic", Program.Key, "localhost", "/");
        c.IsHttpOnly = true; c.SameSite = CoreWebView2CookieSameSiteKind.Strict;
        Web.CookieManager.AddOrUpdateCookie(c);
        Web.NavigationStarting += (_, e) => { if (!e.Uri.StartsWith(home)) { e.Cancel = true; Outside(e.Uri); } };
        Web.AddScriptToExecuteOnDocumentCreatedAsync(Bridge.Replace("HOME", home.TrimEnd('/')));
        Web.WebMessageReceived += async (_, e) =>
        {
            if (!e.Source.StartsWith(home)) return;
            var m = Text.Read(e.WebMessageAsJson); var id = m.Int("id");
            try { var got = await shell.Ask(m.Str("name"), m.TryGetValue("args", out var a) && a is object[] list ? list : new object[0]); if (id > 0) Post(new { id, data = got }); }
            catch (Exception x) { Log.Write($"{m.Str("name")}: {x}"); if (id > 0) Post(new { id, error = x.Message }); }
        };
        Web.ProcessFailed += (_, e) =>
        {
            Log.Write($"web view: {e.ProcessFailedKind} {e.Reason}");
            if (shell.Quitting) return;
            if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited) Web.Reload();
            else if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited && Form is MainWindow) { shell.Quitting = true; shell.Brain.Stop(); Application.Restart(); }
        };
    }

    /* window.desktop, all that the page may ask of Windows. */
    const string Bridge = """
        if (window.top === window && location.origin === "HOME") (() => {
          const web = window.chrome.webview, open = new Map(), heard = {}; let n = 0;
          const say = name => (...args) => web.postMessage({ name, args });
          const ask = name => (...args) => new Promise((resolve, reject) => { open.set(++n, { resolve, reject }); web.postMessage({ id: n, name, args }); });
          const listen = name => fn => (heard[name] ||= []).push(fn);
          web.addEventListener("message", ({ data: m }) => {
            if (m.id) { const p = open.get(m.id); open.delete(m.id); return m.error === undefined ? p?.resolve(m.data) : p?.reject(new Error(m.error)); }
            heard[m.name]?.forEach(fn => fn(...m.args));
          });
          window.desktop = Object.freeze({ playing: say("playing"), command: say("command"), look: say("look"), options: say("options"), window: say("window"), quit: say("quit"), folder: say("folder"),
            shape: ask("shape"), bring: ask("bring"), test: ask("test"), onPlaying: listen("playing"), onCommand: listen("command"), onSeen: listen("seen"), onFrame: listen("frame") });
        })();
        """;

    void Post(object what) { try { Web.PostWebMessageAsJson(Text.Json(what)); } catch (Exception e) when (e is COMException or InvalidOperationException) { } }
    public void Tell(string name, params object[] args) { if (Home != "") Post(new { name, args }); }

    public Task Go(string url)
    {
        var done = new TaskCompletionSource<bool>();
        void Arrived(object _, CoreWebView2NavigationCompletedEventArgs e) { Web.NavigationCompleted -= Arrived; if (e.IsSuccess) done.TrySetResult(true); else done.TrySetException(new Exception("The page did not open: " + e.WebErrorStatus)); }
        Web.NavigationCompleted += Arrived; Web.Navigate(url);
        return done.Task;
    }

    /* Runs code as if it came from a click, which a page needs before it may listen to sound, and waits for its answer. */
    public async Task<object> Run(string code)
    {
        var got = Text.Read(await Web.CallDevToolsProtocolMethodAsync("Runtime.evaluate", Text.Json(new { expression = code, userGesture = true, awaitPromise = true, returnByValue = true })));
        if (got.TryGetValue("exceptionDetails", out var wrong) && wrong is Dictionary<string, object> w) throw new Exception((w.TryGetValue("exception", out var x) ? (x as Dictionary<string, object>).Str("description") : "") is { Length: > 0 } d ? d.Split('\n')[0] : w.Str("text"));
        return (got["result"] as Dictionary<string, object>).TryGetValue("value", out var v) ? v : null;
    }

    public void Close() { try { controller.Close(); } catch (COMException) { } if (Form is HiddenWindow) Form.Dispose(); }
    public void Back(Color c) => controller.DefaultBackgroundColor = c;
}

/* Never shown: for visits and for the sound room. */
sealed class HiddenWindow : Form
{
    public HiddenWindow() { FormBorderStyle = FormBorderStyle.None; ShowInTaskbar = false; ClientSize = new Size(900, 600); _ = Handle; }
}

static class Stone
{
    public static readonly Color Day = Color.FromArgb(0xdc, 0xdc, 0xda), Night = Color.FromArgb(0x15, 0x16, 0x1a);
    public static Color Of(string look) => look == "night" ? Night : Day;
}

sealed class SignInWindow : Form
{
    readonly Shell shell;
    public View View;
    public SignInWindow(Shell shell)
    {
        this.shell = shell; Text = "Sign in to YouTube Music"; Icon = Pictures.App; BackColor = Color.White; ShowInTaskbar = false; MinimizeBox = false; StartPosition = FormStartPosition.CenterParent;
        var k = Native.Scale(Handle); Size = new Size((int)(540 * k), (int)(760 * k));
    }
    public async Task Fill(string url) { View = await View.Open(shell, this, Color.White); View.Web.Navigate(url); }
    protected override void OnFormClosed(FormClosedEventArgs e) { View?.Close(); base.OnFormClosed(e); }
}

/* The page draws the whole window, also its three buttons. Windows still does the shadow, the edges, and snapping. */
sealed class MainWindow : Form
{
    readonly Shell shell;
    public View View;
    public readonly TaskButtons Buttons;
    public bool WasMaximized;
    FormWindowState told = (FormWindowState)(-1);
    bool leaving, full, inFull, settling;
    Size normal;
    FormWindowState beforeFull;

    public MainWindow(Shell shell)
    {
        this.shell = shell; Text = "Moresic"; Icon = Pictures.App; AutoScaleMode = AutoScaleMode.None; StartPosition = FormStartPosition.Manual;
        Buttons = new TaskButtons(this, name => shell.Command(name));
        var k = Native.Scale(Handle); var area = Screen.PrimaryScreen.WorkingArea;
        MinimumSize = new Size((int)(420 * k), (int)(560 * k));
        var size = new Size(Math.Min((int)(1480 * k), area.Width - 40), Math.Min((int)(940 * k), area.Height - 40));
        var spot = new Rectangle(area.X + (area.Width - size.Width) / 2, area.Y + (area.Height - size.Height) / 2, size.Width, size.Height);
        if (shell.Kept.All.TryGetValue("window", out var w) && w is Dictionary<string, object> b)
        {
            var old = new Rectangle(b.Int("x"), b.Int("y"), b.Int("width"), b.Int("height"));
            if (Screen.AllScreens.Any(s => old.X < s.WorkingArea.Right - 80 && old.Right > s.WorkingArea.X + 80 && old.Y >= s.WorkingArea.Y - 10 && old.Y < s.WorkingArea.Bottom - 80)) spot = old;
        }
        Bounds = spot; normal = spot.Size;
        if (shell.Kept.All.Yes("maximized")) { WindowState = FormWindowState.Maximized; WasMaximized = true; }
        Look(shell.Kept.Str("look"));
    }

    public async Task Fill()
    {
        View = await View.Open(shell, this, BackColor);
        View.Web.Settings.IsNonClientRegionSupportEnabled = true;   // lets the page say which parts move the window
        View.Web.ContainsFullScreenElementChanged += (_, _) => FullScreen(View.Web.ContainsFullScreenElement);
        View.Web.NavigationCompleted += (_, _) => { told = (FormWindowState)(-1); TellState(); };
    }

    public void Look(string look) { BackColor = Stone.Of(look); View?.Back(BackColor); Native.Dark(Handle, look == "night"); }
    public void Do(string what)
    {
        switch (what)
        {
            case "minimize": WindowState = FormWindowState.Minimized; break;
            case "maximize": WindowState = WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized; break;
            case "close": Close(); break;
            case "top": Native.ReleaseCapture(); Native.PostMessage(Handle, 0xA1 /* WM_NCLBUTTONDOWN */, (IntPtr)12 /* HTTOP */, IntPtr.Zero); break;
        }
    }
    void FullScreen(bool on)
    {
        if (on == full) return;
        full = on; inFull = true;
        if (on) { beforeFull = WindowState; WindowState = FormWindowState.Normal; FormBorderStyle = FormBorderStyle.None; Bounds = Screen.FromControl(this).Bounds; }
        else { FormBorderStyle = FormBorderStyle.Sizable; WindowState = beforeFull; }
        inFull = false;
    }

    void Remember()
    {
        if (full || inFull || !Visible || WindowState == FormWindowState.Minimized) return;
        WasMaximized = WindowState == FormWindowState.Maximized;
        var b = WasMaximized ? RestoreBounds : Bounds;
        shell.Kept.Set(("maximized", WasMaximized), ("window", new { x = b.X, y = b.Y, width = b.Width, height = b.Height }));
    }
    void TellState()
    {
        if (WindowState == told) return;
        told = WindowState; View?.Tell("frame", new { maximized = told == FormWindowState.Maximized }); View?.Tell("seen", Visible && told != FormWindowState.Minimized);
    }
    protected override void OnResizeEnd(EventArgs e) { base.OnResizeEnd(e); Remember(); }
    protected override void OnSizeChanged(EventArgs e)
    {
        base.OnSizeChanged(e);
        if (inFull || full) { TellState(); return; }
        if (WindowState == told) { if (!settling && told == FormWindowState.Normal) normal = Size; return; }
        var was = told; TellState();
        if (told == FormWindowState.Normal && (int)was > 0)
        {   // Windows Forms adds the height of the title bar, which this window does not have, each time it comes back
            var size = normal; settling = true;
            BeginInvoke((Action)(() => { if (WindowState == FormWindowState.Normal) Size = size; settling = false; Remember(); }));
        }
        else Remember();
    }
    protected override void OnVisibleChanged(EventArgs e) { base.OnVisibleChanged(e); View?.Tell("seen", Visible); }
    protected override bool ShowWithoutActivation =>
#if TEST
        true;
#else
        false;
#endif

    public void End() { leaving = true; View?.Close(); Close(); }
    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (!leaving)
        {
            if (e.CloseReason == CloseReason.WindowsShutDown) { shell.Quitting = true; shell.Brain.Stop(); }
            else { e.Cancel = true; if (shell.ClosesToTray) { Hide(); shell.SayStillHere(); } else _ = shell.Quit(); }
        }
        base.OnFormClosing(e);
    }

    protected override void WndProc(ref Message m)
    {
        const int WM_NCCALCSIZE = 0x83, WM_DPICHANGED = 0x2E0;
        if (m.Msg == WM_NCCALCSIZE && m.WParam != IntPtr.Zero && FormBorderStyle != FormBorderStyle.None)
        {   // take the title bar away, but keep the invisible edges at the sides and below
            var top = Marshal.PtrToStructure<Native.RECT>(m.LParam).Top;
            base.WndProc(ref m);
            var r = Marshal.PtrToStructure<Native.RECT>(m.LParam);
            r.Top = Native.IsZoomed(Handle) ? top + Native.Edge(Handle) : top;
            Marshal.StructureToPtr(r, m.LParam, false); m.Result = IntPtr.Zero;
            return;
        }
        if (m.Msg == WM_DPICHANGED) { var r = Marshal.PtrToStructure<Native.RECT>(m.LParam); Bounds = Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom); }
        if (Buttons != null && Buttons.Heard(ref m)) return;
        base.WndProc(ref m);
    }
}

/* The small player that stays on top. */
sealed class MiniWindow : Form
{
    readonly Shell shell;
    public View View;
    public MiniWindow(Shell shell)
    {
        this.shell = shell; Text = "Moresic"; Icon = Pictures.App; FormBorderStyle = FormBorderStyle.None; ShowInTaskbar = false; TopMost = true; StartPosition = FormStartPosition.Manual; AutoScaleMode = AutoScaleMode.None;
        BackColor = Stone.Of(shell.Kept.Str("look"));
        var k = Native.Scale(Handle); var area = Screen.PrimaryScreen.WorkingArea;
        Size = new Size((int)(364 * k), (int)(118 * k)); Location = new Point(area.Right - Width - 24, area.Bottom - Height - 24);
        if (shell.Kept.All.TryGetValue("mini", out var w) && w is Dictionary<string, object> p && Screen.AllScreens.Any(s => s.WorkingArea.Contains(p.Int("x") + 60, p.Int("y") + 40))) Location = new Point(p.Int("x"), p.Int("y"));
        Native.Round(Handle);
    }
    protected override bool ShowWithoutActivation => true;
    public async Task Fill(string home)
    {
        View = await View.Open(shell, this, BackColor);
        View.Web.Settings.IsNonClientRegionSupportEnabled = true;
        View.LetIn(home);
        await View.Go(home + "static/mini.html");
        Show(); View.Tell("playing", shell.Playing);
        LocationChanged += (_, _) => shell.Kept.Set(("mini", new { x = Left, y = Top }));
    }
    protected override void OnFormClosed(FormClosedEventArgs e) { View?.Close(); base.OnFormClosed(e); }
}
