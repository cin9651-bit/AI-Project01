import os
os.environ["COQUI_TOS_AGREED"] = "1"

from TTS.api import TTS
import torch

device = "mps" if torch.backends.mps.is_available() else "cpu"

tts = TTS("tts_models/multilingual/multi-dataset/xtts_v2").to(device)

tts.tts_to_file(
    text="今天晚上風很輕，星星靜靜地掛在天上。來，把眼睛閉上，我慢慢地說給你聽這個故事。",
    speaker_wav=[
        "ref_clips/clip1.wav",
        "ref_clips/clip2.wav",
        "ref_clips/clip3.wav",
    ],
    language="zh-cn",
    speed=1.0,
    temperature=0.45,
    repetition_penalty=5.0,
    file_path="output/clone_test3_raw.wav",
)
print("done")
