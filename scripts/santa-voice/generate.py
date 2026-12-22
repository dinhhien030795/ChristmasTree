#!/usr/bin/env python3
"""Makes Santa's recorded riddle lines (src/assets/voice/*.mp3).

Uses Kokoro-82M (Apache-2.0) on this computer; nothing is sent to a service.

  python3 -m venv venv && venv/bin/pip install kokoro-onnx soundfile   # ffmpeg is needed too
  # kokoro-v1.0.onnx and voices-v1.0.bin: github.com/thewh1teagle/kokoro-onnx, release model-files-v1.0
  venv/bin/python scripts/santa-voice/generate.py <model-dir> <out-dir> [warm|jolly|british]
"""
import pathlib
import subprocess
import sys
import tempfile

import soundfile as sf
from kokoro_onnx import Kokoro

LINES = {
    "first-1": "Ho, ho, ho! ... I wear a crown, but I am no king.",
    "first-2": "I fly through the night, without a wing.",
    "first-3": "I work one night a year, when the sleigh bells ring.",
    "first-4": "Who could I be?",
    "final-1": "I'm not dressed in red, nor wrapped in gold,",
    "final-2": "I'm a little white secret, waiting to unfold.",
    "final-3": "Four equal sides, a tiny square,",
    "final-4": "A lovely surprise is waiting there.",
    "final-5": "Find me, and Christmas magic becomes real.",
}
# voice blend, speaking speed, pitch factor (lower = older and bigger), accent
STYLES = {
    "warm": ({"am_santa": 0.35, "am_fenrir": 0.35, "am_onyx": 0.30}, 0.92, 0.87, "en-us"),
    "jolly": ({"am_santa": 1.0}, 1.0, 0.96, "en-us"),
    "british": ({"am_santa": 0.5, "bm_george": 0.5}, 0.92, 0.93, "en-gb"),
}


def main() -> None:
    models, out = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
    blend, speed, pitch, lang = STYLES[sys.argv[3] if len(sys.argv) > 3 else "warm"]
    out.mkdir(parents=True, exist_ok=True)
    kokoro = Kokoro(str(models / "kokoro-v1.0.onnx"), str(models / "voices-v1.0.bin"))
    voice = sum(kokoro.get_voice_style(name) * weight for name, weight in blend.items())
    for name, text in LINES.items():
        samples, rate = kokoro.create(text, voice=voice, speed=speed, lang=lang)
        # lower the pitch together with the body of the voice, give most of the tempo back, then add
        # warmth, a little presence and a small room, and bring every line to the same loudness
        chain = ",".join([
            f"asetrate={int(rate * pitch)}", "aresample=44100", f"atempo={min(1.0, 0.96 / pitch):.3f}",
            "highpass=f=60", "equalizer=f=160:t=q:w=0.9:g=3", "equalizer=f=3200:t=q:w=1:g=1.5",
            "aecho=0.9:0.5:23|41:0.10|0.07", "silenceremove=start_periods=1:start_threshold=-50dB",
            "loudnorm=I=-17:TP=-2:LRA=7", "aresample=44100",
        ])
        with tempfile.NamedTemporaryFile(suffix=".wav") as raw:
            sf.write(raw.name, samples, rate)
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", raw.name, "-af", chain,
                            "-ac", "1", "-b:a", "80k", str(out / f"{name}.mp3")], check=True)
        print(name, text)


if __name__ == "__main__":
    main()
