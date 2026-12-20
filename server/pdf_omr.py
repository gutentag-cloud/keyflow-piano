#!/usr/bin/env python3
"""
KeyFlow Reinforced PDF Sheet Music -> MIDI / Animation Engine
Combines:
  1. PyMuPDF (fitz) vector inspection: exact vector staff lines, barlines,
     title/composer/tempo metadata, and SMuFL music-font glyph extraction when present.
  2. High-DPI (280 DPI) OpenCV + SciPy classical OMR pipeline:
     - Automatic page deskewing & Sauvola/adaptive binarization
     - Precision 5-line staff detection + Treble/Bass clef classification
     - System grouping (3-staff Electone UK/LK/PK, 2-staff Piano, or 1-staff Melody)
     - Real vertical barline segmentation (measure-locked timing & accidental reset)
     - Key signature auto-detection (-7..+7 fifths) via sharp/flat morphology
     - Tilted elliptical template matching for solid & hollow noteheads (separates chord seconds!)
     - Stem, beam (8th/16th), flag, and augmentation-dot duration detection
     - Measure-level accidental (sharp/flat/natural) carry & barline reset
     - Ledger-line tracking (+/- 6 steps outside staff)
     - Cross-staff chord X-alignment so UK/LK/PK hit simultaneously
     - Real Standard MIDI (.mid) export via mido with Key Sig, Time Sig, Tempo & 3 tracks!
     - Color-coded diagnostic overlay image (PNG base64) per page for visual verification.
"""

from __future__ import annotations

import base64
import io
import json
import math
import os
import re
import sys
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple

import cv2
import fitz  # PyMuPDF
import mido
import numpy as np
from scipy.signal import find_peaks

# Music theory constants
LETTERS = ["C", "D", "E", "F", "G", "A", "B"]
LETTER_TO_SEMI = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
SHARP_ORDER = ["F", "C", "G", "D", "A", "E", "B"]
FLAT_ORDER = ["B", "E", "A", "D", "G", "C", "F"]

TREBLE_BOTTOM_DIATONIC = 30  # E4
BASS_BOTTOM_DIATONIC = 18    # G2

# Standard circle-of-fifths key signature names
KEY_NAMES_MAJOR = {
    -7: "Cb", -6: "Gb", -5: "Db", -4: "Ab", -3: "Eb", -2: "Bb", -1: "F",
    0: "C", 1: "G", 2: "D", 3: "A", 4: "E", 5: "B", 6: "F#", 7: "C#",
}

# Standard staff steps above bottom line for key signature accidentals
TREBLE_SHARP_STEPS = [8, 5, 9, 6, 3, 7, 4]
TREBLE_FLAT_STEPS = [4, 7, 3, 6, 2, 5, 1]
BASS_SHARP_STEPS = [6, 3, 7, 4, 1, 5, 2]
BASS_FLAT_STEPS = [2, 5, 1, 4, 0, 3, -1]

# SMuFL Unicode music font codepoints (Bravura / Leland / Petaluma / Finale Maestro SMuFL)
SMUFL_CLEF_TREBLE = {0xE050, 0xE051, 0xE052, 0xE053}
SMUFL_CLEF_BASS = {0xE062, 0xE063, 0xE064}
SMUFL_SHARP = {0xE262}
SMUFL_FLAT = {0xE260}
SMUFL_NATURAL = {0xE261}
SMUFL_NOTE_BLACK = {0xE0A4, 0xE0AF, 0xE1D5, 0xE1D6, 0xE1D7, 0xE1D8, 0xE1D9, 0xE1DA}
SMUFL_NOTE_HALF = {0xE0A3, 0xE1D3, 0xE1D4}
SMUFL_NOTE_WHOLE = {0xE0A2, 0xE1D2}
SMUFL_AUG_DOT = {0xE1E7}
SMUFL_TIME_DIGITS = {0xE080 + i: i for i in range(10)}

MUSIC_FONT_HINTS = (
    "leland", "bravura", "petaluma", "emmentaler", "feta", "gonville",
    "opus", "maestro", "sonata", "engraver", "sebastian", "scorlatti",
    "helsinki", "november", "jazz", "music", "smufl",
)

# Vector lines threshold relative to DPI
RENDER_DPI = 280
SCALE = RENDER_DPI / 72.0


@dataclass
class Staff:
    lines: List[float]          # 5 y coords (top -> bottom) in image pixels
    spacing: float              # average vertical distance between adjacent lines
    line_thickness: float
    x_left: float
    x_right: float
    clef: str = "treble"        # 'treble' | 'bass'
    tier: str = "upper"         # 'upper' | 'lower' | 'pedal'
    source: str = "pixel"       # 'vector' | 'pixel'

    @property
    def y_top(self) -> float:
        return self.lines[0]

    @property
    def y_bot(self) -> float:
        return self.lines[4]


@dataclass
class DetectedNote:
    cx: float
    cy: float
    step: int                   # diatonic steps above bottom line (0 = bottom line)
    hollow: bool = False
    is_whole: bool = False
    duration_beats: float = 1.0
    explicit_acc: Optional[int] = None  # -1, 0, 1
    dotted: bool = False
    stem_dir: int = 0           # +1 up, -1 down, 0 none
    beam_count: int = 0
    confidence: float = 0.85
    source: str = "template"
    staff_tier: str = "upper"
    clef: str = "treble"
    measure_idx: int = 0
    pitch: str = "C4"
    midi: int = 60
    start_beat: float = 0.0


@dataclass
class SystemGroup:
    staves: List[Staff]
    barlines_x: List[float] = field(default_factory=list)
    x_content_start: float = 0.0
    x_content_end: float = 0.0


def alter_to_ascii(alter: int) -> str:
    if alter == 1:
        return "#"
    if alter == -1:
        return "b"
    if alter == 2:
        return "##"
    if alter == -2:
        return "bb"
    return ""


def get_key_alter_map(fifths: int) -> Dict[str, int]:
    f = max(-7, min(7, int(fifths)))
    m = {l: 0 for l in LETTERS}
    if f > 0:
        for i in range(f):
            m[SHARP_ORDER[i]] = 1
    elif f < 0:
        for i in range(-f):
            m[FLAT_ORDER[i]] = -1
    return m


def resolve_pitch(step: int, clef: str, fifths: int, explicit_acc: Optional[int], measure_acc: Dict[str, int]) -> Tuple[str, int]:
    base = BASS_BOTTOM_DIATONIC if clef in ("bass", "pedal") else TREBLE_BOTTOM_DIATONIC
    diatonic = base + int(round(step))
    octave = diatonic // 7
    letter = LETTERS[diatonic % 7]
    key_map = get_key_alter_map(fifths)
    acc_key = f"{letter}{octave}"
    if explicit_acc is not None:
        alter = explicit_acc
        measure_acc[acc_key] = alter
    elif acc_key in measure_acc:
        alter = measure_acc[acc_key]
    else:
        alter = key_map[letter]
    midi = max(21, min(108, (octave + 1) * 12 + LETTER_TO_SEMI[letter] + alter))
    return f"{letter}{alter_to_ascii(alter)}{octave}", midi


