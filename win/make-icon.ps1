# 生成 Vibe Learning 的 Windows 图标：win/icon.ico（多尺寸，PNG 内嵌）
# 用法：pwsh -File win/make-icon.ps1
# 画的是「一张图」：深蓝底 + 三个连起来的节点，中间一个是亮的。

Add-Type -AssemblyName System.Drawing

$out = Join-Path $PSScriptRoot 'icon.ico'
$master = 1024

function New-Master {
    $bmp = New-Object System.Drawing.Bitmap($master, $master)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.Clear([System.Drawing.Color]::Transparent)

    # 圆角底：竖向渐变
    $r = [int]($master * 0.22)
    $d = $r * 2
    $p = New-Object System.Drawing.Drawing2D.GraphicsPath
    $p.AddArc(0, 0, $d, $d, 180, 90)
    $p.AddArc($master - $d, 0, $d, $d, 270, 90)
    $p.AddArc($master - $d, $master - $d, $d, $d, 0, 90)
    $p.AddArc(0, $master - $d, $d, $d, 90, 90)
    $p.CloseFigure()
    $c1 = [System.Drawing.ColorTranslator]::FromHtml('#132a56')
    $c2 = [System.Drawing.ColorTranslator]::FromHtml('#060b18')
    $br = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        (New-Object System.Drawing.Point(0, 0)),
        (New-Object System.Drawing.Point($master, $master)), $c1, $c2)
    $g.FillPath($br, $p)

    # 三个节点 + 连线
    $cyan = [System.Drawing.ColorTranslator]::FromHtml('#38bdf8')
    $line = [System.Drawing.Color]::FromArgb(215, 255, 255, 255)
    $n1 = New-Object System.Drawing.PointF(300, 320)
    $n2 = New-Object System.Drawing.PointF(724, 400)
    $n3 = New-Object System.Drawing.PointF(500, 720)
    $pen = New-Object System.Drawing.Pen($line, 26)
    $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $g.DrawLine($pen, $n1, $n2)
    $g.DrawLine($pen, $n2, $n3)
    $g.DrawLine($pen, $n1, $n3)
    $pen.Dispose()

    $rad = 86
    foreach ($n in @($n1, $n2, $n3)) {
        $g.FillEllipse((New-Object System.Drawing.SolidBrush($cyan)), ($n.X - $rad), ($n.Y - $rad), ($rad * 2), ($rad * 2))
    }
    # 中间那个点亮起来，示意「讲明白的那一下」
    $g.FillEllipse((New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)), ($n3.X - $rad), ($n3.Y - $rad), ($rad * 2), ($rad * 2))
    $g.FillEllipse((New-Object System.Drawing.SolidBrush($cyan)), ($n3.X - 34), ($n3.Y - 34), 68, 68)

    $g.Dispose()
    return $bmp
}

$master_bmp = New-Master
$sizes = @(16, 20, 24, 32, 40, 48, 64, 96, 128, 256)
$blobs = @()
foreach ($s in $sizes) {
    $bmp = New-Object System.Drawing.Bitmap($s, $s)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.DrawImage($master_bmp, 0, 0, $s, $s)
    $g.Dispose()
    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $blobs += ,@($s, $ms.ToArray())
    $ms.Dispose()
    $bmp.Dispose()
}
$master_bmp.Dispose()

$fs = [System.IO.File]::Create($out)
$bw = New-Object System.IO.BinaryWriter($fs)
$bw.Write([UInt16]0)              # 保留
$bw.Write([UInt16]1)              # 类型：图标
$bw.Write([UInt16]$sizes.Count)   # 张数
$offset = 6 + 16 * $sizes.Count
foreach ($b in $blobs) {
    $s = $b[0]
    $dim = if ($s -ge 256) { 0 } else { $s }
    $bw.Write([Byte]$dim)          # 宽
    $bw.Write([Byte]$dim)          # 高
    $bw.Write([Byte]0)             # 调色板
    $bw.Write([Byte]0)             # 保留
    $bw.Write([UInt16]1)           # 色彩平面
    $bw.Write([UInt16]32)          # 位深
    $bw.Write([UInt32]$b[1].Length)
    $bw.Write([UInt32]$offset)
    $offset += $b[1].Length
}
foreach ($b in $blobs) { $bw.Write($b[1]) }
$bw.Flush(); $bw.Close(); $fs.Close()

Write-Output ("icon.ico -> {0}  ({1:N0} bytes, {2} sizes)" -f $out, (Get-Item $out).Length, $sizes.Count)