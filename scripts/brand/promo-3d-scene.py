"""3D 宣传图的画：把天抹成纯雾白 #F2FAF6，再缩放到排版要的尺寸（2026-12-23，BRAND.md 第 136 条 · 单一来源）。

用法：python3 -I scripts/brand/promo-3d-scene.py <生成的 png> <输出 jpg> <宽> <高>
生成的天有一点斑驳，也比雾白暗一两级。从上边往下灌，和雾白每个通道差不到 14 的像素都换成纯雾白；
獭獭的脸斑和围兜被雾薄荷围着，灌不进去。旧身体的竖版要先往下挪再裁，那份做法在 promo-3d-tall.py，新画的位置够，不用挪。
"""
import sys

import numpy as np
from PIL import Image

SKY = np.array([0xF2, 0xFA, 0xF6])


def main(src, dst, width, height):
    a = np.asarray(Image.open(src).convert('RGB')).astype(int)
    h, w, _ = a.shape
    near = np.abs(a - SKY).max(2) < 14
    sky = np.zeros((h, w), bool)
    sky[0] = near[0]
    while True:  # 四连通灌水
        g = sky.copy()
        g[1:] |= sky[:-1]; g[:-1] |= sky[1:]; g[:, 1:] |= sky[:, :-1]; g[:, :-1] |= sky[:, 1:]
        g &= near
        if (g == sky).all():
            break
        sky = g
    a[sky] = SKY
    Image.fromarray(a.astype(np.uint8)).resize((width, height), Image.LANCZOS).save(dst, quality=93)
    print(dst, width, 'x', height, '（原图', w, 'x', h, '）天抹平', round(sky.mean() * 100, 1), '%', '最低到', round(np.nonzero(sky.any(1))[0].max() / h, 3))


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4]))
