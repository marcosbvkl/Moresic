using System;
using System.Collections.Generic;
using System.Drawing;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace Moresic;

static class Pictures
{
    static System.IO.Stream File(string name) => Assembly.GetExecutingAssembly().GetManifestResourceStream(name);
    public static readonly Icon App = new(File("icon.ico"));
    public static IntPtr Button(string name) { using var b = new Bitmap(File(name + ".png")); return b.GetHicon(); }
}

/* Previous, play and next under the picture that shows when the pointer rests on Moresic in the taskbar. */
sealed class TaskButtons
{
    static readonly int Created = Native.RegisterWindowMessage("TaskbarButtonCreated");
    static readonly Dictionary<string, IntPtr> icons = new();
    readonly Form form;
    readonly Action<string> press;
    Native.ITaskbarList3 bar;
    bool song, playing;

    public TaskButtons(Form form, Action<string> press) { this.form = form; this.press = press; }

    public bool Heard(ref Message m)
    {
        if (m.Msg == Created)
        {
            try { bar = (Native.ITaskbarList3)new Native.TaskbarList(); bar.HrInit(); bar.ThumbBarAddButtons(form.Handle, 3, Three()); }
            catch (Exception e) when (e is COMException or InvalidCastException) { bar = null; Log.Write("taskbar: " + e.Message); }
        }
        if (m.Msg != 0x111 || ((long)m.WParam >> 16 & 0xffff) != 0x1800) return false;   // WM_COMMAND, THBN_CLICKED
        press(((long)m.WParam & 0xffff) switch { 1 => "previous", 2 => "toggle", _ => "next" });
        return true;
    }
    public void Draw(bool song, bool playing) { this.song = song; this.playing = playing; try { bar?.ThumbBarUpdateButtons(form.Handle, 3, Three()); } catch (COMException) { } }

    Native.THUMBBUTTON[] Three() => new[] { One(1, "prev", "Previous"), playing ? One(2, "pause", "Pause") : One(2, "play", "Play"), One(3, "next", "Next") };
    Native.THUMBBUTTON One(uint id, string icon, string tip)
    {
        if (!icons.TryGetValue(icon, out var h)) h = icons[icon] = Pictures.Button(icon);
        return new Native.THUMBBUTTON { dwMask = 2 | 4 | 8, iId = id, hIcon = h, szTip = tip, dwFlags = song ? 0u : 1u };
    }
}

static class Native
{
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
    [DllImport("shell32.dll")] public static extern int SetCurrentProcessExplicitAppUserModelID([MarshalAs(UnmanagedType.LPWStr)] string id);
    [DllImport("user32.dll")] public static extern bool AllowSetForegroundWindow(int process);
    [DllImport("user32.dll")] public static extern bool ReleaseCapture();
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, int message, IntPtr w, IntPtr l);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int RegisterWindowMessage(string name);
    [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr window);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")] static extern int GetSystemMetricsForDpi(int which, uint dpi);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint which);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr window, int which, ref int value, int size);

    public static float Scale(IntPtr window) => GetDpiForWindow(window) / 96f;
    public static int Edge(IntPtr window) { var dpi = GetDpiForWindow(window); return GetSystemMetricsForDpi(33, dpi) + GetSystemMetricsForDpi(92, dpi); }   // SM_CYSIZEFRAME, SM_CXPADDEDBORDER
    public static void Dark(IntPtr window, bool on) { var v = on ? 1 : 0; DwmSetWindowAttribute(window, 20, ref v, 4); }
    public static void Round(IntPtr window) { var v = 2; DwmSetWindowAttribute(window, 33, ref v, 4); }

    /* A click on the tray takes the focus first, so this looks whether the window is the topmost one that can be seen. */
    public static bool WasFront(IntPtr window)
    {
        for (var w = GetWindow(window, 3); w != IntPtr.Zero; w = GetWindow(w, 3))   // GW_HWNDPREV
            if (IsWindowVisible(w) && Control.FromHandle(w) is Form { TopMost: false }) return false;
        return GetForegroundWindow() == window || Form.ActiveForm?.Handle == window;
    }

    /* ---- a notification without a sound ---- */
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct NOTIFYICONDATA
    {
        public int cbSize; public IntPtr hWnd; public int uID, uFlags, uCallbackMessage; public IntPtr hIcon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string szTip;
        public int dwState, dwStateMask;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string szInfo;
        public int uTimeoutOrVersion;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string szInfoTitle;
        public int dwInfoFlags; public Guid guidItem; public IntPtr hBalloonIcon;
    }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern bool Shell_NotifyIcon(int what, ref NOTIFYICONDATA data);
    [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr icon);
    static string Cut(string s, int most) => s.Length < most ? s : s.Substring(0, most - 2) + "…";

    public static void Notify(NotifyIcon tray, string title, string text, Bitmap art)
    {
        const BindingFlags inside = BindingFlags.NonPublic | BindingFlags.Instance;
        if (typeof(NotifyIcon).GetField("window", inside)?.GetValue(tray) is not NativeWindow w || typeof(NotifyIcon).GetField("id", inside)?.GetValue(tray) is not int id) { tray.ShowBalloonTip(5000, title, text, ToolTipIcon.None); return; }
        var icon = art?.GetHicon() ?? IntPtr.Zero;
        var d = new NOTIFYICONDATA { hWnd = w.Handle, uID = id, uFlags = 0x10, szInfoTitle = Cut(title, 64), szInfo = Cut(text == "" ? " " : text, 256), szTip = "", dwInfoFlags = 0x10 | (icon != IntPtr.Zero ? 0x4 | 0x20 : 0), hBalloonIcon = icon };
        d.cbSize = Marshal.SizeOf(d); Shell_NotifyIcon(1, ref d);
        if (icon != IntPtr.Zero) DestroyIcon(icon);
    }

    /* ---- the taskbar ---- */
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct THUMBBUTTON { public uint dwMask, iId, iBitmap; public IntPtr hIcon; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szTip; public uint dwFlags; }
    [ComImport, Guid("56FDF344-FD6D-11d0-958A-006097C9A090")] public class TaskbarList { }
    [ComImport, Guid("ea1afb91-9e28-4b86-90e9-9e9f8a5eefaf"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface ITaskbarList3
    {
        void HrInit(); void AddTab(IntPtr w); void DeleteTab(IntPtr w); void ActivateTab(IntPtr w); void SetActiveAlt(IntPtr w);
        void MarkFullscreenWindow(IntPtr w, [MarshalAs(UnmanagedType.Bool)] bool full);
        void SetProgressValue(IntPtr w, ulong done, ulong total); void SetProgressState(IntPtr w, int state);
        void RegisterTab(IntPtr tab, IntPtr w); void UnregisterTab(IntPtr tab); void SetTabOrder(IntPtr tab, IntPtr before); void SetTabActive(IntPtr tab, IntPtr w, uint flags);
        void ThumbBarAddButtons(IntPtr w, uint n, [In, MarshalAs(UnmanagedType.LPArray)] THUMBBUTTON[] buttons);
        void ThumbBarUpdateButtons(IntPtr w, uint n, [In, MarshalAs(UnmanagedType.LPArray)] THUMBBUTTON[] buttons);
    }
}
