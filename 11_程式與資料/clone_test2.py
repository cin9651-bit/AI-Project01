import os
os.environ["COQUI_TOS_AGREED"] = "1"

from TTS.api import TTS
import torch

device = "mps" if torch.backends.mps.is_available() else "cpu"

tts = TTS("tts_models/multilingual/multi-dataset/xtts_v2").to(device)

tts.tts_to_file(
    text="這是第二次語音克隆測試，這次用了三段不同時間點的錄音片段，看看音色有沒有比較接近。",
    speaker_wav=[
        "ref_clips/clip1.wav",
        "ref_clips/clip2.wav",
        "ref_clips/clip3.wav",
    ],
    language="zh-cn",
    file_path="output/clone_test2.wav",
)
print("done")