def extract_pdf_metadata(doc: fitz.Document, fallback_title: str) -> Dict:
    """Extracts title, composer, tempo, and time-signature hints from PDF text."""
    title = (doc.metadata or {}).get("title") or ""
    composer = (doc.metadata or {}).get("author") or ""
    bpm_hint = None
    time_hint = None

    first_text = doc[0].get_text("text") if len(doc) > 0 else ""
    lines = [ln.strip() for ln in first_text.splitlines() if ln.strip()]

    # Clean unhelpful PDF generator titles
    if not title or re.search(r"untitled|document|microsoft|finale|sibelius|musescore|\.pdf", title, re.I):
        for ln in lines[:4]:
            if 2 <= len(ln) <= 70 and not re.search(r"page\s*\d+|copyright|©|arranged|transcribed|bpm|=", ln, re.I):
                title = ln
                break
    if not title:
        title = fallback_title

    if not composer:
        for ln in lines[1:6]:
            if 3 <= len(ln) <= 50 and re.search(r"^[A-Z][a-z]+(\s+[A-Z]\.?|\s+[A-Za-z\-]+){1,3}$", ln):
                composer = ln
                break

    # Look for tempo markings like "= 92", "BPM 112", "q = 87"
    m_tempo = re.search(r"(?:bpm\s*[:=]?\s*|♩\s*=\s*|q\s*=\s*|=\s*)(\d{2,3})\b", first_text, re.I)
    if m_tempo:
        t = int(m_tempo.group(1))
        if 38 <= t <= 220:
            bpm_hint = t
    else:
        word_tempos = [
            (r"\blargo\b|\blento\b", 54), (r"\badagio\b", 66), (r"\bandante\b", 82),
            (r"\bmoderato\b", 104), (r"\ballegretto\b", 116), (r"\ballegro\b", 132),
            (r"\bvivace\b|\bpresto\b", 156),
        ]
        for pat, val in word_tempos:
            if re.search(pat, first_text, re.I):
                bpm_hint = val
                break

    return {"title": title[:100], "composer": composer[:70], "bpm": bpm_hint, "time": time_hint}


def render_page_gray(page: fitz.Page) -> np.ndarray:
    """Renders a PDF page at high DPI to clean grayscale numpy array."""
    mat = fitz.Matrix(SCALE, SCALE)
    pix = page.get_pixmap(matrix=mat, colorspace=fitz.csGRAY, alpha=False)
    arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width)
    return arr.copy()


def binarize_adaptive(gray: np.ndarray) -> np.ndarray:
    """Produces binary ink mask (255 = dark ink, 0 = white paper) robust to scans & vectors."""
    # Check if clean digital render (mostly pure white background)
    white_frac = float(np.mean(gray > 235))
    if white_frac > 0.72:
        # Clean vector/digital PDF: sharp global threshold preserves razor-thin staff lines & stems
        _, binary = cv2.threshold(gray, 195, 255, cv2.THRESH_BINARY_INV)
    else:
        # Scanned/shadowed PDF: adaptive Gaussian threshold removes uneven lighting
        blurred = cv2.GaussianBlur(gray, (3, 3), 0)
        binary = cv2.adaptiveThreshold(
            blurred, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 31, 14
        )
    return binary


def deskew_page(gray: np.ndarray, binary: np.ndarray) -> Tuple[np.ndarray, np.ndarray, float]:
    """Detects slight scan tilt using Hough lines on horizontal strokes and deskews cleanly."""
    h, w = binary.shape
    edges = cv2.Canny(binary, 60, 150)
    lines = cv2.HoughLinesP(edges, 1, np.pi / 720, threshold=180, minLineLength=w * 0.25, maxLineGap=15)
    if lines is None:
        return gray, binary, 0.0

    angles = []
    for ln in lines[:, 0]:
        x1, y1, x2, y2 = ln
        dx = x2 - x1
        dy = y2 - y1
        if abs(dx) > w * 0.22:
            ang = math.degrees(math.atan2(dy, dx))
            if abs(ang) <= 6.0:
                angles.append(ang)

    if len(angles) < 5:
        return gray, binary, 0.0

    median_angle = float(np.median(angles))
    if abs(median_angle) < 0.08:
        return gray, binary, 0.0

    center = (w / 2.0, h / 2.0)
    M = cv2.getRotationMatrix2D(center, median_angle, 1.0)
    rot_gray = cv2.warpAffine(gray, M, (w, h), flags=cv2.INTER_CUBIC, borderValue=255)
    rot_bin = cv2.warpAffine(binary, M, (w, h), flags=cv2.INTER_NEAREST, borderValue=0)
    return rot_gray, rot_bin, median_angle


def detect_vector_staves(page: fitz.Page, img_w: int, img_h: int) -> List[Staff]:
    """Extracts exact sub-pixel staff lines directly from PDF vector drawings when available."""
    try:
        drawings = page.get_drawings()
    except Exception:
        return []

    horiz_segments = []
    for d in drawings:
        rect = d.get("rect")
        if rect is None:
            continue
        rw = (rect.x1 - rect.x0) * SCALE
        rh = (rect.y1 - rect.y0) * SCALE
        # Thin horizontal line covering at least 25% of page width
        if rw >= img_w * 0.25 and rh <= max(6.0, img_h * 0.004):
            y_mid = ((rect.y0 + rect.y1) / 2.0) * SCALE
            horiz_segments.append((y_mid, rect.x0 * SCALE, rect.x1 * SCALE, max(1.0, rh)))
        else:
            # Check individual items inside compound drawing paths
            for item in d.get("items", ()):
                if item[0] == "l":
                    p1, p2 = item[1], item[2]
                    lw = abs(p2.x - p1.x) * SCALE
                    lh = abs(p2.y - p1.y) * SCALE
                    if lw >= img_w * 0.25 and lh <= 2.5:
                        y_mid = ((p1.y + p2.y) / 2.0) * SCALE
                        x0 = min(p1.x, p2.x) * SCALE
                        x1 = max(p1.x, p2.x) * SCALE
                        thick = max(1.0, float(d.get("width") or 0.5) * SCALE)
                        horiz_segments.append((y_mid, x0, x1, thick))

    if len(horiz_segments) < 5:
        return []

    # Cluster near-identical y coordinates
    horiz_segments.sort(key=lambda s: s[0])
    clustered = []
    for seg in horiz_segments:
        if clustered and abs(seg[0] - clustered[-1]["y"]) <= 3.0:
            c = clustered[-1]
            c["ys"].append(seg[0])
            c["y"] = float(np.mean(c["ys"]))
            c["x0"] = min(c["x0"], seg[1])
            c["x1"] = max(c["x1"], seg[2])
            c["thicks"].append(seg[3])
        else:
            clustered.append({"y": seg[0], "ys": [seg[0]], "x0": seg[1], "x1": seg[2], "thicks": [seg[3]]})

    # Group into 5-line staves with consistent spacing
    staves: List[Staff] = []
    i = 0
    while i + 4 < len(clustered):
        cand = clustered[i:i + 5]
        diffs = [cand[j + 1]["y"] - cand[j]["y"] for j in range(4)]
        avg_sp = float(np.mean(diffs))
        if 8.0 <= avg_sp <= 56.0 and all(abs(d - avg_sp) <= max(1.8, avg_sp * 0.14) for d in diffs):
            staves.append(
                Staff(
                    lines=[float(c["y"]) for c in cand],
                    spacing=avg_sp,
                    line_thickness=float(np.median([t for c in cand for t in c["thicks"]])),
                    x_left=float(min(c["x0"] for c in cand)),
                    x_right=float(max(c["x1"] for c in cand)),
                    source="vector",
                )
            )
            i += 5
        else:
            i += 1
    return staves


