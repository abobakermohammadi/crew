// Current user's interactive desktop only. Built with the Windows .NET Framework compiler.
// stdin is a small, fixed command set. stdout carries only length-prefixed packets.
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

sealed class CrewScreen : Form {
    [DllImport("user32")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int w, int h, uint flags);
    [DllImport("user32")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr window, out int pid);
    [DllImport("user32")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32")] static extern bool CloseDesktop(IntPtr desk);
    [DllImport("user32", CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr h, int index, System.Text.StringBuilder text, int bytes, out int need);
    [DllImport("wtsapi32", CharSet=CharSet.Unicode)] static extern bool WTSQuerySessionInformation(IntPtr server, int session, int info, out IntPtr data, out int size);
    [DllImport("wtsapi32")] static extern void WTSFreeMemory(IntPtr data);
    [DllImport("wtsapi32")] static extern bool WTSRegisterSessionNotification(IntPtr window, uint flags);
    [DllImport("user32")] static extern IntPtr GetDC(IntPtr window);
    [DllImport("user32")] static extern int ReleaseDC(IntPtr window, IntPtr dc);
    [DllImport("gdi32")] static extern int SetStretchBltMode(IntPtr dc, int mode);
    [DllImport("gdi32")] static extern bool StretchBlt(IntPtr dst, int x, int y, int w, int h, IntPtr src, int sx, int sy, int sw, int sh, uint rop);
    [DllImport("user32")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32")] static extern bool GetCursorInfo(ref CursorInfo cursor);
    [DllImport("user32")] static extern bool DrawIconEx(IntPtr dc, int x, int y, IntPtr icon, int w, int h, int step, IntPtr brush, int flags);
    [StructLayout(LayoutKind.Sequential)] struct CursorInfo { public int size, flags; public IntPtr icon; public Point point; }

    // WTS_INFO_CLASS.WTSSessionInfoEx, level 1. Data is 8-byte aligned.
    static IntPtr lastWindow;
    static int lastPid;
    static string Blocked() {
        IntPtr data; int size;
        if (!WTSQuerySessionInformation(IntPtr.Zero, -1, 25, out data, out size)) return "capture";
        try {
            if (size < 20 || Marshal.ReadInt32(data) != 1) return "capture";
            if (Marshal.ReadInt32(data, 12) != 0 || Marshal.ReadInt32(data, 16) != 1) return "locked";
        } finally { WTSFreeMemory(data); }
        // On systems where prompts appear on the ordinary desktop, also
        // refuse a foreground consent dialog. Never attempt to approve one.
        int pid;
        IntPtr window = GetForegroundWindow();
        GetWindowThreadProcessId(window, out pid);
        if (pid > 0 && (window != lastWindow || pid != lastPid)) {
            try {
                using (var process = System.Diagnostics.Process.GetProcessById(pid))
                    if (String.Equals(process.ProcessName, "consent", StringComparison.OrdinalIgnoreCase)) return "admin";
                lastWindow = window;
                lastPid = pid;
            } catch (ArgumentException) { } // the foreground program just closed
            catch (InvalidOperationException) { }
        }
        IntPtr desk = OpenInputDesktop(0, false, 1); // DESKTOP_READOBJECTS
        if (desk == IntPtr.Zero) return "admin";
        try {
            var name = new System.Text.StringBuilder(256);
            return GetUserObjectInformation(desk, 2, name, 512, out size) &&
                String.Equals(name.ToString(), "Default", StringComparison.OrdinalIgnoreCase) ? null : "admin";
        } finally { CloseDesktop(desk); }
    }

    [StructLayout(LayoutKind.Sequential)] struct Mouse { public int x,y,data,flags,time; public IntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct Key { public ushort vk,scan; public int flags,time; public IntPtr extra; }
    [StructLayout(LayoutKind.Explicit)] struct ActionData {
        [FieldOffset(0)] public Mouse mouse;
        [FieldOffset(0)] public Key key;
    }
    [StructLayout(LayoutKind.Sequential)] struct Input { public int type; public ActionData data; }
    [DllImport("user32")] static extern uint SendInput(uint count, Input[] events, int size);
    static Input Keyboard(int vk, bool up, int scan = 0) {
        Input i = new Input(); i.type = 1;
        i.data.key.vk = (ushort)vk;
        i.data.key.scan = (ushort)scan;
        i.data.key.flags = (up ? 2 : 0) | (scan != 0 ? 4 : ((vk >= 33 && vk <= 46) || vk == 91 ? 1 : 0));
        return i;
    }
    static Input Pointer(int flags, int data = 0) {
        Input i = new Input(); i.data.mouse.flags = flags; i.data.mouse.data = data; return i;
    }
    static bool Send(params Input[] events) {
        return SendInput((uint)events.Length, events, Marshal.SizeOf(typeof(Input))) == events.Length;
    }
    readonly int[] modifiers = {16,17,18,91};
    int held, button;
    void Release() {
        if (button != 0) Send(Pointer(button * 2));
        for (int i = 3; i >= 0; --i) if ((held & (1 << i)) != 0) Send(Keyboard(modifiers[i], true));
        held = button = 0;
    }
    void Press(int mask) {
        Release();
        held = mask;
        for (int i = 0; i < 4; i++) if ((mask & (1 << i)) != 0 && !Send(Keyboard(modifiers[i], false))) { End("denied"); return; }
    }
    static int At(string n, int length) { return (int)(Int64.Parse(n) * (length-1) / 1000000); }
    void Inject(string[] p) {
        string op = p[0];
        if (op == "release") { Release(); return; }
        if (op == "text") {
            Release();
            string text = System.Text.Encoding.Unicode.GetString(Convert.FromBase64String(p[1]));
            var batch = new Input[2 * text.Length];
            for (int i = 0; i < text.Length; ++i) {
                batch[2*i] = Keyboard(0, false, text[i]);
                batch[2*i+1] = Keyboard(0, true, text[i]);
            }
            if (!Send(batch)) End("denied");
            return;
        }
        if (op == "key") {
            Press(Int32.Parse(p[1]));
            int vk = Int32.Parse(p[2]);
            if (!ending && !Send(Keyboard(vk, false), Keyboard(vk, true))) { Send(Keyboard(vk, true)); End("denied"); }
            Release(); return;
        }
        if (!SetCursorPos(bounds.Left + At(p[1], bounds.Width), bounds.Top + At(p[2], bounds.Height))) { End("denied"); return; }
        if (op == "move") return;
        if (op == "up") { Release(); return; }
        Press(Int32.Parse(p[3]));
        if (ending) return;
        if (op == "scroll") {
            int x = Int32.Parse(p[4]), y = Int32.Parse(p[5]);
            if ((x != 0 && !Send(Pointer(4096, -x))) || (y != 0 && !Send(Pointer(2048, y)))) End("denied");
        } else {
            button = p[4] == "1" ? 8 : 2;
            if (op == "down") { if (!Send(Pointer(button))) End("denied"); return; }
            for (int i = 0; i < Int32.Parse(p[5]); ++i)
                if (!Send(Pointer(button), Pointer(button * 2))) { End("denied"); return; }
            button = 0;
        }
        Release();
    }

    readonly Stream output = Console.OpenStandardOutput();
    static void U16(Stream s, int n) { s.WriteByte((byte)(n >> 8)); s.WriteByte((byte)n); }
    static void U32(Stream s, int n) { U16(s, n >> 16); U16(s, n); }
    void Packet(int type, byte[] bytes, int length) {
        U32(output, length + 1); output.WriteByte((byte)type);
        output.Write(bytes, 0, length); output.Flush();
    }
    void State(string json) {
        byte[] data = System.Text.Encoding.UTF8.GetBytes(json);
        Packet(1, data, data.Length);
    }

    readonly Screen[] monitors = Screen.AllScreens;
    readonly bool control;
    readonly int limit;
    Rectangle bounds;
    Bitmap image;
    int[] previous;
    bool full = true, waiting, ending;
    void SelectMonitor(int id) {
        Release();
        if (id < 0 || id >= monitors.Length) { End("display"); return; }
        bounds = monitors[id].Bounds;
        double scale = Math.Min(1, (double)limit / Math.Max(bounds.Width, bounds.Height));
        int w = Math.Max(1, (int)Math.Round(bounds.Width * scale)), h = Math.Max(1, (int)Math.Round(bounds.Height * scale));
        if (image != null) image.Dispose();
        image = new Bitmap(w, h, PixelFormat.Format32bppRgb);
        previous = new int[w*h];
        full = true;
        var displays = new List<string>();
        for (int i = 0; i < monitors.Length; ++i) {
            Rectangle b = monitors[i].Bounds;
            displays.Add(String.Format("{{\"id\":{0},\"w\":{1},\"h\":{2},\"main\":{3}}}", i, b.Width, b.Height, monitors[i].Primary ? "true" : "false"));
        }
        State(String.Format("{{\"t\":\"ready\",\"id\":{0},\"w\":{1},\"h\":{2},\"displays\":[{3}]}}", id, w, h, String.Join(",", displays)));
    }
    void Grab() {
        IntPtr src = GetDC(IntPtr.Zero);
        if (src == IntPtr.Zero) throw new InvalidOperationException();
        try {
            using (Graphics g = Graphics.FromImage(image)) {
                IntPtr dst = g.GetHdc();
                try {
                    SetStretchBltMode(dst, 4);
                    if (!StretchBlt(dst, 0, 0, image.Width, image.Height, src, bounds.Left, bounds.Top, bounds.Width, bounds.Height, 0x40CC0020))
                        throw new InvalidOperationException();
                    CursorInfo c = new CursorInfo(); c.size = Marshal.SizeOf(c);
                    if (GetCursorInfo(ref c) && c.flags == 1 && bounds.Contains(c.point))
                        DrawIconEx(dst, (c.point.X-bounds.X)*image.Width/bounds.Width, (c.point.Y-bounds.Y)*image.Height/bounds.Height,
                            c.icon, 20, 20, 0, IntPtr.Zero, 3);
                } finally { g.ReleaseHdc(dst); }
            }
        } finally { ReleaseDC(IntPtr.Zero, src); }
    }

    // Compare 96px tiles directly in the scaled bitmap. Join adjacent changed tiles
    // into rectangles so a blinking caret costs one small JPEG, video usually one large one.
    unsafe List<Rectangle> Changes() {
        int w = image.Width, h = image.Height;
        const int tile = 96;
        var all = new Rectangle(0, 0, w, h);
        var changed = new List<Rectangle>();
        BitmapData bits = image.LockBits(all, ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb);
        try {
            for (int y = 0; y < h; y += tile) {
                int bottom = Math.Min(y + tile, h), start = -1;
                for (int x = 0; x < w; x += tile) {
                    int right = Math.Min(x + tile, w);
                    bool dirty = full;
                    for (int row = y; row < bottom; ++row) {
                        int* pixels = (int*)((byte*)bits.Scan0 + row * bits.Stride);
                        int index = row*w + x;
                        for (int col = x; col < right; ++col, ++index) {
                            int rgb = pixels[col] & 0xffffff;
                            if (previous[index] != rgb) { previous[index] = rgb; dirty = true; }
                        }
                    }
                    if (dirty && start < 0) start = x;
                    if (start < 0 || (dirty && right != w)) continue;
                    int width = (dirty ? right : x) - start;
                    int last = changed.Count - 1;
                    if (last >= 0 && changed[last].X == start && changed[last].Width == width && changed[last].Bottom == y)
                        changed[last] = new Rectangle(start, changed[last].Y, width, bottom - changed[last].Y);
                    else changed.Add(new Rectangle(start, y, width, bottom-y));
                    start = -1;
                }
            }
        } finally { image.UnlockBits(bits); }
        return changed;
    }
    void Picture() {
        Grab();
        var changes = Changes();
        if (changes.Count == 0) { ++quiet; return; }
        quiet = 0;
        if (!Safe()) return;
        using (var bytes = new MemoryStream()) {
            bytes.WriteByte(2); bytes.WriteByte((byte)(full ? 1 : 0));
            U16(bytes, 0); U32(bytes, 0); U16(bytes, changes.Count);
            foreach (Rectangle r in changes) {
                U16(bytes, r.X); U16(bytes, r.Y); U16(bytes, r.Width); U16(bytes, r.Height);
                using (var jpeg = new MemoryStream()) {
                    if (full) image.Save(jpeg, ImageFormat.Jpeg);
                    else using (Bitmap part = image.Clone(r, PixelFormat.Format32bppRgb)) part.Save(jpeg, ImageFormat.Jpeg);
                    U32(bytes, (int)jpeg.Length);
                    jpeg.WriteTo(bytes);
                }
            }
            if (!Safe()) return;
            Packet(2, bytes.GetBuffer(), (int)bytes.Length);
            waiting = true; full = false;
        }
    }

    readonly ConcurrentQueue<string> commands = new ConcurrentQueue<string>();
    volatile bool disconnected;
    readonly System.Diagnostics.Stopwatch clock = System.Diagnostics.Stopwatch.StartNew();
    long next, nextCheck;
    int quiet; // looks in a row that found nothing new
    void Read() {
        try {
            // The helper is a GUI executable with redirected pipes and no console
            // code page. The fixed commands and base64 text are always ASCII.
            using (var input = new StreamReader(Console.OpenStandardInput(), System.Text.Encoding.ASCII, false)) {
                string line;
                while ((line = input.ReadLine()) != null && commands.Count < 256) commands.Enqueue(line);
            }
        } catch {} finally { disconnected = true; }
    }
    bool Safe() {
        if (ending) return false;
        if (disconnected || !Visible || WindowState == FormWindowState.Minimized) { End(null); return false; }
        string why = Blocked();
        if (why == null) return true;
        End(why); return false;
    }
    void Tick() {
        if (disconnected) { End(null); return; }
        if (clock.ElapsedMilliseconds >= nextCheck) {
            if (!Safe()) return;
            // Keep the bar above other always-on-top windows, without taking focus.
            SetWindowPos(Handle, new IntPtr(-1), 0, 0, 0, 0, 0x13); // NOSIZE | NOMOVE | NOACTIVATE
            nextCheck = clock.ElapsedMilliseconds + 125;
        }
        string line;
        for (int i = 0; i < 32 && commands.TryDequeue(out line); ++i) {
            string[] p = line.Split(' ');
            if (p[0] == "ack") waiting = false;
            else if (p[0] == "drop") { waiting = false; full = true; }
            else if (p[0] == "keyframe") full = true;
            else if (p[0] == "display") SelectMonitor(Int32.Parse(p[1]));
            else if (control && Safe()) { quiet = 0; Inject(p); }
            if (ending) return;
        }
        if (!waiting && clock.ElapsedMilliseconds >= next) {
            next = clock.ElapsedMilliseconds + (quiet > 16 ? 200 : 125); // 5 or 8 looks a second
            if (Safe()) Picture();
        }
    }
    void End(string why) {
        if (ending) return;
        ending = true;
        Release();
        try { if (why != null) State("{\"t\":\"" + why + "\"}"); } catch {}
        Close();
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams {
        get {
            CreateParams p = base.CreateParams;
            p.ExStyle |= 0x08000088; // NOACTIVATE | TOOLWINDOW | TOPMOST
            return p;
        }
    }
    protected override void WndProc(ref Message m) {
        if (m.Msg == 0x2b1 && (int)m.WParam == 7) { End("locked"); return; }
        if (m.Msg == 0x7e && image != null) { End("display"); return; }
        base.WndProc(ref m);
    }
    CrewScreen(bool allow, int maxSide) {
        control = allow; limit = maxSide;
        AutoScaleMode = AutoScaleMode.None;
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        TopMost = true; ShowInTaskbar = false;
        BackColor = Color.Black; ForeColor = Color.White;
        ClientSize = new Size(340, 42);
        Controls.Add(new Label { Left=10, Top=12, Width=240, Text=control ? "Crew is controlling this PC" : "Crew is watching this PC" });
        var stop = new Button { Text="Stop", Left=250, Top=4, Width=86, Height=34, BackColor=Color.FromArgb(217,119,87), ForeColor=Color.Black, FlatStyle=FlatStyle.Flat };
        stop.Click += delegate { End("stopped"); };
        Controls.Add(stop);
        // Text already follows the display's scaling, so the boxes must too.
        using (var g = Graphics.FromHwnd(IntPtr.Zero)) Scale(new SizeF(g.DpiX / 96f, g.DpiY / 96f));
        // Main has checked that there is a primary display.
        Rectangle area = monitors[Math.Max(0, Array.FindIndex(monitors, s => s.Primary))].WorkingArea;
        Location = new Point(area.Left + (area.Width - Width)/2, area.Top + 6);
        var timer = new System.Windows.Forms.Timer { Interval=20 };
        timer.Tick += delegate { Tick(); };
        Shown += delegate {
            if (!Safe()) return;
            WTSRegisterSessionNotification(Handle, 0);
            int primary = Array.FindIndex(monitors, s => s.Primary);
            if (primary < 0) { End("display"); return; }
            SelectMonitor(primary);
            if (ending) return;
            new Thread(Read) { IsBackground=true }.Start();
            timer.Start();
        };
        FormClosing += delegate { timer.Stop(); Release(); };
    }
    static void NoDisplay() {
        byte[] data = System.Text.Encoding.UTF8.GetBytes("{\"t\":\"display\"}");
        Stream stdout = Console.OpenStandardOutput();
        U32(stdout, data.Length + 1); stdout.WriteByte(1); stdout.Write(data, 0, data.Length); stdout.Flush();
    }
    [STAThread] static void Main(string[] args) {
        CrewScreen app = null;
        // One capture at a time on this PC, whoever started it.
        var only = new Mutex(false, "Local\\CrewScreen");
        try { if (!only.WaitOne(3000)) return; }
        catch (AbandonedMutexException) { } // the last one was killed; it is ours now
        try {
            SetProcessDpiAwarenessContext(new IntPtr(-4));
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
            if (Array.FindIndex(Screen.AllScreens, s => s.Primary) < 0) { NoDisplay(); return; }
            app = new CrewScreen(args[0] == "control", Int32.Parse(args[1]));
            Application.Run(app);
        } catch {
            if (app != null) {
                string why = "capture";
                try { why = Blocked() ?? why; } catch {}
                app.End(why);
            }
        }
        finally {
            if (app != null) app.Release();
            only.ReleaseMutex();
        }
    }
}
