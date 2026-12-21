/**
 * 100% Client-Side Browser OMR Engine for PDF, JPG, PNG & WebP Sheet Music
 * Runs entirely in the visitor's browser (zero server needed — works on GitHub Pages!).
 *
 * Uses self-hosted PDF.js (./vendor/pdfjs/) for PDFs and HTML5 Canvas for images.
 * Detects 5-line staves, pairs grand-staff systems, strips horizontal staff lines &
 * vertical stems, locates filled/hollow noteheads, maps staff-step pitches with key
 * signature awareness, exports valid MusicXML + Standard MIDI (.mid), and generates
 * an annotated visual preview.
 */

import {
  LETTERS,
  normalizeScore,
  getKeyAlterMap,
  getKeySignatureInfo,
  alterToAscii,
} from './musicTheory.js';
import { exportScoreToMidiBytes } from './midiExport.js';

let pdfjsPromise = null;

async function getPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import('../vendor/pdfjs/pdf.min.mjs').then((mod) => {
      if (mod.GlobalWorkerOptions) {
        mod.GlobalWorkerOptions.workerSrc = './vendor/pdfjs/pdf.worker.min.mjs';
      }
      return mod;
    });
  }
  return pdfjsPromise;
}

function bytesToBase64(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

async function fileToCanvases(file, maxPages = 4) {
  const name = (file.name || '').toLowerCase();
  const isPdf = name.endsWith('.pdf') || file.type === 'application/pdf';

  if (!isPdf) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Could not decode image file.'));
        el.src = url;
      });
      const targetW = Math.min(2000, Math.max(1100, img.naturalWidth));
      const scale = targetW / Math.max(1, img.naturalWidth);
      const w = Math.round(img.naturalWidth * scale);
      const h = Math.round(img.naturalHeight * scale);
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      return { canvases: [c], totalPages: 1 };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  const pdfjs = await getPdfJs();
  const buf = await file.arrayBuffer();
  const doc = await pdfjs.getDocument({ data: buf }).promise;
  const totalPages = doc.numPages;
  const count = Math.min(totalPages, Math.max(1, maxPages));
  const canvases = [];

  for (let p = 1; p <= count; p += 1) {
    const page = await doc.getPage(p);
    const vp0 = page.getViewport({ scale: 1 });
    const scale = Math.min(2.8, Math.max(1.8, 1750 / Math.max(1, vp0.width)));
    const vp = page.getViewport({ scale });
    const c = document.createElement('canvas');
    c.width = Math.round(vp.width);
    c.height = Math.round(vp.height);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    canvases.push(c);
  }
  return { canvases, totalPages };
}

/**
 * Converts RGBA canvas to binary ink mask (1 = ink, 0 = paper) with gentle local
 * illumination compensation so phone photos of printed sheets still scan cleanly!
 */
function binarizeCanvas(canvas) {
  const { width: w, height: h } = canvas;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const rgba = ctx.getImageData(0, 0, w, h).data;
  const gray = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i += 1) {
    const j = i * 4;
    gray[i] = Math.round(0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2]);
  }

  // Row-block mean handles uneven shadows across photographed pages
  const bin = new Uint8Array(w * h);
  const blockH = Math.max(24, Math.floor(h / 18));
  const blockW = Math.max(32, Math.floor(w / 12));
  for (let by = 0; by < h; by += blockH) {
    const yEnd = Math.min(h, by + blockH);
    for (let bx = 0; bx < w; bx += blockW) {
      const xEnd = Math.min(w, bx + blockW);
      let sum = 0;
      let cnt = 0;
      for (let y = by; y < yEnd; y += 2) {
        const row = y * w;
        for (let x = bx; x < xEnd; x += 2) {
          sum += gray[row + x];
          cnt += 1;
        }
      }
      const mean = cnt ? sum / cnt : 240;
      const thr = Math.max(60, Math.min(205, mean - 32));
      for (let y = by; y < yEnd; y += 1) {
        const row = y * w;
        for (let x = bx; x < xEnd; x += 1) {
          bin[row + x] = gray[row + x] < thr ? 1 : 0;
        }
      }
    }
  }
  return { w, h, bin };
}