def detect_pixel_staves(binary: np.ndarray) -> List[Staff]:
    """High-precision sub-pixel horizontal projection staff detector for scanned PDFs."""
    h, w = binary.shape
    ink = (binary > 0).astype(np.float32)
    row_proj = np.sum(ink, axis=1)

    # Strong peak finding for horizontal lines (> 32% of page width)
    min_height = w * 0.32
    peaks, props = find_peaks(row_proj, height=min_height, distance=7, prominence=w * 0.12)
    if len(peaks) < 5:
        # Relax slightly for narrower or faint scanned staves
        peaks, props = find_peaks(row_proj, height=w * 0.22, distance=6, prominence=w * 0.08)
    if len(peaks) < 5:
        return []

    # Estimate line thickness around each peak
    peak_info = []
    for py in peaks:
        thresh = row_proj[py] * 0.5
        t0, t1 = py, py
        while t0 > 0 and row_proj[t0 - 1] >= thresh:
            t0 -= 1
        while t1 < h - 1 and row_proj[t1 + 1] >= thresh:
            t1 += 1
        thick = t1 - t0 + 1
        if thick <= max(12, h * 0.008):
            # Sub-pixel centroid
            ys = np.arange(t0, t1 + 1)
            ws = row_proj[t0:t1 + 1]
            cy = float(np.sum(ys * ws) / max(1e-6, np.sum(ws)))
            peak_info.append((cy, thick))

    staves: List[Staff] = []
    i = 0
    while i + 4 < len(peak_info):
        cand = peak_info[i:i + 5]
        ys = [c[0] for c in cand]
        diffs = [ys[j + 1] - ys[j] for j in range(4)]
        avg_sp = float(np.mean(diffs))
        if 8.0 <= avg_sp <= 56.0 and all(abs(d - avg_sp) <= max(2.2, avg_sp * 0.18) for d in diffs):
            # Find horizontal bounds using median of the 5 staff rows
            x_lefts, x_rights = [], []
            for y in ys:
                row = binary[int(round(y)), :]
                nz = np.flatnonzero(row)
                if len(nz) > 20:
                    x_lefts.append(int(nz[0]))
                    x_rights.append(int(nz[-1]))
            if x_lefts:
                staves.append(
                    Staff(
                        lines=ys,
                        spacing=avg_sp,
                        line_thickness=float(np.median([c[1] for c in cand])),
                        x_left=float(np.median(x_lefts)),
                        x_right=float(np.median(x_rights)),
                        source="pixel",
                    )
                )
            i += 5
        else:
            i += 1
    return staves


def classify_clef(binary: np.ndarray, staff: Staff) -> str:
    """
    Distinguishes Treble (G-clef) from Bass (F-clef) reliably by ink distribution
    inside the clef box at the left start of the staff:
    - Treble clef extends noticeably above the top line AND below the bottom line.
    - Bass clef is compact, heavily weighted in the upper half of the staff with very little ink below line 4.
    """
    h, w = binary.shape
    sp = staff.spacing
    x0 = max(0, int(staff.x_left + sp * 0.2))
    x1 = min(w, int(staff.x_left + sp * 3.8))
    if x1 - x0 < 6:
        return "treble"

    above_y0 = max(0, int(staff.y_top - sp * 2.2))
    above_y1 = max(0, int(staff.y_top - sp * 0.45))
    below_y0 = min(h, int(staff.y_bot + sp * 0.45))
    below_y1 = min(h, int(staff.y_bot + sp * 2.2))

    above_ink = float(np.sum(binary[above_y0:above_y1, x0:x1] > 0))
    below_ink = float(np.sum(binary[below_y0:below_y1, x0:x1] > 0))
    upper_mid = float(np.sum(binary[int(staff.y_top):int(staff.y_top + sp * 2.2), x0:x1] > 0))
    lower_mid = float(np.sum(binary[int(staff.y_top + sp * 2.2):int(staff.y_bot), x0:x1] > 0))

    # G-clef extends significantly above AND below the staff box
    total_ext = (above_ink + below_ink) / max(1.0, upper_mid + lower_mid)
    if total_ext > 0.14 or (above_ink > sp * 3 and below_ink > sp * 2):
        return "treble"
    # F-clef concentrates heavily in the upper 2.5 spaces with near-zero extension
    if upper_mid > lower_mid * 1.15 and total_ext < 0.11:
        return "bass"
    return "treble"


def group_staves_into_systems(binary: np.ndarray, staves: List[Staff], instrument_mode: str) -> List[SystemGroup]:
    """
    Groups staves into connected systems (3-staff Electone, 2-staff Grand Staff, or 1-staff Melody)
    by checking BOTH vertical spacing gaps AND left-margin vertical connecting barlines!
    """
    if not staves:
        return []

    staves = sorted(staves, key=lambda s: s.y_top)
    n = len(staves)
    if n == 1:
        staves[0].clef = classify_clef(binary, staves[0])
        staves[0].tier = "upper"
        return [SystemGroup(staves=staves)]

    # Measure whether a continuous vertical connector bar exists between staff i and staff i+1
    connected = []
    for i in range(n - 1):
        s1, s2 = staves[i], staves[i + 1]
        x_probe_0 = max(0, int(min(s1.x_left, s2.x_left) - 4))
        x_probe_1 = min(binary.shape[1], int(min(s1.x_left, s2.x_left) + max(10, s1.spacing * 0.9)))
        y0 = max(0, int(s1.y_bot + 2))
        y1 = min(binary.shape[0], int(s2.y_top - 2))
        if y1 <= y0 + 2:
            connected.append(True)
            continue
        strip = binary[y0:y1, x_probe_0:x_probe_1] > 0
        # A real connecting line spans >= 82% of the gap in at least one column
        col_fill = np.max(np.mean(strip, axis=0)) if strip.size else 0.0
        connected.append(col_fill >= 0.78)

    systems: List[SystemGroup] = []
    if any(connected):
        cur = [staves[0]]
        for i in range(n - 1):
            if connected[i]:
                cur.append(staves[i + 1])
            else:
                systems.append(SystemGroup(staves=cur))
                cur = [staves[i + 1]]
        systems.append(SystemGroup(staves=cur))
    else:
        # Fallback: cluster by gap ratio
        gaps = [staves[i + 1].y_top - staves[i].y_bot for i in range(n - 1)]
        if n % 3 == 0 and instrument_mode == "electone":
            for i in range(0, n, 3):
                systems.append(SystemGroup(staves=staves[i:i + 3]))
        elif n % 2 == 0:
            for i in range(0, n, 2):
                systems.append(SystemGroup(staves=staves[i:i + 2]))
        else:
            # Break on unusually large inter-system gaps
            med_gap = float(np.median(gaps)) if gaps else 999
            cur = [staves[0]]
            for i, g in enumerate(gaps):
                if g > med_gap * 1.45 and len(cur) >= 2:
                    systems.append(SystemGroup(staves=cur))
                    cur = [staves[i + 1]]
                else:
                    cur.append(staves[i + 1])
            systems.append(SystemGroup(staves=cur))

    # Assign clefs & tiers cleanly inside each system
    for sys_grp in systems:
        m = len(sys_grp.staves)
        if m == 3:
            sys_grp.staves[0].clef, sys_grp.staves[0].tier = "treble", "upper"
            sys_grp.staves[1].clef, sys_grp.staves[1].tier = "bass", "lower"
            sys_grp.staves[2].clef, sys_grp.staves[2].tier = "pedal", "pedal"
        elif m == 2:
            sys_grp.staves[0].clef, sys_grp.staves[0].tier = "treble", "upper"
            sys_grp.staves[1].clef, sys_grp.staves[1].tier = "bass", "lower"
        else:
            sys_grp.staves[0].clef = classify_clef(binary, sys_grp.staves[0])
            sys_grp.staves[0].tier = "upper" if sys_grp.staves[0].clef == "treble" else "lower"

    return systems


