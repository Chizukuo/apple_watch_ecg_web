/** Copyright (C) 2026 Chizukuo. SPDX-License-Identifier: GPL-3.0-or-later */
import { describe, expect, it } from "vitest";
import { parseAppleHealthCsv, isLikelyCsvBytes } from "../src/core/csv";
import { loadRecording } from "../src/core/load";
import {
  parsePdfProperties,
  parsePdfText,
  watchCategory,
} from "../src/core/pdf/metadata";
import { dedupOrderedXY } from "../src/core/pdf/vector";
import { tangentTend } from "../src/core/morphology";
import { morphologyAlerts } from "../src/core/alerts";
import { analyze } from "../src/core/pipeline";
import { renderDashboardSvg } from "../src/render/svg";
import { polylinePath } from "../src/render/path";
import { AnalysisError, DEFAULT_FS, Recording } from "../src/core/types";
import { onRequest, onRequestPost } from "../functions/api/analyze";

function synthNormalSignal(hr = 72, duration = 30, fs = DEFAULT_FS) {
  const n = Math.floor(duration * fs);
  const t = new Float64Array(n);
  const v = new Float64Array(n);
  const rr = 60 / hr;
  const g = (dt: number, a: number, mu: number, sd: number) =>
    a * Math.exp(-0.5 * ((dt - mu) / sd) ** 2);
  for (let i = 0; i < n; i++) t[i] = i / fs;
  for (let tb = 0.5; tb < duration - 0.4; tb += rr) {
    const lo = Math.max(0, Math.floor((tb - 0.35) * fs));
    const hi = Math.min(n - 1, Math.ceil((tb + 0.55) * fs));
    for (let i = lo; i <= hi; i++) {
      const dt = t[i] - tb;
      v[i] +=
        g(dt, 0.1, -0.16, 0.022) +
        g(dt, -0.06, -0.028, 0.008) +
        g(dt, 0.95, 0.0, 0.009) +
        g(dt, -0.3, 0.024, 0.009) +
        g(dt, 0.3, 0.25, 0.045);
    }
  }
  return { t, v };
}

function makeAppleCsvBytes(
  vMv: Float64Array,
  locale: "en" | "zh-Hans" | "zh-Hant" = "en",
): Uint8Array {
  const headers = {
    en: [
      "Name,Jane Secret",
      "Date of Birth,2000-01-01",
      "Recorded Date,2026-10-13 11:25:34 +0800",
      "Classification,Sinus Rhythm",
      "Symptoms,Palpitations",
      "Software Version,2.0",
      'Device,"<<HKDevice: 0x1>, hardware:Watch8,5, software:27.0.1>"',
      "Sample Rate,512.156 hertz",
      "Lead,Lead I",
      "Unit,µV",
      "",
    ],
    "zh-Hans": [
      "姓名,秘密测试用户",
      "出生日期,2000-01-01",
      "记录日期,2026-10-13 11:25:34 +0800",
      "分类,窦性心律",
      "症状,心悸",
      "软件版本,2.0",
      '设备,"<<HKDevice: 0x1>, hardware:Watch8,5, software:27.0.1>"',
      "采样率,512 赫兹",
      "导联,导联 I",
      "单位,µV",
      "",
    ],
    "zh-Hant": [
      "姓名,秘密測試用戶",
      "出生日期,2000-01-01",
      "記錄日期,2026-10-13 11:25:34 +0800",
      "分類,竇性心律",
      "症狀,心悸",
      "軟體版本,2.0",
      '裝置,"<<HKDevice: 0x1>, hardware:Watch8,5, software:27.0.1>"',
      "取樣率,512 赫茲",
      "導程,導程 I",
      "單位,µV",
      "",
    ],
  }[locale];
  const lines = [...headers];
  for (let i = 0; i < vMv.length; i++) lines.push((vMv[i] * 1000).toFixed(3));
  return new TextEncoder().encode("\ufeff" + lines.join("\n") + "\n");
}