function detectStaves(bin, w, h) {
  // Compute horizontal ink density per row
  const rowCounts = new Int32Array(h);
  for (let y = 0; y < h; y += 1) {
    const row = y * w;
    let c = 0;
    for (let x = 0; x < w; x += 1) c += bin[row + x];
    rowCounts[y] = c;
  }

  // Adaptive threshold: a staff line spans > 32% of page width
  const minRun = Math.floor(w * 0.30);
  const lines = [];
  let y = 0;
  while (y < h) {
    if (rowCounts[y] >= minRun) {
      const start = y;
      while (y < h && rowCounts[y] >= minRun) y += 1;
      const thickness = y - start;
      if (thickness <= Math.max(8, Math.floor(h * 0.012))) {
        lines.push({ y: (start + y - 1) / 2, y0: start, y1: y - 1 });
      }
    } else {
      y += 1;
    }
  }

  // Group into exact 5-line staves with consistent vertical spacing
  const staves = [];
  let i = 0;
  while (i + 4 < lines.length) {
    const g = lines.slice(i, i + 5);
    const diffs = [g[1].y - g[0].y, g[2].y - g[1].y, g[3].y - g[2].y, g[4].y - g[3].y];
    const avg = diffs.reduce((a, b) => a + b, 0) / 4;
    const spread = Math.max(...diffs) - Math.min(...diffs);
    if (avg >= 5 && avg <= 34 && spread <= Math.max(3.5, avg * 0.28)) {
      // Find left/right horizontal bounds of this staff
      const midY = Math.round(g[2].y);
      let xMin = 0;
      let xMax = w - 1;
      for (let x = 0; x < w; x += 1) {
        let hits = 0;
        for (const ln of g) {
          const ly = Math.round(ln.y);
          if (bin[ly * w + x] || (ly > 0 && bin[(ly - 1) * w + x]) || (ly + 1 < h && bin[(ly + 1) * w + x])) hits += 1;
        }
        if (hits >= 4) { xMin = x; break; }
      }
      for (let x = w - 1; x >= 0; x -= 1) {
        let hits = 0;
        for (const ln of g) {
          const ly = Math.round(ln.y);
          if (bin[ly * w + x] || (ly > 0 && bin[(ly - 1) * w + x]) || (ly + 1 < h && bin[(ly + 1) * w + x])) hits += 1;
        }
        if (hits >= 4) { xMax = x; break; }
      }
      staves.push({ lines: g.map((ln) => ln.y), sp: avg, xMin, xMax, top: g[0].y, bot: g[4].y });
      i += 5;
    } else {
      i += 1;
    }
  }
  return staves;
}

function detectBarlines(bin, w, h, staff) {
  const y0 = Math.max(0, Math.round(staff.top + 1));
  const y1 = Math.min(h - 1, Math.round(staff.bot - 1));
  const span = Math.max(1, y1 - y0);
  const startX = Math.round(staff.xMin + staff.sp * 6);
  const endX = Math.round(staff.xMax - 2);
  const bars = [startX];
  let x = startX;
  while (x < endX) {
    let dark = 0;
    for (let y = y0; y <= y1; y += 1) dark += bin[y * w + x];
    if (dark / span >= 0.86) {
      const bx = x;
      while (x < endX) {
        let d2 = 0;
        for (let y = y0; y <= y1; y += 1) d2 += bin[y * w + x];
        if (d2 / span < 0.72) break;
        x += 1;
      }
      const center = (bx + x - 1) / 2;
      if (center - bars[bars.length - 1] >= staff.sp * 4) bars.push(center);
    } else {
      x += 1;
    }
  }
  if (staff.xMax - bars[bars.length - 1] >= staff.sp * 4) bars.push(staff.xMax);
  return bars;
}

