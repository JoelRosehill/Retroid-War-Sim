"""Build a 24-second vertical Retroid War Sim explainer from real /live footage."""

from __future__ import annotations

import argparse
import math
import random
import struct
import subprocess
import wave
from pathlib import Path

import imageio_ffmpeg


ROOT = Path(__file__).resolve().parents[2]
ART = ROOT / ".art" / "game-explainer"
FONT_HEAD = "C\\:/Windows/Fonts/impact.ttf"
FONT_UI = "C\\:/Windows/Fonts/consolab.ttf"
SAMPLE_RATE = 48_000
DURATION = 24.0


def envelope(t: float, start: float, attack: float, hold: float, release: float) -> float:
    at = t - start
    if at < 0 or at >= attack + hold + release:
        return 0.0
    if at < attack:
        return at / max(attack, 1e-6)
    if at < attack + hold:
        return 1.0
    return 1.0 - (at - attack - hold) / max(release, 1e-6)


def make_soundtrack(path: Path) -> None:
    """Make a restrained original pulse/SFX bed to sit beneath voice and music."""
    rng = random.Random(0x525453)
    count = int(DURATION * SAMPLE_RATE)
    left = [0.0] * count
    right = [0.0] * count
    cue_times = (0.0, 2.4, 6.0, 10.0, 14.0, 18.0, 21.0)
    for i in range(count):
        t = i / SAMPLE_RATE
        pulse = 0.0
        beat = t % 0.5
        if beat < 0.12:
            pulse = 0.055 * math.exp(-28.0 * beat) * math.sin(math.tau * 72.0 * beat)
        drone = 0.022 * math.sin(math.tau * 48.0 * t)
        drone += 0.010 * math.sin(math.tau * 96.0 * t + math.sin(t * 0.4))
        tick = 0.0
        for cue in cue_times:
            dt = t - cue
            if 0.0 <= dt < 0.2:
                tick += 0.10 * math.exp(-22.0 * dt) * math.sin(math.tau * 165.0 * dt)
        # Mechanical texture, deliberately sparse so it never fights the narration.
        mech = 0.0
        if int(t * 4.0) != int((t - 1 / SAMPLE_RATE) * 4.0) and rng.random() < 0.42:
            mech = rng.uniform(-0.035, 0.035)
        mono = drone + pulse + tick + mech
        pan = 0.05 * math.sin(math.tau * 0.11 * t)
        left[i] = mono * (1.0 - pan)
        right[i] = mono * (1.0 + pan)

    peak = max(max(abs(v) for v in left), max(abs(v) for v in right), 1e-6)
    gain = min(1.0, 0.82 / peak)
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as out:
        out.setnchannels(2)
        out.setsampwidth(2)
        out.setframerate(SAMPLE_RATE)
        frames = bytearray()
        for l_value, r_value in zip(left, right):
            frames.extend(struct.pack(
                "<hh",
                int(max(-1.0, min(1.0, l_value * gain)) * 32767),
                int(max(-1.0, min(1.0, r_value * gain)) * 32767),
            ))
        out.writeframes(frames)


def box(enable: str, x: int, y: int, w: int, h: int, color: str, thickness: str = "fill") -> str:
    return f"drawbox=x={x}:y={y}:w={w}:h={h}:color={color}:t={thickness}:enable='{enable}'"


def text_filter(
    text: str,
    enable: str,
    y: int,
    size: int,
    color: str = "white",
    font: str = FONT_HEAD,
    border: int = 5,
    x: str = "(w-text_w)/2",
    box_color: str | None = None,
) -> str:
    options = [
        f"drawtext=fontfile='{font}'",
        f"text='{text}'",
        f"fontsize={size}",
        f"fontcolor={color}",
        f"borderw={border}",
        "bordercolor=black@0.94",
        f"x={x}",
        f"y={y}",
        "fix_bounds=1",
        f"enable='{enable}'",
    ]
    if box_color:
        options.extend(("box=1", f"boxcolor={box_color}", "boxborderw=18"))
    return ":".join(options)