describe("Multilingual/12h PDF metadata & vector hardening", () => {
  it("parses English, Traditional Chinese, 12h U+202F, decimal Hz, multi-dash and BPM-less classifications", () => {
    const en =
      "Jane Doe\n" +
      "Date of Birth: Jan 1, 2000 (Age 26)\n" +
      "Recorded on Oct 13, 2026 at 2:15\u202fPM\n" +
      "Atrial Fibrillation — High Heart Rate — 120 BPM Average\n" +
      "This ECG shows signs of atrial fibrillation.\n" +
      "Symptoms: Palpitations (2)\n0s\n10s\n20s\n" +
      "25 mm/s, 10 mm/mV, Lead I, 512.156 Hz, iOS 27.0.1, watchOS 27.0.1, Watch8,5, Algorithm Version 2\n";
    const { watch, identity } = parsePdfText(en);
    expect(identity.name).toBe("Jane Doe");
    expect(identity.dob).toBe("2000-01-01");
    expect(watch.recorded_at).toBe("2026-10-13 14:15");
    expect(watch.age_at_recording).toBe(26);
    expect(watch.age_shown).toBe(26);
    expect(watch.classification).toBe("Atrial Fibrillation — High Heart Rate");
    expect(watch.category).toBe("afib_high");
    expect(watch.reported_bpm).toBe(120);
    expect(watch.sampling_rate_hz).toBe(512);
    expect(watch.symptoms).toBe("Palpitations (2)");
    expect(watch.summary_text).toBe(
      "This ECG shows signs of atrial fibrillation.",
    );

    const poor = parsePdfText(
      "Date of Birth: Jan 1, 2000\nInconclusive — Poor Recording\nSymptoms: None (2)\n25 mm/s\n",
    );
    expect(poor.identity.name).toBeNull();
    expect(poor.watch.classification).toBe("Inconclusive — Poor Recording");
    expect(poor.watch.category).toBe("poor");
    expect(poor.watch.age_shown).toBeNull();
    expect(watchCategory("不确定 — 记录不佳")).toBe("poor");
    expect(watchCategory("低心率")).toBe("low_or_high");
  });

  it("parses PDF CreationDate with hour-only and full timezone offsets", () => {
    const p1 = parsePdfProperties("/CreationDate (D:20261013112500+08'00')");
    const p2 = parsePdfProperties("/CreationDate (D:202610131125+08')");
    expect(p1.exported_at).toBe("2026-10-13T03:25:00.000Z");
    expect(p2.exported_at).toBe("2026-10-13T03:25:00.000Z");
  });

  it("preserves monotonic x under dense vertical points in dedupOrderedXY", () => {
    const pts = [
      { x: 10, y: 1 },
      { x: 10, y: 2 },
      { x: 10, y: 3 },
      { x: 10 + 1.5e-6, y: 4 },
      { x: 11, y: 5 },
    ];
    const { xs } = dedupOrderedXY(pts);
    expect(xs.length).toBe(pts.length);
    for (let i = 1; i < xs.length; i++) {
      expect(xs[i]).toBeGreaterThan(xs[i - 1]);
    }
  });
});

describe("Apple Health CSV ingestion & Edge API security", () => {
  it("loads EN, ZH-Hans, and ZH-Hant Apple Health ECG CSVs and hides PII by default", async () => {
    const { v } = synthNormalSignal(72, 30, DEFAULT_FS);
    for (const locale of ["en", "zh-Hans", "zh-Hant"] as const) {
      const bytes = makeAppleCsvBytes(v, locale);
      expect(isLikelyCsvBytes(bytes)).toBe(true);
      const rec = await loadRecording(bytes);
      expect(rec.source).toBe("csv");
      expect(rec.fs).toBe(512);
      expect(rec.rows.length).toBe(3);
      expect(rec.watch.category).toBe("sinus");
      expect(rec.watch.device_model).toBe("Watch8,5");
      expect(rec.watch.algorithm_version).toBe(2);
      expect(rec.record_id).toBe("ECG_20261013_112534");
      const out = analyze(rec);
      expect(out.report.rhythm.hr_bpm).toBeCloseTo(72, 0);
      expect(out.report.hrv.n_nn_pairs).toBeGreaterThan(20);
    }

    // Via Edge API: default hides identity, SVG response sets strict CSP
    const csvBytes = makeAppleCsvBytes(v, "en");
    const jsonReq = new Request(
      "https://example.test/api/analyze?format=json&include_svg=0",
      { method: "POST", body: csvBytes },
    );
    const jsonRes = await (onRequestPost as any)({ request: jsonReq });
    expect(jsonRes.status).toBe(200);
    expect(jsonRes.headers.get("X-Frame-Options")).toBe("DENY");
    const payload = await jsonRes.json();
    expect(payload.source).toBe("csv");
    expect(payload.identity).toBeUndefined();
    expect(JSON.stringify(payload)).not.toContain("Jane Secret");

    const svgReq = new Request("https://example.test/api/analyze?format=svg", {
      method: "POST",
      body: csvBytes,
    });
    const svgRes = await (onRequestPost as any)({ request: svgReq });
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get("Content-Security-Policy")).toContain(
      "default-src 'none'",
    );
  });

  it("rejects own signal/summary CSV exports and non-POST methods cleanly", async () => {
    const ownSignal = new TextEncoder().encode(
      "\ufefftime_s,voltage_mv,clipped,beat\r\n0.00000,0.01000,0,\r\n".repeat(
        10,
      ),
    );
    await expect(parseAppleHealthCsv(ownSignal)).rejects.toThrow(AnalysisError);

    const putRes = await (onRequest as any)({
      request: new Request("https://example.test/api/analyze", {
        method: "PUT",
      }),
    });
    expect(putRes.status).toBe(405);
  });
});