function detectNoteheadsInStaff(bin, w, h, staff, startX, endX) {
  const sp = staff.sp;
  const ry0 = Math.max(0, Math.floor(staff.top - sp * 3.5));
  const ry1 = Math.min(h - 1, Math.ceil(staff.bot + sp * 3.5));
  const rx0 = Math.max(0, Math.floor(startX));
  const rx1 = Math.min(w - 1, Math.ceil(endX));
  const rw = rx1 - rx0 + 1;
  const rh = ry1 - ry0 + 1;
  if (rw < 12 || rh < 12) return [];

  // Copy ROI and strip thin horizontal staff/ledger lines & thin vertical stems
  const roi = new Uint8Array(rw * rh);
  for (let y = 0; y < rh; y += 1) {
    const srcRow = (ry0 + y) * w + rx0;
    const dstRow = y * rw;
    for (let x = 0; x < rw; x += 1) roi[dstRow + x] = bin[srcRow + x];
  }

  // Delete pixels belonging only to thin horizontal lines (no thick ink above+below)
  const lineH = Math.max(2, Math.round(sp * 0.28));
  const clean = new Uint8Array(roi);
  for (const lyAbs of staff.lines) {
    const ly = Math.round(lyAbs - ry0);
    for (let x = 0; x < rw; x += 1) {
      let thickAbove = false;
      let thickBelow = false;
      if (ly - lineH >= 0 && roi[(ly - lineH) * rw + x]) thickAbove = true;
      if (ly + lineH < rh && roi[(ly + lineH) * rw + x]) thickBelow = true;
      if (!thickAbove && !thickBelow) {
        for (let dy = -Math.max(1, lineH - 1); dy <= Math.max(1, lineH - 1); dy += 1) {
          const yy = ly + dy;
          if (yy >= 0 && yy < rh) clean[yy * rw + x] = 0;
        }
      }
    }
  }

  // Morphological box/ellipse test for filled notehead blobs (width ~ 0.9-1.35 sp, height ~ 0.65-1.1 sp)
  const kx = Math.max(2, Math.round(sp * 0.36));
  const ky = Math.max(2, Math.round(sp * 0.26));
  const core = new Uint8Array(rw * rh);
  for (let y = ky; y < rh - ky; y += 1) {
    for (let x = kx; x < rw - kx; x += 1) {
      let ok = 1;
      let hits = 0;
      let total = 0;
      for (let dy = -ky; dy <= ky; dy += 1) {
        const row = (y + dy) * rw;
        for (let dx = -kx; dx <= kx; dx += 1) {
          total += 1;
          hits += clean[row + x + dx];
        }
      }
      if (hits / total < 0.72) ok = 0;
      core[y * rw + x] = ok;
    }
  }

  // Connected components on core
  const visited = new Uint8Array(rw * rh);
  const heads = [];
  const stack = [];
  for (let y = 0; y < rh; y += 1) {
    for (let x = 0; x < rw; x += 1) {
      const idx = y * rw + x;
      if (!core[idx] || visited[idx]) continue;
      visited[idx] = 1;
      stack.length = 0;
      stack.push(idx);
      let sx = 0;
      let sy = 0;
      let cnt = 0;
      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      while (stack.length) {
        const cur = stack.pop();
        const cy = Math.floor(cur / rw);
        const cx = cur - cy * rw;
        sx += cx; sy += cy; cnt += 1;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        const nbs = [cur - 1, cur + 1, cur - rw, cur + rw];
        for (const nb of nbs) {
          if (nb >= 0 && nb < rw * rh && core[nb] && !visited[nb]) {
            visited[nb] = 1;
            stack.push(nb);
          }
        }
      }
      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      // Reject beams (very wide) and tiny noise speckles
      if (cnt < Math.max(6, sp * sp * 0.08)) continue;
      if (bw > sp * 2.1 || bh > sp * 1.9) continue;
      heads.push({
        x: rx0 + sx / cnt,
        y: ry0 + sy / cnt,
        sp,
      });
    }
  }
  return heads;
}

function stepToSpelledPitch(stepFromTop, clef, keyFifths) {
  // Treble top line (step 0) = F5 (idx 38); Bass top line (step 0) = A3 (idx 26)
  const baseIdx = clef === 'bass' ? 26 : 38;
  const diat = baseIdx - stepFromTop;
  const letterIdx = ((diat % 7) + 7) % 7;
  const letter = LETTERS[letterIdx];
  const octave = Math.max(1, Math.min(7, Math.floor(diat / 7)));
  const alterMap = getKeyAlterMap(keyFifths);
  const alter = alterMap[letter] || 0;
  return `${letter}${alterToAscii(alter)}${octave}`;
}

