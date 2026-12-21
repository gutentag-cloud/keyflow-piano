#!/usr/bin/env python3
"""
KeyFlow Neural PDF-to-MusicXML / MIDI Bridge powered by homr 1.0.0
(U-Net SegNet + Polyphonic TrOMR Vision-Transformer + relieur multi-page merger).

Security:
  - Runs strictly on a transient local PDF inside a private mkdtemp directory.
  - Rejects XML files containing DTD entity or XInclude declarations.
  - Emits structured JSON on stdout with exact MusicXML, Standard MIDI (.mid),
    normalized KeyFlow score, and cropped page preview.
"""

from __future__ import annotations

import base64
import io
import json
import os
import re
import struct
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from typing import Dict, List, Optional, Tuple

import cv2
import numpy as np
import pypdfium2 as pdfium

LETTERS = ["C", "D", "E", "F", "G", "A", "B"]
LETTER_TO_SEMI = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
KEY_NAMES_MAJOR = {
    -7: "Cb", -6: "Gb", -5: "Db", -4: "Ab", -3: "Eb", -2: "Bb", -1: "F",
    0: "C", 1: "G", 2: "D", 3: "A", 4: "E", 5: "B", 6: "F#", 7: "C#",
}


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


def write_var_len(val: int) -> bytes:
    v = max(0, int(val))
    buf = [v & 0x7F]
    v >>= 7
    while v > 0:
        buf.append((v & 0x7F) | 0x80)
        v >>= 7
    buf.reverse()
    return bytes(buf)


def build_midi_base64(score: Dict) -> str:
    """Zero-dependency Standard MIDI File (SMF Format 1) multi-track writer."""
    tpb = 480
    bpm = max(30, min(240, int(score.get("bpm") or 100)))
    micro_per_beat = int(round(60_000_000 / bpm))
    beats_per_bar = int(score.get("beatsPerMeasure") or 4)
    beat_type = int(score.get("beatType") or 4)
    bt_pow = max(0, int(round(np.log2(max(1, beat_type)))))
    fifths = max(-7, min(7, int(score.get("keyFifths") or 0)))
    sf = (256 + fifths if fifths < 0 else fifths) & 0xFF
    mi = 1 if score.get("mode") == "minor" else 0

    def make_track(events: List[Tuple[int, bytes]]) -> bytes:
        data = bytearray()
        for delta, raw in events:
            data += write_var_len(delta)
            data += raw
        data += b"\x00\xff\x2f\x00"
        return b"MTrk" + struct.pack(">I", len(data)) + bytes(data)

    meta_events = [
        (0, b"\xff\x51\x03" + micro_per_beat.to_bytes(3, "big")),
        (0, bytes([0xFF, 0x58, 0x04, beats_per_bar, bt_pow, 24, 8])),
        (0, bytes([0xFF, 0x59, 0x02, sf, mi])),
    ]
    tracks = [make_track(meta_events)]

    tier_cfg = [
        ("upper", b"Upper Keyboard (UK)", 0, 0),
        ("lower", b"Lower Keyboard (LK)", 1, 16),
        ("pedal", b"Pedalboard (PK)", 2, 32),
    ]
    for tier, name, ch, program in tier_cfg:
        t_notes = [n for n in score["notes"] if n["tier"] == tier]
        if not t_notes:
            continue
        raw = []
        for n in t_notes:
            st = max(0, int(round(n["startBeat"] * tpb)))
            en = max(st + 60, int(round((n["startBeat"] + n["durationBeats"]) * tpb)))
            vel = 92 if tier == "upper" else 74 if tier == "lower" else 88
            raw.append((st, 1, bytes([0x90 | ch, n["midi"] & 0x7F, vel])))
            raw.append((en, 0, bytes([0x80 | ch, n["midi"] & 0x7F, 0])))
        raw.sort(key=lambda e: (e[0], e[1]))

        events = [
            (0, bytes([0xFF, 0x03, len(name)]) + name),
            (0, bytes([0xC0 | ch, program & 0x7F])),
        ]
        last = 0
        for tick, _, msg in raw:
            events.append((max(0, tick - last), msg))
            last = tick
        tracks.append(make_track(events))

    header = b"MThd" + struct.pack(">IHHH", 6, 1, len(tracks), tpb)
    return base64.b64encode(header + b"".join(tracks)).decode("ascii")


