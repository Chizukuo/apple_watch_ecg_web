/**
 * PDF text metadata, Apple Watch classification, and timestamp extraction
 * Supports Simplified/Traditional Chinese & English (12h/24h, U+202F, multi-dash/BPM-less classifications).
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DEFAULT_FS, IdentityInfo, WatchInfo } from "../types";

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
};

function makeValidUtcDate(
  y: number,
  mo: number,
  d: number,
  h = 0,
  mi = 0,
  sec = 0,
): Date | null {
  if (
    mo < 1 ||
    mo > 12 ||
    d < 1 ||
    d > 31 ||
    h < 0 ||
    h > 23 ||
    mi < 0 ||
    mi > 59 ||
    sec < 0 ||
    sec > 59
  ) {
    return null;
  }
  const dt = new Date(Date.UTC(y, mo - 1, d, h, mi, sec));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== mo - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return dt;
}

function parseMonthDay(a: string, b: string): [number | null, number | null] {
  const aLow = a.replace(/\.$/, "").toLowerCase();
  const bLow = b.replace(/\.$/, "").toLowerCase();
  if (aLow in MONTHS && /^\d{1,2}$/.test(b))
    return [MONTHS[aLow], parseInt(b, 10)];
  if (bLow in MONTHS && /^\d{1,2}$/.test(a))
    return [MONTHS[bLow], parseInt(a, 10)];
  return [null, null];
}

function adjust12Hour(hour: number, period: string | null | undefined): number {
  if (!period) return hour;
  const p = period.trim().replace(/\./g, "").toUpperCase();
  if (
    p === "上午" ||
    p === "凌晨" ||
    p === "清晨" ||
    p === "早上" ||
    p === "AM"
  )
    return hour === 12 ? 0 : hour;
  if (
    p === "下午" ||
    p === "晚上" ||
    p === "傍晚" ||
    p === "中午" ||
    p === "PM"
  ) {
    return hour >= 1 && hour <= 11 ? hour + 12 : hour;
  }
  return hour;
}

export function parseRecDatetime(text: string): Date | null {
  const norm = text.normalize("NFKC");
  // 1. Chinese / CJK format
  const m1 = norm.match(
    /(?:记录时间|記錄時間|记录日期|記錄日期|记录于|記錄於|已記錄|已记录)?\s*[:：]?\s*(\d{4})年(\d{1,2})月(\d{1,2})日\s*(上午|下午|凌晨|清晨|早上|中午|晚上|傍晚|AM|PM|A\.M\.|P\.M\.)?\s*(\d{1,2})[:：](\d{2})(?::(\d{2}))?(?:\s*(上午|下午|凌晨|中午|晚上|AM|PM|A\.M\.|P\.M\.))?/i,
  );
  if (m1) {
    const y = parseInt(m1[1], 10);
    const mo = parseInt(m1[2], 10);
    const d = parseInt(m1[3], 10);
    const h = adjust12Hour(parseInt(m1[5], 10), m1[4] || m1[8]);
    const mi = parseInt(m1[6], 10);
    const sec = m1[7] ? parseInt(m1[7], 10) : 0;
    const dt = makeValidUtcDate(y, mo, d, h, mi, sec);
    if (dt) return dt;
  }

  // 2. English format (US & GB/AU, e.g. "Recorded on Oct 13, 2026 at 11:25\u202fPM" or "Recorded on 13 Sept 2026 at 09:05")
  const m2 = norm.match(
    /(?:Recorded(?:\s+on)?|Date)\s*[:：]?\s*([A-Za-z]+\.?|\d{1,2})[,\s]+([A-Za-z]+\.?|\d{1,2})[,\s]+(\d{4})(?:\s*(?:at|,)\s*|\s+)(AM|PM|A\.M\.|P\.M\.)?\s*(\d{1,2})[:：](\d{2})(?::(\d{2}))?(?:\s*(AM|PM|A\.M\.|P\.M\.))?/i,
  );
  if (m2) {
    const [month, day] = parseMonthDay(m2[1], m2[2]);
    if (month && day) {
      const y = parseInt(m2[3], 10);
      const h = adjust12Hour(parseInt(m2[5], 10), m2[4] || m2[8]);
      const mi = parseInt(m2[6], 10);
      const sec = m2[7] ? parseInt(m2[7], 10) : 0;
      const dt = makeValidUtcDate(y, month, day, h, mi, sec);
      if (dt) return dt;
    }
  }

  // 3. ISO / slash format
  const m3 = norm.match(
    /(?:Recorded(?:\s+on)?|记录时间|記錄時間|记录日期|記錄日期|Date)?\s*[:：]?\s*(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})[T\s]*(?:at\s*)?(上午|下午|凌晨|中午|晚上|AM|PM|A\.M\.|P\.M\.)?\s*(\d{1,2})[:：](\d{2})(?::(\d{2}))?(?:\s*(上午|下午|AM|PM|A\.M\.|P\.M\.))?/i,
  );
  if (m3) {
    const y = parseInt(m3[1], 10);
    const mo = parseInt(m3[2], 10);
    const d = parseInt(m3[3], 10);
    const h = adjust12Hour(parseInt(m3[5], 10), m3[4] || m3[8]);
    const mi = parseInt(m3[6], 10);
    const sec = m3[7] ? parseInt(m3[7], 10) : 0;
    const dt = makeValidUtcDate(y, mo, d, h, mi, sec);
    if (dt) return dt;
  }
  return null;
}

export function parseDob(text: string): Date | null {
  const norm = text.normalize("NFKC");
  const m1 = norm.match(
    /(?:出生日期|出生年月)\s*[:：]?\s*(\d{4})年(\d{1,2})月(\d{1,2})日/,
  );
  if (m1) {
    return makeValidUtcDate(
      parseInt(m1[1], 10),
      parseInt(m1[2], 10),
      parseInt(m1[3], 10),
    );
  }

  const m2 = norm.match(
    /(?:Date of [Bb]irth|DOB)\s*[:：]?\s*([A-Za-z]+\.?|\d{1,2})[,\s]+([A-Za-z]+\.?|\d{1,2})[,\s]+(\d{4})/i,
  );
  if (m2) {
    const [mo, d] = parseMonthDay(m2[1], m2[2]);
    if (mo && d) {
      return makeValidUtcDate(parseInt(m2[3], 10), mo, d);
    }
  }

  const m3 = norm.match(
    /(?:Date of [Bb]irth|DOB|出生日期|出生年月)\s*[:：]?\s*(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/i,
  );
  if (m3) {
    return makeValidUtcDate(
      parseInt(m3[1], 10),
      parseInt(m3[2], 10),
      parseInt(m3[3], 10),
    );
  }
  return null;
}

export function watchCategory(label: string | null | undefined): string {
  if (!label) return "unknown";
  const lbl = label.toLowerCase().trim();
  if (
    label.includes("房颤") ||
    label.includes("房顫") ||
    label.includes("心房颤动") ||
    label.includes("心房纖顫") ||
    label.includes("心房顫動") ||
    lbl.includes("atrial fibrillation") ||
    lbl.includes("afib")
  ) {
    return label.includes("高") || lbl.includes("high") ? "afib_high" : "afib";
  }
  if (
    label.includes("窦性") ||
    label.includes("竇性") ||
    lbl.includes("sinus")
  ) {
    return "sinus";
  }
  // Check poor BEFORE inconclusive so "Inconclusive — Poor Recording" / "不确定 — 记录不佳" maps to poor
  if (
    label.includes("不佳") ||
    label.includes("不良") ||
    label.includes("较差") ||
    label.includes("較差") ||
    lbl.includes("poor")
  ) {
    return "poor";
  }
  if (
    (label.includes("低") && label.includes("高")) ||
    (lbl.includes("low") && lbl.includes("high")) ||
    label.includes("过低") ||
    label.includes("過低") ||
    label.includes("低心率") ||
    lbl.includes("low heart rate")
  ) {
    return "low_or_high";
  }
  if (
    label.includes("高心率") ||
    label.includes("心率较高") ||
    label.includes("心率过高") ||
    label.includes("心率較高") ||
    label.includes("心率過高") ||
    lbl.includes("high heart rate")
  ) {
    return "high_hr";
  }
  if (
    label.includes("不确定") ||
    label.includes("不確定") ||
    label.includes("无法") ||
    label.includes("無法") ||
    lbl.includes("inconclusive")
  ) {
    return "inconclusive";
  }
  return "unknown";
}

const NON_NAME_PREFIXES = [
  "出生日期",
  "出生年月",
  "记录时间",
  "記錄時間",
  "记录日期",
  "記錄日期",
  "症状",
  "症狀",
  "此心电图",
  "此心電圖",
  "這張心電圖",
  "date of birth",
  "dob",
  "recorded",
  "symptoms",
  "reported symptoms",
  "this ecg",
];

/**
 * Parses decoded multiline text into structured WatchInfo and IdentityInfo.
 */
