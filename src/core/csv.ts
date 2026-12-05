/**
 * Zero-dependency Apple Health raw ECG CSV parser for Cloudflare Workers & Node.js
 * Supports English, Simplified Chinese, and Traditional Chinese Apple Health exports (512 Hz µV).
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import {
  AnalysisError,
  DEFAULT_FS,
  IdentityInfo,
  Recording,
  Row,
  STRIP_SECONDS,
  WatchInfo,
} from "./types";
import { interp, median } from "./dsp";
import { parseDob, parseRecDatetime, watchCategory } from "./pdf/metadata";

export const MAX_CSV_BYTES = 4 * 1024 * 1024;
const MAX_CSV_LINES = 70_000;
const MAX_SAMPLES = 65_000;
const MAX_HEADER_LINES = 64;

const utf8Fatal = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const CSV_KEY_MAP: Record<string, string> = {
  name: "name",
  姓名: "name",
  "date of birth": "dob",
  出生日期: "dob",
  "recorded date": "recorded_date",
  记录日期: "recorded_date",
  记录时间: "recorded_date",
  記錄日期: "recorded_date",
  記錄時間: "recorded_date",
  classification: "classification",
  分类: "classification",
  分類: "classification",
  symptoms: "symptoms",
  症状: "symptoms",
  症狀: "symptoms",
  "software version": "software_version",
  软件版本: "software_version",
  軟體版本: "software_version",
  device: "device",
  设备: "device",
  裝置: "device",
  設備: "device",
  "sample rate": "sample_rate",
  采样率: "sample_rate",
  取樣率: "sample_rate",
  採樣率: "sample_rate",
  lead: "lead",
  导联: "lead",
  導程: "lead",
  導聯: "lead",
  unit: "unit",
  单位: "unit",
  單位: "unit",
};

/**
 * Fast content sniffing to determine whether raw upload bytes look like a UTF-8 CSV file.
 */
export function isLikelyCsvBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 50 || bytes.length > MAX_CSV_BYTES) return false;
  // Reject PDF / PNG / JPEG / ZIP magic headers immediately
  if (
    (bytes[0] === 37 &&
      bytes[1] === 80 &&
      bytes[2] === 68 &&
      bytes[3] === 70) ||
    (bytes[0] === 137 &&
      bytes[1] === 80 &&
      bytes[2] === 78 &&
      bytes[3] === 71) ||
    (bytes[0] === 255 && bytes[1] === 216) ||
    (bytes[0] === 80 && bytes[1] === 75)
  ) {
    return false;
  }
  const scanLen = Math.min(bytes.length, 4096);
  let start = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
  // Reject HTML / XML / JSON payloads
  while (
    start < scanLen &&
    (bytes[start] === 32 ||
      bytes[start] === 9 ||
      bytes[start] === 10 ||
      bytes[start] === 13)
  ) {
    start++;
  }
  if (start >= scanLen) return false;
  const first = bytes[start];
  if (first === 60 || first === 123 || first === 91) return false; // '<', '{', '['

  for (let i = start; i < scanLen; i++) {
    const b = bytes[i];
    if (b === 0) return false;
    if (b < 32 && b !== 9 && b !== 10 && b !== 13) return false;
  }
  const sampleStr = new TextDecoder("utf-8", {
    fatal: false,
    ignoreBOM: true,
  }).decode(bytes.subarray(start, scanLen));
  // Must contain a CSV delimiter and at least one Apple Health ECG header key (or our own CSV header so load can give a clear error)
  if (!/[,;]/.test(sampleStr)) return false;
  return /(?:^|\r?\n)\s*(?:Name|Date of Birth|Recorded Date|Classification|Sample Rate|Lead|Unit|Software Version|Device|姓名|出生日期|记录日期|记录时间|記錄日期|記錄時間|分类|分類|采样率|取樣率|採樣率|导联|導程|導聯|单位|單位|time_s|记录)\s*[,;]/i.test(
    sampleStr,
  );
}

function parseCsvLine(line: string, delim: string): string[] {
  const fields: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      fields.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  fields.push(cur);
  return fields;
}

function parseCsvFloat(raw: string): number | null {
  let s = raw.trim();
  if (!s) return null;
  if (s.includes(",") && !s.includes(".")) s = s.replace(",", ".");
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(s)) return null;
  const val = Number(s);
  return Number.isFinite(val) ? val : null;
}

