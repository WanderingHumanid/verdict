"""Install Pocket TTS's English presets once, preserving custom recordings."""

import io
import os
import urllib.request
from pathlib import Path

import soundfile as sf

# Preset mapping from pocket_tts.utils.utils (Kyutai).
SPEAKERS = {"michael": 360, "eve": 361, "mary": 333, "paul": 259}
REVISION = "323332d33f997de8394f24a193e1a76df720e01a"


def main() -> None:
    model = os.getenv("POCKET_TTS_DIR") or "models/sherpa-onnx-pocket-tts-int8-2026-01-26"
    voices = Path(model) / "voices"
    voices.mkdir(parents=True, exist_ok=True)
    for name, speaker in SPEAKERS.items():
        path = voices / f"{name}.wav"
        if path.exists():
            print(f"Keeping {path}")
            continue
        url = f"https://huggingface.co/kyutai/tts-voices/resolve/{REVISION}/vctk/p{speaker}_023_enhanced.wav"
        with urllib.request.urlopen(url, timeout=45) as response:
            data = response.read()
        info = sf.info(io.BytesIO(data))
        if not info.frames or info.format != "WAV":
            raise ValueError(f"Invalid recording for {name}")
        with path.open("xb") as output:
            output.write(data)
        print(f"Installed {path} ({info.duration:.1f}s)")


if __name__ == "__main__":
    main()