export function parsePdfText(text: string): {
  watch: WatchInfo;
  identity: IdentityInfo;
} {
  const normText = text.normalize("NFKC");
  const lines = normText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const watch: WatchInfo = {
    recorded_at: null,
    age_at_recording: null,
    age_shown: null,
    classification: null,
    category: "unknown",
    reported_bpm: null,
    summary_text: null,
    symptoms: null,
    paper_speed_mm_s: 25.0,
    gain_mm_mv: 10.0,
    sampling_rate_hz: DEFAULT_FS,
    lead_label: null,
    device_model: null,
    ios_version: null,
    watchos_version: null,
    algorithm_version: null,
    exported_at: null,
    ios_build: null,
  };

  let firstName: string | null = null;
  if (lines.length > 0) {
    const c0 = lines[0];
    const lo0 = c0.toLowerCase();
    if (
      !NON_NAME_PREFIXES.some((p) => lo0.startsWith(p)) &&
      !lo0.includes("mm/s") &&
      watchCategory(c0) === "unknown"
    ) {
      firstName = c0;
    }
  }
  const identity: IdentityInfo = {
    name: firstName,
    dob: null,
  };

  const recDt = parseRecDatetime(normText);
  if (recDt) {
    const yyyy = recDt.getUTCFullYear();
    const mm = String(recDt.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(recDt.getUTCDate()).padStart(2, "0");
    const hh = String(recDt.getUTCHours()).padStart(2, "0");
    const min = String(recDt.getUTCMinutes()).padStart(2, "0");
    watch.recorded_at = `${yyyy}-${mm}-${dd} ${hh}:${min}`;
  }

  const dob = parseDob(normText);
  if (dob) {
    const yyyy = dob.getUTCFullYear();
    const mm = String(dob.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(dob.getUTCDate()).padStart(2, "0");
    identity.dob = `${yyyy}-${mm}-${dd}`;

    if (recDt) {
      let age = recDt.getUTCFullYear() - dob.getUTCFullYear();
      const mDiff = recDt.getUTCMonth() - dob.getUTCMonth();
      if (mDiff < 0 || (mDiff === 0 && recDt.getUTCDate() < dob.getUTCDate())) {
        age--;
      }
      watch.age_at_recording = age;
    }
  }

  // Age shown in parentheses: require explicit prefix or unit and valid human range
  const mAge = normText.match(
    /[（(]\s*(?:(?:Age|年齡|年龄)\s*[:：]?\s*(\d{1,3})\s*(?:岁|歲|years?(?:\s*old)?|yrs?|y\/o|yo)?|(\d{1,3})\s*(?:岁|歲|years?(?:\s*old)?|yrs?|y\/o|yo))\s*[)）]/i,
  );
  if (mAge) {
    const ageVal = parseInt(mAge[1] || mAge[2], 10);
    if (ageVal >= 0 && ageVal <= 130) watch.age_shown = ageVal;
  }

  // Reported heart rate
  const mBpm =
    normText.match(/平均\s*(\d+)\s*(?:次|下)\s*\/\s*(?:分|分钟|分鐘)/) ||
    normText.match(/(\d+)\s*BPM\s*(?:Average|平均)/i) ||
    normText.match(/(?:Average\s*)?(\d+)\s*BPM/i);
  if (mBpm) {
    watch.reported_bpm = parseInt(mBpm[1], 10);
  }

  // Hardware and export parameters (supports decimals & European commas)
  const mSpeed = normText.match(/(\d+(?:[.,]\d+)?)\s*mm\/s/i);
  if (mSpeed) watch.paper_speed_mm_s = parseFloat(mSpeed[1].replace(",", "."));

  const mGain = normText.match(/(\d+(?:[.,]\d+)?)\s*mm\/mV/i);
  if (mGain) watch.gain_mm_mv = parseFloat(mGain[1].replace(",", "."));

  const mHz = normText.match(/(\d+(?:[.,]\d+)?)\s*Hz/i);
  if (mHz)
    watch.sampling_rate_hz = Math.round(parseFloat(mHz[1].replace(",", ".")));

  const mLead = normText.match(/((?:导联|導聯|導程|Lead)\s*[IVX]+)/i);
  if (mLead) watch.lead_label = mLead[1].trim();

  const mIos = normText.match(/iOS\s*(\d+(?:\.\d+)*)/i);
  if (mIos) watch.ios_version = mIos[1];

  const mWatchos = normText.match(/watchOS\s*(\d+(?:\.\d+)*)/i);
  if (mWatchos) watch.watchos_version = mWatchos[1];

  const mModel = normText.match(/(Watch\d+,\d+)/i);
  if (mModel) watch.device_model = mModel[1];

  const mAlgo = normText.match(
    /(?:算法版本|演算法版本|Algorithm\s*[Vv]ersion)\s*(\d+)/i,
  );
  if (mAlgo) watch.algorithm_version = parseInt(mAlgo[1], 10);

  // Classification line: strip only the trailing BPM segment to preserve multi-dash classifications
  const bpmTailRe =
    /\s*[—–-]\s*(?:平均\s*\d+\s*(?:次|下)\s*\/\s*(?:分|分钟|分鐘)|\d+\s*BPM(?:\s*(?:Average|平均))?|Average\s*\d+\s*BPM).*$/i;
  let clsIdx: number | null = null;
  for (let k = 0; k < lines.length; k++) {
    const ln = lines[k];
    if (
      /(?:(?:次|下)\s*\/\s*(?:分|分钟|分鐘)|\bBPM\b)/i.test(ln) &&
      /[—–-]/.test(ln)
    ) {
      const cls = ln.replace(bpmTailRe, "").trim();
      if (cls && cls !== ln.trim()) {
        watch.classification = cls;
        clsIdx = k;
        break;
      }
    }
  }
  // Fallback for BPM-less classifications ("不确定", "记录不佳", "Inconclusive", "Poor Recording")
  if (!watch.classification) {
    for (let k = 0; k < lines.length; k++) {
      const ln = lines[k];
      const lo = ln.toLowerCase();
      if (
        lo.includes("mm/s") ||
        ln.length > 60 ||
        NON_NAME_PREFIXES.some((p) => lo.startsWith(p)) ||
        /(?:此心电图|此心電圖|這張心電圖|this ecg)/i.test(lo)
      ) {
        continue;
      }
      if (watchCategory(ln) !== "unknown") {
        watch.classification = ln.trim();
        clsIdx = k;
        break;
      }
    }
  }
  watch.category = watchCategory(watch.classification);

  const summaryStartRe =
    /(?:^(?:此心电图|此心電圖|這張心電圖|This\s+ECG|This\s+recording|This\s+is\s+an\s+ECG|Your\s+heart)|房颤迹象|心房顫動跡象|signs\s+of\s+atrial\s+fibrillation)/i;
  const axisTickRe = /^\d+(?:\.\d+)?\s*(?:s|sec|秒)$/i;
  const symRe =
    /^(?:症状|症狀|記錄的症狀|(?:Reported\s+)?Symptoms?(?:\s*recorded)?)\s*[:：]\s*(.*)$/i;

  // Symptoms (multi-line safe, stops before grid axis ticks, summary, metadata, or parameter lines)
  let symIdx: number | null = null;
  for (let k = 0; k < lines.length; k++) {
    const ms = lines[k].match(symRe);
    if (ms) {
      symIdx = k;
      const parts: string[] = ms[1].trim() ? [ms[1].trim()] : [];
      for (let j = k + 1; j < Math.min(lines.length, k + 5); j++) {
        const nxt = lines[j];
        const loNxt = nxt.toLowerCase();
        if (
          loNxt.includes("mm/s") ||
          axisTickRe.test(nxt) ||
          summaryStartRe.test(nxt) ||
          NON_NAME_PREFIXES.some((p) => loNxt.startsWith(p)) ||
          /\b(?:Watch\d+,\d+|iOS|watchOS|Lead\s*[IVX]+)\b|导联|導聯|導程/i.test(
            nxt,
          )
        ) {
          break;
        }
        parts.push(nxt.trim());
      }
      const val = parts.join(" ").trim();
      watch.symptoms = !val || /^(?:none|无|無)$/i.test(val) ? null : val;
      break;
    }
  }

  // Summary statement text (excludes classification/symptom lines & stops at symptoms/ticks/params)
  let startIdx: number | null = null;
  for (let k = 0; k < lines.length; k++) {
    if (k === clsIdx || k === symIdx) continue;
    const ln = lines[k];
    if (!ln.toLowerCase().includes("mm/s") && summaryStartRe.test(ln)) {
      startIdx = k;
      break;
    }
  }

  if (startIdx !== null) {
    let endIdx = Math.min(lines.length, startIdx + 6);
    for (let k = startIdx; k < endIdx; k++) {
      const ln = lines[k];
      if (
        k === symIdx ||
        ln.toLowerCase().includes("mm/s") ||
        symRe.test(ln) ||
        axisTickRe.test(ln)
      ) {
        endIdx = k;
        break;
      }
    }
    const sub = lines.slice(startIdx, endIdx);
    if (sub.length > 0) {
      const joined = sub.join("");
      const hasCjk = /[\u4e00-\u9fff]/.test(joined);
      watch.summary_text = hasCjk ? joined : sub.join(" ");
    }
  }

  return { watch, identity };
}

/**
 * Extracts PDF document metadata properties (CreationDate and Producer build)
 */
export function parsePdfProperties(latinText: string): {
  exported_at: string | null;
  ios_build: string | null;
} {
  let exported_at: string | null = null;
  let ios_build: string | null = null;

  const creationMatch = latinText.match(/\/CreationDate\s*\(([^)]+)\)/);
  if (creationMatch) {
    const raw = creationMatch[1].trim();
    const cm = raw.match(
      /D:(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(?:Z|([+-])(\d{2})(?:'?(\d{2})'?)?)?/,
    );
    if (cm) {
      const sec = cm[6] || "00";
      const offset = cm[7] ? `${cm[7]}${cm[8]}:${cm[9] || "00"}` : "Z";
      const date = new Date(
        `${cm[1]}-${cm[2]}-${cm[3]}T${cm[4]}:${cm[5]}:${sec}${offset}`,
      );
      if (Number.isFinite(date.getTime())) exported_at = date.toISOString();
    }
  }

  const prodMatch = latinText.match(/\/Producer\s*\(([^)]+)\)/);
  if (prodMatch) {
    const pm = prodMatch[1].match(/Build\s+(\w+)/i);
    if (pm) ios_build = pm[1];
  }

  return { exported_at, ios_build };
}
