using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("QQ2D桌球启动器")]
[assembly: AssemblyDescription("启动 PocketRPG 并进入单机练习模式")]
[assembly: AssemblyProduct("QQ2D桌球启动器")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

namespace QQ2DLauncher
{
    internal static class Native
    {
        public delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetClassName(IntPtr hwnd, StringBuilder sb, int maxCount);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern IntPtr SendMessage(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);

        [DllImport("kernel32.dll")]
        public static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool WriteProcessMemory(IntPtr h, IntPtr addr, byte[] buf, IntPtr size, out IntPtr written);

        [DllImport("kernel32.dll")]
        public static extern bool CloseHandle(IntPtr h);
    }

    internal sealed class MainForm : Form
    {
        // 游戏主窗口私有消息：先 0x4CC 再 0x4D3 进入单机练习模式（0x4D3 是关键）
        private const uint WM_PRACTICE_READY = 0x4CC;
        private const uint WM_PRACTICE_START = 0x4D3;
        // PocketRPG.exe 无 ASLR（ImageBase 0x400000），+0x2F5F8 是游戏类型全局变量
        private const int GAME_TYPE_RVA = 0x2F5F8;
        private static readonly int[] GameTypes = new int[] { 0x10, 5, 4 }; // 斯洛克 / 八球 / 九球

        private readonly ComboBox typeBox;

        public MainForm()
        {
            Text = "请选择桌球类型";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(232, 132);
            Font = new Font("宋体", 9F, FontStyle.Regular, GraphicsUnit.Point, 134);

            typeBox = new ComboBox();
            typeBox.DropDownStyle = ComboBoxStyle.DropDownList;
            typeBox.Items.AddRange(new object[] { "斯洛克", "八球", "九球" });
            typeBox.SelectedIndex = 0;
            typeBox.Location = new Point(16, 14);
            typeBox.Size = new Size(200, 22);

            Label notice = new Label();
            notice.Text = "仅供玩家交流学习，切勿用于商业用途，游戏所有权归腾讯公司所有";
            notice.Location = new Point(16, 44);
            notice.Size = new Size(200, 36);

            Button ok = new Button();
            ok.Text = "确定(&S)";
            ok.Location = new Point(28, 88);
            ok.Size = new Size(80, 28);
            ok.Click += OnOk;

            Button quit = new Button();
            quit.Text = "退出(&X)";
            quit.Location = new Point(124, 88);
            quit.Size = new Size(80, 28);
            quit.Click += delegate { Close(); };

            Controls.Add(typeBox);
            Controls.Add(notice);
            Controls.Add(ok);
            Controls.Add(quit);
            AcceptButton = ok;
            CancelButton = quit;
        }

        private void OnOk(object sender, EventArgs e)
        {
            int sel = typeBox.SelectedIndex;
            if (sel < 0 || sel >= GameTypes.Length) sel = 0;
            string dir = Path.GetDirectoryName(Application.ExecutablePath);
            string gameExe = Path.Combine(Path.Combine(dir, "PocketRPG"), "PocketRPG.exe");
            if (!File.Exists(gameExe))
            {
                MessageBox.Show(this, "找不到游戏文件：\n" + gameExe, "QQ2D桌球", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }
            Process proc;
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = gameExe;
                psi.WorkingDirectory = dir;
                psi.UseShellExecute = false;
                proc = Process.Start(psi);
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "启动游戏失败：\n" + ex.Message, "QQ2D桌球", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }
            if (proc == null)
            {
                MessageBox.Show(this, "启动游戏失败", "QQ2D桌球", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }
            IntPtr hwnd = WaitForGameWindow(proc.Id, 10000);
            if (hwnd == IntPtr.Zero)
            {
                MessageBox.Show(this, "游戏已启动，但没有等到游戏窗口", "QQ2D桌球", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }
            // 斯洛克是游戏默认类型（0x10 本来就是那个全局的初值），只有选八球/九球才需要改内存
            if (sel != 0) WriteGameType(proc.Id, GameTypes[sel]);
            Native.SendMessage(hwnd, WM_PRACTICE_READY, (IntPtr)1, IntPtr.Zero);
            Native.SendMessage(hwnd, WM_PRACTICE_START, (IntPtr)1, IntPtr.Zero);
            Close();
        }

        private static IntPtr WaitForGameWindow(int pid, int timeoutMs)
        {
            Stopwatch sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < timeoutMs)
            {
                IntPtr found = IntPtr.Zero;
                Native.EnumWindows(delegate(IntPtr h, IntPtr lParam)
                {
                    uint wpid;
                    Native.GetWindowThreadProcessId(h, out wpid);
                    if (wpid != (uint)pid) return true;
                    StringBuilder sb = new StringBuilder(32);
                    Native.GetClassName(h, sb, sb.Capacity);
                    if (sb.ToString() != "#32770") return true;
                    if (Native.FindWindowEx(h, IntPtr.Zero, "Button", "REPLAY_F55") == IntPtr.Zero) return true;
                    found = h;
                    return false;
                }, IntPtr.Zero);
                if (found != IntPtr.Zero) return found;
                Thread.Sleep(20);
            }
            return IntPtr.Zero;
        }

        private static void WriteGameType(int pid, int value)
        {
            IntPtr handle = Native.OpenProcess(0x0008 | 0x0020 | 0x0400, false, (uint)pid);
            if (handle == IntPtr.Zero) return;
            try
            {
                long baseAddr = 0x400000;
                try
                {
                    baseAddr = Process.GetProcessById(pid).MainModule.BaseAddress.ToInt64();
                }
                catch (Exception)
                {
                }
                byte[] buf = BitConverter.GetBytes(value);
                IntPtr written;
                Native.WriteProcessMemory(handle, new IntPtr(baseAddr + GAME_TYPE_RVA), buf, new IntPtr(buf.Length), out written);
            }
            finally
            {
                Native.CloseHandle(handle);
            }
        }
    }

    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm());
        }
    }
}
