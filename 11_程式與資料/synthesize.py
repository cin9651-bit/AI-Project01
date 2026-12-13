import asyncio
import sys
import os
import edge_tts

VOICE = "zh-TW-YunJheNeural"

async def synth_chunk(text, out_path):
    communicate = edge_tts.Communicate(text, VOICE)
    await communicate.save(out_path)

async def main(txt_path, out_dir, out_name):
    with open(txt_path, encoding="utf-8") as f:
        content = f.read()

    paragraphs = [p.strip() for p in content.split("\n") if p.strip()]

    os.makedirs(out_dir, exist_ok=True)
    parts_dir = os.path.join(out_dir, "parts_" + out_name)
    os.makedirs(parts_dir, exist_ok=True)

    part_files = []
    for i, para in enumerate(paragraphs):
        part_path = os.path.join(parts_dir, f"{i:04d}.mp3")
        for attempt in range(3):
            try:
                await synth_chunk(para, part_path)
                break
            except Exception as e:
                print(f"  retry {attempt+1} for paragraph {i}: {e}", file=sys.stderr)
                await asyncio.sleep(1)
        else:
            raise RuntimeError(f"Failed paragraph {i}")
        part_files.append(part_path)
        print(f"done {i+1}/{len(paragraphs)}")

    # write concat list for ffmpeg
    concat_list = os.path.join(parts_dir, "concat.txt")
    with open(concat_list, "w", encoding="utf-8") as f:
        for p in part_files:
            f.write(f"file '{os.path.abspath(p)}'\n")

    print(concat_list)

if __name__ == "__main__":
    txt_path, out_dir, out_name = sys.argv[1], sys.argv[2], sys.argv[3]
    asyncio.run(main(txt_path, out_dir, out_name))