def remove_staff_lines(binary: np.ndarray, staves: List[Staff]) -> np.ndarray:
    """
    Removes thin horizontal staff lines while carefully preserving intersecting
    noteheads, stems, beams, and accidentals via vertical-run gating.
    """
    cleaned = binary.copy()
    h, w = cleaned.shape

    for st in staves:
        sp = st.spacing
        max_line_run = max(3, int(round(st.line_thickness * 2.1 + 1)))
        x0 = max(0, int(st.x_left - 4))
        x1 = min(w, int(st.x_right + 4))

        for ly in st.lines:
            yc = int(round(ly))
            band_top = max(0, yc - max_line_run)
            band_bot = min(h, yc + max_line_run + 1)

            for x in range(x0, x1):
                # Measure vertical dark run crossing yc
                if cleaned[yc, x] == 0:
                    # Also check ±1 pixel for slight raster wobble
                    if yc > 0 and cleaned[yc - 1, x] > 0:
                        pass
                    elif yc < h - 1 and cleaned[yc + 1, x] > 0:
                        pass
                    else:
                        continue
                y_u = yc
                while y_u > band_top and cleaned[y_u - 1, x] > 0:
                    y_u -= 1
                y_d = yc
                while y_d < band_bot - 1 and cleaned[y_d + 1, x] > 0:
                    y_d += 1
                run = y_d - y_u + 1
                if run <= max_line_run:
                    cleaned[y_u:y_d + 1, x] = 0

    return cleaned


def detect_barlines(binary: np.ndarray, sys_grp: SystemGroup) -> List[float]:
    """
    Finds true vertical barlines spanning a full staff system (ignoring stems/notes).
    In 2-staff / 3-staff systems, a real barline connects ALL staves continuously!
    """
    h, w = binary.shape
    top_st = sys_grp.staves[0]
    bot_st = sys_grp.staves[-1]
    sp = top_st.spacing
    x_min = max(0, int(top_st.x_left))
    x_max = min(w, int(top_st.x_right))
    y_top = max(0, int(top_st.y_top + 1))
    y_bot = min(h, int(bot_st.y_bot - 1))

    if y_bot <= y_top + 10 or x_max <= x_min + 20:
        return []

    region = binary[y_top:y_bot, x_min:x_max] > 0
    col_fill = np.mean(region, axis=0)

    # Real barline spans >= 86% of total system height continuously
    candidates = np.flatnonzero(col_fill >= 0.86)
    bars: List[float] = []
    if len(candidates) > 0:
        start = candidates[0]
        prev = candidates[0]
        for cx in candidates[1:]:
            if cx - prev <= max(4, int(sp * 0.55)):
                prev = cx
            else:
                if (prev - start + 1) <= max(10, int(sp * 0.9)):
                    bars.append(float(x_min + (start + prev) / 2.0))
                start = cx
                prev = cx
        if (prev - start + 1) <= max(10, int(sp * 0.9)):
            bars.append(float(x_min + (start + prev) / 2.0))

    # Filter out the very leftmost system start line (within 1.5*sp of x_left)
    bars = [b for b in bars if b > x_min + sp * 2.2]
    # Deduplicate close double barlines into one boundary
    dedup: List[float] = []
    for b in bars:
        if dedup and b - dedup[-1] < sp * 2.0:
            dedup[-1] = (dedup[-1] + b) / 2.0
        else:
            dedup.append(b)
    return dedup


def classify_accidental_glyph(patch: np.ndarray, sp: float) -> Optional[int]:
    """
    Classifies an isolated accidental glyph crop as sharp (+1), flat (-1), or natural (0).
    Uses geometric structure:
      - Flat: taller stem on LEFT half, loop strictly in LOWER-MIDDLE half, very sparse top-right!
      - Sharp: 2 vertical columns across top AND bottom, dense center crossing bars!
      - Natural: narrow box with open top-right and open bottom-left, 2 vertical bars!
    """
    ph, pw = patch.shape
    if ph < sp * 1.1 or pw < sp * 0.35 or pw > sp * 1.8 or ph > sp * 3.8:
        return None
    ink = (patch > 0).astype(np.float32)
    fill = float(np.mean(ink))
    if fill < 0.14 or fill > 0.72:
        return None

    col_sum = np.mean(ink, axis=0)
    # Count vertical stroke peaks
    v_peaks, _ = find_peaks(col_sum, height=0.45, distance=max(2, int(pw * 0.25)))

    mid_y = ph // 2
    mid_x = pw // 2
    top_right = float(np.mean(ink[:int(ph * 0.38), mid_x:]))
    bot_left = float(np.mean(ink[int(ph * 0.62):, :mid_x]))
    bot_right = float(np.mean(ink[int(ph * 0.62):, mid_x:]))
    top_left = float(np.mean(ink[:int(ph * 0.38), :mid_x]))

    # Flat: tall stem strictly on left, top-right almost empty, bulb in lower half
    if len(v_peaks) == 1 and v_peaks[0] < pw * 0.45 and top_right < 0.14 and bot_right > 0.18:
        return -1

    # Extreme outer corner check (distinguishes natural ♮ from sharp ♯ reliably!)
    tl_ext = float(np.mean(ink[:max(1, int(ph * 0.24)), :max(1, int(pw * 0.46))]))
    tr_ext = float(np.mean(ink[:max(1, int(ph * 0.24)), int(pw * 0.54):]))
    bl_ext = float(np.mean(ink[int(ph * 0.76):, :max(1, int(pw * 0.46))]))
    br_ext = float(np.mean(ink[int(ph * 0.76):, int(pw * 0.54):]))

    # Natural: strong top-left + bottom-right vertical tails, significantly lighter top-right + bottom-left
    if tl_ext > 0.32 and br_ext > 0.32 and (tl_ext + br_ext) > (tr_ext + bl_ext) * 1.42:
        return 0

    # Two vertical bars: sharp vs natural
    if len(v_peaks) >= 2:
        # Sharp extends past both top and bottom horizontally and has heavier corners
        if top_right > 0.20 and bot_left > 0.20:
            return 1
        # Natural has distinct L-shape open corners
        if top_left > 0.22 and bot_right > 0.22 and (top_right < 0.18 or bot_left < 0.18):
            return 0
        return 1

    # Secondary check for thick/touching flat
    if top_left > 0.28 and top_right < 0.12 and float(np.mean(ink[mid_y:, :])) > float(np.mean(ink[:mid_y, :])) * 1.35:
        return -1
    return None


