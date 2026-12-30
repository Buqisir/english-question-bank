#!/usr/bin/env python3
"""Second reading of the answer pages with RapidOCR (BUB-784); lib-dual-reading.mjs compares it with Tesseract.

ocr-second-reading.py <job.json> <output.json>
job:    {"pages": [{"key", "image", "scale", "words": [[left, top, right, bottom], ...]}]}
        `image` is the page drawn larger than the evidence page, `scale` how many times; `words` are the boxes of
        the first reading in evidence pixels.
output: {"engine", "pages": {key: {"lines": [{"text", "score", "box"}], "rules", "bars", "ink"}}}, evidence pixels.
        rules / bars: printed lines across / down the page. ink: print that neither reading boxed.
"""
import json
import os
import sys
from importlib.metadata import version
from multiprocessing import Pool

import cv2
import numpy as np

ENGINE = None


def start():
    global ENGINE
    from rapidocr import RapidOCR
    cv2.setNumThreads(1)
    ENGINE = RapidOCR(params={
        "EngineConfig.onnxruntime.intra_op_num_threads": 1,
        "EngineConfig.onnxruntime.inter_op_num_threads": 1,
        "Global.log_level": "error",
    })


def boxes(mask):
    count, _, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
    return [tuple(int(value) for value in stats[index][:5]) for index in range(1, count)]


def print_marks(gray, scale, known):
    """Lines and unread print. The grey watermark over the page is lighter than the threshold."""
    dark = (gray < 128).astype(np.uint8)
    across = cv2.morphologyEx(dark, cv2.MORPH_OPEN, np.ones((1, int(26 * scale)), np.uint8))
    down = cv2.morphologyEx(dark, cv2.MORPH_OPEN, np.ones((int(34 * scale), 1), np.uint8))
    rules = [box for box in boxes(across) if box[3] <= 4 * scale]
    bars = [box for box in boxes(down) if box[2] <= 4 * scale]
    left = dark.copy()
    for x, y, width, height, _ in rules + bars:
        left[max(0, y - 2):y + height + 2, max(0, x - 2):x + width + 2] = 0
    pad = int(5 * scale)
    for x0, y0, x1, y1 in known:
        left[max(0, int(y0) - pad):int(y1) + pad, max(0, int(x0) - pad):int(x1) + pad] = 0
    edge = int(12 * scale)
    left[:edge], left[-edge:], left[:, :edge], left[:, -edge:] = 0, 0, 0, 0
    joined = cv2.dilate(left, np.ones((int(6 * scale), int(12 * scale)), np.uint8))
    ink = []
    for x, y, width, height, _ in boxes(joined):
        if int(left[y:y + height, x:x + width].sum()) >= 40 * scale * scale:
            ink.append((x, y, width, height))
    return rules, bars, ink


def read(page):
    image = cv2.imread(page["image"])
    if image is None:
        raise SystemExit(f"cannot read {page['image']}")
    scale = page["scale"]
    result = ENGINE(image)
    found = [] if result.boxes is None else list(zip(result.boxes, result.txts, result.scores))
    lines = [{
        "text": text, "score": round(float(score), 4),
        "box": [float(min(p[0] for p in box)), float(min(p[1] for p in box)),
                float(max(p[0] for p in box)), float(max(p[1] for p in box))],
    } for box, text, score in found]
    known = [line["box"] for line in lines] + [[value * scale for value in box] for box in page["words"]]
    rules, bars, ink = print_marks(cv2.cvtColor(image, cv2.COLOR_BGR2GRAY), scale, known)

    def out(left, top, right, bottom):
        return {"left": round(left / scale, 1), "top": round(top / scale, 1),
                "right": round(right / scale, 1), "bottom": round(bottom / scale, 1)}
    for line in lines:
        line["box"] = out(*line["box"])
    return page["key"], {"lines": lines, **{
        name: [out(x, y, x + width, y + height) for x, y, width, height, *_ in found]
        for name, found in (("rules", rules), ("bars", bars), ("ink", ink))}}


if __name__ == "__main__":
    with open(sys.argv[1], encoding="utf-8") as file:
        job = json.load(file)
    with Pool(max(1, min(4, os.cpu_count() or 1, len(job["pages"]))), initializer=start) as pool:
        pages = dict(pool.map(read, job["pages"], chunksize=1))
    temporary = f"{sys.argv[2]}.{os.getpid()}.tmp"
    with open(temporary, "w", encoding="utf-8") as file:
        json.dump({"engine": f"rapidocr {version('rapidocr')}", "pages": pages}, file, ensure_ascii=False)
    os.replace(temporary, sys.argv[2])
