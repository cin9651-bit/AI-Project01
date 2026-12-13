import os
os.environ["COQUI_TOS_AGREED"] = "1"

import re
import subprocess
from TTS.api import TTS
import torch

device = "mps" if torch.backends.mps.is_available() else "cpu"
print("device:", device)

tts = TTS("tts_models/multilingual/multi-dataset/xtts_v2").to(device)

SPEAKER_WAV = "/Users/victor/Downloads/AI Project01/聲音.mp3"

with open("chapters/ch01.txt", encoding="utf-8") as f:
    content = f.read()

paragraphs = [p.strip() for p in content.split("\n") if p.strip()]

def split_sentences(paragraph):
    parts = re.split(r'(?<=[。！？])', paragraph)
    return [p.strip() for p in parts if p.strip()]

out_dir = "output/parts_clone_ch01"
os.makedirs(out_dir, exist_ok=True)

idx = 0
part_files = []
total_paragraphs = len(paragraphs)
for pi, para in enumerate(paragraphs):
    for sent in split_sentences(para):
        out_path = os.path.join(out_dir, f"{idx:05d}.wav")
        tts.tts_to_file(
            text=sent,
            speaker_wav=SPEAKER_WAV,
            language="zh-cn",
            file_path=out_path,
        )
        part_files.append(out_path)
        idx += 1
    print(f"paragraph {pi+1}/{total_paragraphs} done, sentences so far: {idx}", flush=True)

# build concat list with short silence between sentences
silence_path = os.path.join(out_dir, "silence.wav")
subprocess.run([
    "ffmpeg", "-y", "-loglevel", "error",
    "-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono",
    "-t", "0.35", silence_path
], check=True)

concat_list = os.path.join(out_dir, "concat.txt")
with open(concat_list, "w", encoding="utf-8") as f:
    for p in part_files:
        f.write(f"file '{os.path.abspath(p)}'\n")
        f.write(f"file '{os.path.abspath(silence_path)}'\n")

print(concat_list)
print(f"TOTAL_SENTENCES={idx}")
