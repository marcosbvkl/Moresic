using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Win32;

namespace Moresic;

/* The YouTube Music login.

   The old Moresic saved a copy of the login cookies. Google replaces those cookies every few minutes, so the copy went stale
   and had to be renewed again and again. Here the login lives in the app's own browser profile. The Python part asks for the
   cookies as they are right now, and hands back the ones YouTube sends. A hidden page visits YouTube Music now and then,
   because that visit is what makes Google hand out the next set. */
sealed class Login : IDisposable
{
    const string Music = "https://music.youtube.com/", Needed = "__Secure-3PAPISID", Changing = "__Secure-3PSIDTS";
    static readonly string SignInPage = "https://accounts.google.com/ServiceLogin?service=youtube&continue=" + Uri.EscapeDataString("https://www.youtube.com/signin?action_handle_signin=true&app=desktop&next=" + Uri.EscapeDataString(Music));
    static readonly TimeSpan Every = TimeSpan.FromMinutes(9);

    readonly Shell shell;
    readonly CoreWebView2 web;
    readonly CoreWebView2CookieManager cookies;
    readonly Timer clock = new() { Interval = 60_000 };
    DateTime lastVisit = DateTime.UtcNow - Every + TimeSpan.FromSeconds(4);
    Task<bool> visiting;
    SignInWindow window;

    public Login(Shell shell, CoreWebView2 web)
    {
        this.shell = shell; this.web = web; cookies = web.CookieManager;
        clock.Tick += (_, _) => { if (DateTime.UtcNow - lastVisit > Every) _ = Visit(); }; clock.Start();
        SystemEvents.PowerModeChanged += Woke;   // after a night of sleep the login is always old
        Task.Delay(5000).ContinueWith(_ => shell.Later(() => _ = Visit()));
    }
    void Woke(object _, PowerModeChangedEventArgs e) { if (e.Mode == PowerModes.Resume) Task.Delay(5000).ContinueWith(_ => shell.Later(() => _ = Visit())); }
    public void Dispose() { clock.Dispose(); SystemEvents.PowerModeChanged -= Woke; window?.Close(); }

    public bool SigningIn => window != null;
    string AuthUser { get => shell.Kept.Str("authuser") is { Length: > 0 } u ? u : "0"; set => shell.Kept.Set(("authuser", value)); }
    async Task<Dictionary<string, string>> Jar()
    {
        var all = new Dictionary<string, string>();
        foreach (var c in await cookies.GetCookiesAsync(Music)) all[c.Name] = c.Value;
        return all;
    }
    static bool Good(Dictionary<string, string> jar) => jar.ContainsKey(Needed) && jar.ContainsKey("LOGIN_INFO");
    public async Task<bool> SignedIn() => Good(await Jar());

    /* A name for this login that stays the same while its cookies change. Keeps one account's cache away from another's. */
    public async Task<string> Ident() => (await Jar()).TryGetValue(Needed, out var id) ? Text.Sha256("browser:" + id).Substring(0, 24) : "";

    public async Task<object> Headers()
    {
        var jar = await Jar();
        return new { cookie = string.Join("; ", jar.Select(c => c.Key + "=" + c.Value)), authuser = AuthUser, agent = web.Settings.UserAgent, signed_in = Good(jar) };
    }

    /* Cookies that came back with an answer, already taken apart by the Python part. */
    public void Store(Dictionary<string, object> body)
    {
        if (body == null || !body.TryGetValue("cookies", out var list) || list is not object[] all) return;
        foreach (var item in all.OfType<Dictionary<string, object>>())
            if (item.Str("domain").TrimStart('.') is "youtube.com" or "music.youtube.com") Put(item);
    }
    void Put(Dictionary<string, object> item)
    {
        if (item.Str("name") == "") return;
        try
        {
            var domain = item.Str("domain"); var age = item.Int("max_age", -1);
            var c = cookies.CreateCookie(item.Str("name"), item.Str("value"), domain, item.Str("path") is { Length: > 0 } p ? p : "/");
            if (age == 0) { cookies.DeleteCookie(c); return; }
            c.IsSecure = item.Yes("secure"); c.IsHttpOnly = item.Yes("http_only"); c.SameSite = c.IsSecure ? CoreWebView2CookieSameSiteKind.None : CoreWebView2CookieSameSiteKind.Lax;
            if (age > 0) c.Expires = DateTime.Now.AddSeconds(age);
            cookies.AddOrUpdateCookie(c);
        }
        catch (ArgumentException e) { Log.Write($"cookie {item.Str("name")}: {e.Message}"); }
    }

