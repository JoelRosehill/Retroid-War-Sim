"""
The promo voiceover: one MP3 per line of voice.json, via Microsoft's neural voices.

    python tools/promo/voice.py --out tools/promo/out --followers 960 --goal 1000

Needs `pip install edge-tts`. Only the text of each line is sent to the speech
service. The editor (edit.js) reads the files back through the receiver, times
each cut around the length of its line, and mixes them over the music.

`{need}` in a line is replaced by goal - followers.
"""
import argparse
import asyncio
import json
from pathlib import Path

import edge_tts

HERE = Path(__file__).resolve().parent


async def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default=str(HERE / "out"))
    parser.add_argument("--followers", type=int, default=960)
    parser.add_argument("--goal", type=int, default=1000)
    parser.add_argument("--voice", help="override the voice in voice.json")
    args = parser.parse_args()

    script = json.loads((HERE / "voice.json").read_text(encoding="utf-8"))
    voice = args.voice or script["voice"]
    folder = Path(args.out) / "voice"
    folder.mkdir(parents=True, exist_ok=True)

    need = max(0, args.goal - args.followers)
    for name, line in script["lines"].items():
        text = line.replace("{need}", str(need))
        target = folder / f"{name}.mp3"
        await edge_tts.Communicate(text, voice, rate=script.get("rate", "+0%")).save(str(target))
        print(f"{name}: {text}")


if __name__ == "__main__":
    asyncio.run(main())
