/**
 * Vector ECG grid strip clustering, calibration square pulse, and row signal extraction
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import {
  AnalysisError,
  PT_PER_MM,
  Row,
  STRIP_SECONDS,
  WatchInfo,
} from "../types";
import { interp, median, sampleGrid } from "../dsp";
import { GridStrip, LineSegment, PaintedPath, Point2D } from "./types";
import { isGray, isRed } from "./graphics";

function minMaxY(pts: Point2D[]): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const y = pts[i].y;
    if (y < lo) lo = y;
    if (y > hi) hi = y;
  }
  return [lo, hi];
}

function segBounds(segs: LineSegment[]): {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
} {
  let x0 = Infinity,
    x1 = -Infinity,
    y0 = Infinity,
    y1 = -Infinity;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (s.p1.x < x0) x0 = s.p1.x;
    if (s.p2.x < x0) x0 = s.p2.x;
    if (s.p1.x > x1) x1 = s.p1.x;
    if (s.p2.x > x1) x1 = s.p2.x;
    if (s.p1.y < y0) y0 = s.p1.y;
    if (s.p2.y < y0) y0 = s.p2.y;
    if (s.p1.y > y1) y1 = s.p1.y;
    if (s.p2.y > y1) y1 = s.p2.y;
  }
  return { x0, x1, y0, y1 };
}

/**
 * Clusters light gray grid lines (0.75 <= gray <= 0.95) into distinct waveform strips.
 */
export function findGridStrips(paintedPaths: PaintedPath[]): GridStrip[] {
  const allGraySegs: LineSegment[] = [];
  for (const p of paintedPaths) {
    if (isGray(p.color, 0.75, 0.95)) {
      for (let i = 0; i < p.segs.length; i++) allGraySegs.push(p.segs[i]);
    }
  }

  if (allGraySegs.length === 0) return [];

  const ys = new Float64Array(allGraySegs.length * 2);
  for (let i = 0; i < allGraySegs.length; i++) {
    ys[i * 2] = allGraySegs[i].p1.y;
    ys[i * 2 + 1] = allGraySegs[i].p2.y;
  }
  ys.sort();

  const cuts: number[] = [];
  for (let i = 0; i < ys.length - 1; i++) {
    if (ys[i + 1] - ys[i] > 5.0) cuts.push(i);
  }

  let prevCut = 0;
  const strips: GridStrip[] = [];
  for (let k = 0; k <= cuts.length; k++) {
    const cutIdx = k < cuts.length ? cuts[k] + 1 : ys.length;
    if (cutIdx <= prevCut) {
      prevCut = cutIdx;
      continue;
    }
    // ys is already sorted
    const y0 = ys[prevCut];
    const y1 = ys[cutIdx - 1];
    prevCut = cutIdx;

    let x0 = Infinity;
    let x1 = -Infinity;
    let found = false;
    for (let i = 0; i < allGraySegs.length; i++) {
      const s = allGraySegs[i];
      const syMin = s.p1.y < s.p2.y ? s.p1.y : s.p2.y;
      const syMax = s.p1.y > s.p2.y ? s.p1.y : s.p2.y;
      if (syMin >= y0 - 0.1 && syMax <= y1 + 0.1) {
        found = true;
        if (s.p1.x < x0) x0 = s.p1.x;
        if (s.p2.x < x0) x0 = s.p2.x;
        if (s.p1.x > x1) x1 = s.p1.x;
        if (s.p2.x > x1) x1 = s.p2.x;
      }
    }
    if (!found) continue;

    if (y1 - y0 > 20 && x1 - x0 > 200) {
      strips.push({ x0, y0, x1, y1 });
    }
  }

  return strips.sort((a, b) => a.y0 - b.y0);
}

/**
 * Finds the dark gray calibration pulse (1 mV) on the left of the first strip.
 * When multiple candidates match, picks the one closest to expected height.
 */
export function findCalPulseHeight(
  paintedPaths: PaintedPath[],
  strip: GridStrip,
  expect?: number,
): number | null {
  let best: number | null = null;
  let bestErr = Infinity;
  for (const p of paintedPaths) {
    if (isGray(p.color, 0, 0.6) && p.segs.length > 0) {
      const { x0, x1, y0, y1 } = segBounds(p.segs);
      const h = y1 - y0;
      const w = x1 - x0;
      if (
        y0 >= strip.y0 - 1 &&
        y1 <= strip.y1 + 1 &&
        x0 >= strip.x0 - 40 &&
        x0 <= strip.x0 + 5 &&
        w < 60 &&
        h > 10 &&
        h < 60
      ) {
        if (expect === undefined) return h;
        const err = Math.abs(h - expect);
        if (err < bestErr) {
          bestErr = err;
          best = h;
        }
      }
    }
  }
  return best;
}

/**
 * Sorts points by x while preserving vertical-segment peaks and guaranteeing strict monotonicity.
 */
