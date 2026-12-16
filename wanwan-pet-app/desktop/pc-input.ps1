$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class WanwanPcInputNative {
    [DllImport("user32.dll", SetLastError = true)] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll", SetLastError = true)] public static extern bool GetCursorPos(out POINT point);
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint count, INPUT[] inputs, int size);
    [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();

    static WanwanPcInputNative() {
        try { SetProcessDPIAware(); } catch {}
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT {
        public uint type;
        public INPUTUNION union;
    }

    [StructLayout(LayoutKind.Explicit)]
    public struct INPUTUNION {
        [FieldOffset(0)] public MOUSEINPUT mouse;
        [FieldOffset(0)] public KEYBDINPUT keyboard;
        [FieldOffset(0)] public HARDWAREINPUT hardware;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint flags;
        public uint time;
        public UIntPtr extra;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT {
        public ushort vk;
        public ushort scan;
        public uint flags;
        public uint time;
        public UIntPtr extra;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct HARDWAREINPUT {
        public uint message;
        public ushort paramL;
        public ushort paramH;
    }

    const uint INPUT_KEYBOARD = 1;
    const uint INPUT_MOUSE = 0;
    const uint MOUSE_MOVE = 0x0001;
    const uint MOUSE_LEFTDOWN = 0x0002;
    const uint MOUSE_LEFTUP = 0x0004;
    const uint MOUSE_RIGHTDOWN = 0x0008;
    const uint MOUSE_RIGHTUP = 0x0010;
    const uint MOUSE_MIDDLEDOWN = 0x0020;
    const uint MOUSE_MIDDLEUP = 0x0040;
    const uint MOUSE_WHEEL = 0x0800;
    const uint MOUSE_HWHEEL = 0x1000;
    const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
    const uint KEYEVENTF_KEYUP = 0x0002;
    const uint KEYEVENTF_UNICODE = 0x0004;

    static readonly List<int> pressedKeys = new List<int>();
    static readonly List<string> pressedButtons = new List<string>();
    static double wheelRemainderX = 0;
    static double wheelRemainderY = 0;

    public static int ScreenWidth { get { return Math.Max(1, GetSystemMetrics(0)); } }
    public static int ScreenHeight { get { return Math.Max(1, GetSystemMetrics(1)); } }

    static void SendEvents(INPUT[] inputs) {
        if (inputs == null || inputs.Length == 0) return;
        uint sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
        if (sent != (uint)inputs.Length) {
            throw new Win32Exception(Marshal.GetLastWin32Error());
        }
    }

    static void SendMouse(uint flags, int dx, int dy, uint data) {
        INPUT[] input = new INPUT[1];
        input[0].type = INPUT_MOUSE;
        input[0].union.mouse.dx = dx;
        input[0].union.mouse.dy = dy;
        input[0].union.mouse.mouseData = data;
        input[0].union.mouse.flags = flags;
        SendEvents(input);
    }

    static bool PhysicallyDown(int vk) {
        return (GetAsyncKeyState(vk) & 0x8000) != 0;
    }

    static bool AllowedVk(int vk) {
        if (vk == 0x08 || vk == 0x09 || vk == 0x0d || vk == 0x13 || vk == 0x14 ||
            vk == 0x1b || vk == 0x20 || vk == 0x2c || vk == 0x2d || vk == 0x2e ||
            vk == 0x5b || vk == 0x5c || vk == 0x5d || vk == 0x90 || vk == 0x91 ||
            vk == 0xba || vk == 0xbb || vk == 0xbc || vk == 0xbd || vk == 0xbe ||
            vk == 0xbf || vk == 0xc0 || vk == 0xdb || vk == 0xdc || vk == 0xdd ||
            vk == 0xde || vk == 0xe2 || vk == 0x10 || vk == 0x11 || vk == 0x12 ||
            vk == 0xa0 || vk == 0xa1 || vk == 0xa2 || vk == 0xa3 || vk == 0xa4 || vk == 0xa5) {
            return true;
        }
        return (vk >= 0x21 && vk <= 0x28) || (vk >= 0x30 && vk <= 0x39) ||
            (vk >= 0x41 && vk <= 0x5a) || (vk >= 0x60 && vk <= 0x6f) ||
            (vk >= 0x70 && vk <= 0x7b);
    }

    public static void Move(double nx, double ny) {
        int x = Math.Max(0, Math.Min(ScreenWidth - 1, (int)Math.Round(nx * (ScreenWidth - 1))));
        int y = Math.Max(0, Math.Min(ScreenHeight - 1, (int)Math.Round(ny * (ScreenHeight - 1))));
        if (!SetCursorPos(x, y)) throw new Win32Exception(Marshal.GetLastWin32Error());
    }

    public static object CursorPosition() {
        POINT p;
        if (!GetCursorPos(out p)) throw new Win32Exception(Marshal.GetLastWin32Error());
        int width = Math.Max(1, ScreenWidth);
        int height = Math.Max(1, ScreenHeight);
        return new {
            x = Math.Max(0, Math.Min(1, (double)p.X / Math.Max(1, width - 1))),
            y = Math.Max(0, Math.Min(1, (double)p.Y / Math.Max(1, height - 1))),
            px = p.X,
            py = p.Y,
            width,
            height,
        };
    }

    public static void MoveRelative(int dx, int dy) {
        SendMouse(MOUSE_MOVE, dx, dy, 0);
    }

    static int ButtonVk(string button) {
        if (button == "left") return 0x01;
        if (button == "right") return 0x02;
        if (button == "middle") return 0x04;
        throw new ArgumentException("unsupported mouse button");
    }

    static uint ButtonFlag(string button, bool down) {
        if (button == "left") return down ? MOUSE_LEFTDOWN : MOUSE_LEFTUP;
        if (button == "right") return down ? MOUSE_RIGHTDOWN : MOUSE_RIGHTUP;
        if (button == "middle") return down ? MOUSE_MIDDLEDOWN : MOUSE_MIDDLEUP;
        throw new ArgumentException("unsupported mouse button");
    }

    static int ButtonIndex(string button) {
        for (int i = 0; i < pressedButtons.Count; i++) {
            if (pressedButtons[i] == button) return i;
        }
        return -1;
    }

    static bool PushButton(string button) {
        if (ButtonIndex(button) >= 0) return false;
        if (PhysicallyDown(ButtonVk(button))) {
            throw new InvalidOperationException("mouse button is already pressed locally");
        }
        SendMouse(ButtonFlag(button, true), 0, 0, 0);
        pressedButtons.Add(button);
        return true;
    }

    static void ReleaseButton(string button) {
        int index = ButtonIndex(button);
        if (index < 0) return;
        SendMouse(ButtonFlag(button, false), 0, 0, 0);
        pressedButtons.RemoveAt(index);
    }

    static void SafeReleaseButton(string button) {
        try { ReleaseButton(button); } catch {}
    }

    public static void ButtonDown(string button) {
        PushButton(button);
    }

    public static void ButtonUp(string button) {
        // If this button was not injected by this assistant, do not release the user's button.
        ReleaseButton(button);
    }

    public static void ClickHere(string button, int count) {
        if (ButtonIndex(button) >= 0) {
            throw new InvalidOperationException("mouse button is already held");
        }
        int repeats = Math.Max(1, Math.Min(3, count));
        for (int i = 0; i < repeats; i++) {
            bool owned = false;
            try {
                owned = PushButton(button);
                if (owned) ReleaseButton(button);
            } finally {
                if (owned) SafeReleaseButton(button);
            }
            if (i + 1 < repeats) System.Threading.Thread.Sleep(70);
        }
    }

    public static void Click(double x, double y, string button, int count) {
        Move(x, y);
        ClickHere(button, count);
    }

    public static void Down(double x, double y, string button) {
        Move(x, y);
        PushButton(button);
    }

    public static void Drag(double x1, double y1, double x2, double y2, string button, int duration) {
        Move(x1, y1);
        bool owned = false;
        try {
            owned = PushButton(button);
            int steps = Math.Max(4, Math.Min(60, duration / 20));
            int pause = Math.Max(8, duration / steps);
            for (int i = 1; i <= steps; i++) {
                double t = (double)i / steps;
                Move(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t);
                System.Threading.Thread.Sleep(pause);
            }
            if (owned) ReleaseButton(button);
        } finally {
            if (owned) SafeReleaseButton(button);
        }
    }

    static int WheelDelta(double notches, ref double remainder) {
        double units = notches * 120.0 + remainder;
        int delta = (int)Math.Round(units, MidpointRounding.AwayFromZero);
        remainder = units - delta;
        if (Math.Abs(remainder) < 0.01) remainder = 0;
        return delta;
    }

    public static void Scroll(double dx, double dy) {
        // dx/dy are wheel notches (1.0 = WHEEL_DELTA); retain sub-notch remainder.
        if (dy != 0) {
            int vertical = WheelDelta(Math.Max(-20.0, Math.Min(20.0, dy)), ref wheelRemainderY);
            if (vertical != 0) SendMouse(MOUSE_WHEEL, 0, 0, (uint)vertical);
        }
        if (dx != 0) {
            int horizontal = WheelDelta(Math.Max(-20.0, Math.Min(20.0, dx)), ref wheelRemainderX);
            if (horizontal != 0) SendMouse(MOUSE_HWHEEL, 0, 0, (uint)horizontal);
        }
    }

    static bool IsExtendedKey(int vk) {
        return (vk >= 0x21 && vk <= 0x28) || vk == 0x2c || vk == 0x2d || vk == 0x2e ||
            vk == 0x6f || vk == 0x5c || vk == 0xa3 || vk == 0xa5;
    }

    static INPUT KeyboardInput(int vk, bool up) {
        INPUT input = new INPUT();
        input.type = INPUT_KEYBOARD;
        input.union.keyboard.vk = (ushort)vk;
        input.union.keyboard.scan = 0;
        input.union.keyboard.flags = (up ? KEYEVENTF_KEYUP : 0) |
            (IsExtendedKey(vk) ? KEYEVENTF_EXTENDEDKEY : 0);
        return input;
    }

    static int KeyIndex(int vk) {
        for (int i = 0; i < pressedKeys.Count; i++) {
            if (pressedKeys[i] == vk) return i;
        }
        return -1;
    }

    static bool PushKey(int vk, bool repeat) {
        if (!AllowedVk(vk)) throw new ArgumentException("virtual key is not allowed");
        bool alreadyTracked = KeyIndex(vk) >= 0;
        if (alreadyTracked && !repeat) return false;
        // Never take ownership of a key that was already held locally.
        if (!alreadyTracked && PhysicallyDown(vk)) {
            throw new InvalidOperationException("key is already pressed locally");
        }
        INPUT[] input = new INPUT[1];
        input[0] = KeyboardInput(vk, false);
        SendEvents(input);
        if (!alreadyTracked) pressedKeys.Add(vk);
        return !alreadyTracked;
    }

    static void ReleaseKey(int vk) {
        int index = KeyIndex(vk);
        if (index < 0) return;
        INPUT[] input = new INPUT[1];
        input[0] = KeyboardInput(vk, true);
        SendEvents(input);
        pressedKeys.RemoveAt(index);
    }

    static void SafeReleaseKey(int vk) {
        try { ReleaseKey(vk); } catch {}
    }

    public static void KeyDown(int vk, bool repeat) {
        PushKey(vk, repeat);
    }

    public static void KeyUp(int vk) {
        // Untracked keys belong to the local user or another caller: leave them alone.
        ReleaseKey(vk);
    }

    public static void Key(int vk, int[] mods) {
        List<int> ownedMods = new List<int>();
        bool ownedMain = false;
        try {
            if (mods != null) {
                foreach (int mod in mods) {
                    if (ownedMods.Count >= 4) throw new ArgumentException("too many modifiers");
                    if (PushKey(mod, false)) ownedMods.Add(mod);
                }
            }
            if (KeyIndex(vk) >= 0) throw new InvalidOperationException("key is already held");
            ownedMain = PushKey(vk, false);
            if (ownedMain) ReleaseKey(vk);
        } finally {
            if (ownedMain) SafeReleaseKey(vk);
            for (int i = ownedMods.Count - 1; i >= 0; i--) SafeReleaseKey(ownedMods[i]);
        }
    }

    static INPUT UnicodeInput(char ch, bool up) {
        INPUT input = new INPUT();
        input.type = INPUT_KEYBOARD;
        input.union.keyboard.vk = 0;
        input.union.keyboard.scan = ch;
        input.union.keyboard.flags = KEYEVENTF_UNICODE | (up ? KEYEVENTF_KEYUP : 0);
        return input;
    }

    static void UnicodePair(char high, char low) {
        // Keep high/low surrogates adjacent: high down, low down, low up, high up.
        INPUT[] inputs = new INPUT[4];
        inputs[0] = UnicodeInput(high, false);
        inputs[1] = UnicodeInput(low, false);
        inputs[2] = UnicodeInput(low, true);
        inputs[3] = UnicodeInput(high, true);
        SendEvents(inputs);
    }

    public static void UnicodeText(string text) {
        if (text == null) return;
        for (int i = 0; i < text.Length; i++) {
            char ch = text[i];
            if (ch < 0x20 && ch != '\t' && ch != '\n' && ch != '\r') {
                throw new ArgumentException("control character is not allowed");
            }
            if (ch >= 0x7f && ch <= 0x9f) throw new ArgumentException("control character is not allowed");
            if (ch == '\r') continue;
            if (ch == '\n') {
                Key(0x0D, new int[0]);
                continue;
            }
            if (ch == '\t') {
                Key(0x09, new int[0]);
                continue;
            }
            if (ch >= 0xd800 && ch <= 0xdbff) {
                if (i + 1 >= text.Length || text[i + 1] < 0xdc00 || text[i + 1] > 0xdfff) {
                    throw new ArgumentException("invalid high surrogate");
                }
                UnicodePair(ch, text[++i]);
                continue;
            }
            if (ch >= 0xdc00 && ch <= 0xdfff) throw new ArgumentException("invalid low surrogate");
            INPUT[] inputs = new INPUT[2];
            inputs[0] = UnicodeInput(ch, false);
            inputs[1] = UnicodeInput(ch, true);
            SendEvents(inputs);
        }
    }

    public static void ResetAll() {
        wheelRemainderX = 0;
        wheelRemainderY = 0;
        // Release only keys/buttons successfully injected by this assistant.
        for (int i = pressedButtons.Count - 1; i >= 0; i--) {
            try { ReleaseButton(pressedButtons[i]); } catch {}
        }
        for (int i = pressedKeys.Count - 1; i >= 0; i--) {
            try { ReleaseKey(pressedKeys[i]); } catch {}
        }
    }
}
'@

function Write-Result($id, $ok, $message, $data = $null) {
    $result = [pscustomobject]@{ id = [string]$id; ok = [bool]$ok; message = [string]$message; data = $data }
    $json = $result | ConvertTo-Json -Compress
    [Console]::Out.WriteLine($json)
    [Console]::Out.Flush()
}

[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    $id = ''
    $action = ''
    try {
        $cmd = $line | ConvertFrom-Json
        $id = [string]$cmd.id
        $action = [string]$cmd.action
        $message = 'done'
        $data = $null
        switch ($action) {
            'getCursor' {
                $data = [WanwanPcInputNative]::CursorPosition()
                $message = 'cursor'
            }
            'move' {
                [WanwanPcInputNative]::Move([double]$cmd.x, [double]$cmd.y)
                $message = 'moved'
            }
            'relativeMove' {
                [WanwanPcInputNative]::MoveRelative([int]$cmd.dx, [int]$cmd.dy)
                $message = 'moved'
            }
            'click' {
                if ($null -ne $cmd.x -and $null -ne $cmd.y) {
                    [WanwanPcInputNative]::Move([double]$cmd.x, [double]$cmd.y)
                }
                [WanwanPcInputNative]::ClickHere([string]$cmd.button, [int]$cmd.count)
                $message = 'clicked'
            }
            'mouseDown' {
                if ($null -ne $cmd.x -and $null -ne $cmd.y) {
                    [WanwanPcInputNative]::Move([double]$cmd.x, [double]$cmd.y)
                }
                [WanwanPcInputNative]::ButtonDown([string]$cmd.button)
                $message = 'down'
            }
            'mouseUp' {
                try {
                    if ($null -ne $cmd.x -and $null -ne $cmd.y) {
                        [WanwanPcInputNative]::Move([double]$cmd.x, [double]$cmd.y)
                    }
                } finally {
                    [WanwanPcInputNative]::ButtonUp([string]$cmd.button)
                }
                $message = 'up'
            }
            'drag' {
                [WanwanPcInputNative]::Drag([double]$cmd.x1, [double]$cmd.y1, [double]$cmd.x2, [double]$cmd.y2, [string]$cmd.button, [int]$cmd.duration)
                $message = 'dragged'
            }
            'scroll' {
                if ($null -ne $cmd.x -and $null -ne $cmd.y) {
                    [WanwanPcInputNative]::Move([double]$cmd.x, [double]$cmd.y)
                }
                [WanwanPcInputNative]::Scroll([double]$cmd.dx, [double]$cmd.dy)
                $message = 'scrolled'
            }
            'key' {
                $mods = @()
                if ($null -ne $cmd.mods) { $mods = @($cmd.mods | ForEach-Object { [int]$_ }) }
                [WanwanPcInputNative]::Key([int]$cmd.vk, [int[]]$mods)
                $message = 'key sent'
            }
            'keyDown' {
                $repeat = $false
                if ($cmd.repeat -eq $true) { $repeat = $true }
                [WanwanPcInputNative]::KeyDown([int]$cmd.vk, $repeat)
                $message = 'key down'
            }
            'keyUp' {
                [WanwanPcInputNative]::KeyUp([int]$cmd.vk)
                $message = 'key up'
            }
            'text' {
                [WanwanPcInputNative]::UnicodeText([string]$cmd.text)
                $message = 'text sent'
            }
            { $_ -eq 'releaseAll' -or $_ -eq 'reset' } {
                [WanwanPcInputNative]::ResetAll()
                $message = 'released'
            }
            default {
                Write-Result $id $false 'unsupported action'
                continue
            }
        }
        if ($cmd.noAck -ne $true -or $action -eq 'releaseAll' -or $action -eq 'reset') {
            Write-Result $id $true $message $data
        }
    } catch {
        Write-Result $id $false ($_.Exception.Message)
    }
}

try { [WanwanPcInputNative]::ResetAll() } catch {}
