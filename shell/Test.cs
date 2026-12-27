#if TEST
using System;
using System.IO;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

namespace Moresic;

/* Only in the test build (tools\build.ps1 -Only test), which is also always silent. A test is a script that runs in the page
   and calls  await desktop.test("log" | "shot" | "size" | "state" | "room" | "mini" | "crash" | "quit", ...). */
static class Test
{
    public static async Task<object> Do(Shell shell, MainWindow main, View room, MiniWindow mini, object[] a)
    {
        switch ((string)a[0])
        {
            case "log": Log.Write("TEST " + a[1]); return null;
            case "shot":
                var from = a.Length > 2 && (string)a[2] == "mini" ? mini.View : main.View;
                using (var file = File.Create(Path.Combine(Environment.GetEnvironmentVariable("MORESIC_SHOTS") ?? Program.Home, a[1] + ".png"))) await from.Web.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, file);
                return null;
            case "size": main.WindowState = FormWindowState.Normal; main.Size = new System.Drawing.Size(Convert.ToInt32(a[1]), Convert.ToInt32(a[2])); return null;
            case "state": return new { visible = main.Visible, state = main.WindowState.ToString(), room = room != null, mini = mini != null, w = main.Width, h = main.Height, cw = main.ClientSize.Width, ch = main.ClientSize.Height };
            case "room": return room == null ? null : await room.Run((string)a[1]);
            case "mini": return mini?.View == null ? null : await mini.View.Run((string)a[1]);
            case "signin": return await shell.Login.Look((string)a[1]);
            case "show": shell.ShowMain(); return null;
            case "crash": shell.Brain.Kill(); return null;
            case "quit": _ = shell.Quit(); return null;
        }
        return null;
    }
}
#endif
