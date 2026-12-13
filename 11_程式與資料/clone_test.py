import os
os.environ["COQUI_TOS_AGREED"] = "1"

from TTS.api import TTS
import torch

device = "mps" if torch.backends.mps.is_available() else "cpu"
print("device:", device)

tts = TTS("tts_models/multilingual/multi-dataset/xtts_v2").to(device)

tts.tts_to_file(
    text="這是一段語音克隆測試，用來確認音色像不像我自己的聲音。",
    speaker_wav="/Users/victor/Downloads/AI Project01/聲音.mp3",
    language="zh-cn",
    file_path="output/clone_test.wav",
)
print("done")
