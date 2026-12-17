"""Vertical 9:16 Trending MP4 Reel renderer with template pacing, Ken Burns motion, and audio muxing."""

from __future__ import annotations

from dataclasses import dataclass
import io
import math
from pathlib import Path
import shutil
import subprocess
import tempfile
from typing import Callable, Optional
import wave

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageOps

from .models import ReelTemplateId

REEL_W = 720
REEL_H = 1280
REEL_FPS = 24


@dataclass(frozen=True)
class ReelSlide:
    raw_bytes: bytes
    chapter: str
    caption: str = ""


def _find_ffmpeg() -> Optional[str]:
    sys_ff = shutil.which("ffmpeg")
    if sys_ff:
        return sys_ff
    try:
        import imageio_ffmpeg  # type: ignore

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return None


def _generate_beat_wav(path: Path, duration_sec: float, bpm: float, cinematic: bool = False) -> None:
    """Synthesize a clean, royalty-free beat-synced backing groove into a WAV file."""
    sr = 22050
    total_samples = max(sr, int(duration_sec * sr))
    t = np.arange(total_samples, dtype=np.float32) / sr
    beat_sec = 60.0 / bpm

    # Chord progression in Hz (warm major 7th / wedding pop feel)
    chords = [
        (261.63, 329.63, 392.00, 493.88),  # Cmaj7
        (220.00, 261.63, 329.63, 392.00),  # Am7
        (174.61, 220.00, 261.63, 349.23),  # Fmaj7
        (196.00, 246.94, 293.66, 392.00),  # G6
    ]
    bar_len = beat_sec * 4.0
    pad = np.zeros_like(t)
    for b_idx, chord in enumerate(chords):
        mask = ((t // bar_len).astype(np.int32) % 4) == b_idx
        bar_t = (t % bar_len)
        env = np.sin(np.clip(bar_t / bar_len, 0.0, 1.0) * math.pi) ** 0.5
        sig = sum(np.sin(2.0 * math.pi * f * t) for f in chord) * (0.045 if cinematic else 0.035)
        pad[mask] = (sig * env)[mask]

    beat_phase = (t % beat_sec) / beat_sec
    if cinematic:
        # Gentle warm pulse on downbeats
        kick = np.sin(2.0 * math.pi * 65.0 * beat_phase * beat_sec) * np.exp(-beat_phase * 10.0) * 0.14
        mix = pad + kick
    else:
        # Punchy beat drop thump + crisp off-beat hi-tick
        kick_freq = 110.0 * np.exp(-beat_phase * 12.0) + 48.0
        kick = np.sin(2.0 * math.pi * kick_freq * (t % beat_sec)) * np.exp(-beat_phase * 9.0) * 0.34
        half_phase = ((t + beat_sec * 0.5) % beat_sec) / beat_sec
        rng = np.random.default_rng(42)
        hat_noise = rng.uniform(-1.0, 1.0, size=total_samples).astype(np.float32)
        hat = hat_noise * np.exp(-half_phase * 38.0) * 0.07
        mix = pad + kick + hat

    # Smooth fade-in and fade-out
    fade_len = min(total_samples // 6, int(0.6 * sr))
    if fade_len > 1:
        ramp = np.linspace(0.0, 1.0, fade_len, dtype=np.float32)
        mix[:fade_len] *= ramp
        mix[-fade_len:] *= ramp[::-1]

    pcm = np.clip(mix * 28000.0, -32767.0, 32767.0).astype("<i2")
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())


def _prepare_slide_assets(raw_bytes: bytes, warm_grade: bool = False) -> tuple[np.ndarray, np.ndarray]:
    """Decode photo into (blurred 9:16 backdrop BGR, high-res foreground RGB)."""
    with Image.open(io.BytesIO(raw_bytes)) as img:
        img = ImageOps.exif_transpose(img).convert("RGB")
        # Blurred full-bleed backdrop
        bg = ImageOps.fit(img, (REEL_W // 2, REEL_H // 2), method=Image.Resampling.BILINEAR)
        bg = bg.filter(ImageFilter.GaussianBlur(radius=14))
        bg = bg.resize((REEL_W, REEL_H), Image.Resampling.BILINEAR)
        bg_arr = (np.asarray(bg, dtype=np.float32) * 0.42).astype(np.uint8)

        # Keep foreground bounded cleanly for fast Ken Burns slicing
        fg = img.copy()
        fg.thumbnail((1200, 1600), Image.Resampling.BILINEAR)
        fg_arr = np.asarray(fg, dtype=np.uint8)

    if warm_grade:
        fg_f = fg_arr.astype(np.float32)
        fg_f[..., 0] = np.clip(fg_f[..., 0] * 1.06 + 6, 0, 255)
        fg_f[..., 1] = np.clip(fg_f[..., 1] * 1.02 + 2, 0, 255)
        fg_f[..., 2] = np.clip(fg_f[..., 2] * 0.94, 0, 255)
        fg_arr = fg_f.astype(np.uint8)

    return cv2.cvtColor(bg_arr, cv2.COLOR_RGB2BGR), cv2.cvtColor(fg_arr, cv2.COLOR_RGB2BGR)


def _draw_overlay(frame_bgr: np.ndarray, title: str, chapter: str, template: ReelTemplateId, slide_idx: int, total_slides: int) -> np.ndarray:
    """Stamp crisp wedding/event pill, chapter label, and subtle progress bar onto frame."""
    rgb = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2RGB)
    pil_img = Image.fromarray(rgb)
    draw = ImageDraw.Draw(pil_img, "RGBA")
    font = ImageFont.load_default()

    # Top progress segments (Instagram Story / Reel style)
    margin = 24
    gap = 6
    seg_w = max(8, (REEL_W - 2 * margin - gap * (total_slides - 1)) // max(1, total_slides))
    for i in range(total_slides):
        x0 = margin + i * (seg_w + gap)
        col = (255, 255, 255, 235) if i <= slide_idx else (255, 255, 255, 85)
        draw.rounded_rectangle([x0, 26, x0 + seg_w, 32], radius=3, fill=col)

    # Top brand badge + chapter pill
    if template == ReelTemplateId.CINEMATIC:
        draw.rectangle([0, 0, REEL_W, 84], fill=(10, 6, 14, 150))
        draw.rectangle([0, REEL_H - 120, REEL_W, REEL_H], fill=(10, 6, 14, 165))

    pill_text = f"  {chapter.upper()}  •  MOMENTMATCH  "
    draw.rounded_rectangle([26, 48, min(REEL_W - 26, 26 + len(pill_text) * 8 + 20), 82], radius=16, fill=(24, 16, 28, 175))
    draw.text((36, 59), pill_text, fill=(253, 224, 71, 255), font=font)

    if title:
        draw.rounded_rectangle([26, REEL_H - 96, REEL_W - 26, REEL_H - 36], radius=16, fill=(18, 12, 22, 165))
        draw.text((44, REEL_H - 72), title[:54], fill=(255, 255, 255, 245), font=font)

    return cv2.cvtColor(np.asarray(pil_img), cv2.COLOR_RGB2BGR)


def _render_slide_frame(
    bg_bgr: np.ndarray,
    fg_bgr: np.ndarray,
    progress: float,
    template: ReelTemplateId,
) -> np.ndarray:
    """Compose a single 720x1280 animated frame for the given normalized slide progress [0..1]."""
    frame = bg_bgr.copy()
    fh, fw = fg_bgr.shape[:2]

    if template == ReelTemplateId.POLAROID:
        # Cream tint over blurred background + centered white Polaroid frame
        cream = np.full_like(frame, (238, 244, 250))
        frame = cv2.addWeighted(frame, 0.55, cream, 0.45, 0)
        card_w, card_h = 610, 820
        x0 = (REEL_W - card_w) // 2
        y0 = (REEL_H - card_h) // 2 - 20
        cv2.rectangle(frame, (x0 + 8, y0 + 12), (x0 + card_w + 8, y0 + card_h + 12), (30, 25, 35), -1)
        cv2.rectangle(frame, (x0, y0), (x0 + card_w, y0 + card_h), (252, 250, 248), -1)
        inner_w, inner_h = card_w - 40, card_h - 120
        zoom = 1.0 + 0.06 * progress
        scale = max(inner_w / fw, inner_h / fh) * zoom
        rw, rh = max(inner_w, int(round(fw * scale))), max(inner_h, int(round(fh * scale)))
        resized = cv2.resize(fg_bgr, (rw, rh), interpolation=cv2.INTER_LINEAR)
        cx, cy = (rw - inner_w) // 2, (rh - inner_h) // 2
        crop = resized[cy : cy + inner_h, cx : cx + inner_w]
        frame[y0 + 22 : y0 + 22 + inner_h, x0 + 20 : x0 + 20 + inner_w] = crop
        return frame

    # Full vertical or centered zoomed-fit onto blurred backdrop
    base_scale = min((REEL_W - 24) / fw, (REEL_H - 220) / fh)
    if fh >= fw * 1.15:
        base_scale = max(REEL_W / fw, (REEL_H - 120) / fh)

    if template == ReelTemplateId.BEAT_DROP:
        zoom = 1.0 + 0.14 * (progress ** 0.7)
    elif template == ReelTemplateId.SPEED_RAMP:
        zoom = 1.02 + 0.11 * math.sin(progress * math.pi * 0.5)
    else:
        zoom = 1.0 + 0.08 * progress

    nw, nh = max(2, int(round(fw * base_scale * zoom))), max(2, int(round(fh * base_scale * zoom)))
    resized = cv2.resize(fg_bgr, (nw, nh), interpolation=cv2.INTER_LINEAR)

    # Crop to fit within REEL_W x REEL_H
    crop_w = min(REEL_W, nw)
    crop_h = min(REEL_H, nh)
    sx = max(0, (nw - crop_w) // 2)
    sy = max(0, int((nh - crop_h) * (0.35 if fh < fw else 0.42)))
    patch = resized[sy : sy + crop_h, sx : sx + crop_w]

    dx = (REEL_W - crop_w) // 2
    dy = (REEL_H - crop_h) // 2
    frame[dy : dy + crop_h, dx : dx + crop_w] = patch
    return frame


def build_trending_reel_mp4(
    slides: list[ReelSlide],
    output_mp4_path: Path,
    template: ReelTemplateId = ReelTemplateId.BEAT_DROP,
    title: str = "My Wedding Highlights",
    include_music: bool = True,
    custom_audio_bytes: Optional[bytes] = None,
    custom_audio_ext: str = ".mp3",
    on_progress: Optional[Callable[[int, int], None]] = None,
) -> Path:
    """Render a vertical 9:16 MP4 reel with beat pacing, transitions, and optional audio muxing."""
    if not slides:
        raise ValueError("At least 1 photo is required to create a reel.")

    warm = template == ReelTemplateId.CINEMATIC
    durations_sec: list[float] = []
    for idx in range(len(slides)):
        if template == ReelTemplateId.BEAT_DROP:
            durations_sec.append(0.80 if idx % 2 == 0 else 0.95)
        elif template == ReelTemplateId.SPEED_RAMP:
            if idx == 0 or idx == len(slides) - 1:
                durations_sec.append(1.5)
            else:
                durations_sec.append(0.68)
        elif template == ReelTemplateId.POLAROID:
            durations_sec.append(1.3)
        else:
            durations_sec.append(1.45)

    output_mp4_path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        raw_mp4 = tmp / "video_only.mp4"
        writer = cv2.VideoWriter(str(raw_mp4), cv2.VideoWriter_fourcc(*"mp4v"), REEL_FPS, (REEL_W, REEL_H))
        if not writer.isOpened():
            raise RuntimeError("Could not initialize MP4 video writer.")

        prev_last_frame: Optional[np.ndarray] = None
        total = len(slides)
        try:
            for idx, slide in enumerate(slides):
                if on_progress:
                    on_progress(idx + 1, total)
                bg_bgr, fg_bgr = _prepare_slide_assets(slide.raw_bytes, warm_grade=warm)
                n_frames = max(6, int(round(durations_sec[idx] * REEL_FPS)))
                trans_frames = min(5, n_frames // 3)

                for f_i in range(n_frames):
                    prog = f_i / max(1, n_frames - 1)
                    frame = _render_slide_frame(bg_bgr, fg_bgr, prog, template)
                    frame = _draw_overlay(frame, title, slide.chapter or "Highlights", template, idx, total)

                    if f_i < trans_frames:
                        alpha = (f_i + 1) / float(trans_frames)
                        if template == ReelTemplateId.BEAT_DROP and idx > 0:
                            # Crisp white flash on the beat drop
                            white = np.full_like(frame, 255)
                            flash_w = max(0.0, 0.55 * (1.0 - alpha))
                            frame = cv2.addWeighted(frame, 1.0 - flash_w, white, flash_w, 0)
                        elif prev_last_frame is not None:
                            frame = cv2.addWeighted(prev_last_frame, 1.0 - alpha, frame, alpha, 0)

                    writer.write(frame)
                    if f_i == n_frames - 1:
                        prev_last_frame = frame
        finally:
            writer.release()

        ffmpeg_exe = _find_ffmpeg()
        if not ffmpeg_exe:
            shutil.move(str(raw_mp4), str(output_mp4_path))
            return output_mp4_path

        total_dur = sum(durations_sec)
        audio_input: Optional[Path] = None
        if custom_audio_bytes:
            ext = custom_audio_ext if custom_audio_ext.startswith(".") else f".{custom_audio_ext}"
            audio_input = tmp / f"user_audio{ext}"
            audio_input.write_bytes(custom_audio_bytes)
        elif include_music:
            audio_input = tmp / "beat.wav"
            bpm = 128.0 if template in (ReelTemplateId.BEAT_DROP, ReelTemplateId.SPEED_RAMP) else 92.0
            _generate_beat_wav(
                audio_input,
                duration_sec=total_dur + 0.5,
                bpm=bpm,
                cinematic=(template == ReelTemplateId.CINEMATIC),
            )

        cmd = [ffmpeg_exe, "-y", "-i", str(raw_mp4)]
        if audio_input is not None:
            cmd.extend(["-stream_loop", "-1", "-i", str(audio_input)])
        cmd.extend(
            [
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "23",
                "-pix_fmt",
                "yuv420p",
                "-movflags",
                "+faststart",
            ]
        )
        if audio_input is not None:
            fade_start = max(0.2, total_dur - 0.8)
            cmd.extend(
                [
                    "-map",
                    "0:v:0",
                    "-map",
                    "1:a:0",
                    "-c:a",
                    "aac",
                    "-b:a",
                    "128k",
                    "-af",
                    f"afade=t=out:st={fade_start:.2f}:d=0.8",
                    "-shortest",
                ]
            )
        cmd.append(str(output_mp4_path))

        proc = subprocess.run(cmd, capture_output=True, timeout=180)
        if proc.returncode != 0 or not output_mp4_path.is_file():
            # Fallback to raw mp4v if audio/ffmpeg step fails on an unusual audio codec
            if custom_audio_bytes and include_music:
                shutil.move(str(raw_mp4), str(output_mp4_path))
                return output_mp4_path
            raise RuntimeError(proc.stderr.decode("utf-8", errors="ignore")[:300] or "MP4 encoding failed.")

    return output_mp4_path
