#!/usr/bin/env python3
"""Parakeet TDT 0.6B v2 primary ASR (onnx-asr, int8, CPU) with word start/end times.

Same evidence shape as the Apple adapter (result.segments[].runs[]), so the listening
segment rule consumes it unchanged. Runs on Linux and macOS; no Apple APIs.

The recording is decoded once to 16 kHz mono PCM, cut at silences into chunks of at
most CHUNK_MAX seconds, and each chunk is transcribed independently. A word's start is
its first token's frame; its end is its last token's frame plus that token's TDT
duration (the same convention NeMo uses for word timestamps).
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import time
import uuid
import wave

import numpy as np

MODEL = "nemo-parakeet-tdt-0.6b-v2"
QUANTIZATION = "int8"
# Pinned snapshot installed by .agents/setup; never downloaded implicitly here.
MODEL_REPO = "istupakov/parakeet-tdt-0.6b-v2-onnx"
MODEL_REVISION = "adf8a747f5575a5305f17542fba5c695b2adea18"  # tag onnx-asr-v0.13; see .agents/setup
MODEL_SNAPSHOT = Path(os.environ.get("EQB_PARAKEET_MODEL") or Path.home() / ".cache/huggingface/hub"
                      / ("models--" + MODEL_REPO.replace("/", "--")) / "snapshots" / MODEL_REVISION)
SAMPLE_RATE = 16000
CHUNK_TARGET = 30.0
CHUNK_MAX = 90.0
SILENCE_DB = -35
SILENCE_MIN = 0.3


def digest(file):
    h = hashlib.sha256()
    with open(file, "rb") as stream:
        for block in iter(lambda: stream.read(1 << 20), b""):
            h.update(block)
    return "sha256:" + h.hexdigest()


def silences(pcm, duration):
    proc = subprocess.run(["ffmpeg", "-nostdin", "-hide_banner", "-i", str(pcm), "-af",
                           f"silencedetect=noise={SILENCE_DB}dB:d={SILENCE_MIN}", "-f", "null", "-"],
                          capture_output=True, text=True, check=True)
    spans, start = [], None
    for kind, value in re.findall(r"silence_(start|end): *(-?[\d.]+)", proc.stderr):
        if kind == "start":
            start = max(0.0, float(value))
        elif start is not None:
            spans.append((start, min(duration, float(value))))
            start = None
    return spans


def chunks(duration, pauses):
    """Cut at silence midpoints: past CHUNK_TARGET take the next pause, never exceed CHUNK_MAX."""
    cuts, begin = [], 0.0
    mids = [(a + b) / 2 for a, b in pauses if 0 < (a + b) / 2 < duration]
    while duration - begin > CHUNK_MAX:
        inside = [m for m in mids if begin + CHUNK_TARGET <= m <= begin + CHUNK_MAX]
        if inside:
            end = inside[0]
        else:
            earlier = [m for m in mids if begin + 1 < m < begin + CHUNK_TARGET]
            end = earlier[-1] if earlier else begin + CHUNK_MAX
        cuts.append((begin, end))
        begin = end
    cuts.append((begin, duration))
    return cuts


def load_model():
    import onnx_asr
    if not (MODEL_SNAPSHOT / f"encoder-model.{QUANTIZATION}.onnx").is_file():
        raise RuntimeError(f"PARAKEET_MODEL_MISSING: {MODEL_SNAPSHOT} (run .agents/setup --import-tools-only)")
    model = onnx_asr.load_model(MODEL, MODEL_SNAPSHOT, quantization=QUANTIZATION)
    asr = model.asr
    original = asr._decoding
    if not hasattr(asr, "_decode") or not hasattr(asr, "_create_state"):
        raise RuntimeError("PARAKEET_ADAPTER_UNSUPPORTED: onnx-asr transducer internals changed")

    # Same greedy loop as onnx-asr 0.12 _AsrWithTransducerDecoding._decoding, also
    # recording each emitted token's TDT duration (frames).
    def decoding(encoder_out, encoder_out_lens, **kwargs):
        asr.last_steps = []
        for encodings, encodings_len in zip(encoder_out, encoder_out_lens, strict=True):
            prev_state = asr._create_state()
            tokens, stamps, steps = [], [], []
            t = emitted = 0
            while t < encodings_len:
                logits, step, state = asr._decode(tokens, prev_state, encodings[t])
                token = logits.argmax()
                if token != asr._blank_idx:
                    prev_state = state
                    tokens.append(int(token))
                    stamps.append(t)
                    steps.append(int(step))
                    emitted += 1
                if step > 0:
                    t += step
                    emitted = 0
                elif token == asr._blank_idx or emitted == asr._max_tokens_per_step:
                    t += 1
                    emitted = 0
            asr.last_steps.append(steps)
            yield tokens, stamps, None

    asr._decoding = decoding
    asr._original_decoding = original
    frame = asr.window_step * asr._subsampling_factor
    return model.with_timestamps(), asr, frame


def words_of(result, steps, frame, offset):
    words, current = [], None
    for token, start, step in zip(result.tokens, result.timestamps, steps, strict=True):
        end = start + max(step, 1) * frame
        if token.startswith(" ") or current is None:
            if current:
                words.append(current)
            current = {"text": token.strip(), "start": start, "end": end}
        else:
            current["text"] += token
            # A trailing punctuation token is often emitted in the following pause.
            if not re.fullmatch(r"[^\w']+", token):
                current["end"] = max(current["end"], end)
    if current:
        words.append(current)
    out = []
    for word in words:
        if not word["text"]:
            continue
        # Punctuation-only tokens attach to the previous word.
        if out and re.fullmatch(r"[^\w]+", word["text"]):
            out[-1]["text"] += word["text"]
            continue
        out.append({"text": word["text"], "start": round(offset + word["start"], 3),
                    "end": round(offset + word["end"], 3), "confidence": -1, "timing": "tdt_token_duration"})
    return out


def transcribe(pcm, duration):
    recognizer, asr, frame = load_model()
    with wave.open(str(pcm)) as stream:
        assert stream.getframerate() == SAMPLE_RATE and stream.getnchannels() == 1 and stream.getsampwidth() == 2
        samples = np.frombuffer(stream.readframes(stream.getnframes()), dtype=np.int16).astype(np.float32) / 32768
    segments, plan = [], chunks(duration, silences(pcm, duration))
    for begin, end in plan:
        piece = samples[int(begin * SAMPLE_RATE):int(end * SAMPLE_RATE)]
        if len(piece) < SAMPLE_RATE // 10:
            continue
        result = recognizer.recognize(piece, sample_rate=SAMPLE_RATE)
        runs = words_of(result, asr.last_steps[0], frame, begin)
        if not runs:
            continue
        segments.append({"text": result.text.strip(), "start": runs[0]["start"], "end": runs[-1]["end"],
                         "chunk": {"start": round(begin, 3), "end": round(end, 3)}, "runs": runs})
    return segments, plan


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("audio", type=Path)
    parser.add_argument("output", type=Path, help="Attempt parent directory; never replaces old attempts")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    if shutil.disk_usage(args.output).free < 8_000_000_000:
        raise RuntimeError("LISTENING_DISK_PAUSE: less than 8 GB available")
    attempt = args.output / (time.strftime("attempt-%Y%m%dT%H%M%S") + "-" + uuid.uuid4().hex[:8])
    attempt.mkdir()
    audio_hash = digest(args.audio)
    import importlib.metadata as meta
    record = {"attempt": attempt.name,
              "engine": {"name": "Parakeet TDT/onnx-asr", "model": MODEL, "modelVersion": f"{MODEL_REPO}@{MODEL_REVISION}",
                         "modelSnapshot": str(MODEL_SNAPSHOT),
                         "modelSha256": digest(MODEL_SNAPSHOT / f"encoder-model.{QUANTIZATION}.onnx"),
                         "runtime": {"onnx-asr": meta.version("onnx-asr"), "onnxruntime": meta.version("onnxruntime")},
                         "requestedLocale": "en", "actualLocale": "en", "computeType": QUANTIZATION,
                         "apiOptions": {"chunkTargetSeconds": CHUNK_TARGET, "chunkMaxSeconds": CHUNK_MAX,
                                        "silenceDb": SILENCE_DB, "silenceMinSeconds": SILENCE_MIN}},
              "platform": {"system": platform.system(), "architecture": platform.machine()},
              "adapterSha256": {"python": digest(Path(__file__).resolve())},
              "audioSha256": audio_hash, "pcm": {"sampleRate": SAMPLE_RATE, "channels": 1,
              "encoding": "signed_16_bit_little_endian", "cropOffsetSeconds": 0},
              "startSeconds": 0, "result": {"segments": []}}
    started = time.monotonic()
    try:
        record["endSeconds"] = float(subprocess.check_output(["ffprobe", "-v", "error",
            "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", str(args.audio)]))
        pcm = attempt / "playback-16000-mono.wav"
        # Decode the full recording before resampling: one continuous PCM clock.
        subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-i", str(args.audio), "-map", "0:a:0",
                        "-ac", "1", "-ar", str(SAMPLE_RATE), "-c:a", "pcm_s16le", str(pcm)], check=True)
        record["pcm"]["sha256"] = digest(pcm)
        segments, plan = transcribe(pcm, record["endSeconds"])
        record["result"]["segments"] = segments
        record["chunks"] = [{"start": round(a, 3), "end": round(b, 3)} for a, b in plan]
        record["elapsedSeconds"] = time.monotonic() - started
        if digest(args.audio) != audio_hash:
            raise RuntimeError("LISTENING_INPUT_CHANGED")
    except Exception as error:
        record["error"] = f"{type(error).__name__}: {error}"
    record["totalElapsedSeconds"] = time.monotonic() - started
    with (attempt / "evidence.json").open("x") as stream:
        json.dump(record, stream, ensure_ascii=False, indent=2)
    # This pointer is never used without validating the bound audio hash.
    pointer = {"evidence": str((attempt / "evidence.json").resolve()), "attempt": attempt.name,
               "error": record.get("error"), "audioSha256": audio_hash}
    temporary = args.output / f"completed-{uuid.uuid4().hex}.json"
    temporary.write_text(json.dumps(pointer, indent=2))
    temporary.replace(args.output / "completed.json")
    print(json.dumps(pointer), flush=True)


if __name__ == "__main__":
    main()