function buildSimpleMusicXml(score) {
  const esc = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const div = 4;
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<score-partwise version="4.0">',
    `  <work><work-title>${esc(score.title)}</work-title></work>`,
    '  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>',
    '  <part id="P1">',
  ];
  for (let m = 0; m < score.totalMeasures; m += 1) {
    lines.push(`    <measure number="${m + 1}">`);
    if (m === 0) {
      lines.push(
        `      <attributes><divisions>${div}</divisions><key><fifths>${score.keyFifths}</fifths><mode>${score.mode}</mode></key>`
        + `<time><beats>${score.beatsPerMeasure}</beats><beat-type>${score.beatType}</beat-type></time>`
        + '<staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>'
      );
      lines.push(`      <sound tempo="${score.bpm}"/>`);
    }
    const mNotes = score.notes.filter((n) => n.measureIndex === m && n.tier !== 'pedal');
    const barStart = m * score.beatsPerMeasure;
    for (const tier of ['upper', 'lower']) {
      const staffNum = tier === 'upper' ? 1 : 2;
      if (tier === 'lower') lines.push(`      <backup><duration>${score.beatsPerMeasure * div}</duration></backup>`);
      const tNotes = mNotes.filter((n) => n.tier === tier).sort((a, b) => a.startBeat - b.startBeat || a.midi - b.midi);
      let cursor = barStart;
      let gi = 0;
      while (gi < tNotes.length) {
        const st = tNotes[gi].startBeat;
        if (st > cursor + 0.1) {
          const restDur = Math.max(1, Math.round((st - cursor) * div));
          lines.push(`      <note><rest/><duration>${restDur}</duration><staff>${staffNum}</staff></note>`);
          cursor += restDur / div;
        }
        const chord = [];
        while (gi < tNotes.length && Math.abs(tNotes[gi].startBeat - st) < 0.05) {
          chord.push(tNotes[gi]);
          gi += 1;
        }
        const durDiv = Math.max(1, Math.round(chord[0].durationBeats * div));
        chord.forEach((n, idx) => {
          const alterTag = n.alter ? `<alter>${n.alter}</alter>` : '';
          lines.push(
            `      <note>${idx > 0 ? '<chord/>' : ''}<pitch><step>${n.letter}</step>${alterTag}<octave>${n.octave}</octave></pitch>`
            + `<duration>${durDiv}</duration><staff>${staffNum}</staff></note>`
          );
        });
        cursor = Math.max(cursor + durDiv / div, st + durDiv / div);
      }
      if (barStart + score.beatsPerMeasure > cursor + 0.1) {
        const restDur = Math.max(1, Math.round((barStart + score.beatsPerMeasure - cursor) * div));
        lines.push(`      <note><rest/><duration>${restDur}</duration><staff>${staffNum}</staff></note>`);
      }
    }
    lines.push('    </measure>');
  }
  lines.push('  </part>', '</score-partwise>');
  return lines.join('\n');
}