function parseUnitScale(unitRaw: string | undefined): {
  scale: number | null;
  label: string;
} {
  if (!unitRaw) return { scale: null, label: "" };
  const lo = unitRaw.trim().toLowerCase().replace(/μ/g, "µ");
  if (
    lo === "µv" ||
    lo === "uv" ||
    lo === "mcv" ||
    lo === "微伏" ||
    lo.includes("microvolt") ||
    lo.includes("µv")
  ) {
    return { scale: 1e-3, label: "µV" };
  }
  if (lo === "mv" || lo === "毫伏" || lo.includes("millivolt")) {
    return { scale: 1.0, label: "mV" };
  }
  if (lo === "v" || lo === "伏" || lo === "volt" || lo === "volts") {
    return { scale: 1e3, label: "V" };
  }
  return { scale: null, label: unitRaw.trim() };
}

function detectDelimiter(text: string): string {
  let commas = 0;
  let semis = 0;
  let pos = 0;
  for (let lines = 0; lines < 15 && pos < text.length; lines++) {
    let nl = text.indexOf("\n", pos);
    if (nl < 0) nl = text.length;
    for (let i = pos; i < nl; i++) {
      if (text[i] === ",") commas++;
      else if (text[i] === ";") semis++;
    }
    pos = nl + 1;
  }
  return semis > commas ? ";" : ",";
}

/**
 * Parses an Apple Health raw ECG CSV file into a Recording compatible with analyze() & renderDashboardSvg().
 * Strictly isolates PII (Name / Date of Birth) into identity and never echoes raw rows in error messages.
 */
