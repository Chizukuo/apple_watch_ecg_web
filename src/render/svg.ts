/**
 * Swiss Clinical ECG Vector Dashboard Renderer
 * Calibrated A4 1:1 physical geometry & unified visual DNA with Python apple_watch_ecg
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import {
  ALERT_NAMES,
  AnalysisOutput,
  LABEL_NORMAL,
  LABEL_ODD,
  LABEL_PREM_DIFF,
  LABEL_PREM_SAME,
  LABEL_REMOVED,
  QTC_FRIDERICIA_ABOVE_HR,
  Recording,
  STRIP_SECONDS,
} from "../core/types";
import { polylinePath } from "./path";

const FONT_SANS =
  "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Segoe UI', 'Microsoft YaHei', Roboto, 'Helvetica Neue', Arial, sans-serif";
const FONT_MONO =
  "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";

export function renderDashboardSvg(
  rec: Recording,
  res: AnalysisOutput,
  includeIdentity = false,
  calibrated = false,
): string {
  const rep = res.report;
  const tEnd = rec.t.length > 0 ? rec.t[rec.t.length - 1] : 0;
  // Ignore sub-250 ms edge overshoot past a 10 s strip boundary (common in iOS Health vector PDFs)
  const durRows =
    tEnd > 0
      ? Math.max(1, Math.ceil(Math.max(0.01, tEnd - 0.25) / STRIP_SECONDS))
      : 1;
  let maxRowIdx = 0;
  for (let i = 0; i < rec.rows.length; i++) {
    if (rec.rows[i].index + 1 > maxRowIdx) maxRowIdx = rec.rows[i].index + 1;
  }
  const nRows = rec.rows.length > 0 ? Math.max(maxRowIdx, durRows) : durRows;

  // Preserve exact 1200 / 1116 / 250mm physical calibration geometry for A4 1:1 single-page print
  const width = 1200;
  const leftPad = 60;
  const rightPad = 24;
  const stripWidth = width - leftPad - rightPad; // 1116
  const unitsPerMm = stripWidth / 250; // 4.464

  const stripMarginTop = calibrated ? 64 : 62;
  const stripHeight = calibrated ? 130 : 118;
  const stripSpacing = calibrated ? 20 : 24;
  const stripBottomGap = 28;
  const bottomHeight = 312;

  // In standard mode (iOS Shortcuts, Web view, PNG export), embed ALL findings, skipped checks,
  // and extraction notes directly on the chart so standalone QuickLook images are 100% self-contained.
  // Calibrated mode keeps compact single-page 1:1 physical A4 height (<= 869 SVG units).
  const fullFindings = calibrated ? [] : collectReportFindings(rep);
  const findingsWrapped = fullFindings.map((item) => ({
    ...item,
    lines: wrapClinicalText(item.text, 94),
  }));
  const findingsGap = calibrated ? 0 : 14;
  const findingsHeaderH = 24;
  const findingsBodyH = findingsWrapped.reduce(
    (acc, item) => acc + Math.max(21, item.lines.length * 13.5 + 8),
    0,
  );
  const findingsCardH = calibrated ? 0 : findingsHeaderH + findingsBodyH + 10;
  const footerHeight = calibrated ? 34 : 26;

  const lastStripBottom =
    stripMarginTop + nRows * stripHeight + (nRows - 1) * stripSpacing;
  const bottomY = lastStripBottom + stripBottomGap;
  const findingsY = bottomY + bottomHeight + findingsGap;
  const totalHeight =
    bottomY + bottomHeight + findingsGap + findingsCardH + footerHeight; // 3-row cal = 868 (194.44mm <= A4 printable 196mm)

  // Compute unified Y-axis amplitude scale across all strips (for standard mode)
  let globalMinV = Infinity;
  let globalMaxV = -Infinity;
  let anyPause = res.pauses.length > 0;
  for (let i = 0; i < rec.v.length; i++) {
    const val = rec.v[i];
    if (val < globalMinV) globalMinV = val;
    if (val > globalMaxV) globalMaxV = val;
  }
  if (!Number.isFinite(globalMinV) || !Number.isFinite(globalMaxV)) {
    globalMinV = -0.5;
    globalMaxV = 1.0;
  }
  const stdYMin = Math.min(-0.5, Math.floor((globalMinV - 0.04) * 2) / 2);
  const stdYMax = Math.max(
    1.5,
    Math.ceil((globalMaxV + (anyPause ? 0.42 : 0.22)) * 2) / 2,
  );
  const stdRange = Math.max(1.5, stdYMax - stdYMin);
  const stdPxPerMv = stripHeight / stdRange;
  const stdZeroY = ((stdYMax - 0) / stdRange) * stripHeight;

  const physical = calibrated
    ? `data-calibrated="true" width="${width / unitsPerMm}mm" height="${totalHeight / unitsPerMm}mm"`
    : 'width="100%" height="100%"';
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" role="img" viewBox="0 0 ${width} ${totalHeight}" ${physical} style="background:#ffffff; font-family:${FONT_SANS}; font-variant-numeric:tabular-nums;">\n`;
  svg += `  <title>${escapeXml(rep.record_id)} Apple Watch ECG 分析报告</title>\n`;

  // Defs: Swiss ECG millimeter grid patterns (calibrated physical + standard mathematical) & clip paths
  svg += `  <defs>\n`;
  const dxMinor = unitsPerMm; // 0.04 s (1 mm)
  const dxMajor = 5 * unitsPerMm; // 0.20 s (5 mm)
  if (calibrated) {
    svg += `    <pattern id="ecg-minor-cal" width="${dxMinor}" height="${dxMinor}" patternUnits="userSpaceOnUse"><path d="M ${dxMinor} 0 L 0 0 0 ${dxMinor}" fill="none" stroke="#f7e3e2" stroke-width="0.35"/></pattern>\n`;
    svg += `    <pattern id="ecg-major-cal" width="${dxMajor}" height="${dxMajor}" patternUnits="userSpaceOnUse"><rect width="${dxMajor}" height="${dxMajor}" fill="url(#ecg-minor-cal)"/><path d="M ${dxMajor} 0 L 0 0 0 ${dxMajor}" fill="none" stroke="#e8c3c1" stroke-width="0.65"/></pattern>\n`;
  } else {
    const dyMinor = stdPxPerMv * 0.1; // 0.1 mV
    const dyMajor = stdPxPerMv * 0.5; // 0.5 mV
    const yOff = ((stdZeroY % dyMajor) + dyMajor) % dyMajor;
    svg += `    <pattern id="ecg-minor-std" width="${dxMinor.toFixed(3)}" height="${dyMinor.toFixed(3)}" patternUnits="userSpaceOnUse"><path d="M ${dxMinor.toFixed(3)} 0 L 0 0 0 ${dyMinor.toFixed(3)}" fill="none" stroke="#f7e3e2" stroke-width="0.35"/></pattern>\n`;
    svg += `    <pattern id="ecg-major-std" width="${dxMajor.toFixed(3)}" height="${dyMajor.toFixed(3)}" patternUnits="userSpaceOnUse" patternTransform="translate(0 ${yOff.toFixed(2)})"><rect width="${dxMajor.toFixed(3)}" height="${dyMajor.toFixed(3)}" fill="url(#ecg-minor-std)"/><path d="M ${dxMajor.toFixed(3)} 0 L 0 0 0 ${dyMajor.toFixed(3)}" fill="none" stroke="#e8c3c1" stroke-width="0.65"/></pattern>\n`;
  }
  for (let k = 0; k < nRows; k++) {
    svg += `    <clipPath id="strip-clip-${k}"><rect x="0" y="0" width="${stripWidth}" height="${stripHeight}"/></clipPath>\n`;
  }
  svg += `  </defs>\n\n`;

  // =========================================================================
  // 1. Swiss Clinical Report Dual-Row Header (y = 0 .. stripMarginTop)
  // =========================================================================
  const w = rep.watch;
  const placement = rep.morphology_alerts?.placement || "wrist";
  const isNonWrist = placement !== "wrist";
  const sourceLabel =
    rep.source === "csv"
      ? `Apple Health CSV (${rec.fs} Hz)`
      : rep.source === "raster"
        ? "图像光栅还原（精度较低）"
        : "PDF 矢量还原";

  svg += `  <!-- 1. Swiss Clinical Report Header & Legend -->\n`;
  // Top crimson letterhead bar
  svg += `  <rect x="${leftPad}" y="4" width="${stripWidth}" height="2.5" rx="1" fill="${isNonWrist ? "#b45309" : "#b42318"}"/>\n`;

  // Row 1 Left: Lead Badge + Primary Identity/ID + Watch Classification
  const leadBadgeW = isNonWrist ? 66 : 48;
  const leadBadgeFill = isNonWrist ? "#b45309" : "#b42318";
  const leadBadgeTxt = isNonWrist ? "非标准导联" : "LEAD I";
  svg += `  <rect x="${leftPad}" y="12" width="${leadBadgeW}" height="17" rx="3" fill="${leadBadgeFill}"/>\n`;
  svg += `  <text x="${leftPad + leadBadgeW / 2}" y="23.5" text-anchor="middle" font-family="${isNonWrist ? FONT_SANS : FONT_MONO}" font-size="8.5" font-weight="700" letter-spacing="${isNonWrist ? "0.2" : "0.6"}" fill="#ffffff">${leadBadgeTxt}</text>\n`;

  const idSegments = [
    includeIdentity && rec.identity?.name ? rec.identity.name : "",
    rep.record_id,
    w.recorded_at || "",
    w.age_at_recording != null ? `${w.age_at_recording}岁` : "",
  ].filter(Boolean);
  const watchSeg = w.classification
    ? `手表判定：${w.classification}${w.reported_bpm ? `（${w.reported_bpm} 次/分）` : ""}`
    : w.reported_bpm
      ? `手表心率：${w.reported_bpm} 次/分`
      : "";
  const fullPrimary = [idSegments.join(" · "), watchSeg]
    .filter(Boolean)
    .join("   ");
  const primaryTitle = truncateText(fullPrimary, 66);
  svg += `  <text x="${leftPad + leadBadgeW + 9}" y="24.5" font-size="12.5" font-weight="700" fill="#141923">${escapeXml(primaryTitle)}</text>\n`;

  // Row 1 Right: Calibration / Technical Spec Pill
  const specText = calibrated
    ? `1:1 定标 · 25 mm/s · 10 mm/mV · ${rec.fs} Hz`
    : `自动缩放 · 25 mm/s · ${rec.fs} Hz`;
  const specW = calibrated ? 228 : 176;
  const specX = width - rightPad - specW;
  svg += `  <rect x="${specX}" y="12" width="${specW}" height="17" rx="3" fill="#f3f1ec" stroke="#d6d1c7" stroke-width="0.7"/>\n`;
  svg += `  <text x="${specX + specW / 2}" y="23.5" text-anchor="middle" font-family="${FONT_MONO}" font-size="8.3" font-weight="600" fill="${calibrated ? "#b42318" : "#334155"}">${escapeXml(specText)}</text>\n`;

  // Header hairline divider
  svg += `  <line x1="${leftPad}" y1="35" x2="${width - rightPad}" y2="35" stroke="#e5e1d8" stroke-width="0.7"/>\n`;

  // Row 2 Left: Clinical Meta / Lead Warning / Scale Notice
  const metaLeftParts: string[] = [];
  if (isNonWrist) {
    metaLeftParts.push("非标准导联（未戴手腕，ST/T 已跳过，与导联 I 不可比）");
    metaLeftParts.push(sourceLabel);
  } else if (calibrated) {
    metaLeftParts.push(
      "1 mV 定标方波（10 mm × 5 mm）· 按 100% 原始尺寸 A4 打印",
    );
    metaLeftParts.push(sourceLabel);
  } else {
    metaLeftParts.push(`导联 I（单导联）· ${sourceLabel}`);
    metaLeftParts.push("电压自动缩放 · 请按纵轴 mV 刻度读数");
  }
  if (w.symptoms) metaLeftParts.push(`症状：${w.symptoms}`);
  const subMetaStr = truncateText(metaLeftParts.join(" · "), 62);
  svg += `  <text x="${leftPad}" y="51" font-size="8.8" font-weight="${isNonWrist ? "700" : "500"}" fill="${isNonWrist ? "#b45309" : "#64748b"}">${escapeXml(subMetaStr)}</text>\n`;

  // Row 2 Right: 6-Item Unified Legend
  const legendX = width - rightPad - 436;
  svg += `  <g transform="translate(${legendX}, 41)" font-size="9.5" fill="#475569">\n`;
  svg += `    <circle cx="4" cy="7" r="3.3" fill="#1d4ed8"/><text x="11" y="10.2">正常</text>\n`;
  svg += `    <polygon points="48,3.2 52.3,10.8 43.7,10.8" fill="#d97706"/><text x="56.5" y="10.2">提前·同形</text>\n`;
  svg += `    <path d="M119.5,3.8 L126,10.3 M126,3.8 L119.5,10.3" stroke="#b42318" stroke-width="1.8" stroke-linecap="round"/><text x="131" y="10.2">提前·异形</text>\n`;
  svg += `    <rect x="193" y="3.8" width="6.5" height="6.5" rx="0.8" fill="#64748b"/><text x="203.5" y="10.2">形态异常</text>\n`;
  svg += `    <circle cx="263" cy="7" r="3.3" fill="#9ca3af"/><text x="270.5" y="10.2">排除段内</text>\n`;
  svg += `    <rect x="331" y="2.8" width="13" height="8.4" rx="1.5" fill="#64748b" opacity="0.22" stroke="#94a3b8" stroke-width="0.5"/><text x="348.5" y="10.2">排除时段</text>\n`;
  svg += `  </g>\n\n`;

  // =========================================================================
  // 2. Waveform Strips (10s each, unified rose ECG millimeter grid)
  // =========================================================================
  const times = res.times;
  const labels = res.labels;
  let firstSampleT = rec.t.length > 0 ? rec.t[0] : 0;

  for (let k = 0; k < nRows; k++) {
    const t0 = k * STRIP_SECONDS;
    const t1 = (k + 1) * STRIP_SECONDS;
    const stripY = stripMarginTop + k * (stripHeight + stripSpacing);

    let rowMaxV = -Infinity;
    let rowMinV = Infinity;
    let startIdx = -1;
    let endIdx = -1;
    for (let i = 0; i < rec.t.length; i++) {
      if (rec.t[i] >= t0 && rec.t[i] < t1) {
        if (startIdx === -1) startIdx = i;
        endIdx = i;
        const val = rec.v[i];
        if (val > rowMaxV) rowMaxV = val;
        if (val < rowMinV) rowMinV = val;
      }
    }
    if (startIdx === -1) {
      rowMaxV = 1.0;
      rowMinV = -0.5;
    }

    let yMin: number;
    let yMax: number;
    if (calibrated) {
      const stripMvHeight = stripHeight / (10 * unitsPerMm);
      const center = 0.25; // keeps 0.0 mV nicely positioned ~41% from bottom across all rows
      yMin = center - stripMvHeight / 2;
      yMax = center + stripMvHeight / 2;
    } else {
      yMin = stdYMin;
      yMax = stdYMax;
    }
    const yRange = yMax - yMin;

    const mapStripX = (t: number) => ((t - t0) / STRIP_SECONDS) * stripWidth;
    const mapStripY = (v: number) =>
      stripHeight - ((v - yMin) / yRange) * stripHeight;

    svg += `  <!-- Strip ${k + 1}: ${t0}s - ${t1}s -->\n`;
    svg += `  <g transform="translate(${leftPad}, ${stripY})">\n`;

    // Warm archival ECG paper background + millimeter grid
    svg += `    <rect x="0" y="0" width="${stripWidth}" height="${stripHeight}" fill="#fffcfb"/>\n`;
    if (calibrated) {
      const yZero = mapStripY(0);
      const calGridYOff = ((yZero % dxMajor) + dxMajor) % dxMajor;
      svg += `    <g clip-path="url(#strip-clip-${k})"><rect x="0" y="${(calGridYOff - dxMajor).toFixed(2)}" width="${stripWidth}" height="${(stripHeight + 2 * dxMajor).toFixed(2)}" fill="url(#ecg-major-cal)"/></g>\n`;
    } else {
      svg += `    <rect x="0" y="0" width="${stripWidth}" height="${stripHeight}" fill="url(#ecg-major-std)"/>\n`;
    }

    // Y-axis ticks (0.5 mV increments) & 0.0 mV isoelectric line
    const yTickStart = Math.ceil(yMin * 2) / 2;
    for (let yv = yTickStart; yv <= yMax + 1e-9; yv += 0.5) {
      const yVal = Math.abs(yv) < 1e-9 ? 0 : yv;
      const py = mapStripY(yVal);
      if (py >= -0.5 && py <= stripHeight + 0.5) {
        if (yVal === 0) {
          svg += `    <line x1="0" y1="${py.toFixed(1)}" x2="${stripWidth}" y2="${py.toFixed(1)}" stroke="#d49a97" stroke-width="0.8"/>\n`;
        }
        svg += `    <line x1="-4" y1="${py.toFixed(1)}" x2="0" y2="${py.toFixed(1)}" stroke="#c99d9a" stroke-width="0.7"/>\n`;
        svg += `    <text x="-7" y="${(py + 3).toFixed(1)}" text-anchor="end" font-family="${FONT_MONO}" font-size="8" fill="#64748b">${yVal.toFixed(1)}</text>\n`;
      }
    }
    svg += `    <text x="-37" y="${(stripHeight / 2).toFixed(1)}" text-anchor="middle" font-size="8.5" font-weight="600" fill="#475569" transform="rotate(-90 -37 ${(stripHeight / 2).toFixed(1)})">mV</text>\n`;

    // X-axis ticks (every 2 s)
    for (let tx = t0; tx <= t1; tx += 2) {
      const px = mapStripX(tx);
      svg += `    <line x1="${px.toFixed(1)}" y1="${stripHeight}" x2="${px.toFixed(1)}" y2="${stripHeight + 3.5}" stroke="#c99d9a" stroke-width="0.7"/>\n`;
      svg += `    <text x="${px.toFixed(1)}" y="${stripHeight + 13}" text-anchor="middle" font-family="${FONT_MONO}" font-size="8.2" fill="#64748b">${tx}</text>\n`;
    }

    // Excluded / artifact windows
    for (const [a, b] of res.removed) {
      if (b >= t0 && a <= t1) {
        const rx0 = mapStripX(Math.max(a, t0));
        const rx1 = mapStripX(Math.min(b, t1));
        svg += `    <rect x="${rx0.toFixed(1)}" y="0" width="${Math.max(0.5, rx1 - rx0).toFixed(1)}" height="${stripHeight}" fill="#64748b" opacity="0.14"/>\n`;
        if (a > t0 && a < t1) {
          svg += `    <line x1="${rx0.toFixed(1)}" y1="0" x2="${rx0.toFixed(1)}" y2="${stripHeight}" stroke="#94a3b8" stroke-width="0.6" stroke-dasharray="3,2"/>\n`;
        }
        if (b > t0 && b < t1) {
          svg += `    <line x1="${rx1.toFixed(1)}" y1="0" x2="${rx1.toFixed(1)}" y2="${stripHeight}" stroke="#94a3b8" stroke-width="0.6" stroke-dasharray="3,2"/>\n`;
        }
      }
    }

    // 1 mV Standard Calibration Pulse on Strip 0
    let tagOffsetX = 6;
    if (k === 0) {
      const y0 = mapStripY(0);
      const y1mV = mapStripY(1.0);
      const canDrawInStrip = calibrated || firstSampleT >= 0.3;
      if (canDrawInStrip && y1mV >= 4 && y0 <= stripHeight - 4) {
        const cX0 = 3;
        const cFoot = 3;
        const cW = 5 * unitsPerMm; // 0.20 s (5 mm)
        svg += `    <path d="M ${cX0} ${y0.toFixed(1)} H ${(cX0 + cFoot).toFixed(1)} V ${y1mV.toFixed(1)} H ${(cX0 + cFoot + cW).toFixed(1)} V ${y0.toFixed(1)} H ${(cX0 + 2 * cFoot + cW).toFixed(1)}" fill="none" stroke="#1e293b" stroke-width="1.15" stroke-linejoin="miter"/>\n`;
        svg += `    <text x="${(cX0 + cFoot + cW / 2).toFixed(1)}" y="${Math.max(11, y1mV - 3).toFixed(1)}" text-anchor="middle" font-family="${FONT_MONO}" font-size="7" font-weight="700" fill="#334155">1 mV</text>\n`;
        tagOffsetX = Math.ceil(cX0 + 2 * cFoot + cW + 6);
      } else if (y1mV >= 4 && y0 <= stripHeight - 4) {
        // Signal begins near t=0 (e.g. raw CSV): place subtle 1 mV bracket outside left axis
        svg += `    <path d="M -29 ${y0.toFixed(1)} H -26 V ${y1mV.toFixed(1)} H -29" fill="none" stroke="#b42318" stroke-width="0.9"/>\n`;
      }
    }

    // Subtle Lead & Time Segment Corner Tag
    const stripTag = `${isNonWrist ? "非标准" : "I"} · ${t0}–${t1} s`;
    const stripTagW = isNonWrist ? 68 : 54;
    svg += `    <rect x="${tagOffsetX}" y="5" width="${stripTagW}" height="13.5" rx="2.5" fill="#fffcfb" fill-opacity="0.9" stroke="#e8c3c1" stroke-width="0.6"/>\n`;
    svg += `    <text x="${tagOffsetX + stripTagW / 2}" y="14.3" text-anchor="middle" font-family="${FONT_MONO}" font-size="7.5" font-weight="700" fill="${isNonWrist ? "#b45309" : "#991b1b"}">${stripTag}</text>\n`;

    // Waveform Path (strictly uses polylinePath from ./path)
    if (startIdx !== -1 && endIdx >= startIdx) {
      const pathD = polylinePath(
        endIdx - startIdx + 1,
        (j) => mapStripX(rec.t[startIdx + j]),
        (j) => mapStripY(rec.v[startIdx + j]),
      );
      svg += `    <path d="${pathD}" fill="none" stroke="#b42318" stroke-width="1.05" stroke-linejoin="round" stroke-linecap="round" clip-path="url(#strip-clip-${k})"/>\n`;
    }

    // Clipping / out-of-range notices
    let clippedInRow = false;
    for (let i = startIdx; i !== -1 && i <= endIdx; i++) {
      if (rec.clip[i]) {
        clippedInRow = true;
        break;
      }
    }
    if (clippedInRow) {
      svg += `    <rect x="${stripWidth - 36}" y="5" width="30" height="14" rx="2.5" fill="#fef2f2" stroke="#fca5a5" stroke-width="0.6"/>\n`;
      svg += `    <text x="${stripWidth - 21}" y="14.5" text-anchor="middle" font-size="8.5" font-weight="700" fill="#b42318">截断</text>\n`;
    }
    if (calibrated && (rowMaxV > yMax || rowMinV < yMin)) {
      const badgeW = 196;
      const badgeX = stripWidth - badgeW - (clippedInRow ? 42 : 6);
      svg += `    <rect x="${badgeX}" y="5" width="${badgeW}" height="14" rx="2.5" fill="#fffbeb" stroke="#fcd34d" stroke-width="0.6"/>\n`;
      svg += `    <text x="${badgeX + badgeW / 2}" y="14.5" text-anchor="middle" font-size="8" font-weight="600" fill="#92400e">部分波形超出绘图范围，完整幅值见 CSV</text>\n`;
    }

    // Beat Markers & Smart Anti-Collision Callout Pills
    for (let i = 0; i < times.length; i++) {
      const bt = times[i];
      if (bt >= t0 && bt < t1) {
        const px = mapStripX(bt);
        const rawPy = mapStripY(rec.v[res.pos[i]]);
        const py = Math.max(5, Math.min(stripHeight - 5, rawPy));
        const l = labels[i];
        if (l === LABEL_NORMAL) {
          svg += `    <circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="2.6" fill="#1d4ed8" stroke="#ffffff" stroke-width="0.5"/>\n`;
        } else if (l === LABEL_REMOVED) {
          svg += `    <circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="2.5" fill="#9ca3af"/>\n`;
        } else {
          let accent = "#475569";
          let pillBg = "#f8fafc";
          let pillStroke = "#cbd5e1";
          if (l === LABEL_PREM_SAME) {
            accent = "#b45309";
            pillBg = "#fffbeb";
            pillStroke = "#fcd34d";
            svg += `    <polygon points="${px.toFixed(1)},${(py - 4.5).toFixed(1)} ${(px + 4.3).toFixed(1)},${(py + 3.2).toFixed(1)} ${(px - 4.3).toFixed(1)},${(py + 3.2).toFixed(1)}" fill="#d97706" stroke="#ffffff" stroke-width="0.5"/>\n`;
          } else if (l === LABEL_PREM_DIFF) {
            accent = "#b42318";
            pillBg = "#fef2f2";
            pillStroke = "#f4b4b0";
            svg += `    <path d="M${(px - 3.6).toFixed(1)},${(py - 3.6).toFixed(1)} L${(px + 3.6).toFixed(1)},${(py + 3.6).toFixed(1)} M${(px + 3.6).toFixed(1)},${(py - 3.6).toFixed(1)} L${(px - 3.6).toFixed(1)},${(py + 3.6).toFixed(1)}" stroke="#b42318" stroke-width="2" stroke-linecap="round"/>\n`;
          } else if (l === LABEL_ODD) {
            svg += `    <rect x="${(px - 3.2).toFixed(1)}" y="${(py - 3.2).toFixed(1)}" width="6.4" height="6.4" rx="0.8" fill="#64748b" stroke="#ffffff" stroke-width="0.5"/>\n`;
          }

          // Smart callout pill: shifts to upper-right/left if near top border so it NEVER clips frame or covers the R-wave spike
          const pillText = `${bt.toFixed(2)}s`;
          const pillW = 36;
          const pillH = 13;
          let pillCx = Math.max(
            pillW / 2 + 3,
            Math.min(stripWidth - pillW / 2 - 3, px),
          );
          let pillTop = py - 9 - pillH;
          let leaderX1 = px;
          let leaderY1 = py - 4;
          let leaderX2 = pillCx;
          let leaderY2 = pillTop + pillH;
          if (pillTop < 3) {
            const shiftRight = px < stripWidth - pillW - 14;
            pillCx = shiftRight
              ? Math.min(stripWidth - pillW / 2 - 3, px + pillW / 2 + 10)
              : Math.max(pillW / 2 + 3, px - pillW / 2 - 10);
            pillTop = Math.max(
              3,
              Math.min(stripHeight - pillH - 3, py - pillH / 2),
            );
            leaderX1 = px + (shiftRight ? 4.5 : -4.5);
            leaderY1 = py;
            leaderX2 = shiftRight ? pillCx - pillW / 2 : pillCx + pillW / 2;
            leaderY2 = pillTop + pillH / 2;
          }
          svg += `    <line x1="${leaderX1.toFixed(1)}" y1="${leaderY1.toFixed(1)}" x2="${leaderX2.toFixed(1)}" y2="${leaderY2.toFixed(1)}" stroke="${pillStroke}" stroke-width="0.8"/>\n`;
          svg += `    <rect x="${(pillCx - pillW / 2).toFixed(1)}" y="${pillTop.toFixed(1)}" width="${pillW}" height="${pillH}" rx="2.5" fill="${pillBg}" stroke="${pillStroke}" stroke-width="0.7"/>\n`;
          svg += `    <text x="${pillCx.toFixed(1)}" y="${(pillTop + 9.4).toFixed(1)}" text-anchor="middle" font-family="${FONT_MONO}" font-size="8" font-weight="700" fill="${accent}">${pillText}</text>\n`;
        }
      }
    }

    // Long Pause Caliper Bars
    for (const p of res.pauses) {
      if (p.end_s > t0 && p.start_s < t1) {
        const ps = mapStripX(Math.max(p.start_s, t0));
        const pe = mapStripX(Math.min(p.end_s, t1));
        const mid = (ps + pe) / 2;
        const barY = 17;
        svg += `    <path d="M${ps.toFixed(1)},${barY - 4} V${barY + 4} M${ps.toFixed(1)},${barY} H${pe.toFixed(1)} M${pe.toFixed(1)},${barY - 4} V${barY + 4}" fill="none" stroke="#b42318" stroke-width="1.2"/>\n`;
        svg += `    <rect x="${(mid - 38).toFixed(1)}" y="${barY - 12}" width="76" height="12.5" rx="2.5" fill="#fef2f2" stroke="#f4b4b0" stroke-width="0.6"/>\n`;
        svg += `    <text x="${mid.toFixed(1)}" y="${barY - 3}" text-anchor="middle" font-size="8" font-weight="700" fill="#b42318">长间歇 ${p.rr_ms} ms</text>\n`;
      }
    }

    // Refined Strip Outer Border (warm rose-slate instead of harsh black)
    svg += `    <rect x="0" y="0" width="${stripWidth}" height="${stripHeight}" fill="none" stroke="#c99d9a" stroke-width="0.85"/>\n`;

    if (k === nRows - 1) {
      svg += `    <text x="${stripWidth / 2}" y="${stripHeight + 24}" text-anchor="middle" font-size="9.5" font-weight="600" fill="#334155">时间（s）</text>\n`;
    }
    svg += `  </g>\n\n`;
  }

  // =========================================================================
  // 3. Bottom Clinical Diagnostic Cards (55.6% Template / 43.0% Ledger + Poincaré)
  // =========================================================================
  const cardGap = 16;
  const tplCardW = 620;
  const pcCardW = stripWidth - tplCardW - cardGap; // 480

  // --- 3A. Left Card: Average Beat Template ---
  svg += `  <!-- 3A. Average Beat Template Card -->\n`;
  svg += `  <g data-section="template" transform="translate(${leftPad}, ${bottomY})">\n`;
  svg += `    <rect x="0" y="0" width="${tplCardW}" height="${bottomHeight}" rx="6" fill="#fafaf8" stroke="#d6d1c7" stroke-width="0.9"/>\n`;
  svg += `    <path d="M 0 6 Q 0 0 6 0 H ${tplCardW - 6} Q ${tplCardW} 0 ${tplCardW} 6 V 26 H 0 Z" fill="#f3f1ec"/>\n`;
  svg += `    <line x1="0" y1="26" x2="${tplCardW}" y2="26" stroke="#e5e1d8" stroke-width="0.8"/>\n`;

  const m = res.morph;
  const mo = rep.morphology;

  if (m && mo) {
    svg += `    <text x="14" y="17" font-size="10.5" font-weight="700" fill="#141923">平均心搏模板</text>\n`;
    svg += `    <rect x="86" y="6.5" width="54" height="14" rx="3" fill="#ffffff" stroke="#d6d1c7" stroke-width="0.6"/>\n`;
    svg += `    <text x="113" y="16" text-anchor="middle" font-family="${FONT_MONO}" font-size="8.2" font-weight="600" fill="#475569">${m.n} 拍</text>\n`;
    // Mini inline vector legend
    svg += `    <line x1="${tplCardW - 160}" y1="13.5" x2="${tplCardW - 146}" y2="13.5" stroke="#eab4b2" stroke-width="1.4"/>\n`;
    svg += `    <text x="${tplCardW - 142}" y="16.5" font-size="8.5" fill="#64748b">单拍叠加</text>\n`;
    svg += `    <line x1="${tplCardW - 86}" y1="13.5" x2="${tplCardW - 72}" y2="13.5" stroke="#b42318" stroke-width="2.1"/>\n`;
    svg += `    <text x="${tplCardW - 68}" y="16.5" font-size="8.5" font-weight="600" fill="#334155">中位数模板</text>\n`;

    const plotL = 48;
    const plotR = tplCardW - 16;
    const plotT = 36;
    const plotB = bottomHeight - 34;
    const plotW = plotR - plotL;
    const plotH = plotB - plotT;

    const base = m.base;
    const R = m.R;
    const fs = rec.fs;
    const nPts = m.tm.length;
    const minT = ((0 - R) / fs) * 1000;
    const maxT = ((nPts - 1 - R) / fs) * 1000;

    let lo = -0.5;
    let hi = 0.5;
    for (let i = 0; i < nPts; i++) {
      const val = m.sm[i] - base;
      if (val < lo) lo = val;
      if (val > hi) hi = val;
    }
    const topV = hi + 0.65; // generous headroom inside frame for fiducial labels
    const botV = lo - 0.72; // clean caliper bay at bottom
    const vRange = topV - botV;

    const mapX = (ms: number) => plotL + ((ms - minT) / (maxT - minT)) * plotW;
    const mapY = (v: number) => plotB - ((v - botV) / vRange) * plotH;

    // Warm ECG-coordinated template plot paper
    svg += `    <rect x="${plotL}" y="${plotT}" width="${plotW}" height="${plotH}" fill="#fffcfb" stroke="#d5b6b4" stroke-width="0.75"/>\n`;

    // Vertical grid (50 ms minor, 100 ms major)
    for (let ms = Math.ceil(minT / 50) * 50; ms <= maxT; ms += 50) {
      const px = mapX(ms);
      const isMajor = ms % 100 === 0;
      svg += `    <line x1="${px.toFixed(1)}" y1="${plotT}" x2="${px.toFixed(1)}" y2="${plotB}" stroke="${isMajor ? "#edd4d3" : "#f9eceb"}" stroke-width="${isMajor ? "0.65" : "0.35"}"/>\n`;
      if (isMajor) {
        svg += `    <line x1="${px.toFixed(1)}" y1="${plotB}" x2="${px.toFixed(1)}" y2="${plotB + 3}" stroke="#c99d9a" stroke-width="0.7"/>\n`;
        svg += `    <text x="${px.toFixed(1)}" y="${plotB + 13}" text-anchor="middle" font-family="${FONT_MONO}" font-size="8" fill="#64748b">${ms}</text>\n`;
      }
    }
    // Horizontal grid (0.1 mV minor, 0.5 mV major)
    const minMinorV = Math.ceil(botV * 10) / 10;
    for (let v = minMinorV; v <= topV + 1e-6; v += 0.1) {
      const vr = Math.round(v * 10) / 10;
      const py = mapY(vr);
      if (py < plotT + 0.5 || py > plotB - 0.5) continue;
      const isMajor = Math.abs((vr * 10) % 5) < 1e-6;
      if (vr === 0) {
        svg += `    <line x1="${plotL}" y1="${py.toFixed(1)}" x2="${plotR}" y2="${py.toFixed(1)}" stroke="#b8908e" stroke-width="0.8" stroke-dasharray="3.5,2.5"/>\n`;
      } else {
        svg += `    <line x1="${plotL}" y1="${py.toFixed(1)}" x2="${plotR}" y2="${py.toFixed(1)}" stroke="${isMajor ? "#edd4d3" : "#f9eceb"}" stroke-width="${isMajor ? "0.65" : "0.35"}"/>\n`;
      }
      if (isMajor) {
        svg += `    <line x1="${plotL - 3.5}" y1="${py.toFixed(1)}" x2="${plotL}" y2="${py.toFixed(1)}" stroke="#c99d9a" stroke-width="0.7"/>\n`;
        svg += `    <text x="${plotL - 6}" y="${(py + 2.8).toFixed(1)}" text-anchor="end" font-family="${FONT_MONO}" font-size="8" fill="#64748b">${vr.toFixed(1)}</text>\n`;
      }
    }

    svg += `    <text x="${plotL + plotW / 2}" y="${bottomHeight - 8}" text-anchor="middle" font-size="8.8" font-weight="600" fill="#334155">距 R 峰的时间（ms）</text>\n`;
    svg += `    <text x="15" y="${(plotT + plotH / 2).toFixed(1)}" text-anchor="middle" font-size="8.5" font-weight="600" fill="#475569" transform="rotate(-90 15 ${(plotT + plotH / 2).toFixed(1)})">mV</text>\n`;

    // Individual beats overlay
    for (let k = 0; k < m.W.length; k++) {
      const beatArr = m.W[k];
      const d = polylinePath(
        nPts,
        (i) => mapX(((i - R) / fs) * 1000),
        (i) => mapY(beatArr[i] - base),
      );
      svg += `    <path d="${d}" fill="none" stroke="#eab4b2" stroke-width="0.55" opacity="0.6"/>\n`;
    }

    // Fiducial vertical dashed lines & smart non-overlapping top-headroom labels
    const fiducials: [string, number | null][] = [
      ["P", m.P],
      ["QRS起", m.on],
      ["R", R],
      ["S", m.S],
      ["J", m.J],
      ["T峰", m.Tpk],
      ["T末", m.Tend],
    ];
    const validFids = fiducials
      .filter((x): x is [string, number] => x[1] !== null)
      .sort((a, b) => a[1] - b[1]);
    for (const [name, idx] of validFids) {
      const ms = ((idx - R) / fs) * 1000;
      const px = mapX(ms);
      svg += `    <line x1="${px.toFixed(1)}" y1="${plotT}" x2="${px.toFixed(1)}" y2="${plotB}" stroke="#94a3b8" stroke-width="0.55" stroke-dasharray="3,3" opacity="0.6"/>\n`;
      // Deliberate stagger & horizontal anchor so narrow QRS (66 ms) has zero text crowding
      let anchor = "middle";
      let dx = 0;
      let labelY = plotT + 10.5;
      if (name === "QRS起") {
        anchor = "end";
        dx = -3;
        labelY = plotT + 10.5;
      } else if (name === "R") {
        anchor = "middle";
        labelY = plotT + 21.5;
      } else if (name === "S") {
        anchor = "middle";
        labelY = plotT + 10.5;
      } else if (name === "J") {
        anchor = "start";
        dx = 3;
        labelY = plotT + 21.5;
      }
      svg += `    <text x="${(px + dx).toFixed(1)}" y="${labelY.toFixed(1)}" text-anchor="${anchor}" font-size="7.5" font-weight="600" fill="#64748b" paint-order="stroke" stroke="#fffcfb" stroke-width="2.5">${name}</text>\n`;
    }

    // Median smoothed template waveform
    const smD = polylinePath(
      nPts,
      (i) => mapX(((i - R) / fs) * 1000),
      (i) => mapY(m.sm[i] - base),
    );
    svg += `    <path d="${smD}" fill="none" stroke="#b42318" stroke-width="2.1" stroke-linejoin="round" stroke-linecap="round"/>\n`;

    // Precision amplitude callouts with anchor dots & leaders
    const addCallout = (
      idx: number,
      txt: string,
      dyVal: number,
      dxPx = 0,
      anchor = "middle",
    ) => {
      const ms = ((idx - R) / fs) * 1000;
      const x1 = mapX(ms);
      const y1 = mapY(m.sm[idx] - base);
      const x2 = x1 + dxPx;
      const y2 = Math.max(plotT + 34, mapY(m.sm[idx] - base + dyVal));
      svg += `    <circle cx="${x1.toFixed(1)}" cy="${y1.toFixed(1)}" r="2.2" fill="#b42318" stroke="#ffffff" stroke-width="0.6"/>\n`;
      svg += `    <line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#64748b" stroke-width="0.7"/>\n`;
      const textX =
        anchor === "start" ? x2 + 4 : anchor === "end" ? x2 - 4 : x2;
      const textY = anchor === "middle" ? y2 - 4 : y2 + 3;
      svg += `    <text x="${textX.toFixed(1)}" y="${textY.toFixed(1)}" text-anchor="${anchor}" font-family="${FONT_MONO}" font-size="8.4" font-weight="600" fill="#1e293b" paint-order="stroke" stroke="#fffcfb" stroke-width="3">${escapeXml(txt)}</text>\n`;
    };

    if (m.P !== null && mo.p_amp_mv !== null) {
      addCallout(
        m.P,
        `P ${mo.p_amp_mv.toFixed(2)} mV${m.p_ok ? "" : "（不可测）"}`,
        0.34,
      );
    }
    const rPrefix = mo.amplitude_is_lower_bound ? "≥ " : "";
    const sPrefix = mo.amplitude_is_lower_bound ? "≤ " : "";
    if (mo.r_amp_mv !== null) {
      addCallout(R, `R ${rPrefix}${mo.r_amp_mv.toFixed(2)} mV`, 0.22);
    }
    if (mo.s_amp_mv !== null) {
      addCallout(
        m.S,
        `S ${sPrefix}${mo.s_amp_mv.toFixed(2)} mV`,
        0,
        46,
        "start",
      );
    }
    if (m.Tpk !== null && mo.t_amp_mv !== null) {
      addCallout(m.Tpk, `T ${mo.t_amp_mv.toFixed(2)} mV`, 0.3);
    }

    // Engineering Calipers |<--->| for QRS & QT (strictly preserves "QRS {ms} ms")
    const onX = mapX(((m.on - R) / fs) * 1000);
    const jX = mapX(((m.J - R) / fs) * 1000);
    const qrsY = mapY(lo - 0.14);
    svg += `    <path d="M${onX.toFixed(1)},${(qrsY - 3.5).toFixed(1)} V${(qrsY + 3.5).toFixed(1)} M${onX.toFixed(1)},${qrsY.toFixed(1)} H${jX.toFixed(1)} M${jX.toFixed(1)},${(qrsY - 3.5).toFixed(1)} V${(qrsY + 3.5).toFixed(1)}" fill="none" stroke="#1d4ed8" stroke-width="1.25"/>\n`;
    const qrsMid = (onX + jX) / 2;
    const qrsLabel = `QRS ${mo.qrs_ms?.toFixed(0)} ms`;
    svg += `    <rect x="${(qrsMid - 30).toFixed(1)}" y="${(qrsY + 3).toFixed(1)}" width="60" height="12" rx="2" fill="#fffcfb"/>\n`;
    svg += `    <text x="${qrsMid.toFixed(1)}" y="${(qrsY + 11.8).toFixed(1)}" text-anchor="middle" font-family="${FONT_MONO}" font-size="8.4" font-weight="700" fill="#1d4ed8">${qrsLabel}</text>\n`;

    if (m.Tend !== null && mo.qt_ms !== null) {
      const teX = mapX(((m.Tend - R) / fs) * 1000);
      const qtY = mapY(lo - 0.45);
      const qtTxt = `QT ${mo.qt_ms.toFixed(0)} ms${mo.qt_reliable === false ? "（不可靠）" : ""}`;
      const qtMid = (onX + teX) / 2;
      const qtPillW = mo.qt_reliable === false ? 88 : 54;
      svg += `    <path d="M${onX.toFixed(1)},${(qtY - 3.5).toFixed(1)} V${(qtY + 3.5).toFixed(1)} M${onX.toFixed(1)},${qtY.toFixed(1)} H${teX.toFixed(1)} M${teX.toFixed(1)},${(qtY - 3.5).toFixed(1)} V${(qtY + 3.5).toFixed(1)}" fill="none" stroke="#15803d" stroke-width="1.25"/>\n`;
      svg += `    <rect x="${(qtMid - qtPillW / 2).toFixed(1)}" y="${(qtY + 3).toFixed(1)}" width="${qtPillW}" height="12" rx="2" fill="#fffcfb"/>\n`;
      svg += `    <text x="${qtMid.toFixed(1)}" y="${(qtY + 11.8).toFixed(1)}" text-anchor="middle" font-family="${FONT_MONO}" font-size="8.4" font-weight="700" fill="#15803d">${qtTxt}</text>\n`;
    }
  } else {
    svg += `    <text x="14" y="17" font-size="10.5" font-weight="700" fill="#141923">平均心搏模板</text>\n`;
    svg += `    <text x="${tplCardW / 2}" y="${bottomHeight / 2 + 8}" text-anchor="middle" font-size="10.5" fill="#64748b">形态一致的正常心搏不足，未测量平均心搏</text>\n`;
  }
  svg += `  </g>\n\n`;

  // --- 3B. Right Card: 6-Row Swiss Clinical Ledger + Poincaré Scatter + Status Bar ---
  const rh = rep.rhythm;
  const hv = rep.hrv;
  const alerts = rep.morphology_alerts?.alerts || [];
  const skipped = rep.morphology_alerts?.skipped || [];
  const fmt = (val: number | null | undefined, u = "") =>
    val === null || val === undefined ? "—" : `${val}${u}`;
  const fmtInt = (val: number | null | undefined) =>
    val === null || val === undefined ? "—" : `${Math.round(val)}`;
  const fmtSignedMv = (val: number | null | undefined) =>
    val === null || val === undefined
      ? "—"
      : `${val >= 0 ? "+" : ""}${val.toFixed(2)} mV`;

  const durSec =
    rec.t.length > 1 ? Math.round(rec.t[rec.t.length - 1] - rec.t[0]) : 30;
  const hasPremOrPause =
    rh.n_premature_same > 0 || rh.n_premature_diff > 0 || rh.pauses.length > 0;
  const hasSeriousAlert = alerts.some((a) => a.level === "建议就医");
  const alertNamesStr =
    alerts.length > 0
      ? alerts.map((a) => ALERT_NAMES[a.code] || a.code).join("、")
      : "";

  // Primary QTc formula selection (Fridericia above 100 bpm, otherwise Bazett)
  const useFridericia = (rh.hr_bpm || 0) > QTC_FRIDERICIA_ABOVE_HR;
  let qtcMain = "—";
  let qtcSub = "未测量";
  if (mo) {
    if (mo.qt_reliable === false) {
      qtcMain = "不可靠";
      qtcSub = "T 波偏低或逐拍波动大";
    } else if (useFridericia) {
      qtcMain = `${fmtInt(mo.qtc_fridericia_ms)} ms (主:F)`;
      qtcSub = `Bazett ${fmtInt(mo.qtc_bazett_ms)} ms · QT ${fmtInt(mo.qt_ms)} ms`;
    } else {
      qtcMain = `${fmtInt(mo.qtc_bazett_ms)} ms (主:B)`;
      qtcSub = `Fridericia ${fmtInt(mo.qtc_fridericia_ms)} ms · QT ${fmtInt(mo.qt_ms)} ms`;
    }
  }

  const prText = mo
    ? mo.pr_ms !== null
      ? `${fmtInt(mo.pr_ms)}`
      : "不可测"
    : "—";
  const qrsText = mo && mo.qrs_ms !== null ? `${fmtInt(mo.qrs_ms)} ms` : "—";
  const stjText = isNonWrist
    ? "ST(J) —（非标准导联）"
    : mo
      ? `ST(J) ${fmtSignedMv(mo.st_j_mv)}`
      : "ST(J) —";

  const ledgerRows: {
    label: string;
    value: string;
    sub: string;
    valueColor?: string;
  }[] = [
    {
      label: "实测心率",
      value: `${rh.hr_bpm} 次/分`,
      sub: `RR ${fmtInt(rh.rr_ms_min)}–${fmtInt(rh.rr_ms_max)} ms · ${rh.beats} 拍`,
    },
    {
      label: "提前 / 停顿",
      value: `同形 ${rh.n_premature_same} · 异形 ${rh.n_premature_diff}`,
      sub: `形态异常 ${rh.n_odd} · 长间歇 ${rh.pauses.length}`,
      valueColor:
        rh.n_premature_diff > 0 || rh.pauses.length > 0
          ? "#b42318"
          : hasPremOrPause
            ? "#b45309"
            : "#141923",
    },
    {
      label: "PR / QRS",
      value: `PR ${prText} · QRS ${qrsText}`,
      sub: stjText,
    },
    {
      label: "QTc 校正",
      value: qtcMain,
      sub: qtcSub,
      valueColor: mo?.qt_reliable === false ? "#64748b" : "#141923",
    },
    {
      label: "HRV 短程",
      value: `RMSSD ${fmt(hv.rmssd_ms, " ms")}`,
      sub: `SDNN ${fmt(hv.sdnn_ms, " ms")} · pNN50 ${fmt(hv.pnn50_pct, "%")}`,
    },
    {
      label: "形态提醒",
      value: alertNamesStr ? truncateText(alertNamesStr, 14) : "无",
      sub:
        skipped.length > 0
          ? `${skipped.length} 项未评估（${calibrated ? "见报告" : "见下方说明"}）`
          : alerts.length > 0
            ? calibrated
              ? "详见底部提示"
              : "详见下方完整说明"
            : "标准项均已核查",
      valueColor: hasSeriousAlert
        ? "#b42318"
        : alerts.length > 0
          ? "#b45309"
          : "#15803d",
    },
  ];

  const pcCardX = leftPad + tplCardW + cardGap;
  svg += `  <!-- 3B. Rhythm Ledger & Poincaré Card -->\n`;
  svg += `  <g data-section="poincare" transform="translate(${pcCardX}, ${bottomY})">\n`;
  svg += `    <rect x="0" y="0" width="${pcCardW}" height="${bottomHeight}" rx="6" fill="#fafaf8" stroke="#d6d1c7" stroke-width="0.9"/>\n`;
  svg += `    <path d="M 0 6 Q 0 0 6 0 H ${pcCardW - 6} Q ${pcCardW} 0 ${pcCardW} 6 V 26 H 0 Z" fill="#f3f1ec"/>\n`;
  svg += `    <line x1="0" y1="26" x2="${pcCardW}" y2="26" stroke="#e5e1d8" stroke-width="0.8"/>\n`;
  svg += `    <text x="14" y="17" font-size="10.5" font-weight="700" fill="#141923">节律指标与 Poincaré 散点</text>\n`;
  svg += `    <text x="${pcCardW - 14}" y="16.5" text-anchor="end" font-size="8.2" fill="#64748b">约 ${durSec} s 超短时记录</text>\n`;

  // Left Column: 6-Row Swiss Clinical Ledger
  const ledgerL = 12;
  const ledgerR = 236;
  const rowStartY = 31;
  const rowH = 39.5;
  for (let i = 0; i < ledgerRows.length; i++) {
    const r = ledgerRows[i];
    const ry = rowStartY + i * rowH;
    if (i > 0) {
      svg += `    <line x1="${ledgerL}" y1="${ry.toFixed(1)}" x2="${ledgerR}" y2="${ry.toFixed(1)}" stroke="#e5e1d8" stroke-width="0.6"/>\n`;
    }
    svg += `    <text x="${ledgerL}" y="${(ry + 15).toFixed(1)}" font-size="8.4" font-weight="600" fill="#64748b">${escapeXml(r.label)}</text>\n`;
    svg += `    <text x="${ledgerR}" y="${(ry + 15.5).toFixed(1)}" text-anchor="end" font-family="${FONT_MONO}" font-size="9.5" font-weight="700" fill="${r.valueColor || "#141923"}">${escapeXml(r.value)}</text>\n`;
    svg += `    <text x="${ledgerR}" y="${(ry + 30).toFixed(1)}" text-anchor="end" font-size="7.8" fill="#64748b">${escapeXml(r.sub)}</text>\n`;
  }

  // Center hairline divider
  svg += `    <line x1="246" y1="34" x2="246" y2="268" stroke="#e5e1d8" stroke-width="0.75"/>\n`;

  // Right Column: Poincaré Scatter Plot
  const nnPairs: [number, number][] =
    res.nn_pairs && res.nn_pairs.length > 0
      ? res.nn_pairs
      : res.nn.length >= 2
        ? Array.from(
            { length: res.nn.length - 1 },
            (_, idx) => [res.nn[idx], res.nn[idx + 1]] as [number, number],
          )
        : [];

  const pBoxSize = 166;
  const pBoxX = 294;
  const pBoxY = 54;
  svg += `    <text x="${pBoxX + pBoxSize / 2}" y="44" text-anchor="middle" font-size="8.3" font-weight="600" fill="#475569">NN 间期散点（n = ${nnPairs.length} 对）</text>\n`;
  svg += `    <rect x="${pBoxX}" y="${pBoxY}" width="${pBoxSize}" height="${pBoxSize}" fill="#ffffff" stroke="#cbd5e1" stroke-width="0.8"/>\n`;

  if (nnPairs.length >= 1) {
    let minNn = Infinity;
    let maxNn = -Infinity;
    for (let i = 0; i < nnPairs.length; i++) {
      const [a, b] = nnPairs[i];
      if (a < minNn) minNn = a;
      if (b < minNn) minNn = b;
      if (a > maxNn) maxNn = a;
      if (b > maxNn) maxNn = b;
    }
    const lo2 = minNn - 30;
    const hi2 = maxNn + 30;
    const span2 = hi2 - lo2 || 1;
    const mapP = (val: number) => ((val - lo2) / span2) * pBoxSize;

    const step = span2 <= 90 ? 20 : span2 <= 160 ? 25 : span2 <= 320 ? 50 : 100;
    for (let v = Math.ceil(lo2 / step) * step; v <= hi2; v += step) {
      const offset = mapP(v);
      if (offset > 2 && offset < pBoxSize - 2) {
        svg += `    <line x1="${(pBoxX + offset).toFixed(1)}" y1="${pBoxY}" x2="${(pBoxX + offset).toFixed(1)}" y2="${pBoxY + pBoxSize}" stroke="#ece8e1" stroke-width="0.6"/>\n`;
        svg += `    <line x1="${pBoxX}" y1="${(pBoxY + pBoxSize - offset).toFixed(1)}" x2="${pBoxX + pBoxSize}" y2="${(pBoxY + pBoxSize - offset).toFixed(1)}" stroke="#ece8e1" stroke-width="0.6"/>\n`;
      }
      svg += `    <line x1="${(pBoxX + offset).toFixed(1)}" y1="${pBoxY + pBoxSize}" x2="${(pBoxX + offset).toFixed(1)}" y2="${pBoxY + pBoxSize + 3}" stroke="#94a3b8" stroke-width="0.7"/>\n`;
      svg += `    <text x="${(pBoxX + offset).toFixed(1)}" y="${pBoxY + pBoxSize + 12}" text-anchor="middle" font-family="${FONT_MONO}" font-size="7.6" fill="#64748b">${v}</text>\n`;
      svg += `    <line x1="${pBoxX - 3}" y1="${(pBoxY + pBoxSize - offset).toFixed(1)}" x2="${pBoxX}" y2="${(pBoxY + pBoxSize - offset).toFixed(1)}" stroke="#94a3b8" stroke-width="0.7"/>\n`;
      svg += `    <text x="${pBoxX - 5.5}" y="${(pBoxY + pBoxSize - offset + 2.6).toFixed(1)}" text-anchor="end" font-family="${FONT_MONO}" font-size="7.6" fill="#64748b">${v}</text>\n`;
    }

    // Identity diagonal y = x
    svg += `    <line x1="${pBoxX}" y1="${pBoxY + pBoxSize}" x2="${pBoxX + pBoxSize}" y2="${pBoxY}" stroke="#94a3b8" stroke-width="0.75" stroke-dasharray="3,2.5"/>\n`;

    // Consecutive (NN_n, NN_{n+1}) scatter points
    for (let i = 0; i < nnPairs.length; i++) {
      const cx = pBoxX + mapP(nnPairs[i][0]);
      const cy = pBoxY + pBoxSize - mapP(nnPairs[i][1]);
      svg += `    <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="2.7" fill="#6d28d9" fill-opacity="0.76" stroke="#ffffff" stroke-width="0.5"/>\n`;
    }
  } else {
    svg += `    <text x="${pBoxX + pBoxSize / 2}" y="${pBoxY + pBoxSize / 2 + 3}" text-anchor="middle" font-size="8.5" fill="#94a3b8">有效连续 NN 对不足</text>\n`;
  }

  // Axis labels with crisp SVG subscripts
  svg += `    <text x="${pBoxX + pBoxSize / 2}" y="${pBoxY + pBoxSize + 27}" text-anchor="middle" font-size="8.4" font-weight="600" fill="#475569">NN<tspan dy="2" font-size="6.4">n</tspan><tspan dy="-2">（ms）</tspan></text>\n`;
  svg += `    <text x="${pBoxX - 33}" y="${pBoxY + pBoxSize / 2}" text-anchor="middle" font-size="8.4" font-weight="600" fill="#475569" transform="rotate(-90 ${pBoxX - 33} ${pBoxY + pBoxSize / 2})">NN<tspan dy="2" font-size="6.4">n+1</tspan><tspan dy="-2">（ms）</tspan></text>\n`;

  // Full-width bottom status capsule (strictly never emits "测量指标均在")
  let stBg = "#ecfdf3";
  let stStroke = "#bbf7d0";
  let stDot = "#16a34a";
  let stFg = "#166534";
  let stTxt =
    skipped.length > 0
      ? calibrated
        ? "未触发形态提醒 · 部分项未评估"
        : "未触发形态提醒 · 部分项未评估（见下方说明）"
      : "未触发形态提醒 · 仅供个人参考";
  if (hasSeriousAlert) {
    stBg = "#fef2f2";
    stStroke = "#fecaca";
    stDot = "#dc2626";
    stFg = "#b42318";
    stTxt = `建议就医：${truncateText(alertNamesStr, 30)}`;
  } else if (alerts.length > 0) {
    stBg = "#fff7ed";
    stStroke = "#fed7aa";
    stDot = "#d97706";
    stFg = "#9a3412";
    stTxt = `形态关注：${truncateText(alertNamesStr, 30)}`;
  }

  svg += `    <rect x="12" y="278" width="${pcCardW - 24}" height="24" rx="4" fill="${stBg}" stroke="${stStroke}" stroke-width="0.8"/>\n`;
  svg += `    <circle cx="24" cy="290" r="3.2" fill="${stDot}"/>\n`;
  svg += `    <text x="33" y="293.5" font-size="9" font-weight="700" fill="${stFg}">${escapeXml(stTxt)}</text>\n`;
  svg += `  </g>\n\n`;

  // =========================================================================
  // 4. Full Clinical Findings & Notes Card (Standard / iOS Shortcuts Mode)
  // =========================================================================
  if (!calibrated && findingsWrapped.length > 0) {
    svg += `  <!-- 4. Complete Findings, Skipped Checks & Record Notes -->\n`;
    svg += `  <g data-section="findings" transform="translate(${leftPad}, ${findingsY})">\n`;
    svg += `    <rect x="0" y="0" width="${stripWidth}" height="${findingsCardH}" rx="6" fill="#fafaf8" stroke="#d6d1c7" stroke-width="0.9"/>\n`;
    svg += `    <path d="M 0 6 Q 0 0 6 0 H ${stripWidth - 6} Q ${stripWidth} 0 ${stripWidth} 6 V ${findingsHeaderH} H 0 Z" fill="#f3f1ec"/>\n`;
    svg += `    <line x1="0" y1="${findingsHeaderH}" x2="${stripWidth}" y2="${findingsHeaderH}" stroke="#e5e1d8" stroke-width="0.8"/>\n`;
    svg += `    <text x="14" y="16" font-size="10" font-weight="700" fill="#141923">完整提醒与记录说明</text>\n`;
    svg += `    <rect x="114" y="5.5" width="46" height="13.5" rx="3" fill="#ffffff" stroke="#d6d1c7" stroke-width="0.6"/>\n`;
    svg += `    <text x="137" y="14.8" text-anchor="middle" font-family="${FONT_MONO}" font-size="8" font-weight="600" fill="#475569">共 ${findingsWrapped.length} 条</text>\n`;
    svg += `    <text x="${stripWidth - 14}" y="15.5" text-anchor="end" font-size="8" fill="#64748b">单图完整收录 · 含全部提示与未评估项原因</text>\n`;

    let curY = findingsHeaderH + 5;
    for (let i = 0; i < findingsWrapped.length; i++) {
      const item = findingsWrapped[i];
      const rowH = Math.max(21, item.lines.length * 13.5 + 8);
      const st = FINDING_STYLES[item.kind];
      if (i > 0) {
        svg += `    <line x1="12" y1="${curY.toFixed(1)}" x2="${stripWidth - 12}" y2="${curY.toFixed(1)}" stroke="#ece8e1" stroke-width="0.55"/>\n`;
      }
      if (st.rowBg) {
        svg += `    <rect x="10" y="${(curY + 1.5).toFixed(1)}" width="${stripWidth - 20}" height="${(rowH - 3).toFixed(1)}" rx="3" fill="${st.rowBg}"/>\n`;
      }
      svg += `    <rect x="10" y="${(curY + 3).toFixed(1)}" width="3" height="${(rowH - 6).toFixed(1)}" rx="1.5" fill="${st.bar}"/>\n`;
      svg += `    <rect x="19" y="${(curY + 4).toFixed(1)}" width="48" height="13" rx="2.5" fill="${st.pillBg}" stroke="${st.pillBd}" stroke-width="0.6"/>\n`;
      svg += `    <text x="43" y="${(curY + 13).toFixed(1)}" text-anchor="middle" font-size="7.6" font-weight="700" fill="${st.pillFg}">${escapeXml(item.tag)}</text>\n`;
      for (let li = 0; li < item.lines.length; li++) {
        svg += `    <text x="76" y="${(curY + 13.4 + li * 13.5).toFixed(1)}" font-size="8.8" font-weight="${item.kind === "urgent" ? "700" : "500"}" fill="${st.textFg}">${escapeXml(item.lines[li])}</text>\n`;
      }
      curY += rowH;
    }
    svg += `  </g>\n\n`;
  }

  // =========================================================================
  // 5. Swiss Clinical Report Footer
  // =========================================================================
  const footerY = bottomY + bottomHeight + findingsGap + findingsCardH;
  svg += `  <!-- 5. Swiss Clinical Report Footer -->\n`;
  svg += `  <line x1="${leftPad}" y1="${footerY + 5}" x2="${width - rightPad}" y2="${footerY + 5}" stroke="#e5e1d8" stroke-width="0.7"/>\n`;

  const disclaimer = calibrated
    ? "由 Apple Watch 单导联数据还原，仅供个人记录与对比，非医疗诊断或医疗器械。就诊请携原始 PDF 并以 12 导联心电图及医生诊断为准。"
    : "由 Apple Watch 单导联数据还原，仅供个人记录与对比，非医疗诊断或医疗器械。就诊请携原始 PDF 并以 12 导联心电图及医生诊断为准。";

  if (calibrated && rep.flags.length > 0) {
    const flagCount = rep.flags.length;
    const prefix =
      flagCount > 1 ? `重点提示（1/${flagCount}）：` : "重点提示：";
    const flagLine = truncateText(prefix + rep.flags[0], 92);
    const flagColor = hasSeriousAlert
      ? "#b42318"
      : hasPremOrPause || alerts.length > 0
        ? "#9a3412"
        : "#334155";
    svg += `  <text x="${leftPad}" y="${footerY + 17.5}" font-size="8.4" font-weight="700" fill="${flagColor}">${escapeXml(flagLine)}</text>\n`;
    svg += `  <text x="${leftPad}" y="${footerY + 29.5}" font-size="7.9" fill="#64748b">${escapeXml(disclaimer)}</text>\n`;
    svg += `  <text x="${width - rightPad}" y="${footerY + 29.5}" text-anchor="end" font-family="${FONT_MONO}" font-size="7.8" fill="#94a3b8">Apple Watch ECG · ${isNonWrist ? "Non-Standard Lead" : "Lead I"}</text>\n`;
  } else {
    svg += `  <text x="${leftPad}" y="${footerY + 18.5}" font-size="8" fill="#64748b">${escapeXml(disclaimer)}</text>\n`;
    svg += `  <text x="${width - rightPad}" y="${footerY + 18.5}" text-anchor="end" font-family="${FONT_MONO}" font-size="7.8" fill="#94a3b8">Apple Watch ECG · ${isNonWrist ? "Non-Standard Lead" : "Lead I"}</text>\n`;
  }

  svg += `</svg>`;
  return svg;
}

type FindingKind = "urgent" | "warn" | "skipped" | "info" | "ok";

const FINDING_STYLES: Record<
  FindingKind,
  {
    bar: string;
    rowBg: string;
    pillBg: string;
    pillBd: string;
    pillFg: string;
    textFg: string;
  }
> = {
  urgent: {
    bar: "#b42318",
    rowBg: "#fef2f2",
    pillBg: "#fee2e2",
    pillBd: "#fca5a5",
    pillFg: "#b42318",
    textFg: "#7f1d1d",
  },
  warn: {
    bar: "#d97706",
    rowBg: "#fffbeb",
    pillBg: "#fef3c7",
    pillBd: "#fcd34d",
    pillFg: "#92400e",
    textFg: "#1e293b",
  },
  skipped: {
    bar: "#64748b",
    rowBg: "#f8fafc",
    pillBg: "#f1f5f9",
    pillBd: "#cbd5e1",
    pillFg: "#475569",
    textFg: "#334155",
  },
  info: {
    bar: "#94a3b8",
    rowBg: "",
    pillBg: "#f3f1ec",
    pillBd: "#d6d1c7",
    pillFg: "#475569",
    textFg: "#334155",
  },
  ok: {
    bar: "#16a34a",
    rowBg: "#ecfdf3",
    pillBg: "#dcfce7",
    pillBd: "#86efac",
    pillFg: "#166534",
    textFg: "#14532d",
  },
};

function collectReportFindings(
  rep: AnalysisOutput["report"],
): { kind: FindingKind; tag: string; text: string }[] {
  const items: { kind: FindingKind; tag: string; text: string }[] = [];
  const seen = new Set<string>();
  const pushUnique = (kind: FindingKind, tag: string, raw: string) => {
    const text = raw.trim();
    if (!text || seen.has(text)) return;
    seen.add(text);
    items.push({ kind, tag, text });
  };

  for (const f of rep.flags || []) {
    if (f.includes("建议就医")) {
      pushUnique("urgent", "建议就医", f);
    } else if (
      f.includes("提前搏动") ||
      f.includes("长间歇") ||
      f.includes("二联律") ||
      f.includes("长短交替")
    ) {
      pushUnique("warn", "节律提示", f);
    } else if (
      f.includes("【关注】") ||
      f.includes("不在手腕") ||
      f.includes("非标准") ||
      f.includes("截断") ||
      f.includes("22 岁以下") ||
      f.includes("相差") ||
      f.includes("不一致")
    ) {
      pushUnique("warn", "关注提示", f);
    } else {
      pushUnique("info", "记录说明", f);
    }
  }

  for (const s of rep.morphology_alerts?.skipped || []) {
    pushUnique("skipped", "未评估", s);
  }

  for (const n of rep.notes || []) {
    pushUnique("info", "提取说明", n);
  }

  if (items.length === 0) {
    items.push({
      kind: "ok",
      tag: "核查完成",
      text: "本次记录未触发早搏、长间歇或已评估项目的形态提醒。",
    });
  }
  return items;
}

function wrapClinicalText(text: string, maxUnits: number): string[] {
  const lines: string[] = [];
  let current = "";
  let units = 0;
  for (const ch of text) {
    const w = ch.charCodeAt(0) > 255 ? 1.0 : 0.56;
    if (units + w > maxUnits && current.length > 0) {
      lines.push(current);
      current = ch;
      units = w;
    } else {
      current += ch;
      units += w;
    }
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : [text];
}

function truncateText(s: string, maxChars: number): string {
  return s.length <= maxChars ? s : s.slice(0, maxChars - 1) + "…";
}

function escapeXml(unsafe: string): string {
  return unsafe.replace(/[<>&'"]/g, (c) => {
    switch (c) {
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case "&":
        return "&amp;";
      case "'":
        return "&apos;";
      case '"':
        return "&quot;";
      default:
        return c;
    }
  });
}