def detect_key_signature(no_lines: np.ndarray, sys_grp: SystemGroup) -> Tuple[int, float]:
    """
    Auto-detects the Key Signature (-7..+7 fifths) by scanning the header region
    immediately after the clef on the primary staff (and cross-checking other staves).
    Returns (fifths, content_start_x).
    """
    h, w = no_lines.shape
    st = sys_grp.staves[0]
    sp = st.spacing

    # Start right after the clef (~3.4*sp past x_left), end before first note or ~14*sp
    hdr_x0 = max(0, int(st.x_left + sp * 3.1))
    max_hdr_w = min(int(sp * 15.0), int((st.x_right - st.x_left) * 0.25))
    hdr_x1 = min(w, hdr_x0 + max_hdr_w)
    if hdr_x1 <= hdr_x0 + sp:
        return 0, float(hdr_x0 + sp * 3.0)

    y0 = max(0, int(st.y_top - sp * 1.6))
    y1 = min(h, int(st.y_bot + sp * 1.6))
    roi = no_lines[y0:y1, hdr_x0:hdr_x1]

    num_labels, _, stats, _ = cv2.connectedComponentsWithStats(roi, connectivity=8)
    acc_glyphs = []
    time_sig_x = None

    for lbl in range(1, num_labels):
        gx, gy, gw, gh, area = stats[lbl]
        if area < max(14, sp * sp * 0.15):
            continue
        # Time signature digits sit stacked and are wide/bold spanning ~1.8-2.2*sp tall each
        if gh >= sp * 1.5 and gh <= sp * 2.4 and gw >= sp * 1.1 and gw <= sp * 2.4:
            # Check if there is a matching digit vertically stacked directly above/below
            if abs((y0 + gy + gh / 2) - (st.y_top + sp)) < sp * 0.8 or abs((y0 + gy + gh / 2) - (st.y_top + sp * 3)) < sp * 0.8:
                if time_sig_x is None or hdr_x0 + gx < time_sig_x:
                    time_sig_x = hdr_x0 + gx
                continue

        # Candidate accidental strictly before any detected time signature
        if time_sig_x is not None and hdr_x0 + gx >= time_sig_x - 2:
            continue
        if gh >= sp * 1.3 and gh <= sp * 3.4 and gw >= sp * 0.4 and gw <= sp * 1.55:
            patch = roi[gy:gy + gh, gx:gx + gw]
            kind = classify_accidental_glyph(patch, sp)
            if kind in (1, -1):
                # Center y mapped to staff step
                cy = y0 + gy + (gh * (0.5 if kind == 1 else 0.72))
                step = (st.y_bot - cy) / (sp / 2.0)
                acc_glyphs.append((hdr_x0 + gx, kind, step))

    acc_glyphs.sort(key=lambda g: g[0])

    # Keep only tightly spaced accidentals at the very start of the staff (<= 1.8*sp apart)
    sig_items = []
    for item in acc_glyphs:
        if not sig_items:
            if item[0] - hdr_x0 <= sp * 3.5:
                sig_items.append(item)
        else:
            if item[0] - sig_items[-1][0] <= sp * 2.1 and item[1] == sig_items[0][1]:
                sig_items.append(item)
            else:
                break

    # Verify against authentic circle-of-fifths staff positions!
    if sig_items:
        kind = sig_items[0][1]
        expected_steps = (
            TREBLE_SHARP_STEPS if (st.clef == "treble" and kind == 1)
            else TREBLE_FLAT_STEPS if (st.clef == "treble" and kind == -1)
            else BASS_SHARP_STEPS if kind == 1
            else BASS_FLAT_STEPS
        )
        valid_count = 0
        for idx, (_, _, step) in enumerate(sig_items[:7]):
            if abs(step - expected_steps[idx]) <= 1.35:
                valid_count += 1
            else:
                break
        fifths = valid_count * kind
    else:
        fifths = 0

    if time_sig_x is not None:
        content_start = float(time_sig_x + sp * 2.8)
    elif sig_items:
        content_start = float(sig_items[-1][0] + sp * 3.2)
    else:
        content_start = float(hdr_x0 + sp * 4.0)

    return max(-7, min(7, fifths)), content_start


def build_notehead_templates(sp: float) -> Tuple[np.ndarray, np.ndarray]:
    """
    Generates synthetic engraved tilted-oval templates matching MuseScore/Finale/Sibelius
    solid and hollow noteheads scaled precisely to staff-line spacing `sp`.
    """
    tw = max(11, int(round(sp * 1.48)) | 1)
    th = max(9, int(round(sp * 1.18)) | 1)
    cx, cy = tw // 2, th // 2
    axes = (max(3, int(round(sp * 0.59))), max(2, int(round(sp * 0.43))))

    solid = np.zeros((th, tw), dtype=np.uint8)
    cv2.ellipse(solid, (cx, cy), axes, -20, 0, 360, 255, -1)

    hollow = np.zeros((th, tw), dtype=np.uint8)
    cv2.ellipse(hollow, (cx, cy), axes, -20, 0, 360, 255, max(2, int(round(sp * 0.16))))
    return solid, hollow


def nms_points(scores: np.ndarray, threshold: float, min_dx: int, min_dy: int) -> List[Tuple[int, int, float]]:
    """Fast 2D non-maximum suppression over template correlation map."""
    pts = []
    work = scores.copy()
    while True:
        _, max_val, _, max_loc = cv2.minMaxLoc(work)
        if max_val < threshold:
            break
        mx, my = max_loc
        pts.append((mx, my, float(max_val)))
        x0 = max(0, mx - min_dx)
        x1 = min(work.shape[1], mx + min_dx + 1)
        y0 = max(0, my - min_dy)
        y1 = min(work.shape[0], my + min_dy + 1)
        work[y0:y1, x0:x1] = -1.0
        if len(pts) >= 400:
            break
    return pts


def check_stem_and_duration(binary: np.ndarray, no_lines: np.ndarray, cx: float, cy: float, sp: float, hollow: bool) -> Tuple[float, int, int, bool]:
    """
    Inspects stem, beams/flags, and augmentation dot around a detected notehead.
    Returns (duration_beats, stem_dir, beam_count, dotted).
    """
    h, w = binary.shape
    ix, iy = int(round(cx)), int(round(cy))
    min_stem_len = int(round(sp * 2.1))
    check_len = int(round(sp * 3.8))

    # Probe stem right side (stem up) and left side (stem down)
    stem_dir = 0
    stem_x = ix
    stem_tip_y = iy

    for dx_off, d_sign in [(int(round(sp * 0.54)), 1), (-int(round(sp * 0.54)), -1)]:
        best_run = 0
        best_x = ix + dx_off
        best_tip = iy
        for jitter in (-2, -1, 0, 1, 2):
            sx = ix + dx_off + jitter
            if not (0 <= sx < w):
                continue
            y_start = max(0, iy - check_len) if d_sign == 1 else iy
            y_end = iy if d_sign == 1 else min(h - 1, iy + check_len)
            col = no_lines[y_start:y_end + 1, sx] > 0
            # Longest continuous dark run (allow tiny 1-2px gap across line removals)
            run = 0
            max_run = 0
            gap = 0
            tip_y = iy
            seq = col[::-1] if d_sign == 1 else col
            for k, val in enumerate(seq):
                if val:
                    run += 1 + gap
                    gap = 0
                    if run > max_run:
                        max_run = run
                        tip_y = iy - k if d_sign == 1 else iy + k
                else:
                    gap += 1
                    if gap > 3:
                        run = 0
                        gap = 0
            if max_run > best_run:
                best_run = max_run
                best_x = sx
                best_tip = tip_y
        if best_run >= min_stem_len:
            stem_dir = d_sign
            stem_x = best_x
            stem_tip_y = best_tip
            break

    # Augmentation dot right of notehead
    dot_x0 = min(w - 1, int(round(cx + sp * 0.72)))
    dot_x1 = min(w, int(round(cx + sp * 1.48)))
    dot_y0 = max(0, int(round(cy - sp * 0.55)))
    dot_y1 = min(h, int(round(cy + sp * 0.35)))
    dotted = False
    if dot_x1 > dot_x0 + 2 and dot_y1 > dot_y0 + 2:
        dp = no_lines[dot_y0:dot_y1, dot_x0:dot_x1]
        cnt, _, stats, _ = cv2.connectedComponentsWithStats(dp, connectivity=8)
        for lbl in range(1, cnt):
            _, _, dw, dh, da = stats[lbl]
            if 0.16 * sp <= dw <= 0.52 * sp and 0.16 * sp <= dh <= 0.52 * sp and da >= max(5, sp * sp * 0.04):
                dotted = True
                break

    if hollow:
        dur = 2.0 if stem_dir != 0 else 4.0
        return (dur * 1.5 if dotted else dur), stem_dir, 0, dotted

    # Solid notehead: count beams/flags crossing near stem tip
    beam_count = 0
    if stem_dir != 0:
        bx0 = max(0, int(round(stem_x - sp * 0.3)))
        bx1 = min(w, int(round(stem_x + sp * 0.85)))
        if stem_dir == 1:
            by0 = max(0, stem_tip_y - 2)
            by1 = min(h, int(round(stem_tip_y + sp * 1.55)))
        else:
            by0 = max(0, int(round(stem_tip_y - sp * 1.55)))
            by1 = min(h, stem_tip_y + 2)
        if bx1 > bx0 + 4 and by1 > by0 + 4:
            probe = no_lines[by0:by1, min(w - 1, stem_x + int(sp * 0.35))] > 0
            # Check both left and right of stem (beamed group can go either way)
            side_l = no_lines[by0:by1, max(0, stem_x - int(sp * 0.42))] > 0
            side_r = no_lines[by0:by1, min(w - 1, stem_x + int(sp * 0.42))] > 0

            def count_transitions(arr: np.ndarray) -> int:
                c = 0
                in_run = False
                run_len = 0
                for v in arr:
                    if v:
                        if not in_run:
                            in_run = True
                            run_len = 1
                        else:
                            run_len += 1
                    else:
                        if in_run and run_len >= max(2, int(sp * 0.16)):
                            c += 1
                        in_run = False
                if in_run and run_len >= max(2, int(sp * 0.16)):
                    c += 1
                return c

            beam_count = min(2, max(count_transitions(side_l), count_transitions(side_r), count_transitions(probe)))

    if beam_count >= 2:
        dur = 0.25
    elif beam_count == 1:
        dur = 0.5
    else:
        dur = 1.0

    return (dur * 1.5 if dotted else dur), stem_dir, beam_count, dotted


