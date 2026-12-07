#!/usr/bin/env python3
"""Word-timed transcripts of short listening clips for the transcript check.

usage: transcribe-listening-clips.py --engine parakeet|whisper-turbo <clips-dir> <output.json>

Every <key>.wav (16 kHz mono) in clips-dir becomes {key: [{text, start, end}, ...]},
times relative to the clip. Models load only from pinned local snapshots.
"""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import wave

import numpy as np

HERE = Path(__file__).resolve().parent
WHISPER_TURBO = Path(os.environ.get("EQB_ASR_MODEL") or Path.home() / ".cache/huggingface/hub"
                     / "models--mobiuslabsgmbh--faster-whisper-large-v3-turbo/snapshots/0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf")


def samples(file):
    with wave.open(str(file)) as stream:
        assert stream.getframerate() == 16000 and stream.getnchannels() == 1 and stream.getsampwidth() == 2
        return np.frombuffer(stream.readframes(stream.getnframes()), dtype=np.int16).astype(np.float32) / 32768


def parakeet(clips):
    spec = importlib.util.spec_from_file_location("eqb_parakeet", HERE / "transcribe-listening-parakeet.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    recognizer, asr, frame = module.load_model()
    out = {}
    for clip in clips:
        result = recognizer.recognize(samples(clip), sample_rate=16000)
        out[clip.stem] = [{"text": w["text"], "start": w["start"], "end": w["end"]}
                          for w in module.words_of(result, asr.last_steps[0], frame, 0.0)]
    return out


def whisper_turbo(clips):
    from faster_whisper import WhisperModel
    if not (WHISPER_TURBO / "model.bin").is_file():
        raise RuntimeError(f"WHISPER_TURBO_MODEL_MISSING: {WHISPER_TURBO} (run .agents/setup --import-tools-only)")
    model = WhisperModel(str(WHISPER_TURBO), device="cpu", compute_type="int8", cpu_threads=4)
    out = {}
    for clip in clips:
        segments, _ = model.transcribe(samples(clip), language="en", beam_size=5, temperature=0,
                                       condition_on_previous_text=False, vad_filter=False, word_timestamps=True)
        out[clip.stem] = [{"text": w.word.strip(), "start": round(w.start, 3), "end": round(w.end, 3)}
                          for segment in segments for w in (segment.words or []) if w.word.strip()]
    return out


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", required=True, choices=["parakeet", "whisper-turbo"])
    parser.add_argument("clips", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    clips = sorted(args.clips.glob("*.wav"))
    if not clips:
        raise SystemExit("no clips")
    result = (parakeet if args.engine == "parakeet" else whisper_turbo)(clips)
    args.output.write_text(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
