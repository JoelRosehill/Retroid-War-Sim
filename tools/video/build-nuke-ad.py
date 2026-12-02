"""Build the 18-second vertical NUKE advertisement from a real /live capture."""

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
ART = ROOT / ".art" / "nuke-ad"
FONT_HEAD = "C\\:/Windows/Fonts/impact.ttf"
FONT_UI = "C\\:/Windows/Fonts/consolab.ttf"
SAMPLE_RATE = 48_000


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
    """Write an original synth/SFX bed; no stock or copyrighted audio is used."""
    rng = random.Random(0x4E554B45)
    seconds = 18.0
    count = int(seconds * SAMPLE_RATE)
    left = [0.0] * count
    right = [0.0] * count

    geiger = []
    at = 11.0
    while at < seconds:
        at += rng.expovariate(7.0)
        if at < seconds:
            geiger.append(int(at * SAMPLE_RATE))

    cue_times = (0.0, 0.70, 2.0, 5.0, 11.0, 15.0)
    siren_phase = 0.0
    riser_phase = 0.0
    for i in range(count):
        t = i / SAMPLE_RATE
        # Low, restrained trailer bed. A second harmonic keeps it audible on phones.
        drone = 0.042 * math.sin(math.tau * 46.0 * t)
        drone += 0.018 * math.sin(math.tau * 92.0 * t + 0.35 * math.sin(t * 0.7))
        drone *= 0.82 + 0.18 * math.sin(math.tau * 0.22 * t)

        # Reverse-tape rise during the explicit rewind beat.
        rewind_env = envelope(t, 2.0, 0.15, 2.55, 0.30)
        rewind_noise = (rng.random() * 2.0 - 1.0) * 0.035 * rewind_env * ((t - 2.0) / 3.0)
        rewind_tone = 0.028 * rewind_env * math.sin(math.tau * (760.0 - (t - 2.0) * 180.0) * t)

        # A period-correct two-tone alarm under the descent.
        siren = 0.0
        if 5.0 <= t < 9.85:
            freq = 590.0 if int((t - 5.0) * 2.0) % 2 == 0 else 790.0
            siren_phase += math.tau * freq / SAMPLE_RATE
            siren = 0.027 * math.sin(siren_phase)

        # Continuous upward pressure into impact.
        riser = 0.0
        if 5.0 <= t < 10.25:
            x = (t - 5.0) / 5.25
            freq = 95.0 + 500.0 * x * x
            riser_phase += math.tau * freq / SAMPLE_RATE
            riser = (0.014 + 0.050 * x * x) * math.sin(riser_phase)

        # One hard, deep impact — no strobing or repeated blast.
        boom = 0.0
        dt = t - 10.25
        if 0.0 <= dt < 2.3:
            boom = 0.34 * math.exp(-1.85 * dt) * math.sin(math.tau * (49.0 - 8.0 * dt) * dt)
            boom += (rng.random() * 2.0 - 1.0) * 0.20 * math.exp(-8.0 * dt)

        # Short interface hits make each edit land without becoming a beat track.
        hit = 0.0
        for cue in cue_times:
            cue_dt = t - cue
            if 0.0 <= cue_dt < 0.18:
                hit += 0.11 * math.exp(-24.0 * cue_dt) * math.sin(math.tau * 118.0 * cue_dt)

        # Sparse radiation-counter clicks across the dead-world section.
        clicks = 0.0
        for click in geiger:
            d = i - click
            if 0 <= d < 58:
                clicks += (rng.random() * 2.0 - 1.0) * (0.16 * (1.0 - d / 58.0))

        mono = drone + rewind_noise + rewind_tone + siren + riser + boom + hit + clicks
        # Tiny whole-bed stereo movement; dialogue remains mono and centred in the final mix.
        pan = 0.06 * math.sin(math.tau * 0.13 * t)
        left[i] = mono * (1.0 - pan)
        right[i] = mono * (1.0 + pan)

    peak = max(max(abs(v) for v in left), max(abs(v) for v in right), 1e-6)
    gain = min(1.0, 0.86 / peak)
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as out:
        out.setnchannels(2)
        out.setsampwidth(2)
        out.setframerate(SAMPLE_RATE)
        frames = bytearray()
        for l_value, r_value in zip(left, right):
            l_pcm = int(max(-1.0, min(1.0, l_value * gain)) * 32767)
            r_pcm = int(max(-1.0, min(1.0, r_value * gain)) * 32767)
            frames.extend(struct.pack("<hh", l_pcm, r_pcm))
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
        "bordercolor=black@0.92",
        f"x={x}",
        f"y={y}",
        "fix_bounds=1",
        f"enable='{enable}'",
    ]
    if box_color:
        options.extend(("box=1", f"boxcolor={box_color}", "boxborderw=18"))
    return ":".join(options)


