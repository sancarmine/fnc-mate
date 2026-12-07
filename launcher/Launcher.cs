// Fn/c 메이트 실행기: 내장된 HTML을 사용자 폴더에 풀고 Edge(없으면 Chrome, 기본 브라우저) 앱 창으로 연다.
// 인터넷 연결이 필요 없고, 사진은 컴퓨터 밖으로 나가지 않는다.
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("Fn/c 메이트")]
[assembly: AssemblyDescription("핵·세포질 형광 비율(Fn/c) 계산기")]
[assembly: AssemblyProduct("Fn/c 메이트")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

static class Program
{
    [STAThread]
    static void Main()
    {
        try
        {
            // 임시 폴더에 풀어 둔다 (실행할 때마다 새로 씀)
            string dir = Path.Combine(Path.GetTempPath(), "FncMate");
            Directory.CreateDirectory(dir);
            string html = Path.Combine(dir, "FncMate.html");
            using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("FncMate.html"))
            using (FileStream f = File.Create(html))
            {
                s.CopyTo(f);
            }
            string url = new Uri(html).AbsoluteUri;
            string args = "--app=\"" + url + "\" --window-size=1440,900";

            string browser = Find("msedge.exe", new string[] {
                @"%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe",
                @"%ProgramFiles%\Microsoft\Edge\Application\msedge.exe",
                @"%LocalAppData%\Microsoft\Edge\Application\msedge.exe" });
            if (browser == null)
                browser = Find("chrome.exe", new string[] {
                    @"%ProgramFiles%\Google\Chrome\Application\chrome.exe",
                    @"%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe",
                    @"%LocalAppData%\Google\Chrome\Application\chrome.exe" });

            if (browser != null)
            {
                Process.Start(new ProcessStartInfo(browser, args) { UseShellExecute = false });
                FitWindow();
            }
            else Process.Start(new ProcessStartInfo(html) { UseShellExecute = true });
        }
        catch (Exception e)
        {
            MessageBox.Show("Fn/c 메이트를 여는 중 문제가 생겼어요.\n\n" + e.Message, "Fn/c 메이트", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    /* ---- 창이 너무 작게 열리면(브라우저가 예전 크기를 기억한 경우) 적당한 크기로 키워 가운데에 둠 ---- */
    delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern bool MoveWindow(IntPtr h, int x, int y, int w, int hgt, bool repaint);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    struct RECT { public int Left, Top, Right, Bottom; }

    static void FitWindow()
    {
        try
        {
            SetProcessDPIAware();
            IntPtr found = IntPtr.Zero;
            for (int i = 0; i < 40 && found == IntPtr.Zero; i++)
            {
                Thread.Sleep(250);
                EnumWindows(delegate (IntPtr h, IntPtr l)
                {
                    if (!IsWindowVisible(h)) return true;
                    StringBuilder sb = new StringBuilder(256);
                    GetWindowText(h, sb, 256);
                    string t = sb.ToString();
                    if (t.StartsWith("Fn/c 메이트") || t.EndsWith("FncMate.html")) { found = h; return false; }
                    return true;
                }, IntPtr.Zero);
            }
            if (found == IntPtr.Zero || IsZoomed(found)) return;
            RECT r;
            if (!GetWindowRect(found, out r)) return;
            float scale;
            using (Graphics g = Graphics.FromHwnd(IntPtr.Zero)) scale = g.DpiX / 96f;
            Rectangle wa = Screen.FromHandle(found).WorkingArea;
            int w = Math.Min((int)(1440 * scale), wa.Width), hgt = Math.Min((int)(900 * scale), wa.Height);
            if (r.Right - r.Left >= w * 0.9 && r.Bottom - r.Top >= hgt * 0.9) return;
            MoveWindow(found, wa.Left + (wa.Width - w) / 2, wa.Top + (wa.Height - hgt) / 2, w, hgt, true);
        }
        catch { }
    }

    static string Find(string exe, string[] candidates)
    {
        foreach (RegistryKey root in new RegistryKey[] { Registry.LocalMachine, Registry.CurrentUser })
        {
            try
            {
                using (RegistryKey k = root.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + exe))
                {
                    if (k != null)
                    {
                        string p = k.GetValue(null) as string;
                        if (!string.IsNullOrEmpty(p) && File.Exists(p.Trim('"'))) return p.Trim('"');
                    }
                }
            }
            catch { }
        }
        foreach (string c in candidates)
        {
            string p = Environment.ExpandEnvironmentVariables(c);
            if (File.Exists(p)) return p;
        }
        return null;
    }
}