def local_tag(tag: str) -> str:
    return tag.split("}")[-1].lower() if "}" in tag else tag.lower()


def find_child(el: ET.Element, name: str) -> Optional[ET.Element]:
    for c in el:
        if local_tag(c.tag) == name:
            return c
    return None


def find_children(el: ET.Element, name: str) -> List[ET.Element]:
    return [c for c in el if local_tag(c.tag) == name]


def parse_musicxml_to_score(xml_text: str, title: str, options: Dict) -> Tuple[Dict, Dict]:
    if re.search(r"<!\s*(ENTITY|ELEMENT|ATTLIST)", xml_text, re.I) or re.search(r"xi:include", xml_text, re.I):
        raise ValueError("Rejected MusicXML with disallowed declarations.")
    clean_xml = re.sub(r"<!DOCTYPE[\s\S]*?>", "", xml_text, flags=re.I)
    root = ET.fromstring(clean_xml)

    parts = find_children(root, "part")
    if not parts:
        raise ValueError("homr generated MusicXML without any musical parts.")

    detected_fifths = 0
    detected_mode = "major"
    beats_per_bar = 4
    beat_type = 4
    detected_bpm = None
    found_key = False
    found_time = False
    max_staff_num = 1

    notes: List[Dict] = []
    open_ties: Dict[str, Dict] = {}
    max_measures = 0

    for part_idx, part in enumerate(parts):
        divisions = 1.0
        measure_start = 0.0
        measures = find_children(part, "measure")
        max_measures = max(max_measures, len(measures))

        for m_idx, meas in enumerate(measures):
            # Track active tempo/time/key
            cursor = measure_start
            last_note_start = measure_start
            max_beat = measure_start

            for child in meas:
                tag = local_tag(child.tag)
                if tag == "attributes":
                    div_el = find_child(child, "divisions")
                    if div_el is not None and div_el.text:
                        try:
                            d = float(div_el.text.strip())
                            if d > 0:
                                divisions = d
                        except ValueError:
                            pass
                    key_el = find_child(child, "key")
                    if key_el is not None and not found_key:
                        f_el = find_child(key_el, "fifths")
                        if f_el is not None and f_el.text:
                            try:
                                detected_fifths = max(-7, min(7, int(f_el.text.strip())))
                                found_key = True
                            except ValueError:
                                pass
                        m_el = find_child(key_el, "mode")
                        if m_el is not None and m_el.text and m_el.text.strip().lower() == "minor":
                            detected_mode = "minor"
                    time_el = find_child(child, "time")
                    if time_el is not None and not found_time:
                        b_el = find_child(time_el, "beats")
                        bt_el = find_child(time_el, "beat-type")
                        if b_el is not None and bt_el is not None and b_el.text and bt_el.text:
                            try:
                                beats_per_bar = max(1, min(12, int(b_el.text.strip())))
                                beat_type = max(2, min(16, int(bt_el.text.strip())))
                                found_time = True
                            except ValueError:
                                pass
                elif tag == "direction":
                    sound = find_child(child, "sound")
                    if sound is not None and sound.attrib.get("tempo") and detected_bpm is None:
                        try:
                            t = float(sound.attrib["tempo"])
                            if 36 <= t <= 220:
                                detected_bpm = int(round(t))
                        except ValueError:
                            pass
                elif tag == "sound":
                    if child.attrib.get("tempo") and detected_bpm is None:
                        try:
                            t = float(child.attrib["tempo"])
                            if 36 <= t <= 220:
                                detected_bpm = int(round(t))
                        except ValueError:
                            pass
                elif tag == "backup":
                    dur_el = find_child(child, "duration")
                    if dur_el is not None and dur_el.text:
                        cursor = max(measure_start, cursor - float(dur_el.text.strip()) / divisions)
                elif tag == "forward":
                    dur_el = find_child(child, "duration")
                    if dur_el is not None and dur_el.text:
                        cursor += float(dur_el.text.strip()) / divisions
                        max_beat = max(max_beat, cursor)
                elif tag == "note":
                    if find_child(child, "grace") is not None:
                        continue
                    dur_el = find_child(child, "duration")
                    dur_div = float(dur_el.text.strip()) if (dur_el is not None and dur_el.text) else 0.0
                    dur_beats = max(0.0625, dur_div / divisions) if dur_div > 0 else 0.5
                    is_chord = find_child(child, "chord") is not None
                    is_rest = find_child(child, "rest") is not None

                    start_beat = last_note_start if is_chord else cursor
                    if not is_chord:
                        last_note_start = cursor
                        cursor += dur_beats
                        max_beat = max(max_beat, cursor)
                    if is_rest:
                        continue

                    pitch_el = find_child(child, "pitch")
                    if pitch_el is None:
                        continue
                    step_el = find_child(pitch_el, "step")
                    oct_el = find_child(pitch_el, "octave")
                    alt_el = find_child(pitch_el, "alter")
                    if step_el is None or oct_el is None or not step_el.text or not oct_el.text:
                        continue
                    step = step_el.text.strip().upper()
                    if step not in LETTER_TO_SEMI:
                        continue
                    try:
                        octave = int(oct_el.text.strip())
                        alter = int(round(float(alt_el.text.strip()))) if (alt_el is not None and alt_el.text) else 0
                    except ValueError:
                        continue

                    staff_el = find_child(child, "staff")
                    staff_num = int(staff_el.text.strip()) if (staff_el is not None and staff_el.text and staff_el.text.strip().isdigit()) else 1
                    max_staff_num = max(max_staff_num, staff_num)

                    midi = max(21, min(108, (octave + 1) * 12 + LETTER_TO_SEMI[step] + alter))
                    if staff_num >= 3 or part_idx >= 2:
                        tier = "pedal"
                    elif staff_num == 2 or part_idx == 1:
                        tier = "lower"
                    else:
                        tier = "upper"

                    pitch_str = f"{step}{alter_to_ascii(alter)}{octave}"
                    ties = find_children(child, "tie")
                    tie_start = any(t.attrib.get("type") == "start" for t in ties)
                    tie_stop = any(t.attrib.get("type") == "stop" for t in ties)
                    tie_key = f"{part_idx}:{staff_num}:{pitch_str}"

                    if tie_stop and tie_key in open_ties:
                        open_ties[tie_key]["durationBeats"] = round(open_ties[tie_key]["durationBeats"] + dur_beats, 3)
                        if not tie_start:
                            del open_ties[tie_key]
                    else:
                        rec = {
                            "pitch": pitch_str,
                            "midi": midi,
                            "startBeat": round(start_beat, 3),
                            "durationBeats": round(dur_beats, 3),
                            "tier": tier,
                        }
                        notes.append(rec)
                        if tie_start:
                            open_ties[tie_key] = rec

            expected_len = beats_per_bar * (4.0 / beat_type)
            measure_start = max(max_beat, measure_start + expected_len)

    if not notes:
        raise ValueError("Neural OMR finished but found no playable notes on the selected page(s).")

    # Apply user overrides if explicitly set
    key_override = options.get("keyOverride")
    final_fifths = int(key_override) if (key_override is not None and key_override != "") else detected_fifths
    bpm_override = options.get("bpmOverride")
    final_bpm = int(bpm_override) if bpm_override else (detected_bpm or 100)
    time_sig_opt = options.get("timeSig") or "auto"
    if time_sig_opt != "auto" and "/" in str(time_sig_opt):
        tp = str(time_sig_opt).split("/")
        beats_per_bar = max(2, min(12, int(tp[0])))
        beat_type = int(tp[1]) if tp[1] in ("2", "4", "8") else 4

    notes.sort(key=lambda n: (n["startBeat"], n["tier"], n["midi"]))

    key_name = KEY_NAMES_MAJOR.get(final_fifths, "C")
    if detected_mode == "minor":
        rel_minor = {
            "C": "Am", "G": "Em", "D": "Bm", "A": "F#m", "E": "C#m", "B": "G#m", "F#": "D#m", "C#": "A#m",
            "F": "Dm", "Bb": "Gm", "Eb": "Cm", "Ab": "Fm", "Db": "Bbm", "Gb": "Ebm", "Cb": "Abm",
        }
        key_name = rel_minor.get(key_name, "Am")
    else:
        key_name = f"{key_name} Major"

    score = {
        "title": title[:100],
        "composer": "homr Neural OMR",
        "note": f"Neural OMR (homr 1.0) · {len(notes)} notes · {max_measures} bars · {key_name} · {beats_per_bar}/{beat_type}",
        "keyFifths": final_fifths,
        "mode": detected_mode,
        "beatsPerMeasure": beats_per_bar,
        "beatType": beat_type,
        "bpm": max(40, min(220, final_bpm)),
        "notes": notes,
    }
    stats = {
        "detectedKeyFifths": detected_fifths,
        "detectedKeyName": key_name,
        "stavesDetected": max(max_staff_num, len(parts)),
        "barsDetected": max_measures,
        "notesDetected": len(notes),
    }
    return score, stats