export function dedupOrderedXY(pts: Point2D[]): {
  xs: Float64Array;
  ys: Float64Array;
} {
  pts.sort((a, b) => a.x - b.x);
  const xsArr: number[] = [pts[0].x];
  const ysArr: number[] = [pts[0].y];
  for (let i = 1; i < pts.length; i++) {
    let x = pts[i].x;
    const y = pts[i].y;
    const prevX = xsArr[xsArr.length - 1];
    const prevY = ysArr[ysArr.length - 1];
    if (x <= prevX + 1e-6) {
      if (Math.abs(y - prevY) < 1e-6) continue;
      x = prevX + 1e-6;
    }
    xsArr.push(x);
    ysArr.push(y);
  }
  return { xs: Float64Array.from(xsArr), ys: Float64Array.from(ysArr) };
}

/**
 * Extracts, resamples, and normalizes rows of continuous vector ECG signal.
 */
export function extractVectorRows(
  paintedPaths: PaintedPath[],
  strips: GridStrip[],
  watch: WatchInfo,
  fs: number,
): { rows: Row[]; ptPerMv: number; notes: string[] } {
  const notes: string[] = [];
  const paperSpeed = watch.paper_speed_mm_s ?? 25.0;
  const gain = watch.gain_mm_mv ?? 10.0;
  if (paperSpeed <= 0 || gain <= 0) {
    throw new AnalysisError("PDF 纸速或增益参数无效");
  }
  const ptPerS = paperSpeed * PT_PER_MM;
  const expect = gain * PT_PER_MM;
  const cal =
    strips.length > 0
      ? findCalPulseHeight(paintedPaths, strips[0], expect)
      : null;
  const ptPerMv = cal ? cal : expect;

  if (cal && Math.abs(cal - expect) / expect > 0.03) {
    notes.push(
      `定标方波高度 ${cal.toFixed(1)} pt 与增益 ${gain} mm/mV 不一致，已按定标方波换算`,
    );
  }
  if (!cal) {
    notes.push("未找到定标方波，电压按 PDF 标注的增益换算");
  }

  const redPaths = paintedPaths.filter(
    (p) => isRed(p.color) && p.segs.length >= 1,
  );
  const rows: Row[] = [];
  let tOffset = 0.0;

  for (let i = 0; i < strips.length; i++) {
    const s = strips[i];
    const stripDur = (s.x1 - s.x0) / ptPerS;

    if (Math.abs(stripDur - STRIP_SECONDS) > 0.2) {
      notes.push(
        `第 ${i + 1} 行网格宽度换算为 ${stripDur.toFixed(2)} 秒（预期 10 秒），请核对纸速`,
      );
    }

    const stripPoints: Point2D[] = [];
    for (const rp of redPaths) {
      if (rp.points.length === 0) continue;
      const [py0, py1] = minMaxY(rp.points);
      const center = (py0 + py1) / 2;
      if (s.y0 - 2 <= center && center <= s.y1 + 2) {
        for (let j = 0; j < rp.points.length; j++) {
          const pt = rp.points[j];
          if (pt.x >= s.x0 - 2 && pt.x <= s.x1 + 2) stripPoints.push(pt);
        }
      } else if (py0 <= s.y1 + 2 && py1 >= s.y0 - 2) {
        // Merged multi-strip path fallback: collect vertices belonging to this strip
        for (let j = 0; j < rp.points.length; j++) {
          const pt = rp.points[j];
          if (
            pt.y >= s.y0 - 2 &&
            pt.y <= s.y1 + 2 &&
            pt.x >= s.x0 - 2 &&
            pt.x <= s.x1 + 2
          ) {
            stripPoints.push(pt);
          }
        }
      }
    }

    if (stripPoints.length < 50) {
      tOffset += stripDur;
      continue;
    }

    const { xs, ys: ysTrace } = dedupOrderedXY(stripPoints);
    if (xs.length < 2) {
      tOffset += stripDur;
      continue;
    }

    const tAbs = new Float64Array(xs.length);
    for (let j = 0; j < xs.length; j++) {
      tAbs[j] = tOffset + (xs[j] - s.x0) / ptPerS;
    }
    tOffset += stripDur;

    const tStart = tAbs[0];
    const tEnd = tAbs[tAbs.length - 1];
    if (tEnd <= tStart + 1 / fs) continue;
    let tGrid: Float64Array;
    try {
      tGrid = sampleGrid(tStart, tEnd, fs);
    } catch {
      throw new AnalysisError("波形时间范围无效或过长");
    }

    const yInterp = interp(tGrid, tAbs, ysTrace);
    const yMed = median(yInterp);

    const vRow = new Float64Array(yInterp.length);
    const clipRow = new Uint8Array(yInterp.length);

    for (let c = 0; c < yInterp.length; c++) {
      // Invert voltage because PDF y increases downwards
      vRow[c] = -(yInterp[c] - yMed) / ptPerMv;
      clipRow[c] = yInterp[c] >= s.y1 - 0.6 || yInterp[c] <= s.y0 + 0.6 ? 1 : 0;
    }

    rows.push({
      index: i,
      t: tGrid,
      v: vRow,
      clip: clipRow,
    });
  }

  return { rows, ptPerMv, notes };
}