describe("Clinical morphology guards & SVG rendering fixes", () => {
  it("guards tangentTend on rising tails and requires enough valid per-beat QTs", () => {
    const fs = DEFAULT_FS;
    const sm = Float64Array.from({ length: fs }, (_, i) => (i / fs) * 0.5);
    const d = new Float64Array(fs).fill(0.5);
    expect(tangentTend(sm, d, 100, 0, fs, 1)).toBeNull();

    const { alerts, skipped } = morphologyAlerts(
      {
        template_beats: 20,
        p_amp_mv: 0.1,
        p_polarity: "直立",
        p_measurable: true,
        pr_ms: 160,
        qrs_ms: 80,
        r_amp_mv: 1.0,
        s_amp_mv: -0.2,
        amplitude_is_lower_bound: false,
        st_j_mv: 0,
        st_j60_mv: 0,
        t_amp_mv: 0.3,
        t_polarity: "直立",
        qt_ms: 480,
        qt_valid_beats: 1,
        qt_beat_iqr_ms: [480, 480],
        qtc_bazett_ms: 520,
        qtc_fridericia_ms: 500,
      },
      70,
    );
    expect(alerts).toEqual([]);
    expect(skipped.some((s) => s.includes("有效 QT"))).toBe(true);
  });

  it("renders cross-boundary pauses on both strips, R-peak >= when clipped, and section landmarks", () => {
    expect(
      polylinePath(
        2,
        (i) => (i === 0 ? 0 : 1.0),
        () => 0,
      ),
    ).toBe("M0 0 1 0");

    const { t, v } = synthNormalSignal(72, 30, DEFAULT_FS);
    const clip = new Uint8Array(v.length);
    clip[1000] = 1;
    const rec: Recording = {
      watch: parsePdfText("").watch,
      identity: { name: null, dob: null },
      rows: [],
      source: "csv",
      fs: DEFAULT_FS,
      record_id: "ECG_CROSS_PAUSE",
      t,
      v,
      clip,
      notes: [],
    };
    const res = analyze(rec);
    // Inject a synthetic cross-boundary pause spanning 9.3s - 11.4s
    res.pauses = [{ start_s: 9.3, end_s: 11.4, rr_ms: 2100, ratio: 2.5 }];
    res.report.rhythm.pauses = res.pauses;
    if (res.report.morphology) {
      res.report.morphology.amplitude_is_lower_bound = true;
    }
    const svg = renderDashboardSvg(rec, res, false, false);
    expect((svg.match(/长间歇 2100 ms/g) || []).length).toBe(2);
    expect(svg).toContain("R ≥ ");
    expect(svg).toContain('data-section="template"');
    expect(svg).toContain('data-section="poincare"');
  });

  it("does not add an empty 30-40s fourth strip when a 30s PDF overshoots by a few milliseconds", () => {
    const { t, v } = synthNormalSignal(72, 30.08, DEFAULT_FS);
    const rec: Recording = {
      watch: parsePdfText("").watch,
      identity: { name: null, dob: null },
      rows: [
        {
          index: 0,
          t: t.slice(0, 5120),
          v: v.slice(0, 5120),
          clip: new Uint8Array(5120),
        },
        {
          index: 1,
          t: t.slice(5120, 10240),
          v: v.slice(5120, 10240),
          clip: new Uint8Array(5120),
        },
        {
          index: 2,
          t: t.slice(10240),
          v: v.slice(10240),
          clip: new Uint8Array(t.length - 10240),
        },
      ],
      source: "vector",
      fs: DEFAULT_FS,
      record_id: "ECG_30S_OVERSHOOT",
      t,
      v,
      clip: new Uint8Array(v.length),
      notes: [],
    };
    const res = analyze(rec);
    const svg = renderDashboardSvg(rec, res, false, false);
    expect(svg).toContain("I · 20–30 s");
    expect(svg).not.toContain("30–40 s");
    expect(svg).toContain('data-section="findings"');
    expect(svg).not.toContain("见完整报告");
    for (const f of res.report.flags) {
      expect(svg).toContain(f.slice(0, 20));
    }
    for (const s of res.report.morphology_alerts.skipped) {
      expect(svg).toContain(s.slice(0, 12));
    }
  });
});
