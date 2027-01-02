# Says a text in Bangla with a free voice on this computer: speak.py <text file> <sound file>. Started by speak.js through uv.
import sys, wave
from huggingface_hub import hf_hub_download
from piper import PiperVoice

NAME = "bn/bn_BD/google/medium/bn_BD-google-medium.onnx"  # 77 MB, fetched once


def get(name):
    try:
        return hf_hub_download("rhasspy/piper-voices", name, local_files_only=True)  # also without internet
    except Exception:
        return hf_hub_download("rhasspy/piper-voices", name)


text = open(sys.argv[1], encoding="utf-8").read()
get(NAME + ".json")
with wave.open(sys.argv[2], "wb") as sound:
    PiperVoice.load(get(NAME)).synthesize_wav(text, sound)
print("DROPS:ok")
