"""Build a 22-second vertical ad for two opposing capital-ship gifts."""

from __future__ import annotations

import argparse
import asyncio
import math
import random
import struct
import subprocess
import wave
from pathlib import Path

import edge_tts
import imageio_ffmpeg


ROOT = Path(__file__).resolve().parents[2]
ART = ROOT / ".art" / "starship-duel-ad"
FONT_HEAD = "C\\:/Windows/Fonts/impact.ttf"
FONT_UI = "C\\:/Windows/Fonts/consolab.ttf"
SAMPLE_RATE = 48_000
DURATION = 22.0


TTS_LINES = (
    "Two viewers bought opposing capital ships.",
    "Neon Ace chose Alpha. Void Queen chose Bravo.",
    "They meet, and both lock on as priority targets.",
    "Fighters launch. Point defense fires. Heavy guns hit the war below.",
    "The shield breaks. The hull falls. The wreck stays on the map.",
    "Which fleet are you backing?",
)


def square(phase: float, duty: float = 0.5) -> float:
    return 1.0 if phase % 1.0 < duty else -1.0


def note(midi: int) -> float:
    return 440.0 * (2.0 ** ((midi - 69) / 12.0))


def make_music(path: Path) -> None:
    """Create an original two-faction chiptune with bespoke duel SFX."""
    rng = random.Random(0xCA917A1)
    bpm = 150.0
    beat = 60.0 / bpm
    count = int(DURATION * SAMPLE_RATE)
    alpha = (74, 77, 81, 77, 79, 81, 84, 81)
    bravo = (69, 72, 76, 72, 74, 76, 79, 76)
    bass = (38, 38, 41, 36, 38, 43, 41, 36)
    left: list[float] = []
    right: list[float] = []

    alpha_phase = 0.0
    bravo_phase = 0.0
    bass_phase = 0.0
    siren_phase = 0.0
    for index in range(count):
        t = index / SAMPLE_RATE
        step = int(t / (beat / 2.0))
        a_freq = note(alpha[step % len(alpha)])
        b_freq = note(bravo[(step + 2) % len(bravo)])
        low_freq = note(bass[(step // 2) % len(bass)])
        alpha_phase += a_freq / SAMPLE_RATE
        bravo_phase += b_freq / SAMPLE_RATE
        bass_phase += low_freq / SAMPLE_RATE

        # Alpha and Bravo begin on opposite channels, then fuse into one motif
        # once the camera identifies the duel.
        gate = 1.0 if (t / (beat / 2.0)) % 1.0 < 0.72 else 0.18
        a_lead = 0.075 * gate * square(alpha_phase, 0.28)
        b_lead = 0.068 * gate * square(bravo_phase, 0.46)
        low = 0.075 * square(bass_phase, 0.50)

        beat_pos = (t / beat) % 1.0
        kick = 0.0
        if beat_pos < 0.15:
            kick = 0.22 * math.exp(-26.0 * beat_pos) * math.sin(
                math.tau * (93.0 - 45.0 * beat_pos) * beat_pos
            )
        backbeat = (t / beat + 0.5) % 1.0
        snare = 0.0
        if backbeat < 0.10:
            snare = (rng.random() * 2.0 - 1.0) * 0.075 * math.exp(-34.0 * backbeat)
        eighth = (t / (beat / 2.0)) % 1.0
        hat = 0.0
        if eighth < 0.08:
            hat = (rng.random() * 2.0 - 1.0) * 0.025 * math.exp(-48.0 * eighth)

        # Translation rumbles beneath the two arrival cards.
        translation = 0.0
        if 0.8 <= t < 5.6:
            x = (t - 0.8) / 4.8
            siren_phase += (58.0 + 34.0 * x) / SAMPLE_RATE
            translation = 0.040 * math.sin(math.tau * siren_phase)
            translation += 0.012 * square(t * (9.0 + 4.0 * x), 0.30)

        # Point-defence ticks, a shield crack, and the final hull impact.
        weapons = 0.0
        for cue in (8.75, 9.20, 9.75, 10.30, 10.85, 11.40, 12.05, 12.70):
            dt = t - cue
            if 0.0 <= dt < 0.10:
                weapons += 0.075 * math.exp(-42.0 * dt) * math.sin(math.tau * 760.0 * dt)
        shield = 0.0
        dt = t - 11.20
        if 0.0 <= dt < 0.55:
            shield = 0.18 * math.exp(-8.0 * dt) * math.sin(math.tau * (930.0 - 600.0 * dt) * dt)
            shield += (rng.random() * 2.0 - 1.0) * 0.09 * math.exp(-18.0 * dt)
        down = 0.0
        dt = t - 14.85
        if 0.0 <= dt < 0.8:
            down = 0.14 * math.exp(-5.0 * dt) * math.sin(math.tau * 74.0 * dt)
        crash = 0.0
        dt = t - 18.00
        if 0.0 <= dt < 2.2:
            crash = 0.34 * math.exp(-1.7 * dt) * math.sin(math.tau * (48.0 - 6.0 * dt) * dt)
            crash += (rng.random() * 2.0 - 1.0) * 0.17 * math.exp(-7.0 * dt)

        fade = max(0.0, min(1.0, t / 0.18, (DURATION - t) / 0.60))
        common = low + kick + snare + hat + translation + weapons + shield + down + crash
        # Before contact the two melodic voices live apart; after contact they
        # cross the stereo field like the ships in the lower camera.
        merge = max(0.0, min(1.0, (t - 5.6) / 2.2))
        l_value = common + a_lead * (0.95 - merge * 0.25) + b_lead * (0.18 + merge * 0.48)
        r_value = common + b_lead * (0.95 - merge * 0.25) + a_lead * (0.18 + merge * 0.48)
        left.append(fade * l_value)
        right.append(fade * r_value)

    peak = max(max(abs(v) for v in left), max(abs(v) for v in right), 1e-6)
    gain = min(1.0, 0.88 / peak)
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as out:
        out.setnchannels(2)
        out.setsampwidth(2)
        out.setframerate(SAMPLE_RATE)
        frames = bytearray()
        for l_value, r_value in zip(left, right):
            frames.extend(struct.pack(
                "<hh",
                int(max(-0.98, min(0.98, l_value * gain)) * 32767),
                int(max(-0.98, min(0.98, r_value * gain)) * 32767),
            ))
        out.writeframes(frames)


async def make_tts(directory: Path) -> list[Path]:
    directory.mkdir(parents=True, exist_ok=True)
    outputs: list[Path] = []
    for index, line in enumerate(TTS_LINES, start=1):
        output = directory / f"{index:02d}.mp3"
        await edge_tts.Communicate(
            line, "en-US-RogerNeural", rate="+16%", pitch="-2Hz",
        ).save(str(output))
        outputs.append(output)
    return outputs


def box(enable: str, x: int, y: int, w: int, h: int, color: str,
        thickness: str = "fill") -> str:
    return f"drawbox=x={x}:y={y}:w={w}:h={h}:color={color}:t={thickness}:enable='{enable}'"


def text_filter(text: str, enable: str, y: int, size: int, color: str = "white",
                head: bool = False, x: str = "(w-text_w)/2", border: int = 4,
                boxed: str | None = None) -> str:
    safe = text.replace("\\", "\\\\").replace(":", "\\:").replace("'", "\\'")
    options = [
        f"drawtext=fontfile='{FONT_HEAD if head else FONT_UI}'",
        f"text='{safe}'", f"fontsize={size}", f"fontcolor={color}",
        f"borderw={border}", "bordercolor=black@0.94", f"x={x}", f"y={y}",
        "fix_bounds=1", "expansion=none", f"enable='{enable}'",
    ]
    if boxed:
        options += ("box=1", f"boxcolor={boxed}", "boxborderw=17")
    return ":".join(options)


def build_video(source: Path, music: Path, tts: list[Path], output: Path) -> None:
    for required in (source, music, *tts):
        if not required.exists():
            raise FileNotFoundError(required)

    # Cold-open on the losing hull, then tell the complete cause-and-effect
    # story from the two purchases through the permanent wreck.
    clips = (
        (32.20, 33.00),  # impossible-looking hook: the hull is already falling
        (0.60, 3.00),    # Alpha / NEON ACE arrival
        (3.60, 6.00),    # Bravo / VOID QUEEN arrival
        (13.10, 15.90),  # both ships acquire each other
        (26.00, 29.60),  # lower camera holds both; shield collapses
        (29.60, 33.40),  # firing line and CAPITAL SHIP DOWN
        (33.40, 36.80),  # the real falling-hull sequence and impact
        (38.00, 40.80),  # survivor, fighters and the wreck left in the terrain
    )
    filters: list[str] = []
    labels: list[str] = []
    for index, (start, end) in enumerate(clips):
        label = f"clip{index}"
        filters.append(
            f"[0:v]trim=start={start}:end={end},setpts=PTS-STARTPTS,fps=30[{label}]"
        )
        labels.append(f"[{label}]")
    filters.append(
        "".join(labels)
        + f"concat=n={len(labels)}:v=1:a=0,trim=duration={DURATION},setpts=PTS-STARTPTS,"
        "scale=1080:1920:flags=neighbor,"
        "eq=saturation=1.14:contrast=1.05:brightness=0.010,"
        "unsharp=5:5:0.25:5:5:0,vignette=PI/15[vbase]"
    )

    overlays = [
        # Persistent identity and proof that the clips are from the running game.
        box("between(t,0,22)", 26, 28, 430, 58, "black@0.82"),
        box("between(t,0,22)", 26, 28, 430, 58, "0x69D9FF@0.95", "3"),
        text_filter("RETROID // CAPITAL DUEL", "between(t,0,22)", 40, 26,
                    "0x8BE7FF", False, "48", 2),
        box("between(t,0,22)", 770, 28, 284, 58, "black@0.82"),
        box("between(t,0,22)", 770, 28, 284, 58, "white@0.72", "2"),
        text_filter("ACTUAL GAMEPLAY", "between(t,0,22)", 41, 24,
                    "white", False, "792", 2),

        # The hook is deliberately shorter than a sentence: result first.
        box("between(t,0,0.80)", 54, 410, 972, 425, "black@0.80"),
        box("between(t,0,0.80)", 54, 410, 972, 425, "0xFF7048@0.98", "5"),
        text_filter("TWO VIEWERS", "between(t,0,0.80)", 468, 90,
                    "white", True, border=7),
        text_filter("STARTED A SPACE WAR", "between(t,0,0.80)", 585, 82,
                    "0xFFD45B", True, border=7),

        # Each team-specific gift gets a clean, separate receipt.
        box("between(t,0.80,3.20)", 70, 415, 940, 350, "black@0.82"),
        box("between(t,0.80,3.20)", 70, 415, 940, 350, "0x69D9FF@0.98", "5"),
        text_filter("ALPHA GIFT", "between(t,0.80,3.20)", 470, 48,
                    "0x8BE7FF", False),
        text_filter("SUNSET SPEEDWAY", "between(t,0.80,3.20)", 540, 83,
                    "white", True, border=6),
        text_filter("NEON ACE  //  10 000 COINS", "between(t,0.80,3.20)", 680, 34,
                    "0xFFD45B", False),

        box("between(t,3.20,5.60)", 70, 415, 940, 350, "black@0.82"),
        box("between(t,3.20,5.60)", 70, 415, 940, 350, "0xFF7048@0.98", "5"),
        text_filter("BRAVO GIFT", "between(t,3.20,5.60)", 470, 48,
                    "0xFF8A68", False),
        text_filter("INTERSTELLAR", "between(t,3.20,5.60)", 540, 96,
                    "white", True, border=7),
        text_filter("VOID QUEEN  //  10 000 COINS", "between(t,3.20,5.60)", 680, 34,
                    "0xFFD45B", False),

        # What the simulation actually does when the two gifts meet.
        text_filter("ENEMY CAPITAL DETECTED", "between(t,5.60,8.40)", 285, 48,
                    "0xFF8A68", False, "54", 3, "black@0.76"),
        text_filter("PRIORITY TARGET ACQUIRED", "between(t,8.40,11.20)", 285, 43,
                    "0xFFD45B", False, "54", 3, "black@0.76"),
        text_filter("FIGHTERS + POINT DEFENCE", "between(t,11.20,13.80)", 285, 43,
                    "0x8BE7FF", False, "54", 3, "black@0.76"),
        text_filter("SHIELDS DOWN", "between(t,13.80,15.80)", 390, 104,
                    "0xFF7048", True, border=8, boxed="black@0.80"),
        text_filter("CAPITAL SHIP DOWN", "between(t,15.80,19.20)", 330, 88,
                    "white", True, border=7, boxed="black@0.82"),
        text_filter("THE WRECK STAYS ON THE MAP", "between(t,17.20,19.20)", 455, 36,
                    "0xFFD45B", False, border=3, boxed="black@0.78"),

        # Burned-in narration captions for muted viewing.
        text_filter("TWO VIEWERS BOUGHT OPPOSING CAPITAL SHIPS.", "between(t,0.05,2.65)",
                    1535, 34, "white", False, border=3, boxed="black@0.82"),
        text_filter("ALPHA VS BRAVO.  10 000 COINS EACH.", "between(t,2.65,6.15)",
                    1535, 36, "white", False, border=3, boxed="black@0.82"),
        text_filter("THEY ACQUIRE EACH OTHER AS PRIORITY TARGETS.", "between(t,6.15,9.55)",
                    1535, 32, "white", False, border=3, boxed="black@0.82"),
        text_filter("FIGHTERS LAUNCH.  POINT DEFENCE OPENS FIRE.", "between(t,9.55,13.45)",
                    1535, 32, "white", False, border=3, boxed="black@0.82"),
        text_filter("BREAK THE SHIELD.  CRACK THE HULL.", "between(t,13.45,16.45)",
                    1535, 35, "white", False, border=3, boxed="black@0.82"),
        text_filter("THE LOSER CRASHES AND BECOMES THE MAP.", "between(t,16.45,19.35)",
                    1535, 33, "white", False, border=3, boxed="black@0.82"),

        # Comment prompt, with both team colours and no generic "follow" ask.
        box("between(t,19.20,22.00)", 54, 520, 972, 470, "black@0.86"),
        box("between(t,19.20,22.00)", 54, 520, 972, 470, "0xFFD45B@0.98", "5"),
        text_filter("WHICH FLEET", "between(t,19.20,22.00)", 590, 94,
                    "white", True, border=7),
        text_filter("ARE YOU BACKING?", "between(t,19.20,22.00)", 700, 100,
                    "0xFFD45B", True, border=8),
        text_filter("ALPHA", "between(t,19.20,22.00)", 860, 38,
                    "0x8BE7FF", False, "235", 3),
        text_filter("VS", "between(t,19.20,22.00)", 860, 32,
                    "white", False, "520", 3),
        text_filter("BRAVO", "between(t,19.20,22.00)", 860, 38,
                    "0xFF8A68", False, "685", 3),
    ]
    filters.append("[vbase]" + ",".join(overlays) + "[vout]")

    filters.append(f"[1:a]atrim=duration={DURATION},aresample=48000,volume=0.27[music]")
    delays = (40, 2180, 5750, 8900, 13150, 19450)
    voice_labels: list[str] = []
    for input_index, delay in enumerate(delays, start=2):
        label = f"voice{input_index}"
        filters.append(
            f"[{input_index}:a]aresample=48000,atempo=1.35,volume=1.38,"
            f"adelay={delay}|{delay}[{label}]"
        )
        voice_labels.append(f"[{label}]")
    filters.append(
        "[music]" + "".join(voice_labels)
        + "amix=inputs=7:duration=longest:dropout_transition=0,"
        f"atrim=duration={DURATION},loudnorm=I=-14:LRA=7:TP=-1.5,"
        "alimiter=limit=0.90:level=false,volume=0.84[aout]"
    )

    ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    command = [ffmpeg, "-y", "-hide_banner", "-loglevel", "error",
               "-i", str(source), "-i", str(music)]
    for voice in tts:
        command.extend(("-i", str(voice)))
    command.extend((
        "-filter_complex", ";".join(filters), "-map", "[vout]", "-map", "[aout]",
        "-r", "30", "-t", str(DURATION), "-c:v", "libx264", "-preset", "slow", "-crf", "16",
        "-pix_fmt", "yuv420p", "-profile:v", "high", "-level", "4.2",
        "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-movflags", "+faststart",
        str(output),
    ))
    subprocess.run(command, cwd=ROOT, check=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, default=ART / "raw-duel.webm")
    parser.add_argument("--output", type=Path,
                        default=ART / "retroid-opposing-capitals-22s.mp4")
    parser.add_argument("--reuse-assets", action="store_true")
    args = parser.parse_args()
    ART.mkdir(parents=True, exist_ok=True)
    source = args.source.resolve()
    output = args.output.resolve()
    music = ART / "original-capital-duel.wav"
    voices = [ART / "tts" / f"{index:02d}.mp3"
              for index in range(1, len(TTS_LINES) + 1)]
    if not args.reuse_assets:
        make_music(music)
        voices = asyncio.run(make_tts(ART / "tts"))
    build_video(source, music, voices, output)


if __name__ == "__main__":
    main()