    /* Let Google's own page refresh the login, unseen, then close it. Several callers share one visit. */
    public Task<bool> Visit(bool urgent = false)
    {
        if (visiting is { IsCompleted: false }) return visiting;
        if (urgent && DateTime.UtcNow - lastVisit < TimeSpan.FromSeconds(45)) return Task.FromResult(false);
        lastVisit = DateTime.UtcNow;
        return visiting = Go();

        async Task<bool> Go()
        {
            View v = null;
            try
            {
                var before = await Jar();
                if (!Good(before)) return false;
                before.TryGetValue(Changing, out var old);
                v = await View.Open(shell, new HiddenWindow(), System.Drawing.Color.White);
                v.Web.IsMuted = true;
                v.Web.Navigate(Music);
                var changed = false; var since = DateTime.UtcNow; int yes = 0, no = 0;   // how often the page itself said whether someone is signed in
                for (var i = 0; i < 48 && !changed && no < 5 && yes < (urgent ? 6 : 48); i++)
                {
                    await Task.Delay(500);
                    changed = (await Jar()).TryGetValue(Changing, out var fresh) && fresh != old;
                    switch (await v.Web.ExecuteScriptAsync("location.hostname === 'music.youtube.com' && document.readyState === 'complete' ? window.ytcfg?.get?.('LOGGED_IN') ?? null : null")) { case "true": yes++; no = 0; break; case "false": no++; break; }
                }
                if (changed) await Task.Delay(500);
                Log.Write($"login visit{(urgent ? ", after a refusal" : "")}: {(changed ? "new cookies" : "no new cookies")}{(no > 0 ? ", signed out" : yes > 0 ? ", signed in" : "")}, {(DateTime.UtcNow - since).TotalSeconds:0.0} s");
                return no < 5 && await SignedIn();
            }
            catch (Exception e) { Log.Write("visit: " + e.Message); return false; }
            finally { v?.Close(); }
        }
    }

    /* Sign in on Google's own page. The window closes by itself once YouTube has set its login cookies. */
    public async Task SignIn(Form parent)
    {
        if (window != null) { window.Activate(); return; }
        var w = window = new SignInWindow(shell);
        w.FormClosed += (_, _) => { if (window == w) window = null; };
        w.Show(parent);
        var ok = false;
        try
        {
            await w.Fill(SignInPage);
            while (window == w && !ok)
            {
                await Task.Delay(700);
                ok = window == w && Uri.TryCreate(w.View.Web.Source, UriKind.Absolute, out var at) && at.Host is "music.youtube.com" or "www.youtube.com" && await SignedIn();
            }
        }
        catch (Exception e) { Log.Write("sign-in: " + e.Message); }
        if (window == w) w.Close();
        lastVisit = DateTime.UtcNow;
        Log.Write(ok ? "signed in" : "the sign-in window was closed");
        shell.LoginChanged();
    }
    public void Cancel() => window?.Close();
#if TEST
    public Task<object> Look(string code) => window?.View?.Run(code) ?? Task.FromResult<object>(null);
#endif

    /* Put a login copied from another browser into this one, which keeps it fresh from then on. `whole` has every cookie of
       Google and YouTube, as the Firefox way gives them; a pasted header only has those of YouTube. */
    public async Task<bool> Import(string header, string user, object[] whole = null)
    {
        await Forget();
        AuthUser = user != "" && user.All(char.IsDigit) ? user : "0";
        foreach (var item in (whole ?? new object[0]).OfType<Dictionary<string, object>>()) Put(item);
        if (whole is not { Length: > 0 }) foreach (var part in header.Split(';'))
        {
            var at = part.IndexOf('=');
            if (at < 1 || part.Substring(0, at).Trim() is not { Length: > 0 } name) continue;
            try
            {
                var c = cookies.CreateCookie(name, part.Substring(at + 1).Trim(), name.StartsWith("__Host-") ? "music.youtube.com" : ".youtube.com", "/");
                c.IsSecure = true; c.SameSite = CoreWebView2CookieSameSiteKind.None; c.Expires = DateTime.Now.AddDays(390);
                c.IsHttpOnly = name is not ("SAPISID" or "APISID" or "SIDCC" or "PREF" or "__Secure-1PAPISID" or "__Secure-3PAPISID");
                cookies.AddOrUpdateCookie(c);
            }
            catch (ArgumentException e) { Log.Write($"cookie {name}: {e.Message}"); }
        }
        lastVisit = DateTime.MinValue;
        for (var i = 0; i < 10; i++) { if (await SignedIn()) return true; await Task.Delay(100); }
        return false;
    }

    async Task Forget()
    {
        Cancel();
        foreach (var c in await cookies.GetCookiesAsync(""))
            if (("." + c.Domain.TrimStart('.')) is var d && (d.EndsWith(".youtube.com") || d.EndsWith(".google.com"))) cookies.DeleteCookie(c);
        AuthUser = "0";
    }
    public async Task SignOut() { await Forget(); shell.LoginChanged(); }
}