def build_video(source: Path, output: Path, bed: Path, music: Path) -> None:
    tts = [ART / "tts" / f"{index:02d}.mp3" for index in range(1, 8)]
    for required in (source, bed, music, *tts):
        if not required.exists():
            raise FileNotFoundError(required)

    # Eight moments from one real authoritative match. The original /live camera chose
    # the subjects; cuts only compress the waiting between its best decisions.
    clips = (
        (0.0, 2.4, "battle"),
        (6.1, 9.7, "armies"),
        (14.7, 17.8, "colossus-a"),
        (19.8, 23.2, "colossus-b"),
        (29.7, 33.3, "capital-a"),
        (35.4, 39.0, "capital-b"),
        (41.0, 43.8, "capital-c"),
        (50.4, 51.9, "skybridge"),
    )
    filters: list[str] = []
    labels: list[str] = []
    for index, (start, end, label) in enumerate(clips):
        out_label = f"clip{index}"
        filters.append(
            f"[0:v]trim=start={start}:end={end},setpts=PTS-STARTPTS,fps=30[{out_label}]"
        )
        labels.append(f"[{out_label}]")
    filters.append(
        "".join(labels)
        + f"concat=n={len(labels)}:v=1:a=0,trim=duration={DURATION},setpts=PTS-STARTPTS,"
        "scale=1080:1920:flags=neighbor,"
        "eq=saturation=1.13:contrast=1.045:brightness=0.012,"
        "unsharp=5:5:0.24:5:5:0,vignette=PI/14[vbase]"
    )

    overlays = [
        # Persistent broadcast identity and authenticity flag.
        box("between(t,0,24)", 28, 28, 410, 58, "black@0.80"),
        box("between(t,0,24)", 28, 28, 410, 58, "0x66D9FF@0.90", "3"),
        text_filter("RETROID // WHAT IS THIS?", "between(t,0,24)", 39, 27, "0x8BE5FF", FONT_UI, 2, "50"),
        box("between(t,0,24)", 776, 28, 278, 58, "black@0.80"),
        box("between(t,0,24)", 776, 28, 278, 58, "white@0.70", "2"),
        text_filter("ACTUAL GAMEPLAY", "between(t,0,24)", 40, 24, "white", FONT_UI, 2, "798"),

        # Cold-open hook. It clears quickly so the game gets the screen.
        box("between(t,0.00,2.35)", 58, 530, 964, 340, "black@0.78"),
        box("between(t,0.00,2.35)", 58, 530, 964, 340, "0x66D9FF@0.96", "5"),
        text_filter("AN RTS THAT", "between(t,0.00,2.35)", 588, 102, "white", FONT_HEAD, 7),
        text_filter("PLAYS ITSELF?", "between(t,0.00,2.35)", 694, 126, "0x8BE5FF", FONT_HEAD, 8),

        # Chapter tags support comprehension when the video is watched muted.
        text_filter("2 AI COMMANDERS", "between(t,2.40,6.00)", 260, 51, "0x8BE5FF", FONT_UI, 3, "54", "black@0.72"),
        text_filter("NO PLAYER ORDERS", "between(t,6.00,10.00)", 260, 51, "0x8BE5FF", FONT_UI, 3, "54", "black@0.72"),
        text_filter("VIEWERS JOIN THE WAR", "between(t,10.00,14.00)", 260, 49, "0xFFD04A", FONT_UI, 3, "54", "black@0.72"),
        text_filter("LASER COLOSSI", "between(t,14.00,17.90)", 260, 55, "0xFFD04A", FONT_UI, 3, "54", "black@0.72"),
        text_filter("CAPITAL SHIPS", "between(t,17.90,21.00)", 260, 55, "0xFFD04A", FONT_UI, 3, "54", "black@0.72"),
        text_filter("FULL-SCALE OPERATIONS", "between(t,21.00,24.00)", 260, 47, "0xFFD04A", FONT_UI, 3, "54", "black@0.72"),

        # Burned-in narration captions, inside the TikTok-safe lower band.
        text_filter("THIS IS RETROID WAR SIM.", "between(t,0.18,2.36)", 1500, 44, "white", FONT_UI, 3, "(w-text_w)/2", "black@0.80"),
        text_filter("TWO AI COMMANDERS BUILD, RESEARCH,", "between(t,2.42,5.96)", 1472, 38, "white", FONT_UI, 3, "(w-text_w)/2", "black@0.80"),
        text_filter("AND FIGHT ONE SHARED WAR.", "between(t,2.42,5.96)", 1528, 38, "white", FONT_UI, 3, "(w-text_w)/2", "black@0.80"),
        text_filter("THE ARMIES CHOOSE TARGETS, STRATEGIES,", "between(t,6.05,9.98)", 1472, 36, "white", FONT_UI, 3, "(w-text_w)/2", "black@0.80"),
        text_filter("AND ADAPT ON THEIR OWN.", "between(t,6.05,9.98)", 1528, 38, "white", FONT_UI, 3, "(w-text_w)/2", "black@0.80"),
        text_filter("VIEWERS JOIN EITHER SIDE", "between(t,10.05,13.96)", 1472, 40, "white", FONT_UI, 3, "(w-text_w)/2", "black@0.80"),
        text_filter("AND DROP REAL GIFTS INTO BATTLE.", "between(t,10.05,13.96)", 1528, 38, "white", FONT_UI, 3, "(w-text_w)/2", "black@0.80"),
        text_filter("LASER COLOSSI. CAPITAL SHIPS.", "between(t,14.05,17.96)", 1472, 39, "white", FONT_UI, 3, "(w-text_w)/2", "black@0.80"),
        text_filter("FULL-SCALE AIR INVASIONS.", "between(t,14.05,17.96)", 1528, 40, "white", FONT_UI, 3, "(w-text_w)/2", "black@0.80"),
        text_filter("EVERY GIFT CAN FIGHT, DIE,", "between(t,18.04,20.94)", 1472, 40, "white", FONT_UI, 3, "(w-text_w)/2", "black@0.80"),
        text_filter("AND CHANGE THE MAP.", "between(t,18.04,20.94)", 1528, 42, "white", FONT_UI, 3, "(w-text_w)/2", "black@0.80"),

        # Closing CTA stays high enough to avoid TikTok controls and captions.
        box("between(t,21.00,24.00)", 58, 585, 964, 410, "black@0.84"),
        box("between(t,21.00,24.00)", 58, 585, 964, 410, "0x66D9FF@0.96", "5"),
        text_filter("NO TWO WARS", "between(t,21.00,24.00)", 650, 86, "white", FONT_HEAD, 6),
        text_filter("PLAY THE SAME.", "between(t,21.00,24.00)", 744, 96, "0x8BE5FF", FONT_HEAD, 7),
        text_filter("WHICH SIDE ARE YOU JOINING?", "between(t,21.00,24.00)", 894, 36, "white", FONT_UI, 3),
    ]
    filters.append("[vbase]" + ",".join(overlays) + "[vout]")

    # Rude Buster is user-supplied. It remains an energetic background, while the
    # original bed supplies edit hits and TTS stays firmly in front.
    filters.append(
        f"[1:a]atrim=duration={DURATION},aresample=48000,volume=0.42[bed]"
    )
    filters.append(
        f"[2:a]atrim=start=0.35:duration={DURATION},asetpts=PTS-STARTPTS,"
        "aresample=48000,volume=0.17,afade=t=in:st=0:d=0.25,"
        "afade=t=out:st=23.2:d=0.8[music]"
    )
    delays = (180, 2420, 6050, 10050, 14050, 18420, 21180)
    # Edge's expressive pauses are attractive but too long for this tight edit. These
    # per-line rates keep the voice natural while guaranteeing that adjacent lines do
    # not talk over one another.
    voice_rates = (1.10, 1.65, 1.38, 1.25, 1.30, 1.40, 1.50)
    voice_labels: list[str] = []
    for input_index, (delay, rate) in enumerate(zip(delays, voice_rates), start=3):
        label = f"voice{input_index}"
        filters.append(
            f"[{input_index}:a]aresample=48000,atempo={rate:.2f},"
            f"volume=1.36,adelay={delay}|{delay}[{label}]"
        )
        voice_labels.append(f"[{label}]")
    filters.append(
        "[bed][music]" + "".join(voice_labels)
        + "amix=inputs=9:duration=longest:dropout_transition=0,"
        f"atrim=duration={DURATION},alimiter=limit=0.94,"
        "loudnorm=I=-14:LRA=7:TP=-1.5[aout]"
    )

    ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    command = [ffmpeg, "-y", "-hide_banner", "-i", str(source), "-i", str(bed), "-i", str(music)]
    for clip in tts:
        command.extend(("-i", str(clip)))
    command.extend((
        "-filter_complex", ";".join(filters),
        "-map", "[vout]", "-map", "[aout]",
        "-r", "30", "-t", str(DURATION),
        "-c:v", "libx264", "-preset", "slow", "-crf", "16",
        "-pix_fmt", "yuv420p", "-profile:v", "high", "-level", "4.2",
        "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
        "-movflags", "+faststart", str(output),
    ))
    subprocess.run(command, cwd=ROOT, check=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, default=ART / "raw-showcase.webm")
    parser.add_argument("--music", type=Path, default=Path.home() / "Downloads" / "Rude Buster.mp3")
    parser.add_argument("--output", type=Path, default=ART / "retroid-what-is-this-24s.mp4")
    args = parser.parse_args()
    source = args.source.resolve()
    output = args.output.resolve()
    bed = ART / "original-explainer-bed.wav"
    output.parent.mkdir(parents=True, exist_ok=True)
    make_soundtrack(bed)
    build_video(source, output, bed, args.music.resolve())


if __name__ == "__main__":
    main()