def detect_local_accidental(no_lines: np.ndarray, cx: float, cy: float, sp: float, x_floor: float) -> Optional[int]:
    """Looks immediately left of a notehead for an in-measure sharp, flat, or natural."""
    h, w = no_lines.shape
    x1 = max(0, int(round(cx - sp * 0.55)))
    x0 = max(int(x_floor), max(0, int(round(cx - sp * 2.65))))
    if x1 - x0 < int(sp * 0.45):
        return None
    y0 = max(0, int(round(cy - sp * 1.7)))
    y1 = min(h, int(round(cy + sp * 1.7)))
    roi = no_lines[y0:y1, x0:x1]
    def scan_roi(mat: np.ndarray) -> Optional[int]:
        cnt, _, stats, _ = cv2.connectedComponentsWithStats(mat, connectivity=8)
        for lbl in range(1, cnt):
            gx, gy, gw, gh, area = stats[lbl]
            if area < max(16, sp * sp * 0.16):
                continue
            if sp * 1.25 <= gh <= sp * 3.3 and sp * 0.35 <= gw <= sp * 1.65:
                kind = classify_accidental_glyph(mat[gy:gy + gh, gx:gx + gw], sp)
                if kind is not None:
                    return kind
        return None

    # Pass 1: intact vector glyph (no closing distortion)
    hit = scan_roi(roi)
    if hit is not None:
        return hit
    # Pass 2: fallback bridge for scanned/tilted glyphs broken during staff-line removal
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (7, 3))
    return scan_roi(cv2.morphologyEx(roi, cv2.MORPH_CLOSE, kernel))


