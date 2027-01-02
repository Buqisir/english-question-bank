"""生成 server/search/meaning-vectors/（找题检索第二期的词片向量表，BUB-800）。

离线跑一次，不进 CI：
    pip install numpy safetensors
    从 https://huggingface.co/minishlab/potion-multilingual-128M （MIT）下载 model.safetensors、tokenizer.json 到 MODEL_DIR
    python3 scripts/similar/build-meaning-vectors.py MODEL_DIR
只留全是汉字的词片（去掉词首记号 ▁；两种写法都有时用不带记号的），每片压成 int8 加一个倍率。
"""
import json
import re
import sys
from pathlib import Path

import numpy as np
from safetensors.numpy import load_file

model = Path(sys.argv[1])
out = Path(__file__).resolve().parents[2] / 'server/search/meaning-vectors'
vocab = json.loads((model / 'tokenizer.json').read_text())['model']['vocab']
table = load_file(str(model / 'model.safetensors'))['embeddings']
han = re.compile('[\u3400-\u4dbf\u4e00-\u9fff]+')

chosen = {}
for marked in (False, True):
    for index, (piece, log_prob) in enumerate(vocab):
        if piece.startswith('▁') != marked:
            continue
        word = piece.lstrip('▁')
        if han.fullmatch(word) and word not in chosen:
            chosen[word] = (index, log_prob)
words = sorted(chosen)
rows = table[[chosen[word][0] for word in words]]
scales = np.maximum(np.abs(rows).max(axis=1, keepdims=True) / 127, 1e-12)
out.mkdir(parents=True, exist_ok=True)
(out / 'pieces.txt').write_text('\n'.join(words) + '\n')
with (out / 'vectors.bin').open('wb') as file:
    file.write(np.array([chosen[word][1] for word in words], '<f4').tobytes())
    file.write(scales.astype('<f4').tobytes())
    file.write(np.round(rows / scales).astype(np.int8).tobytes())
print(len(words), 'pieces')