export async function parseAppleHealthCsv(
  bytes: Uint8Array,
): Promise<Recording> {
  if (bytes.length > MAX_CSV_BYTES) {
    throw new AnalysisError("CSV 文件超过 4MB 上限");
  }
  let text: string;
  try {
    text = utf8Fatal.decode(bytes);
  } catch {
    throw new AnalysisError("CSV 文件编码无效（需要 UTF-8 编码）");
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);

  const delim = detectDelimiter(text);
  const meta: Record<string, string> = {};
  let cap = 16384;
  let samples = new Float64Array(cap);
  let sampleCount = 0;
  let inSamples = false;
  let lineCount = 0;
  let headerLines = 0;
  let checkedFirstRow = false;

  let pos = 0;
  while (pos < text.length) {
    if (++lineCount > MAX_CSV_LINES) {
      throw new AnalysisError("CSV 行数超出限制");
    }
    let nl = text.indexOf("\n", pos);
    if (nl < 0) nl = text.length;
    let end = nl;
    if (end > pos && text.charCodeAt(end - 1) === 13) end--;
    const line = text.slice(pos, end);
    pos = nl + 1;

    if (!line.trim()) continue;
    const cols = parseCsvLine(line, delim);
    const c0 = cols[0].trim();

    if (!checkedFirstRow) {
      checkedFirstRow = true;
      const colSet = new Set(cols.map((c) => c.trim().toLowerCase()));
      if (
        (colSet.has("time_s") && colSet.has("voltage_mv")) ||
        (colSet.has("记录") && colSet.has("记录时间"))
      ) {
        throw new AnalysisError(
          "不支持导入本工具导出的信号或汇总 CSV，请上传 Apple 健康原始心电图 CSV",
        );
      }
    }

    if (!inSamples) {
      headerLines++;
      if (headerLines > MAX_HEADER_LINES) {
        throw new AnalysisError(
          "不是有效的 Apple Health 心电图 CSV（未找到波形采样数据）",
        );
      }
      if (cols.length === 1) {
        const val = parseCsvFloat(c0);
        if (val !== null) {
          inSamples = true;
          samples[sampleCount++] = val;
          continue;
        }
        if (parseUnitScale(c0).scale !== null) {
          meta.unit = c0;
          continue;
        }
      }
      const key = CSV_KEY_MAP[c0.toLowerCase()];
      if (key !== undefined) {
        meta[key] = cols.slice(1).join(",").trim();
        continue;
      }
      if (cols.length <= 2 && (cols.length === 1 || !cols[1].trim())) {
        const val = parseCsvFloat(c0);
        if (val !== null) {
          inSamples = true;
          samples[sampleCount++] = val;
          continue;
        }
      }
    } else {
      // Sample lines must be single-column numeric values (or trailing empty col)
      if (cols.length > 2 || (cols.length === 2 && cols[1].trim() !== "")) {
        throw new AnalysisError(
          "不是有效的 Apple Health 心电图 CSV（采样段包含多余列）",
        );
      }
      const val = parseCsvFloat(c0);
      if (val === null) continue;
      if (sampleCount >= MAX_SAMPLES) {
        throw new AnalysisError("CSV 波形采样点超过上限");
      }
      if (sampleCount === cap) {
        cap = Math.min(MAX_SAMPLES, cap * 2);
        const grown = new Float64Array(cap);
        grown.set(samples);
        samples = grown;
      }
      samples[sampleCount++] = val;
    }
  }

  const recognizedKeys = Object.keys(meta).filter((k) => k !== "unit");
  if (recognizedKeys.length < 2 || sampleCount < 200) {
    throw new AnalysisError(
      "不是有效的 Apple Health 心电图 CSV（缺少元数据或波形采样点不足）",
    );
  }

  const watch: WatchInfo = {
    recorded_at: null,
    recorded_tz: null,
    age_at_recording: null,
    age_shown: null,
    classification: null,
    category: "unknown",
    reported_bpm: null,
    summary_text: null,
    symptoms: null,
    paper_speed_mm_s: null,
    gain_mm_mv: null,
    sampling_rate_hz: DEFAULT_FS,
    lead_label: null,
    device_model: null,
    ios_version: null,
    watchos_version: null,
    algorithm_version: null,
    exported_at: null,
    ios_build: null,
  };
  const identity: IdentityInfo = {
    name: meta.name || null,
    dob: null,
  };
  const notes: string[] = [];

  // Recorded date
  let recDt: Date | null = null;
  if (meta.recorded_date) {
    const raw = meta.recorded_date.trim();
    const m = raw.match(
      /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([+-]\d{2}:?\d{2}|Z))?/,
    );
    if (m) {
      const y = Number(m[1]),
        mo = Number(m[2]),
        d = Number(m[3]),
        h = Number(m[4]),
        mi = Number(m[5]),
        sec = m[6] ? Number(m[6]) : 0;
      const dt = new Date(Date.UTC(y, mo - 1, d, h, mi, sec));
      if (
        dt.getUTCFullYear() === y &&
        dt.getUTCMonth() === mo - 1 &&
        dt.getUTCDate() === d &&
        dt.getUTCHours() === h &&
        dt.getUTCMinutes() === mi
      ) {
        recDt = dt;
        const pad = (n: number) => String(n).padStart(2, "0");
        watch.recorded_at = m[6]
          ? `${y}-${pad(mo)}-${pad(d)} ${pad(h)}:${pad(mi)}:${pad(sec)}`
          : `${y}-${pad(mo)}-${pad(d)} ${pad(h)}:${pad(mi)}`;
      }
      if (m[7]) watch.recorded_tz = m[7];
    } else {
      recDt = parseRecDatetime(`Recorded on ${raw}`);
      if (recDt) {
        const pad = (n: number) => String(n).padStart(2, "0");
        watch.recorded_at = `${recDt.getUTCFullYear()}-${pad(recDt.getUTCMonth() + 1)}-${pad(recDt.getUTCDate())} ${pad(recDt.getUTCHours())}:${pad(recDt.getUTCMinutes())}`;
      }
    }
  }

  // Date of Birth -> age_at_recording (DOB strictly stays in identity)
  if (meta.dob) {
    const dob = parseDob(`Date of Birth: ${meta.dob}`);
    if (dob) {
      const pad = (n: number) => String(n).padStart(2, "0");
      identity.dob = `${dob.getUTCFullYear()}-${pad(dob.getUTCMonth() + 1)}-${pad(dob.getUTCDate())}`;
      if (recDt) {
        let age = recDt.getUTCFullYear() - dob.getUTCFullYear();
        const mDiff = recDt.getUTCMonth() - dob.getUTCMonth();
        if (
          mDiff < 0 ||
          (mDiff === 0 && recDt.getUTCDate() < dob.getUTCDate())
        ) {
          age--;
        }
        watch.age_at_recording = age;
      }
    }
  }

  if (meta.classification) {
    watch.classification = meta.classification.trim();
    watch.category = watchCategory(watch.classification);
  }
  if (meta.symptoms) {
    const sym = meta.symptoms.trim();
    if (sym && !/^(?:none|无|無)$/i.test(sym)) watch.symptoms = sym;
  }
  if (meta.lead) watch.lead_label = meta.lead.trim();

  if (meta.device) {
    const hw = meta.device.match(/hardware:(Watch\d+,\d+)/i);
    if (hw) watch.device_model = hw[1];
    const sw = meta.device.match(/software:(\d+(?:\.\d+)*)/i);
    if (sw) watch.watchos_version = sw[1];
  }
  if (meta.software_version) {
    const sw = meta.software_version.trim();
    const m = sw.match(/^(\d+)(?:\.(\d+))?/);
    if (m) {
      const major = Number(m[1]);
      if (major === 1 || major === 2) watch.algorithm_version = major;
      else if (major >= 12) watch.ios_version = sw;
    }
  }

  // Sample rate
  let fsRaw = DEFAULT_FS;
  if (meta.sample_rate) {
    const m = meta.sample_rate.match(/(\d+(?:[.,]\d+)?)/);
    if (m) {
      const parsed = Number(m[1].replace(",", "."));
      if (Number.isFinite(parsed) && parsed >= 100 && parsed <= 2000) {
        fsRaw = parsed;
      }
    }
  }
  const fs = Math.round(fsRaw);
  watch.sampling_rate_hz = fs;

  // Voltage scaling (µV -> mV)
  const vRaw = samples.subarray(0, sampleCount);
  const { scale: parsedScale, label: unitLabel } = parseUnitScale(meta.unit);
  let scale = parsedScale;
  if (scale === null) {
    scale = 1e-3;
    notes.push("CSV 未标明电压单位，默认按 µV 换算为 mV");
  }

  const vScaled = new Float64Array(sampleCount);
  let minV = Infinity;
  let maxV = -Infinity;
  for (let i = 0; i < sampleCount; i++) {
    const val = vRaw[i] * scale;
    if (!Number.isFinite(val)) {
      throw new AnalysisError("CSV 波形包含非有限数值");
    }
    if (val < minV) minV = val;
    if (val > maxV) maxV = val;
    vScaled[i] = val;
  }
  if (maxV - minV > 100) {
    throw new AnalysisError("CSV 波形幅值异常（超过 ±50 mV 合理范围）");
  }
  const med = median(vScaled);
  for (let i = 0; i < sampleCount; i++) vScaled[i] -= med;

  let t: Float64Array;
  let v: Float64Array;
  if (Math.abs(fsRaw - fs) / fs > 0.002) {
    const tOrig = new Float64Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) tOrig[i] = i / fsRaw;
    const dur = tOrig[sampleCount - 1];
    const nOut = Math.floor(dur * fs);
    t = new Float64Array(nOut);
    for (let i = 0; i < nOut; i++) t[i] = i / fs;
    v = interp(t, tOrig, vScaled);
    notes.push(`CSV 原始采样率 ${fsRaw.toFixed(3)} Hz，已重采样至 ${fs} Hz`);
  } else {
    t = new Float64Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) t[i] = i / fs;
    v = vScaled;
  }

  if (v.length < 2 * fs) {
    throw new AnalysisError("CSV 波形长度不足 2 秒，无法分析");
  }

  const clip = new Uint8Array(v.length);
  const durS = t[t.length - 1];
  const nRows = Math.max(1, Math.ceil(durS / STRIP_SECONDS));
  const rows: Row[] = [];
  for (let k = 0; k < nRows; k++) {
    const startIdx = Math.min(v.length, Math.round(k * STRIP_SECONDS * fs));
    const endIdx = Math.min(v.length, Math.round((k + 1) * STRIP_SECONDS * fs));
    if (endIdx > startIdx) {
      rows.push({
        index: k,
        t: t.subarray(startIdx, endIdx),
        v: v.subarray(startIdx, endIdx),
        clip: clip.subarray(startIdx, endIdx),
      });
    }
  }

  // Privacy-safe record_id: if recorded_at is missing, hash voltage bytes only (never PII header bytes)
  let recordId: string;
  if (watch.recorded_at) {
    const m = watch.recorded_at.match(
      /^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})(?::(\d{2}))?/,
    );
    recordId = m
      ? `ECG_${m[1]}${m[2]}${m[3]}_${m[4]}${m[5]}${m[6] ?? ""}`
      : "ECG_CSV";
  } else {
    const digest = new Uint8Array(
      await crypto.subtle.digest(
        "SHA-1",
        new Uint8Array(v.buffer, v.byteOffset, v.byteLength),
      ),
    );
    const hash = Array.from(digest, (x) => x.toString(16).padStart(2, "0"))
      .join("")
      .slice(0, 8);
    recordId = "ECG_" + hash;
  }

  notes.push(
    `Apple Health 原始 CSV（${fs} Hz，${unitLabel || "µV"} → mV，共 ${v.length} 点 / ${durS.toFixed(2)} 秒）`,
  );

  return {
    watch,
    identity,
    rows,
    source: "csv",
    fs,
    record_id: recordId,
    t,
    v,
    clip,
    notes,
  };
}