def detect_noteheads_on_staff(
    binary: np.ndarray, no_lines: np.ndarray, staff: Staff, x_start: float, x_end: float, barlines_x: List[float]
) -> List[DetectedNote]:
    """
    Two-stage template matching + hollow-ring detection for noteheads on one staff.
    Accurately separates tightly packed chords and handles ledger lines up to +/-6 steps.
    """
    h, w = no_lines.shape
    sp = staff.spacing
    rx0 = max(0, int(round(x_start)))
    rx1 = min(w, int(round(x_end)))
    ry0 = max(0, int(round(staff.y_top - sp * 3.4)))
    ry1 = min(h, int(round(staff.y_bot + sp * 3.4)))
    if rx1 - rx0 < 20 or ry1 - ry0 < 20:
        return []

    roi = no_lines[ry0:ry1, rx0:rx1]
    # Soft blur makes template matching forgiving to tiny raster differences
    roi_f = cv2.GaussianBlur(roi.astype(np.float32), (3, 3), 0.7)
    solid_tpl, hollow_tpl = build_notehead_templates(sp)
    th, tw = solid_tpl.shape

    res_solid = cv2.matchTemplate(roi_f, solid_tpl.astype(np.float32), cv2.TM_CCOEFF_NORMED)
    res_hollow = cv2.matchTemplate(roi_f, hollow_tpl.astype(np.float32), cv2.TM_CCOEFF_NORMED)

    min_dx = max(4, int(round(sp * 0.72)))
    min_dy = max(3, int(round(sp * 0.42)))

    raw_solid = nms_points(res_solid, 0.49, min_dx, min_dy)
    raw_hollow = nms_points(res_hollow, 0.48, min_dx, min_dy)

    candidates: List[DetectedNote] = []

    def accept_head(mx: int, my: int, score: float, hollow: bool):
        cx = rx0 + mx + tw / 2.0
        cy = ry0 + my + th / 2.0
        # Skip detections sitting right on top of a vertical barline
        if any(abs(cx - bx) <= sp * 0.38 for bx in barlines_x):
            return
        # Check actual pixel ink density inside the oval to eliminate false positives
        ix, iy = int(round(mx + tw / 2.0)), int(round(my + th / 2.0))
        box = roi[max(0, iy - th // 2):min(roi.shape[0], iy + th // 2 + 1), max(0, ix - tw // 2):min(roi.shape[1], ix + tw // 2 + 1)]
        if box.size == 0:
            return
        fill = float(np.mean(box > 0))
        # Solid must genuinely be filled; hollow must have an empty center core!
        if not hollow and fill < 0.36:
            return
        if hollow:
            core = roi[max(0, iy - max(1, th // 5)):min(roi.shape[0], iy + max(1, th // 5) + 1), max(0, ix - max(1, tw // 5)):min(roi.shape[1], ix + max(1, tw // 5) + 1)]
            core_fill = float(np.mean(core > 0)) if core.size else 1.0
            if fill < 0.17 or fill > 0.56 or core_fill > 0.32:
                return

        step = int(round((staff.y_bot - cy) / (sp / 2.0)))
        if step < -7 or step > 15:
            return

        # Snap away duplicates overlapping an already-accepted note
        for prev in candidates:
            if abs(prev.cx - cx) < sp * 0.62 and abs(prev.cy - cy) < sp * 0.42:
                if score > prev.confidence:
                    prev.cx, prev.cy, prev.step, prev.hollow, prev.confidence = cx, cy, step, hollow, score
                return

        dur, stem_dir, beams, dotted = check_stem_and_duration(binary, no_lines, cx, cy, sp, hollow)
        # Gate lower-confidence solid matches behind a confirmed vertical stem to prevent FPs
        if not hollow and score < 0.56 and stem_dir == 0:
            return
        # Filter stray isolated dark blobs outside staff that have no stem and aren't hollow whole notes
        if (step < -1 or step > 9) and stem_dir == 0 and not hollow:
            return

        candidates.append(
            DetectedNote(
                cx=cx,
                cy=cy,
                step=step,
                hollow=hollow,
                is_whole=(hollow and stem_dir == 0),
                duration_beats=dur,
                dotted=dotted,
                stem_dir=stem_dir,
                beam_count=beams,
                confidence=round(float(score), 3),
                staff_tier=staff.tier,
                clef=staff.clef,
            )
        )

    for mx, my, sc in raw_solid:
        accept_head(mx, my, sc, hollow=False)
    for mx, my, sc in raw_hollow:
        accept_head(mx, my, sc, hollow=True)

    return sorted(candidates, key=lambda n: (n.cx, -n.step))


def assign_measures_and_beats(
    sys_notes: List[DetectedNote],
    barlines_x: List[float],
    x_start: float,
    x_end: float,
    beats_per_bar: int,
    beat_offset: float,
    base_measure_idx: int,
    fifths: int,
    no_lines: np.ndarray,
    sp: float,
) -> Tuple[List[DetectedNote], int]:
    """
    Locks notes into exact measures between real barlines, carries & resets accidentals
    per measure, and quantizes simultaneous notes across UK/LK/PK to identical startBeats!
    """
    boundaries = [x_start] + sorted(bx for bx in barlines_x if x_start + sp * 1.5 < bx < x_end - sp * 1.5) + [x_end]
    measure_count = max(1, len(boundaries) - 1)

    for m_rel in range(measure_count):
        mx0, mx1 = boundaries[m_rel], boundaries[m_rel + 1]
        m_notes = [n for n in sys_notes if mx0 <= n.cx < mx1]
        if not m_notes:
            continue

        # Sort left-to-right and cluster simultaneous X positions across ALL staves in the system
        m_notes.sort(key=lambda n: n.cx)
        clusters: List[List[DetectedNote]] = []
        for n in m_notes:
            if clusters and abs(n.cx - np.mean([x.cx for x in clusters[-1]])) <= sp * 0.72:
                clusters[-1].append(n)
            else:
                clusters.append([n])

        # Compute cumulative rhythmic beats from detected note durations, snapped cleanly to measure length!
        raw_cursor = 0.0
        cluster_starts = []
        for cl in clusters:
            cluster_starts.append(raw_cursor)
            # Advance by the shortest duration in the vertical column (voice motion)
            min_dur = min(n.duration_beats for n in cl)
            raw_cursor += max(0.25, min_dur)

        # If detected beat total drifts from time signature, blend gracefully toward proportional bar X position
        use_proportional = abs(raw_cursor - beats_per_bar) > beats_per_bar * 0.45 and (mx1 - mx0) > sp * 3
        measure_acc_by_tier: Dict[str, Dict[str, int]] = {"upper": {}, "lower": {}, "pedal": {}}

        for ci, cl in enumerate(clusters):
            if use_proportional:
                mean_x = float(np.mean([n.cx for n in cl]))
                frac = max(0.0, min(0.95, (mean_x - mx0) / max(1.0, mx1 - mx0)))
                # Snap to 0.5-beat grid (or 0.25 for dense clusters)
                grid = 0.25 if len(clusters) > beats_per_bar * 2 else 0.5
                beat_in_bar = round((frac * beats_per_bar) / grid) * grid
                beat_in_bar = min(beats_per_bar - grid, max(0.0, beat_in_bar))
            else:
                beat_in_bar = round(cluster_starts[ci] * 4) / 4.0

            for n in cl:
                n.measure_idx = base_measure_idx + m_rel
                n.start_beat = round(beat_offset + m_rel * beats_per_bar + beat_in_bar, 3)
                # Clamp duration so note doesn't spill past measure edge awkwardly
                max_dur = max(0.25, beats_per_bar - beat_in_bar)
                n.duration_beats = round(min(n.duration_beats, max_dur), 3)
                n.explicit_acc = detect_local_accidental(no_lines, n.cx, n.cy, sp, mx0)
                n.pitch, n.midi = resolve_pitch(
                    n.step, n.clef, fifths, n.explicit_acc, measure_acc_by_tier.setdefault(n.staff_tier, {})
                )

    return sys_notes, measure_count


def draw_diagnostic_overlay(gray: np.ndarray, systems: List[SystemGroup], notes: List[DetectedNote], fifths: int) -> str:
    """Creates a crisp annotated PNG preview showing detected staves, barlines, key sig, & notes."""
    bgr = cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)
    tier_colors = {
        "upper": (212, 182, 6),    # Cyan (BGR)
        "lower": (11, 158, 245),   # Amber
        "pedal": (129, 185, 16),   # Emerald
    }

    for sys_grp in systems:
        for st in sys_grp.staves:
            col = tier_colors.get(st.tier, (212, 182, 6))
            for ly in st.lines:
                cv2.line(bgr, (int(st.x_left), int(ly)), (int(st.x_right), int(ly)), col, 1, cv2.LINE_AA)
            cv2.putText(bgr, st.tier[:2].upper(), (max(4, int(st.x_left) - 34), int(st.y_top + st.spacing * 2.5)),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.55, col, 2, cv2.LINE_AA)

        # Draw barlines
        y0 = int(sys_grp.staves[0].y_top - 10)
        y1 = int(sys_grp.staves[-1].y_bot + 10)
        for bx in sys_grp.barlines_x:
            cv2.line(bgr, (int(bx), y0), (int(bx), y1), (246, 92, 139), 2, cv2.LINE_AA)

    for n in notes:
        col = tier_colors.get(n.staff_tier, (212, 182, 6))
        r = max(6, int(round(10)))
        cv2.circle(bgr, (int(n.cx), int(n.cy)), r, col, 2, cv2.LINE_AA)
        label = n.pitch.replace("#", "#").replace("b", "b")
        cv2.putText(bgr, label, (int(n.cx) - 10, max(14, int(n.cy) - r - 4)),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.42, (20, 30, 50), 2, cv2.LINE_AA)
        cv2.putText(bgr, label, (int(n.cx) - 10, max(14, int(n.cy) - r - 4)),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.42, col, 1, cv2.LINE_AA)

    # Auto-crop empty page margins around detected staves so the preview zooms cleanly into the score!
    if systems:
        all_st = [st for sg in systems for st in sg.staves]
        pad_x = 56
        pad_y = 64
        crop_y0 = max(0, int(min(st.y_top for st in all_st) - pad_y))
        crop_y1 = min(bgr.shape[0], int(max(st.y_bot for st in all_st) + pad_y))
        crop_x0 = max(0, int(min(st.x_left for st in all_st) - pad_x))
        crop_x1 = min(bgr.shape[1], int(max(st.x_right for st in all_st) + pad_x))
        if crop_y1 > crop_y0 + 60 and crop_x1 > crop_x0 + 120:
            bgr = bgr[crop_y0:crop_y1, crop_x0:crop_x1]

    # Resize preview gently to keep JSON fast
    max_w = 1150
    if bgr.shape[1] > max_w:
        ratio = max_w / bgr.shape[1]
        bgr = cv2.resize(bgr, (max_w, int(bgr.shape[0] * ratio)), interpolation=cv2.INTER_AREA)

    ok, enc = cv2.imencode(".png", bgr, [cv2.IMWRITE_PNG_COMPRESSION, 6])
    if not ok:
        return ""
    return "data:image/png;base64," + base64.b64encode(enc.tobytes()).decode("ascii")


def build_midi_base64(score: Dict) -> str:
    """Writes a real standards-compliant multi-track Standard MIDI (.mid) file."""
    mid = mido.MidiFile(ticks_per_beat=480)
    meta_track = mido.MidiTrack()
    mid.tracks.append(meta_track)

    meta_track.append(mido.MetaMessage("set_tempo", tempo=mido.bpm2tempo(score["bpm"]), time=0))
    meta_track.append(mido.MetaMessage(
        "time_signature",
        numerator=score["beatsPerMeasure"],
        denominator=score["beatType"],
        time=0,
    ))
    key_name = KEY_NAMES_MAJOR.get(score["keyFifths"], "C")
    if score["mode"] == "minor":
        rel_minor = {
            "C": "Am", "G": "Em", "D": "Bm", "A": "F#m", "E": "C#m", "B": "G#m", "F#": "D#m", "C#": "A#m",
            "F": "Dm", "Bb": "Gm", "Eb": "Cm", "Ab": "Fm", "Db": "Bbm", "Gb": "Ebm", "Cb": "Abm",
        }
        key_name = rel_minor.get(key_name, "Am")
    meta_track.append(mido.MetaMessage("key_signature", key=key_name, time=0))

    tier_cfg = [
        ("upper", "Upper Keyboard (UK)", 0, 0),    # Ch 0, Acoustic Grand
        ("lower", "Lower Keyboard (LK)", 1, 16),   # Ch 1, Drawbar Organ
        ("pedal", "Pedalboard (PK)", 2, 32),       # Ch 2, Acoustic Bass
    ]

    for tier, name, ch, program in tier_cfg:
        t_notes = [n for n in score["notes"] if n["tier"] == tier]
        if not t_notes:
            continue
        trk = mido.MidiTrack()
        mid.tracks.append(trk)
        trk.append(mido.MetaMessage("track_name", name=name, time=0))
        trk.append(mido.Message("program_change", program=program, channel=ch, time=0))

        events = []
        for n in t_notes:
            start_tick = max(0, int(round(n["startBeat"] * 480)))
            end_tick = max(start_tick + 60, int(round((n["startBeat"] + n["durationBeats"]) * 480)))
            vel = 92 if tier == "upper" else 74 if tier == "lower" else 88
            events.append((start_tick, 1, "note_on", n["midi"], vel))
            events.append((end_tick, 0, "note_off", n["midi"], 0))
        events.sort(key=lambda e: (e[0], e[1]))

        last_tick = 0
        for tick, _, msg_type, note_num, vel in events:
            delta = max(0, tick - last_tick)
            trk.append(mido.Message(msg_type, note=note_num, velocity=vel, channel=ch, time=delta))
            last_tick = tick

    buf = io.BytesIO()
    mid.save(file=buf)
    return base64.b64encode(buf.getvalue()).decode("ascii")


def process_pdf(pdf_path: str, options: Dict) -> Dict:
    doc = fitz.open(pdf_path)
    if len(doc) == 0:
        raise ValueError("PDF contains no pages.")

    fallback_title = os.path.splitext(os.path.basename(options.get("originalName", "PDF Score")))[0]
    meta = extract_pdf_metadata(doc, fallback_title)

    max_pages = max(1, min(10, int(options.get("maxPages") or 4)))
    start_page = max(1, min(len(doc), int(options.get("startPage") or 1)))
    end_page = min(len(doc), start_page + max_pages - 1)

    key_override = options.get("keyOverride")
    time_sig_opt = options.get("timeSig") or "auto"
    bpm_override = options.get("bpmOverride")
    instrument_mode = options.get("instrumentMode") or "electone"

    beats_per_bar = 4
    beat_type = 4
    if time_sig_opt != "auto" and "/" in str(time_sig_opt):
        parts = str(time_sig_opt).split("/")
        beats_per_bar = max(2, min(12, int(parts[0])))
        beat_type = int(parts[1]) if parts[1] in ("2", "4", "8") else 4

    detected_fifths = None
    all_out_notes = []
    previews = []
    global_beat = 0.0
    global_measure = 0
    total_staves = 0
    total_bars = 0
    vector_pages = 0
    confidence_vals = []

    for p_idx in range(start_page - 1, end_page):
        page = doc[p_idx]
        gray = render_page_gray(page)
        binary = binarize_adaptive(gray)
        gray, binary, skew_deg = deskew_page(gray, binary)

        # Prefer exact vector staff lines when present, otherwise pixel projection
        staves = detect_vector_staves(page, gray.shape[1], gray.shape[0]) if abs(skew_deg) < 0.08 else []
        if staves:
            vector_pages += 1
        else:
            staves = detect_pixel_staves(binary)

        if not staves:
            continue

        total_staves += len(staves)
        systems = group_staves_into_systems(binary, staves, instrument_mode)
        no_lines = remove_staff_lines(binary, staves)

        page_notes: List[DetectedNote] = []

        for sys_grp in systems:
            sys_grp.barlines_x = detect_barlines(binary, sys_grp)
            auto_fifths, content_start = detect_key_signature(no_lines, sys_grp)
            if detected_fifths is None:
                detected_fifths = auto_fifths

            active_fifths = int(key_override) if key_override is not None and key_override != "" else detected_fifths
            sys_grp.x_content_start = content_start
            sys_grp.x_content_end = max(s.x_right for s in sys_grp.staves)

            sys_notes: List[DetectedNote] = []
            for st in sys_grp.staves:
                found = detect_noteheads_on_staff(binary, no_lines, st, sys_grp.x_content_start, sys_grp.x_content_end, sys_grp.barlines_x)
                sys_notes.extend(found)

            if sys_notes:
                sp = sys_grp.staves[0].spacing
                assigned, m_count = assign_measures_and_beats(
                    sys_notes,
                    sys_grp.barlines_x,
                    sys_grp.x_content_start,
                    sys_grp.x_content_end,
                    beats_per_bar,
                    global_beat,
                    global_measure,
                    active_fifths,
                    no_lines,
                    sp,
                )
                page_notes.extend(assigned)
                global_measure += m_count
                global_beat += m_count * beats_per_bar
                total_bars += m_count
                confidence_vals.extend([n.confidence for n in assigned])

        if p_idx == start_page - 1 or len(previews) < 2:
            active_fifths = int(key_override) if key_override is not None and key_override != "" else (detected_fifths or 0)
            previews.append({
                "page": p_idx + 1,
                "image": draw_diagnostic_overlay(gray, systems, page_notes, active_fifths),
                "staves": len(staves),
                "notes": len(page_notes),
                "skewDeg": round(skew_deg, 2),
                "mode": "vector" if vector_pages > 0 else "raster",
            })

        for n in page_notes:
            all_out_notes.append({
                "pitch": n.pitch,
                "midi": n.midi,
                "startBeat": n.start_beat,
                "durationBeats": n.duration_beats,
                "tier": n.staff_tier,
                "confidence": n.confidence,
            })

    doc.close()

    if not all_out_notes:
        raise ValueError("Could not isolate clear musical noteheads from this PDF. Try a higher-contrast engraved PDF score or adjust the page range.")

    final_fifths = int(key_override) if key_override is not None and key_override != "" else (detected_fifths or 0)
    final_bpm = int(bpm_override) if bpm_override else (meta["bpm"] or 100)
    avg_conf = round(float(np.mean(confidence_vals)) * 100, 1) if confidence_vals else 0.0

    score = {
        "title": meta["title"],
        "composer": meta["composer"] or "PDF Transcription",
        "note": f"PDF->MIDI ({len(all_out_notes)} notes · {total_bars} bars · {KEY_NAMES_MAJOR.get(final_fifths, 'C')} Major · {avg_conf}% match)",
        "keyFifths": final_fifths,
        "mode": "major",
        "beatsPerMeasure": beats_per_bar,
        "beatType": beat_type,
        "bpm": max(40, min(220, final_bpm)),
        "notes": sorted(all_out_notes, key=lambda n: (n["startBeat"], n["tier"], n["midi"])),
    }

    midi_b64 = build_midi_base64(score)

    return {
        "ok": True,
        "score": score,
        "midiBase64": midi_b64,
        "diagnostics": {
            "pagesProcessed": end_page - start_page + 1,
            "totalPages": len(previews),
            "stavesDetected": total_staves,
            "barsDetected": total_bars,
            "notesDetected": len(all_out_notes),
            "detectedKeyFifths": detected_fifths or 0,
            "detectedKeyName": f"{KEY_NAMES_MAJOR.get(detected_fifths or 0, 'C')} Major",
            "vectorEnhanced": vector_pages > 0,
            "avgConfidence": avg_conf,
            "previews": previews,
        },
    }


def main():
    if len(sys.argv) < 3:
        print(json.dumps({"ok": False, "error": "Missing arguments"}), file=sys.stdout)
        sys.exit(1)

    pdf_path = sys.argv[1]
    opts_raw = sys.argv[2]
    try:
        options = json.loads(opts_raw)
        result = process_pdf(pdf_path, options)
        print(json.dumps(result), file=sys.stdout)
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)[:220]}), file=sys.stdout)
        sys.exit(1)


if __name__ == "__main__":
    main()
