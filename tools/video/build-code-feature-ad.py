"""Build a vertical dev-log ad from real tactical-smoke gameplay and real code.

The editor portion is rendered from the implementation excerpts below, rather
than recording staged keystrokes in an editor. That keeps the build repeatable:
when the feature video needs a new encode, every frame, caption and audio cue is
generated from this one script.
"""

from __future__ import annotations

import argparse
import asyncio
import math
import random
import re
import struct
import subprocess
import wave
from dataclasses import dataclass
from pathlib import Path

import edge_tts
import imageio_ffmpeg
from PIL import Image, ImageDraw, ImageFont


ROOT = Path(__file__).resolve().parents[2]
ART = ROOT / ".art" / "code-feature-ad"
WIDTH = 1080
HEIGHT = 1920
FPS = 30
EDITOR_SECONDS = 9.3
DURATION = 22.0
SAMPLE_RATE = 48_000
FONT_HEAD_PATH = Path("C:/Windows/Fonts/impact.ttf")
FONT_CODE_PATH = Path("C:/Windows/Fonts/consola.ttf")
FONT_CODE_BOLD_PATH = Path("C:/Windows/Fonts/consolab.ttf")
FONT_HEAD_FFMPEG = "C\\:/Windows/Fonts/impact.ttf"
FONT_CODE_FFMPEG = "C\\:/Windows/Fonts/consolab.ttf"


@dataclass(frozen=True)
class CodeScene:
    start: float
    end: float
    file: str
    path: str
    eyebrow: str
    accent: str
    base_line: int
    code: str


SCENES = (
    CodeScene(
        0.0, 3.0, "Unit.ts", "src/entities/Unit.ts", "INFANTRY COVER CLOCK", "#62e6ff", 439,
        """deployTacticalSmoke(world: World): boolean {
  if (this.def.kind !== EntityKind.Infantry ||
      !this.alive || this.isDowned) return false;
  const fresh = this.screenedFor <= 0;
  this.screenedFor = Math.max(
    this.screenedFor, TACTICAL_SMOKE_SECONDS);
  if (fresh) world.effects.spawnTacticalScreen(
    this.gx, this.gy, this.groundElevation);
  return fresh;
}""",
    ),
    CodeScene(
        3.0, 5.9, "TargetingSystem.ts", "src/systems/TargetingSystem.ts",
        "VISIBILITY RULE", "#ffcd57", 32,
        """hiddenByTacticalSmoke(
  seeker: SimEntity, candidate: SimEntity,
): boolean {
  const screened = candidate.screenedFor ?? 0;
  if (screened <= 0) return false;
  return dist2(seeker.gx, seeker.gy,
    candidate.centreX, candidate.centreY)
      > TACTICAL_SMOKE_REVEAL_RANGE
        * TACTICAL_SMOKE_REVEAL_RANGE;
}""",
    ),
    CodeScene(
        5.9, 7.8, "OfficerCorps.ts", "src/ai/OfficerCorps.ts",
        "AI DECISION POINT", "#b98cff", 1471,
        """if (ours > 0 && theirs > ours * breakingPoint) {
  op.withdrawUntil = this.clock + RETREAT_TIME;
  const screened =
    this.world.raiseTacticalSmoke(members);
  this.note(op, 'moving',
    `outmatched — smoke out, ${screened} covered`);
}""",
    ),
)