def build_video(source: Path, output: Path, soundtrack: Path) -> None:
    tts = [ART / "tts" / f"{index:02d}.mp3" for index in range(1, 7)]
    for required in (source, soundtrack, *tts):
        if not required.exists():
            raise FileNotFoundError(required)

    # Seven editorial beats, cut from the actual authoritative event capture.
    filters = [
        "[0:v]trim=start=14.2:end=14.9,setpts=PTS-STARTPTS,fps=30[hook]",
        "[0:v]trim=start=14.9:end=16.2,setpts=PTS-STARTPTS,fps=30[title]",
        "[0:v]trim=start=0.2:end=10.4,reverse,setpts=(PTS-STARTPTS)/3.4,"
        "fps=30,noise=alls=8:allf=t,chromashift=cbh=3:crh=-3[rewind]",
        "[0:v]trim=start=0:end=12,setpts=(PTS-STARTPTS)/2,fps=30[descent]",
        "[0:v]trim=start=29.5:end=32,setpts=PTS-STARTPTS,fps=30[dead]",
        "[0:v]trim=start=35.3:end=36.8,setpts=PTS-STARTPTS,fps=30[result]",
        "[0:v]trim=start=31:end=34,setpts=PTS-STARTPTS,fps=30[question]",
        "[hook][title][rewind][descent][dead][result][question]"
        "concat=n=7:v=1:a=0,trim=duration=18,setpts=PTS-STARTPTS,"
        "eq=saturation=1.14:contrast=1.045:brightness=0.012,"
        "unsharp=5:5:0.30:5:5:0,vignette=PI/11[vbase]",
    ]

    overlays = [
        # Persistent authenticity badges, kept above TikTok's right-side UI.
        box("between(t,0,18)", 26, 28, 330, 58, "black@0.78"),
        box("between(t,0,18)", 26, 28, 330, 58, "0xF6C64A@0.95", "3"),
        text_filter("RETROID // NUKE", "between(t,0,18)", 39, 27, "0xF6C64A", FONT_UI, 2, "48"),
        box("between(t,0,18)", 754, 28, 300, 58, "black@0.78"),
        box("between(t,0,18)", 754, 28, 300, 58, "white@0.72", "2"),
        text_filter("ACTUAL GAMEPLAY", "between(t,0,18)", 39, 25, "white", FONT_UI, 2, "778"),

        # The required 0.7–2.0 second hook.
        box("between(t,0.70,2.00)", 68, 425, 944, 385, "black@0.76"),
        box("between(t,0.70,2.00)", 68, 425, 944, 385, "0xF6C64A@0.98", "5"),
        text_filter("A VIEWER JUST SENT", "between(t,0.70,2.00)", 485, 76, "white", FONT_HEAD, 5),
        text_filter("NUKE", "between(t,0.70,2.00)", 575, 206, "0xFFD54F", FONT_HEAD, 9),
        text_filter("25 999 COINS  //  IT ENDS THE MAP", "between(t,0.70,2.00)", 752, 29, "0xF6C64A", FONT_UI, 2),

        # Rewind identification; the footage itself runs backward here.
        box("between(t,2.00,5.00)", 154, 210, 772, 76, "black@0.74"),
        text_filter("<<  REWINDING THE END OF THE WORLD", "between(t,2.00,5.00)", 230, 34, "0x73E5FF", FONT_UI, 2),

        # Timed, burned-in narration captions in a TikTok-safe band.
        text_filter("THIS VIEWER JUST ENDED THE WORLD.", "between(t,0.00,3.05)", 1500, 42, "white", FONT_UI, 3, "(w-text_w)/2", "black@0.76"),
        text_filter("WATCH IT HAPPEN.", "between(t,3.12,4.98)", 1500, 46, "white", FONT_UI, 3, "(w-text_w)/2", "black@0.76"),
        text_filter("8 SECONDS TO IMPACT.", "between(t,5.18,7.48)", 1500, 46, "0xFFD54F", FONT_UI, 3, "(w-text_w)/2", "black@0.76"),
        text_filter("THEN, TOTAL ANNIHILATION.", "between(t,8.22,11.00)", 1500, 43, "white", FONT_UI, 3, "(w-text_w)/2", "black@0.76"),
        text_filter("NO WINNER.  NO SURVIVORS.", "between(t,11.02,14.22)", 1500, 43, "white", FONT_UI, 3, "(w-text_w)/2", "black@0.76"),

        # Engagement close over the still-animated wasteland and zombies.
        box("between(t,14.85,18.00)", 54, 646, 972, 434, "black@0.82"),
        box("between(t,14.85,18.00)", 54, 646, 972, 434, "0xF6C64A@0.98", "5"),
        text_filter("WOULD YOU END THE MATCH", "between(t,14.85,18.00)", 720, 76, "white", FONT_HEAD, 6),
        text_filter("OR SAVE YOUR TEAM?", "between(t,14.85,18.00)", 830, 90, "0xFFD54F", FONT_HEAD, 7),
        text_filter("COMMENT  //  END IT  OR  SAVE THEM", "between(t,14.85,18.00)", 1011, 31, "white", FONT_UI, 2),
    ]
    filters.append("[vbase]" + ",".join(overlays) + "[vout]")

    # Original bed + six independently timed TTS phrases.
    delays = (0, 3120, 5180, 8220, 11020, 14880)
    filters.append("[1:a]atrim=duration=18,aresample=48000,volume=0.72[bed]")
    voice_labels = []
    for index, delay in enumerate(delays, start=2):
        label = f"voice{index}"
        filters.append(
            f"[{index}:a]aresample=48000,volume=1.42,adelay={delay}|{delay}[{label}]"
        )
        voice_labels.append(f"[{label}]")
    filters.append(
        "[bed]" + "".join(voice_labels)
        + "amix=inputs=7:duration=longest:dropout_transition=0,"
        "atrim=duration=18,alimiter=limit=0.95,loudnorm=I=-14:LRA=7:TP=-1.5[aout]"
    )

    ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    command = [ffmpeg, "-y", "-hide_banner", "-i", str(source), "-i", str(soundtrack)]
    for clip in tts:
        command.extend(("-i", str(clip)))
    command.extend((
        "-filter_complex", ";".join(filters),
        "-map", "[vout]", "-map", "[aout]",
        "-r", "30", "-t", "18",
        "-c:v", "libx264", "-preset", "slow", "-crf", "16",
        "-pix_fmt", "yuv420p", "-profile:v", "high", "-level", "4.2",
        "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
        "-movflags", "+faststart", str(output),
    ))
    subprocess.run(command, cwd=ROOT, check=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, default=ART / "raw-nuke-clean.webm")
    parser.add_argument("--output", type=Path, default=ART / "retroid-nuke-tiktok-18s.mp4")
    args = parser.parse_args()
    source = args.source.resolve()
    output = args.output.resolve()
    soundtrack = ART / "original-nuke-bed.wav"
    output.parent.mkdir(parents=True, exist_ok=True)
    make_soundtrack(soundtrack)
    build_video(source, output, soundtrack)


if __name__ == "__main__":
    main()
