# 颜色词例外：给 v3 线稿里例句主物体的闭合区域填一种颜色（Owner 12-18 PT 定）。由 run.mjs 调用，不单独跑。
# 渲染图（1024×768，像素=viewBox）上从种子点漫水填充白区，稍微外扩压到黑线下面，再用 potrace（pip 包 potracer）描成路径，放在黑线下层。
import sys, json, numpy as np
from PIL import Image, ImageDraw, ImageFilter
import potrace
svg_path, png_path, color, seeds_json, out_path, mask_out = sys.argv[1:7]
opts = json.loads(sys.argv[7]) if len(sys.argv) > 7 else {}
seeds = json.loads(seeds_json)
img = Image.open(png_path).convert('L')
bw = img.point(lambda v: 255 if v > 160 else 0)
work = bw.copy()
# 临时挡线（只画在工作图上、不进输出）：把画面边上开口的区域封住。
dr = ImageDraw.Draw(work)
for x1, y1, x2, y2 in opts.get('barriers', []): dr.line([(x1, y1), (x2, y2)], fill=0, width=5)
if opts.get('mode') == 'black':
    # 实心黑块（头发）：先开运算去掉细线，只留大块，再取种子所在的那块，涂色放在黑线上面。
    solid = Image.fromarray((np.array(bw) == 0).astype(np.uint8) * 255).filter(ImageFilter.MinFilter(9)).filter(ImageFilter.MaxFilter(9))
    work = solid.point(lambda v: 255 if v else 0)
    for x, y in seeds: ImageDraw.floodfill(work, (x, y), 128)
    seeds = []
for x, y in seeds:
    near = [(x + dx, y + dy) for r in range(0, 9) for dx in range(-r, r + 1) for dy in range(-r, r + 1) if max(abs(dx), abs(dy)) == r]
    hit = next((q for q in near if work.getpixel(q) in (255, 128)), None)
    if not hit: raise SystemExit(f'seed {x},{y} not near white')
    if work.getpixel(hit) == 255:
        before = (np.array(work) == 128).sum(); trial = work.copy(); ImageDraw.floodfill(trial, hit, 128)
        grown = ((np.array(trial) == 128).sum() - before) / trial.size[0] / trial.size[1]
        if grown > opts.get('seedMax', 0.12): print(f'skip seed {x},{y}: region {grown:.1%}', file=sys.stderr); continue
        work = trial
mask = Image.fromarray((np.array(work) == 128).astype(np.uint8) * 255)
area = (np.array(mask) > 0).mean()
if area > opts.get('maxArea', 0.25): raise SystemExit(f'fill leaked: {area:.2%} of canvas')
mask = mask.filter(ImageFilter.MaxFilter(5)) if opts.get('mode') != 'black' else mask.filter(ImageFilter.MinFilter(3))
mask.save(mask_out)
bm = potrace.Bitmap(~(np.array(mask) > 0))  # potracer 会先反转
plist = bm.trace(turdsize=8, alphamax=1.0, opticurve=True, opttolerance=0.2)
f = lambda p: f'{p.x:.1f} {p.y:.1f}'
d = []
for curve in plist:
    d.append(f'M{f(curve.start_point)}')
    for seg in curve.segments:
        if seg.is_corner: d.append(f'L{f(seg.c)}L{f(seg.end_point)}')
        else: d.append(f'C{f(seg.c1)} {f(seg.c2)} {f(seg.end_point)}')
    d.append('Z')
svg = open(svg_path).read()
head_end = svg.index('>') + 1
colored = f'\n<path data-color-word="fill" fill="{color}" fill-rule="evenodd" stroke="none" d="{"".join(d)}"/>'
if opts.get('mode') == 'black': out = svg.replace('</svg>', colored + '\n</svg>')
else: out = svg[:head_end] + colored + svg[head_end:]
open(out_path, 'w').write(out)
print(f'{area:.2%} filled, {len(svg)}→{len(svg) + len(colored)} bytes')
