using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace Moresic;

/* The Python part: it hands out the page and does everything with YouTube Music, the library and the DJ.
   It prints "READY <port>" once it listens, and "ASK <json>" when it needs something from this side, which is answered
   with one line of json. It stops by itself when its input closes or this process is gone. If it stops for another reason
   it is started again, on the same port, so the open page simply goes on. */
sealed class Brain
{
    readonly Shell shell;
    readonly object writing = new();
    readonly HttpClient http = new(new HttpClientHandler { UseProxy = false }) { Timeout = TimeSpan.FromSeconds(60) };
    TaskCompletionSource<int> ready = new();
    Process child;
    int port, tries;
    bool restarting;

    public Brain(Shell shell) { this.shell = shell; http.DefaultRequestHeaders.Add("x-moresic-key", Program.Key); }
    public Task<int> Ready => ready.Task;
    public bool Running => child != null;

    public void Start()
    {
        var since = Stopwatch.StartNew();
        var file = Path.Combine(Program.Folder, "brain", "moresic-brain.exe"); var args = "";
#if TEST
        if (Environment.GetEnvironmentVariable("MORESIC_SOURCE") is { Length: > 0 } source) { file = Path.Combine(source, @".venv\Scripts\python.exe"); args = $"\"{Path.Combine(source, "app.py")}\""; }
#endif
        var how = new ProcessStartInfo(file, args) { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Program.Home, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, StandardOutputEncoding = new UTF8Encoding(false), StandardErrorEncoding = new UTF8Encoding(false) };
        foreach (var (k, v) in new[] { ("MORESIC_HOME", Program.Home), ("MORESIC_KEY", Program.Key), ("MORESIC_PARENT", Process.GetCurrentProcess().Id.ToString()), ("MORESIC_DESKTOP", "1"), ("MORESIC_PORT", port.ToString()), ("PYTHONUTF8", "1"), ("PYTHONUNBUFFERED", "1") }) how.EnvironmentVariables[k] = v;
        var p = new Process { StartInfo = how, EnableRaisingEvents = true };
        p.OutputDataReceived += (_, e) =>
        {
            if (e.Data == null) return;
            if (e.Data.StartsWith("ASK ")) shell.Later(() => _ = Reply(p, e.Data.Substring(4)));
            else if (Regex.Match(e.Data, @"^READY (\d+)") is { Success: true } m) { port = int.Parse(m.Groups[1].Value); Log.Write($"python ready in {since.ElapsedMilliseconds} ms"); ready.TrySetResult(port); }
            else Log.Write("python: " + e.Data);
        };
        p.ErrorDataReceived += (_, e) => { if (!string.IsNullOrWhiteSpace(e.Data)) Log.Write("python: " + e.Data); };
        p.Exited += (_, _) => shell.Later(() => Stopped(p, since.Elapsed));
        try { p.Start(); } catch (Exception e) { ready.TrySetException(new Exception("A part of Moresic is missing: " + e.Message)); return; }
        child = p; p.BeginOutputReadLine(); p.BeginErrorReadLine();
    }

    void Stopped(Process p, TimeSpan ran)
    {
        if (shell.Quitting || p != child) return;
        if (!restarting) Log.Write($"python stopped ({p.ExitCode})");
        tries = ran.TotalSeconds > 60 ? 1 : tries + 1;
        if (tries > 5 && !restarting) { ready.TrySetException(new Exception("A part of Moresic keeps stopping.")); return; }
        if (ready.Task.IsCompleted) ready = new();
        var wait = restarting ? 1 : 300 * tries; restarting = false;
        Task.Delay(wait).ContinueWith(_ => shell.Later(() => { if (!shell.Quitting) Start(); }));
    }

    async Task Reply(Process p, string line)
    {
        object id = null; string answer;
        try { var ask = Text.Read(line); id = ask["id"]; answer = Text.Json(new { id, ok = true, data = await shell.Answer(ask.Str("name"), ask["body"] as Dictionary<string, object>) }); }
        catch (Exception e) { answer = Text.Json(new { id, ok = false, detail = e.Message }); }
        try { var bytes = Encoding.UTF8.GetBytes(answer + "\n"); lock (writing) { p.StandardInput.BaseStream.Write(bytes, 0, bytes.Length); p.StandardInput.BaseStream.Flush(); } }
        catch (Exception e) when (e is IOException or InvalidOperationException) { /* it has just stopped */ }
    }

    public async Task<Dictionary<string, object>> Call(string where, object body = null)
    {
        var to = await Ready;
        using var r = await http.PostAsync($"http://localhost:{to}{where}", new StringContent(Text.Json(body ?? new { }), Encoding.UTF8, "application/json"));
        return Text.Read(await r.Content.ReadAsStringAsync());
    }

    public async Task Restart()
    {
        restarting = true; ready = new(); Close();
        await Task.WhenAny(Ready, Task.Delay(20_000));
    }
    void Close() { try { child?.StandardInput.Close(); } catch (Exception e) when (e is IOException or InvalidOperationException) { } }
#if TEST
    public void Kill() => child?.Kill();
#endif
    public void Stop() { Close(); try { child?.WaitForExit(1500); } catch (InvalidOperationException) { } }
}
