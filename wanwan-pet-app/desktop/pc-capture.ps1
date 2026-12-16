$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public static class WanwanPcCaptureNative {
    [DllImport("user32.dll")]
    static extern bool SetProcessDPIAware();

    static WanwanPcCaptureNative() {
        try { SetProcessDPIAware(); } catch {}
    }

    static ImageCodecInfo jpegCodec;
    static EncoderParameters encoderParameters;
    static long encoderQuality = -1;
    static Bitmap sourceBitmap;
    static Bitmap targetBitmap;
    static Graphics sourceGraphics;
    static Graphics targetGraphics;
    static int cachedSourceWidth;
    static int cachedSourceHeight;
    static int cachedTargetWidth;
    static int cachedTargetHeight;

    static EncoderParameters QualityParameters(int quality) {
        if (encoderParameters != null && encoderQuality == quality) return encoderParameters;
        if (encoderParameters != null) encoderParameters.Dispose();
        encoderParameters = new EncoderParameters(1);
        encoderParameters.Param[0] = new EncoderParameter(Encoder.Quality, (long)quality);
        encoderQuality = quality;
        return encoderParameters;
    }

    public static byte[] Capture(int maxWidth, int quality, out int width, out int height) {
        maxWidth = Math.Max(640, Math.Min(2560, maxWidth));
        quality = Math.Max(35, Math.Min(92, quality));
        Rectangle bounds = Screen.PrimaryScreen.Bounds;
        int sourceWidth = Math.Max(1, bounds.Width);
        int sourceHeight = Math.Max(1, bounds.Height);
        width = Math.Min(maxWidth, sourceWidth);
        height = Math.Max(1, (int)Math.Round(sourceHeight * (double)width / sourceWidth));

        if (sourceBitmap == null || cachedSourceWidth != bounds.Width || cachedSourceHeight != bounds.Height) {
            if (sourceGraphics != null) sourceGraphics.Dispose();
            if (sourceBitmap != null) sourceBitmap.Dispose();
            cachedSourceWidth = bounds.Width;
            cachedSourceHeight = bounds.Height;
            sourceBitmap = new Bitmap(sourceWidth, sourceHeight, PixelFormat.Format32bppArgb);
            sourceGraphics = Graphics.FromImage(sourceBitmap);
        }
        if (targetBitmap == null || cachedTargetWidth != width || cachedTargetHeight != height) {
            if (targetGraphics != null) targetGraphics.Dispose();
            if (targetBitmap != null) targetBitmap.Dispose();
            cachedTargetWidth = width;
            cachedTargetHeight = height;
            targetBitmap = new Bitmap(width, height, PixelFormat.Format24bppRgb);
            targetGraphics = Graphics.FromImage(targetBitmap);
            targetGraphics.CompositingMode = CompositingMode.SourceCopy;
            targetGraphics.CompositingQuality = CompositingQuality.HighSpeed;
            targetGraphics.InterpolationMode = InterpolationMode.Bilinear;
            targetGraphics.PixelOffsetMode = PixelOffsetMode.Half;
        }
        sourceGraphics.CopyFromScreen(bounds.X, bounds.Y, 0, 0, sourceBitmap.Size, CopyPixelOperation.SourceCopy);
        targetGraphics.DrawImage(sourceBitmap, new Rectangle(0, 0, width, height),
            0, 0, sourceWidth, sourceHeight, GraphicsUnit.Pixel);
        if (jpegCodec == null) {
            foreach (ImageCodecInfo codec in ImageCodecInfo.GetImageEncoders()) {
                if (codec.MimeType == "image/jpeg") { jpegCodec = codec; break; }
            }
        }
        if (jpegCodec == null) throw new InvalidOperationException("JPEG encoder unavailable");
        using (MemoryStream stream = new MemoryStream(256 * 1024)) {
            targetBitmap.Save(stream, jpegCodec, QualityParameters(quality));
            return stream.ToArray();
        }
    }
}
'@ -ReferencedAssemblies @('System.Drawing', 'System.Windows.Forms')

$stdout = [Console]::OpenStandardOutput()
$ascii = [System.Text.Encoding]::ASCII
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Write-AsciiLine([string]$line) {
    $bytes = $ascii.GetBytes($line + "`n")
    $stdout.Write($bytes, 0, $bytes.Length)
    $stdout.Flush()
}

Write-AsciiLine 'WWREADY'

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    $id = '0'
    try {
        $cmd = $line | ConvertFrom-Json
        $id = [string]$cmd.id
        if ([string]$cmd.action -ne 'capture') { throw [ArgumentException]::new('unsupported action') }
        $width = 0
        $height = 0
        $jpeg = [WanwanPcCaptureNative]::Capture(
            [int]$cmd.maxWidth, [int]$cmd.quality, [ref]$width, [ref]$height)
        $header = "WWFRAME $id $width $height $($jpeg.Length)"
        $headerBytes = $ascii.GetBytes($header + "`n")
        $stdout.Write($headerBytes, 0, $headerBytes.Length)
        $stdout.Write($jpeg, 0, $jpeg.Length)
        $stdout.Flush()
    } catch {
        try {
            $message = [Convert]::ToBase64String($utf8.GetBytes($_.Exception.Message))
            Write-AsciiLine "WWERROR $id $message"
        } catch {
            break
        }
    }
}
