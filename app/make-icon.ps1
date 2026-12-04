# Draws the PDF Workbench icon and writes app.ico (PNG-based ICO, 16-256 px).
Add-Type -AssemblyName System.Drawing
$out = Join-Path $PSScriptRoot 'app.ico'

function New-IconPng([int]$s) {
    $bmp = New-Object System.Drawing.Bitmap $s, $s
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = 'AntiAlias'; $g.TextRenderingHint = 'AntiAliasGridFit'
    $g.Clear([System.Drawing.Color]::Transparent)

    # rounded blue tile
    $r = [single]($s * 0.22); $m = [single]($s * 0.04); $w = [single]($s - 2 * $m)
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $path.AddArc($m, $m, $r, $r, 180, 90); $path.AddArc($m + $w - $r, $m, $r, $r, 270, 90)
    $path.AddArc($m + $w - $r, $m + $w - $r, $r, $r, 0, 90); $path.AddArc($m, $m + $w - $r, $r, $r, 90, 90)
    $path.CloseFigure()
    $rect = New-Object System.Drawing.RectangleF $m, $m, $w, $w
    $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush $rect, ([System.Drawing.Color]::FromArgb(255, 88, 132, 245)), ([System.Drawing.Color]::FromArgb(255, 46, 86, 200)), 90
    $g.FillPath($brush, $path)

    # white page with folded corner
    $px = [single]($s * 0.27); $py = [single]($s * 0.17); $pw = [single]($s * 0.46); $ph = [single]($s * 0.62); $f = [single]($s * 0.14)
    $page = New-Object System.Drawing.Drawing2D.GraphicsPath
    $page.AddLines([System.Drawing.PointF[]]@(
        (New-Object System.Drawing.PointF $px, $py), (New-Object System.Drawing.PointF ($px + $pw - $f), $py),
        (New-Object System.Drawing.PointF ($px + $pw), ($py + $f)), (New-Object System.Drawing.PointF ($px + $pw), ($py + $ph)),
        (New-Object System.Drawing.PointF $px, ($py + $ph))))
    $page.CloseFigure()
    $g.FillPath([System.Drawing.Brushes]::White, $page)
    $fold = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 200, 214, 250))
    $g.FillPolygon($fold, [System.Drawing.PointF[]]@(
        (New-Object System.Drawing.PointF ($px + $pw - $f), $py), (New-Object System.Drawing.PointF ($px + $pw - $f), ($py + $f)),
        (New-Object System.Drawing.PointF ($px + $pw), ($py + $f))))

    # pen stroke across the page
    if ($s -ge 32) {
        $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(255, 229, 72, 77)), ([single][Math]::Max(1.5, $s * 0.05))
        $pen.StartCap = 'Round'; $pen.EndCap = 'Round'
        $g.DrawLine($pen, [single]($px + $pw * 0.18), [single]($py + $ph * 0.78), [single]($px + $pw * 0.82), [single]($py + $ph * 0.78))
        $lines = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(255, 170, 180, 205)), ([single][Math]::Max(1, $s * 0.025))
        foreach ($k in 0.32, 0.45, 0.58) { $g.DrawLine($lines, [single]($px + $pw * 0.18), [single]($py + $ph * $k), [single]($px + $pw * 0.72), [single]($py + $ph * $k)) }
    }
    $g.Dispose()
    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
    return , $ms.ToArray()
}

$sizes = 16, 24, 32, 48, 64, 128, 256
$pngs = foreach ($s in $sizes) { , (New-IconPng $s) }
$fs = [System.IO.File]::Create($out); $bw = New-Object System.IO.BinaryWriter $fs
$bw.Write([uint16]0); $bw.Write([uint16]1); $bw.Write([uint16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
    $s = $sizes[$i]; $d = $pngs[$i]
    $bw.Write([byte]($(if ($s -ge 256) { 0 } else { $s }))); $bw.Write([byte]($(if ($s -ge 256) { 0 } else { $s })))
    $bw.Write([byte]0); $bw.Write([byte]0); $bw.Write([uint16]1); $bw.Write([uint16]32)
    $bw.Write([uint32]$d.Length); $bw.Write([uint32]$offset); $offset += $d.Length
}
foreach ($d in $pngs) { $bw.Write($d) }
$bw.Close()
"Wrote $out"
