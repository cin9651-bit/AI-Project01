import asyncio
import sys
import os
import re
import edge_tts

VOICE = "zh-TW-YunJheNeural"

def split_sentences(paragraph):
    # split keeping punctuation attached
    parts = re.split(r'(?<=[。！？])', paragraph)
    return [p.strip() for p in parts if p.strip()]

def classify(sentence):
    is_dialogue = sentence.startswith(("「", "『", '"'))
    is_exclaim = sentence.endswith("！")
    is_question = sentence.endswith("？")

    rate = 0
    pitch = 0
    if is_dialogue:
        rate += 4
        pitch += 15
    if is_exclaim:
        rate += 12
        pitch += 25
    if is_question:
        pitch += 18
        rate -= 3
    if not is_dialogue and not is_exclaim and not is_question:
        rate -= 2  # narration slightly slower/calmer

    return rate, pitch

async def synth(text, rate, pitch, out_path):
    rate_str = f"{rate:+d}%"
    pitch_str = f"{pitch:+d}Hz"
    communicate = edge_tts.Communicate(text, VOICE, rate=rate_str, pitch=pitch_str)
    await communicate.save(out_path)

async def main(txt_path, out_dir, out_name):
    with open(txt_path, encoding="utf-8") as f:
        content = f.read()

    paragraphs = [p.strip() for p in content.split("\n") if p.strip()]

    parts_dir = os.path.join(out_dir, "parts_expr_" + out_name)
    os.makedirs(parts_dir, exist_ok=True)

    idx = 0
    part_files = []
    for para in paragraphs:
        for sent in split_sentences(para):
            rate, pitch = classify(sent)
            out_path = os.path.join(parts_dir, f"{idx:05d}.mp3")
            for attempt in range(3):
                try:
                    await synth(sent, rate, pitch, out_path)
                    break
                except Exception as e:
                    print(f"retry {attempt+1} idx {idx}: {e}", file=sys.stderr)
                    await asyncio.sleep(1)
            else:
                raise RuntimeError(f"failed idx {idx}")
            part_files.append(out_path)
            idx += 1
        print(f"paragraph done, total sentences so far: {idx}")

    concat_list = os.path.join(parts_dir, "concat.txt")
    with open(concat_list, "w", encoding="utf-8") as f:
        for p in part_files:
            f.write(f"file '{os.path.abspath(p)}'\n")
    print(concat_list)

if __name__ == "__main__":
    txt_path, out_dir, out_name = sys.argv[1], sys.argv[2], sys.argv[3]
    asyncio.run(main(txt_path, out_dir, out_name))