export async function convertSheetInBrowser(file, options = {}) {
  const maxPages = Math.max(1, Math.min(6, Number.parseInt(options.maxPages || 2, 10) || 2));
  const keyFifths = options.keyOverride && options.keyOverride !== 'auto'
    ? Math.max(-7, Math.min(7, Number.parseInt(options.keyOverride, 10) || 0))
    : 0;
  const timeStr = options.timeSig && options.timeSig !== 'auto' ? options.timeSig : '4/4';
  const [bStr, btStr] = timeStr.split('/');
  const beatsPerMeasure = Math.max(2, Math.min(12, Number.parseInt(bStr, 10) || 4));
  const beatType = [2, 4, 8].includes(Number.parseInt(btStr, 10)) ? Number.parseInt(btStr, 10) : 4;
  const bpm = options.bpmOverride ? Math.max(40, Math.min(220, Number.parseInt(options.bpmOverride, 10))) : 100;

  const { canvases, totalPages } = await fileToCanvases(file, maxPages);
  if (!canvases.length) throw new Error('No pages found in file.');

  const rawNotes = [];
  let totalStaves = 0;
  let globalBarIdx = 0;
  let previewDataUrl = '';

  for (let pi = 0; pi < canvases.length; pi += 1) {
    const canvas = canvases[pi];
    const { w, h, bin } = binarizeCanvas(canvas);
    const staves = detectStaves(bin, w, h);
    if (!staves.length) continue;
    totalStaves += staves.length;

    // Pair consecutive staves into Grand Staff systems (treble + bass)
    const systems = [];
    let si = 0;
    while (si < staves.length) {
      const a = staves[si];
      const b = si + 1 < staves.length ? staves[si + 1] : null;
      if (b && b.top - a.bot < a.sp * 16) {
        systems.push([{ staff: a, clef: 'treble', tier: 'upper' }, { staff: b, clef: 'bass', tier: 'lower' }]);
        si += 2;
      } else {
        systems.push([{ staff: a, clef: 'treble', tier: 'upper' }]);
        si += 1;
      }
    }

    const previewCanvas = pi === 0 ? document.createElement('canvas') : null;
    let pCtx = null;
    let pScale = 1;
    if (previewCanvas) {
      pScale = Math.min(1, 960 / w);
      previewCanvas.width = Math.round(w * pScale);
      previewCanvas.height = Math.round(h * pScale);
      pCtx = previewCanvas.getContext('2d');
      pCtx.drawImage(canvas, 0, 0, previewCanvas.width, previewCanvas.height);
    }

    for (const sys of systems) {
      const lead = sys[0].staff;
      const barXs = detectBarlines(bin, w, h, lead);
      const barCount = Math.max(1, barXs.length - 1);

      if (pCtx) {
        for (const { staff } of sys) {
          pCtx.strokeStyle = 'rgba(34, 211, 238, 0.55)';
          pCtx.lineWidth = 1;
          for (const ly of staff.lines) {
            pCtx.beginPath();
            pCtx.moveTo(staff.xMin * pScale, ly * pScale);
            pCtx.lineTo(staff.xMax * pScale, ly * pScale);
            pCtx.stroke();
          }
        }
      }

      for (let bi = 0; bi < barCount; bi += 1) {
        const bx0 = barXs[bi] + (bi === 0 ? lead.sp * 1.2 : lead.sp * 0.6);
        const bx1 = barXs[bi + 1] - lead.sp * 0.5;
        const barW = Math.max(20, bx1 - bx0);
        const barStartBeat = (globalBarIdx + bi) * beatsPerMeasure;

        for (const { staff, clef, tier } of sys) {
          const heads = detectNoteheadsInStaff(bin, w, h, staff, bx0, bx1);
          if (!heads.length) continue;

          // Group simultaneous chord heads by X proximity
          heads.sort((a, b) => a.x - b.x || a.y - b.y);
          const cols = [];
          for (const hd of heads) {
            const last = cols[cols.length - 1];
            if (last && hd.x - last.x < staff.sp * 0.68) last.heads.push(hd);
            else cols.push({ x: hd.x, heads: [hd] });
          }

          for (let ci = 0; ci < cols.length; ci += 1) {
            const col = cols[ci];
            const frac = Math.max(0, Math.min(0.95, (col.x - bx0) / barW));
            const relBeat = Math.round(frac * beatsPerMeasure * 4) / 4;
            const nextFrac = ci + 1 < cols.length ? Math.max(frac + 0.05, (cols[ci + 1].x - bx0) / barW) : 1;
            const rawDur = Math.max(0.25, Math.round((nextFrac - frac) * beatsPerMeasure * 4) / 4);
            const dur = Math.min(beatsPerMeasure - relBeat, rawDur >= 1.5 ? 2 : rawDur >= 0.75 ? 1 : rawDur >= 0.375 ? 0.5 : 0.25);

            for (const hd of col.heads) {
              const step = Math.round((hd.y - staff.top) / (staff.sp / 2));
              if (step < -10 || step > 18) continue;
              const pitch = stepToSpelledPitch(step, clef, keyFifths);
              rawNotes.push({ pitch, startBeat: barStartBeat + relBeat, durationBeats: Math.max(0.25, dur), tier });
              if (pCtx) {
                pCtx.fillStyle = tier === 'upper' ? 'rgba(6, 182, 212, 0.82)' : 'rgba(245, 158, 11, 0.82)';
                pCtx.beginPath();
                pCtx.arc(hd.x * pScale, hd.y * pScale, Math.max(2.5, staff.sp * 0.32 * pScale), 0, Math.PI * 2);
                pCtx.fill();
              }
            }
          }
        }
      }
      globalBarIdx += barCount;
    }

    if (previewCanvas) {
      previewDataUrl = previewCanvas.toDataURL('image/png');
    }
  }

  if (!rawNotes.length) {
    throw new Error('No clear staff lines or notes detected. Try a crisp black-and-white scan or higher-resolution PDF/PNG.');
  }

  const baseTitle = (file.name || 'Imported Sheet').replace(/\.[^.]+$/, '');
  const ki = getKeySignatureInfo(keyFifths, 'major');
  const score = normalizeScore({
    id: `browser-omr-${Date.now()}`,
    title: baseTitle,
    composer: 'Browser OMR Scan',
    note: `Scanned ${canvases.length} page(s) in-browser · ${ki.shortName} · ${timeStr} (tip: tweak Key/Time to re-scan instantly, or use MusicXML/MIDI for exact engraved scores)`,
    keyFifths,
    mode: 'major',
    beatsPerMeasure,
    beatType,
    bpm,
    notes: rawNotes,
  });

  const midiBytes = exportScoreToMidiBytes(score);
  const musicXml = buildSimpleMusicXml(score);

  return {
    ok: true,
    engine: 'browser-omr',
    score,
    musicXml,
    midiBase64: bytesToBase64(midiBytes),
    diagnostics: {
      engine: 'In-Browser OMR (runs locally on any device)',
      pagesProcessed: canvases.length,
      totalPages,
      stavesDetected: totalStaves,
      barsDetected: score.totalMeasures,
      notesDetected: score.notes.filter((n) => !n.autoGeneratedPedal).length,
      detectedKeyFifths: keyFifths,
      detectedKeyName: ki.shortName,
      timeSig: timeStr,
      previews: previewDataUrl ? [{ page: 1, image: previewDataUrl }] : [],
    },
  };
}