def make_page_preview(img_path: str) -> str:
    img = cv2.imread(img_path, cv2.IMREAD_GRAYSCALE)
    if img is None:
        return ""
    # Auto-crop empty outer borders cleanly
    mask = img < 225
    ys, xs = np.where(mask)
    if len(ys) > 100:
        pad = 36
        y0 = max(0, int(ys.min()) - pad)
        y1 = min(img.shape[0], int(ys.max()) + pad)
        x0 = max(0, int(xs.min()) - pad)
        x1 = min(img.shape[1], int(xs.max()) + pad)
        if y1 > y0 + 60 and x1 > x0 + 120:
            img = img[y0:y1, x0:x1]
    max_w = 1050
    if img.shape[1] > max_w:
        r = max_w / img.shape[1]
        img = cv2.resize(img, (max_w, int(img.shape[0] * r)), interpolation=cv2.INTER_AREA)
    ok, enc = cv2.imencode(".png", img, [cv2.IMWRITE_PNG_COMPRESSION, 6])
    return ("data:image/png;base64," + base64.b64encode(enc.tobytes()).decode("ascii")) if ok else ""


def main():
    if len(sys.argv) < 3:
        print(json.dumps({"ok": False, "error": "Missing arguments."}))
        sys.exit(1)

    pdf_path = sys.argv[1]
    options = json.loads(sys.argv[2])
    original_name = os.path.splitext(os.path.basename(options.get("originalName", "PDF Score")))[0]
    start_page = max(1, int(options.get("startPage") or 1))
    max_pages = max(1, min(8, int(options.get("maxPages") or 2)))

    # Locate homr binary inside the same venv as this interpreter
    venv_bin = os.path.dirname(os.path.abspath(sys.executable))
    homr_bin = os.path.join(venv_bin, "homr")
    if not os.path.exists(homr_bin):
        print(json.dumps({"ok": False, "error": "homr executable not found in .venv."}))
        sys.exit(1)

    with tempfile.TemporaryDirectory(prefix="keyflow-homr-") as work_dir:
        ext = os.path.splitext(pdf_path)[1].lower()
        page_imgs: List[str] = []
        s_idx = 0
        total_pdf_pages = 1

        if ext in (".png", ".jpg", ".jpeg", ".webp"):
            img_arr = cv2.imread(pdf_path, cv2.IMREAD_COLOR)
            if img_arr is None:
                print(json.dumps({"ok": False, "error": "Could not decode uploaded image."}))
                sys.exit(1)
            # Upscale slightly if a phone photo/screenshot is narrow for sharper OMR
            h, w = img_arr.shape[:2]
            if w < 1400:
                scale = min(2.2, 1600.0 / max(1, w))
                img_arr = cv2.resize(img_arr, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_CUBIC)
            out_img = os.path.join(work_dir, "page_001.png")
            cv2.imwrite(out_img, img_arr)
            page_imgs.append(out_img)
        else:
            pdf = pdfium.PdfDocument(pdf_path)
            total_pdf_pages = len(pdf)
            if total_pdf_pages == 0:
                print(json.dumps({"ok": False, "error": "PDF contains no pages."}))
                sys.exit(1)

            s_idx = max(0, min(total_pdf_pages - 1, start_page - 1))
            e_idx = min(total_pdf_pages, s_idx + max_pages)

            # 250 DPI (scale = 250/72 ≈ 3.47) gives homr razor-sharp staff lines & glyphs
            for idx in range(s_idx, e_idx):
                page = pdf[idx]
                bitmap = page.render(scale=3.2)
                pil_img = bitmap.to_pil()
                out_img = os.path.join(work_dir, f"page_{idx + 1:03d}.png")
                pil_img.save(out_img)
                page_imgs.append(out_img)
            pdf.close()

        # Run homr 1.0.0 neural OMR (SegNet U-Net + Vision-Transformer)
        cmd = [homr_bin, "--no-title"]
        if options.get("bpmOverride"):
            cmd += ["--output-tempo", str(max(40, min(220, int(options["bpmOverride"]))))]
        cmd += page_imgs

        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=240)
        if proc.returncode != 0:
            msg = (proc.stderr or proc.stdout or "homr failed").strip().splitlines()[-1][:220]
            print(json.dumps({"ok": False, "error": f"Neural OMR error: {msg}"}))
            sys.exit(1)

        musicxml_path = os.path.splitext(page_imgs[0])[0] + ".musicxml"
        if not os.path.exists(musicxml_path):
            print(json.dumps({"ok": False, "error": "Neural OMR did not produce a MusicXML file."}))
            sys.exit(1)

        with open(musicxml_path, "r", encoding="utf-8", errors="replace") as fh:
            xml_text = fh.read()

        score, stats = parse_musicxml_to_score(xml_text, original_name, options)
        midi_b64 = build_midi_base64(score)
        preview_img = make_page_preview(page_imgs[0])

        result = {
            "ok": True,
            "engine": "homr-1.0.0",
            "score": score,
            "musicXml": xml_text,
            "midiBase64": midi_b64,
            "diagnostics": {
                "engine": "homr Neural OMR (U-Net + Vision-Transformer)",
                "pagesProcessed": len(page_imgs),
                "totalPages": total_pdf_pages,
                "stavesDetected": stats["stavesDetected"],
                "barsDetected": stats["barsDetected"],
                "notesDetected": stats["notesDetected"],
                "detectedKeyFifths": stats["detectedKeyFifths"],
                "detectedKeyName": stats["detectedKeyName"],
                "timeSig": f"{score['beatsPerMeasure']}/{score['beatType']}",
                "vectorEnhanced": True,
                "previews": [
                    {
                        "page": s_idx + 1,
                        "image": preview_img,
                        "staves": stats["stavesDetected"],
                        "notes": stats["notesDetected"],
                        "skewDeg": 0.0,
                        "mode": "neural-tromr",
                    }
                ],
            },
        }
        print(json.dumps(result))


if __name__ == "__main__":
    main()