def font(path: Path, size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(str(path), size)


HEAD_86 = font(FONT_HEAD_PATH, 86)
HEAD_56 = font(FONT_HEAD_PATH, 56)
CODE_30 = font(FONT_CODE_PATH, 30)
CODE_27 = font(FONT_CODE_PATH, 27)
CODE_BOLD_28 = font(FONT_CODE_BOLD_PATH, 28)
CODE_BOLD_22 = font(FONT_CODE_BOLD_PATH, 22)
CODE_20 = font(FONT_CODE_PATH, 20)


def draw_center(draw: ImageDraw.ImageDraw, xy: tuple[int, int], text: str,
                face: ImageFont.FreeTypeFont, fill: str) -> None:
    box = draw.textbbox((0, 0), text, font=face)
    draw.text((xy[0] - (box[2] - box[0]) / 2, xy[1]), text, font=face, fill=fill)


TOKEN_RE = re.compile(
    r"(`[^`]*`|'[^']*'|\b(?:export|const|return|if|false|true|boolean|this|new|readonly|as)\b"
    r"|\b\d+(?:\.\d+)?\b|\b[A-Z][A-Za-z0-9_]*\b|//.*$)"
)


def token_color(token: str) -> str:
    if token.startswith("//"):
        return "#71808e"
    if token.startswith(("'", "`")):
        return "#d7e884"
    if token[0].isdigit():
        return "#f5ab69"
    if token in {"export", "const", "return", "if", "false", "true", "boolean", "this", "new", "readonly", "as"}:
        return "#cf8cff"
    if token[0].isupper():
        return "#64d9ff"
    return "#d9e2eb"


def draw_code_line(draw: ImageDraw.ImageDraw, x: int, y: int, line: str) -> None:
    cursor = float(x)
    for part in TOKEN_RE.split(line):
        if not part:
            continue
        draw.text((cursor, y), part, font=CODE_27, fill=token_color(part))
        cursor += draw.textlength(part, font=CODE_27)


def editor_background(frame_index: int) -> Image.Image:
    image = Image.new("RGB", (WIDTH, HEIGHT), "#060a0f")
    draw = ImageDraw.Draw(image)
    # Crisp scanlines and sparse digital grit keep the code scene in Retroid's register.
    for y in range(0, HEIGHT, 8):
        draw.rectangle((0, y, WIDTH, y + 1), fill="#0b1118")
    rng = random.Random(0xC0DE + frame_index // 2)
    for _ in range(90):
        x = rng.randrange(0, WIDTH // 4) * 4
        y = rng.randrange(0, HEIGHT // 4) * 4
        shade = rng.choice(("#0c1820", "#10141d", "#07151a"))
        draw.rectangle((x, y, x + rng.choice((2, 5, 9)), y + 2), fill=shade)
    return image


def scene_for(t: float) -> CodeScene | None:
    for scene in SCENES:
        if scene.start <= t < scene.end:
            return scene
    return None


def draw_editor_frame(t: float, frame_index: int) -> Image.Image:
    image = editor_background(frame_index)
    draw = ImageDraw.Draw(image)
    draw.rectangle((34, 26, 510, 86), fill="#0b141d", outline="#62e6ff", width=3)
    draw.text((54, 42), "RETROID // DEV BUILD 047", font=CODE_BOLD_22, fill="#8decff")
    draw.rectangle((770, 26, 1046, 86), fill="#0b141d", outline="#778491", width=2)
    draw.text((797, 43), "REAL CODE", font=CODE_BOLD_22, fill="#e8edf2")

    draw.text((54, 124), "TEACHING THE AI", font=HEAD_56, fill="#e9f0f4")
    draw.text((54, 181), "TO RUN AWAY", font=HEAD_86, fill="#ffcd57")

    # Editor shell.
    draw.rectangle((44, 305, 1036, 1638), fill="#0b1017", outline="#293542", width=3)
    draw.rectangle((44, 305, 1036, 364), fill="#141b24")
    for i, color in enumerate(("#ff665f", "#ffca56", "#55d978")):
        x = 76 + i * 34
        draw.rectangle((x, 325, x + 15, 340), fill=color)
    draw.text((815, 323), "RETROID-WAR-SIM", font=CODE_20, fill="#657585")
    draw.rectangle((44, 364, 102, 1595), fill="#080d13")
    for i, glyph in enumerate(("<>_", "{}", "//", "[]")):
        draw.text((56, 407 + i * 74), glyph, font=CODE_BOLD_22,
                  fill="#62e6ff" if i == 0 else "#526170")

    scene = scene_for(t)
    if scene is None:
        return draw_terminal_frame(image, t)

    local = t - scene.start
    scene_span = scene.end - scene.start
    accent = scene.accent
    draw.rectangle((102, 364, 1036, 420), fill="#101823")
    draw.rectangle((102, 417, 475, 420), fill=accent)
    draw.text((126, 379), scene.file, font=CODE_BOLD_22, fill="#f0f4f7")
    draw.text((500, 380), scene.path, font=CODE_20, fill="#66798a")
    draw.rectangle((132, 450, 986, 510), fill="#0d1821", outline=accent, width=2)
    draw.text((155, 468), scene.eyebrow, font=CODE_BOLD_22, fill=accent)

    type_start = 0.18
    type_end = max(type_start + 0.2, scene_span - 0.48)
    progress = max(0.0, min(1.0, (local - type_start) / (type_end - type_start)))
    # A tiny ease-out gives the final lines enough hold time to be read.
    progress = 1.0 - (1.0 - progress) ** 1.35
    visible = scene.code[: int(len(scene.code) * progress)]
    lines = visible.split("\n")
    code_y = 552
    line_height = 47
    for index, line in enumerate(lines):
        y = code_y + index * line_height
        draw.text((122, y), f"{scene.base_line + index:>4}", font=CODE_27, fill="#43515e")
        draw_code_line(draw, 210, y, line)
    if int(t * 2) % 2 == 0 and lines:
        last = lines[-1]
        cursor_x = 210 + int(draw.textlength(last, font=CODE_27))
        cursor_y = code_y + (len(lines) - 1) * line_height
        draw.rectangle((cursor_x + 2, cursor_y + 4, cursor_x + 7, cursor_y + 35), fill=accent)

    # Useful runtime meaning beside the code, not generic editor chrome.
    cards = (
        ("COVER", "6.0s"),
        ("RETREAT", "+18%"),
        ("REVEAL", "4 tiles"),
    )
    for i, (label, value) in enumerate(cards):
        x = 132 + i * 286
        draw.rectangle((x, 1325, x + 258, 1419), fill="#0c151e", outline="#263745", width=2)
        draw.text((x + 18, 1339), label, font=CODE_20, fill="#758798")
        draw.text((x + 18, 1369), value, font=CODE_BOLD_28, fill=accent)

    draw.rectangle((44, 1595, 1036, 1638), fill=accent)
    draw.text((66, 1605), "TypeScript", font=CODE_BOLD_22, fill="#061016")
    draw.text((818, 1605), f"EDIT {int(progress * 100):02d}%", font=CODE_BOLD_22, fill="#061016")
    draw.rectangle((54, 1688, 1026, 1698), fill="#17232e")
    draw.rectangle((54, 1688, 54 + int(972 * (t / EDITOR_SECONDS)), 1698), fill="#62e6ff")
    draw_center(draw, (WIDTH // 2, 1740), "ACTUAL FEATURE // ACTUAL LOGIC", CODE_BOLD_28, "#8397a8")
    return image


def draw_terminal_frame(image: Image.Image, t: float) -> Image.Image:
    draw = ImageDraw.Draw(image)
    local = t - 7.8
    draw.rectangle((102, 364, 1036, 420), fill="#101823")
    draw.rectangle((102, 417, 420, 420), fill="#55e68a")
    draw.text((126, 379), "PROOF OF LIFE", font=CODE_BOLD_22, fill="#eef6f1")
    draw.rectangle((132, 458, 988, 1410), fill="#050a08", outline="#284838", width=3)
    terminal_lines = (
        ("> node tools/headless/tactical-smoke.mjs 88", "#b8c6be"),
        ("", "#b8c6be"),
        ("ok  cover lasts 6s", "#70ee9e"),
        ("ok  existing long-range lock is broken", "#70ee9e"),
        ("ok  fresh ranged acquisition is blocked", "#70ee9e"),
        ("ok  close troops still see inside 4 tiles", "#70ee9e"),
        ("ok  armour cannot claim infantry concealment", "#70ee9e"),
        ("", "#b8c6be"),
        ("9 CHECKS PASSED  //  0 FAILED", "#ffcd57"),
    )
    reveal = max(1, min(len(terminal_lines), int(local * 10.0) + 1))
    for i, (line, color) in enumerate(terminal_lines[:reveal]):
        draw.text((164, 510 + i * 72), line, font=CODE_30 if i < 8 else CODE_BOLD_28, fill=color)
    if local > 1.05:
        draw.rectangle((132, 1280, 988, 1400), fill="#102117", outline="#55e68a", width=3)
        draw_center(draw, (560, 1304), "SHIP IT", HEAD_56, "#70ee9e")
    draw.rectangle((44, 1595, 1036, 1638), fill="#55e68a")
    draw.text((66, 1605), "TEST RUNNER", font=CODE_BOLD_22, fill="#06130c")
    draw.text((860, 1605), "CLEAN", font=CODE_BOLD_22, fill="#06130c")
    draw.rectangle((54, 1688, 1026, 1698), fill="#17232e")
    draw.rectangle((54, 1688, 54 + int(972 * min(1, t / EDITOR_SECONDS)), 1698), fill="#55e68a")
    draw_center(draw, (WIDTH // 2, 1740), "BEHAVIOUR VERIFIED IN SIMULATION", CODE_BOLD_28, "#8397a8")
    return image


def render_editor(path: Path) -> None:
    ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    command = [
        ffmpeg, "-y", "-hide_banner", "-loglevel", "error",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{WIDTH}x{HEIGHT}",
        "-r", str(FPS), "-i", "-", "-an", "-c:v", "libx264", "-preset", "medium",
        "-crf", "16", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(path),
    ]
    process = subprocess.Popen(command, stdin=subprocess.PIPE, cwd=ROOT)
    assert process.stdin is not None
    for frame_index in range(round(EDITOR_SECONDS * FPS)):
        t = frame_index / FPS
        process.stdin.write(draw_editor_frame(t, frame_index).tobytes())
    process.stdin.close()
    if process.wait() != 0:
        raise RuntimeError("ffmpeg failed while rendering the editor sequence")


def square(phase: float, duty: float = 0.5) -> float:
    return 1.0 if phase % 1.0 < duty else -1.0


def midi(note: int) -> float:
    return 440.0 * 2.0 ** ((note - 69) / 12.0)


def make_music(path: Path) -> None:
    """Synthesize an original chiptune; no copyrighted source recording is used."""
    rng = random.Random(0x534D4F4B45)
    count = int(DURATION * SAMPLE_RATE)
    bpm = 154.0
    eighth = 60.0 / bpm / 2.0
    melody = (64, 67, 71, 74, 72, 71, 67, 62, 64, 67, 76, 74, 71, 69, 67, 62)
    harmony = (52, 55, 59, 55, 50, 54, 57, 54)
    bass = (40, 40, 43, 43, 38, 38, 35, 35)
    cue_times = (0.0, 0.9, 3.9, 6.8, 8.7, 10.2, 11.7, 17.2, 20.0)
    frames = bytearray()
    for i in range(count):
        t = i / SAMPLE_RATE
        step = int(t / eighth)
        inside = (t % eighth) / eighth
        gate = min(1.0, inside / 0.035) * max(0.0, min(1.0, (0.88 - inside) / 0.18))
        lead_f = midi(melody[step % len(melody)])
        harmony_f = midi(harmony[(step // 2) % len(harmony)])
        bass_f = midi(bass[(step // 2) % len(bass)])
        lead = 0.12 * gate * square(t * lead_f, 0.25)
        counter = 0.055 * gate * square(t * harmony_f, 0.5)
        bass_wave = 0.09 * square(t * bass_f, 0.5)

        beat_pos = (t * bpm / 60.0) % 1.0
        kick = 0.0
        if beat_pos < 0.16:
            kick = 0.22 * math.exp(-24.0 * beat_pos) * math.sin(
                math.tau * (92.0 - 38.0 * beat_pos) * beat_pos
            )
        half_pos = (t * bpm / 60.0 + 0.5) % 1.0
        snare = 0.0
        if half_pos < 0.09:
            snare = (rng.random() * 2.0 - 1.0) * 0.075 * math.exp(-31.0 * half_pos)
        hat_pos = (t / eighth) % 1.0
        hat = 0.0
        if hat_pos < 0.10:
            hat = (rng.random() * 2.0 - 1.0) * 0.028 * math.exp(-38.0 * hat_pos)

        typing = 0.0
        if 0.9 <= t < 8.7 and int(t * 13) != int((t - 1 / SAMPLE_RATE) * 13):
            typing = rng.uniform(-0.13, 0.13)
        edit_hit = 0.0
        for cue in cue_times:
            dt = t - cue
            if 0 <= dt < 0.16:
                edit_hit += 0.12 * math.exp(-25.0 * dt) * math.sin(math.tau * 168.0 * dt)

        fade = min(1.0, t / 0.18, (DURATION - t) / 0.65)
        left = fade * (lead * 0.86 + counter * 0.25 + bass_wave + kick + snare + hat + typing + edit_hit)
        right = fade * (lead * 0.25 + counter * 0.90 + bass_wave + kick + snare + hat - typing + edit_hit)
        frames.extend(struct.pack(
            "<hh",
            int(max(-0.95, min(0.95, left)) * 32767),
            int(max(-0.95, min(0.95, right)) * 32767),
        ))
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as out:
        out.setnchannels(2)
        out.setsampwidth(2)
        out.setframerate(SAMPLE_RATE)
        out.writeframes(frames)


TTS_LINES = (
    "I just taught the A I in Retroid War Sim how to retreat.",
    "When a squad is outmatched, it deploys a six second tactical smoke screen.",
    "The smoke breaks long range target locks, but enemies up close can still see through it.",
    "Then the squad sprints for cover and rejoins the war.",
    "The logic passed nine checks. What should I code next?",
)


async def make_tts(directory: Path) -> list[Path]:
    directory.mkdir(parents=True, exist_ok=True)
    outputs: list[Path] = []
    for index, line in enumerate(TTS_LINES, start=1):
        output = directory / f"{index:02d}.mp3"
        await edge_tts.Communicate(
            line, "en-US-RogerNeural", rate="+14%", pitch="-2Hz",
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
        f"drawtext=fontfile='{FONT_HEAD_FFMPEG if head else FONT_CODE_FFMPEG}'",
        f"text='{safe}'", f"fontsize={size}", f"fontcolor={color}",
        f"borderw={border}", "bordercolor=black@0.94", f"x={x}", f"y={y}",
        "fix_bounds=1", "expansion=none", f"enable='{enable}'",
    ]
    if boxed:
        options += ("box=1", f"boxcolor={boxed}", "boxborderw=17")
    return ":".join(options)


def build_video(source: Path, editor: Path, music: Path, tts: list[Path], output: Path) -> None:
    for required in (source, editor, music, *tts):
        if not required.exists():
            raise FileNotFoundError(required)
    filters = [
        "[0:v]trim=start=2.05:end=2.95,setpts=PTS-STARTPTS,fps=30[hook]",
        f"[1:v]trim=duration={EDITOR_SECONDS},setpts=PTS-STARTPTS,fps=30[editor]",
        "[0:v]trim=start=0:end=7,setpts=PTS-STARTPTS,fps=30[demo]",
        "[0:v]trim=start=2.18:end=2.28,setpts=PTS-STARTPTS,fps=30,"
        "tpad=stop_mode=clone:stop_duration=4.7[freeze]",
        "[hook][editor][demo][freeze]concat=n=4:v=1:a=0,"
        f"trim=duration={DURATION},setpts=PTS-STARTPTS,"
        "eq=saturation=1.13:contrast=1.055:brightness=0.012,"
        "unsharp=5:5:0.26:5:5:0,vignette=PI/16[vbase]",
    ]
    overlays = [
        box("between(t,0,0.90)+between(t,10.20,22)", 26, 28, 410, 58, "black@0.80"),
        box("between(t,0,0.90)+between(t,10.20,22)", 26, 28, 410, 58, "0x62E6FF@0.95", "3"),
        text_filter("RETROID // DEV LOG", "between(t,0,0.90)+between(t,10.20,22)", 40, 27, "0x8DEBFF", False, "48", 2),
        box("between(t,0,0.90)+between(t,10.20,22)", 726, 28, 328, 58, "black@0.80"),
        text_filter("REAL CODE + GAME", "between(t,0,0.90)+between(t,10.20,22)", 41, 24, "white", False, "750", 2),

        box("between(t,0,0.90)", 52, 350, 976, 410, "black@0.80"),
        box("between(t,0,0.90)", 52, 350, 976, 410, "0x62E6FF@0.96", "5"),
        text_filter("I TAUGHT THE AI", "between(t,0,0.90)", 420, 82, "white", True, border=6),
        text_filter("TO RETREAT", "between(t,0,0.90)", 530, 124, "0xFFCD57", True, border=8),

        text_filter("OUTMATCHED // 10 v 7", "between(t,10.20,11.70)", 270, 43,
                    "0xFFCD57", False, "54", 3, "black@0.75"),
        text_filter("SMOKE DEPLOYED // LOCKS BROKEN", "between(t,11.70,14.60)", 270, 39,
                    "0x8DEBFF", False, "54", 3, "black@0.75"),
        text_filter("RETREAT SPRINT // +18%", "between(t,14.60,17.20)", 270, 43,
                    "0x70EE9E", False, "54", 3, "black@0.75"),

        box("between(t,17.20,20.00)", 88, 470, 904, 580, "black@0.84"),
        box("between(t,17.20,20.00)", 88, 470, 904, 580, "0x62E6FF@0.96", "5"),
        text_filter("TACTICAL SMOKE", "between(t,17.20,20.00)", 535, 78,
                    "0x8DEBFF", True, border=6),
        text_filter("6s COVER", "between(t,17.20,20.00)", 685, 46, "white"),
        text_filter("BREAKS RANGED LOCKS", "between(t,17.20,20.00)", 755, 42, "white"),
        text_filter("CLOSE RANGE STILL COUNTERS", "between(t,17.20,20.00)", 825, 38, "0xFFCD57"),
        text_filter("INFANTRY ONLY", "between(t,17.20,20.00)", 895, 38, "0x70EE9E"),

        box("between(t,20.00,22.00)", 58, 535, 964, 430, "black@0.86"),
        box("between(t,20.00,22.00)", 58, 535, 964, 430, "0xFFCD57@0.98", "5"),
        text_filter("WHAT SHOULD I", "between(t,20.00,22.00)", 605, 86, "white", True, border=6),
        text_filter("CODE NEXT?", "between(t,20.00,22.00)", 712, 122, "0xFFCD57", True, border=8),
        text_filter("COMMENT YOUR FEATURE IDEA", "between(t,20.00,22.00)", 895, 31, "white"),

        text_filter("I TAUGHT THE AI TO RETREAT.", "between(t,0.05,3.05)", 1532, 42,
                    "white", False, border=3, boxed="black@0.82"),
        text_filter("OUTMATCHED SQUADS DEPLOY 6s SMOKE.", "between(t,3.10,7.20)", 1532, 37,
                    "white", False, border=3, boxed="black@0.82"),
        text_filter("RANGED LOCKS BREAK. CLOSE TROOPS STILL SEE.", "between(t,7.20,11.85)", 1532, 33,
                    "white", False, border=3, boxed="black@0.82"),
        text_filter("THEN THE SQUAD SPRINTS FOR COVER.", "between(t,11.85,17.35)", 1532, 37,
                    "white", False, border=3, boxed="black@0.82"),
        text_filter("9 CHECKS PASSED. WHAT SHOULD I CODE NEXT?", "between(t,17.35,22.00)", 1532, 34,
                    "white", False, border=3, boxed="black@0.82"),
    ]
    filters.append("[vbase]" + ",".join(overlays) + "[vout]")

    filters.append(f"[2:a]atrim=duration={DURATION},aresample=48000,volume=0.27[music]")
    delays = (50, 3100, 7200, 11850, 17350)
    voice_labels: list[str] = []
    for input_index, delay in enumerate(delays, start=3):
        label = f"voice{input_index}"
        filters.append(
            f"[{input_index}:a]aresample=48000,atempo=1.25,volume=1.38,"
            f"adelay={delay}|{delay}[{label}]"
        )
        voice_labels.append(f"[{label}]")
    filters.append(
        "[music]" + "".join(voice_labels)
        + "amix=inputs=6:duration=longest:dropout_transition=0,"
        f"atrim=duration={DURATION},loudnorm=I=-14:LRA=7:TP=-1.5,"
        "alimiter=limit=0.90:level=false,volume=0.82[aout]"
    )

    ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    command = [ffmpeg, "-y", "-hide_banner", "-loglevel", "error",
               "-i", str(source), "-i", str(editor), "-i", str(music)]
    for voice in tts:
        command.extend(("-i", str(voice)))
    command.extend((
        "-filter_complex", ";".join(filters), "-map", "[vout]", "-map", "[aout]",
        "-r", "30", "-t", str(DURATION), "-c:v", "libx264", "-preset", "slow", "-crf", "16",
        "-pix_fmt", "yuv420p", "-profile:v", "high", "-level", "4.2",
        "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-movflags", "+faststart", str(output),
    ))
    subprocess.run(command, cwd=ROOT, check=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, default=ART / "raw-smoke.webm")
    parser.add_argument("--output", type=Path, default=ART / "retroid-coded-smoke-feature.mp4")
    parser.add_argument("--reuse-assets", action="store_true",
                        help="reuse an existing editor clip, soundtrack and TTS")
    args = parser.parse_args()
    ART.mkdir(parents=True, exist_ok=True)
    source = args.source.resolve()
    output = args.output.resolve()
    editor = ART / "code-writing.mp4"
    music = ART / "original-tactical-chiptune.wav"
    voices = [ART / "tts" / f"{index:02d}.mp3" for index in range(1, len(TTS_LINES) + 1)]
    if not args.reuse_assets:
        render_editor(editor)
        make_music(music)
        voices = asyncio.run(make_tts(ART / "tts"))
    build_video(source, editor, music, voices, output)


if __name__ == "__main__":
    main()
