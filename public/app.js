/** Copyright (C) 2026 Chizukuo. SPDX-License-Identifier: GPL-3.0-or-later */
let selectedFile = null;
let selectedFiles = [];
let batchReports = [];
let activeBatchIndex = -1;
let activeRequest = null;
let analyzedRequest = null;
let currentJsonData = null;
let currentSvgData = null;
let currentScale = 1.0;
let toastTimer = null;

const ALLOWED_EXTENSIONS = [".pdf", ".csv", ".png", ".jpg", ".jpeg"];

// Theme Manager
function initTheme() {
  let saved = "light";
  try {
    saved = localStorage.getItem("app-theme") || "light";
  } catch {}
  applyTheme(saved);
}
function toggleTheme() {
  const cur = document.documentElement.getAttribute("data-theme");
  const next = cur === "dark" ? "light" : "dark";
  applyTheme(next);
  try {
    localStorage.setItem("app-theme", next);
  } catch {}
}
function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  const iconSun = document.getElementById("theme-icon-sun");
  const iconMoon = document.getElementById("theme-icon-moon");
  const themeBtn = document.getElementById("theme-btn");
  if (themeBtn) {
    themeBtn.setAttribute("aria-pressed", theme === "dark" ? "true" : "false");
  }
  if (iconSun && iconMoon) {
    if (theme === "dark") {
      iconSun.style.display = "block";
      iconMoon.style.display = "none";
    } else {
      iconSun.style.display = "none";
      iconMoon.style.display = "block";
    }
  }
}
initTheme();

function showError(msg) {
  const banner = document.getElementById("error-banner");
  if (!banner) return;
  banner.textContent = msg;
  banner.hidden = false;
}

function clearError() {
  const banner = document.getElementById("error-banner");
  if (!banner) return;
  banner.textContent = "";
  banner.hidden = true;
}

/**
 * Safely parse and mount SVG via DOMParser, stripping any disallowed scripting nodes/attributes.
 */
function mountSafeSvg(container, svgText) {
  container.replaceChildren();
  if (!svgText) return;
  const doc = new DOMParser().parseFromString(svgText, "image/svg+xml");
  const root = doc.documentElement;
  if (!root || root.tagName.toLowerCase() !== "svg") return;
  root
    .querySelectorAll("script, foreignObject, iframe, object, embed")
    .forEach((n) => n.remove());
  const all = [root, ...root.querySelectorAll("*")];
  for (const el of all) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const val = attr.value.trim().toLowerCase();
      if (
        name.startsWith("on") ||
        ((name === "href" || name === "xlink:href") &&
          val.startsWith("javascript:"))
      ) {
        el.removeAttribute(attr.name);
      }
    }
  }
  container.appendChild(document.importNode(root, true));
}

async function parseJsonSafe(res) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { error: text.slice(0, 180) || `HTTP ${res.status}` };
  }
}

// Init Endpoint URL & Event Bindings (zero inline handlers for strict script-src 'self' CSP)
function initApp() {
  const el = document.getElementById("shortcut-api-url");
  if (el) {
    const origin = window.location.origin.startsWith("http")
      ? window.location.origin
      : "https://ecg.chizunet.cc";
    el.innerText = origin + "/api/analyze?format=svg";
  }

  document.getElementById("theme-btn")?.addEventListener("click", toggleTheme);
  document
    .getElementById("btn-submit")
    ?.addEventListener("click", submitAnalysis);
  document
    .getElementById("btn-demo")
    ?.addEventListener("click", loadDemoSample);
  document
    .getElementById("btn-download-summary")
    ?.addEventListener("click", downloadSummary);
  document
    .getElementById("btn-zoom-in")
    ?.addEventListener("click", () => zoomCanvas(1.2));
  document
    .getElementById("btn-zoom-out")
    ?.addEventListener("click", () => zoomCanvas(0.8));
  document
    .getElementById("btn-zoom-reset")
    ?.addEventListener("click", resetCanvasZoom);
  document
    .getElementById("btn-scroll-template")
    ?.addEventListener("click", () => scrollToSection("template"));
  document
    .getElementById("btn-scroll-poincare")
    ?.addEventListener("click", () => scrollToSection("poincare"));
  document.getElementById("btn-dl-svg")?.addEventListener("click", downloadSvg);
  document.getElementById("btn-dl-png")?.addEventListener("click", exportPng);
  document.getElementById("btn-dl-csv")?.addEventListener("click", downloadCsv);
  document
    .getElementById("btn-dl-json")
    ?.addEventListener("click", downloadJson);
  document
    .getElementById("btn-print")
    ?.addEventListener("click", printDashboard);
  document.getElementById("copy-btn")?.addEventListener("click", copyApiUrl);

  const fileInput = document.getElementById("file-input");
  fileInput?.addEventListener("change", () => {
    handleFileSelect(fileInput.files);
    fileInput.value = "";
  });

  // Clicking empty dropzone surface opens file picker without nesting interactive ARIA roles
  const dz = document.getElementById("dropzone");
  dz?.addEventListener("click", (e) => {
    if (e.target.closest("button, label, input, a")) return;
    fileInput?.click();
  });
}

if (document.readyState === "loading") {
  window.addEventListener("DOMContentLoaded", initApp);
} else {
  initApp();
}

// File Drop Handlers & Window Drag Prevention
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());

const dropzone = document.getElementById("dropzone");
dropzone.addEventListener("dragover", (e) => {
  e.preventDefault();
  dropzone.classList.add("dragover");
});
dropzone.addEventListener("dragleave", () =>
  dropzone.classList.remove("dragover"),
);
dropzone.addEventListener("drop", (e) => {
  e.preventDefault();
  dropzone.classList.remove("dragover");
  if (e.dataTransfer.files.length > 0) handleFileSelect(e.dataTransfer.files);
});

function hasAllowedExt(name) {
  const lo = String(name || "").toLowerCase();
  return ALLOWED_EXTENSIONS.some((ext) => lo.endsWith(ext));
}

function handleFileSelect(input) {
  const files = input instanceof File ? [input] : Array.from(input || []);
  if (!files.length) return;
  clearError();
  if (files.length > 20) {
    showError("单次最多选择 20 份文件，请分批上传。");
    return;
  }
  const unsupported = files.find((f) => !hasAllowedExt(f.name));
  if (unsupported) {
    showError(
      "暂不支持该格式，请上传 PDF、Apple Health 原始 CSV、PNG 或 JPEG 文件。",
    );
    return;
  }
  if (files.some((file) => file.size > 15 * 1024 * 1024)) {
    showError("单个文件不能超过 15 MB，请确认文件大小后重试。");
    return;
  }
  activeRequest?.abort();
  selectedFiles = files;
  selectedFile = files[0];
  batchReports = [];
  activeBatchIndex = -1;
  currentJsonData = null;
  currentSvgData = null;
  analyzedRequest = null;
  document.getElementById("result-view").style.display = "none";
  document.getElementById("batch-results").hidden = true;
  document.getElementById("file-label").innerHTML =
    `已选择：<b>${escapeHtml(selectedFile.name)}</b>${files.length > 1 ? ` 等 ${files.length} 份文件` : ""}`;
  document.getElementById("btn-submit").disabled = false;
}

// Canvas Viewport Mouse Drag-to-Pan
const canvasViewport = document.getElementById("canvas-viewport");
let isPanning = false;
let panStartX = 0,
  panStartY = 0;
let scrollStartX = 0,
  scrollStartY = 0;

if (canvasViewport) {
  canvasViewport.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    isPanning = true;
    canvasViewport.classList.add("is-panning");
    panStartX = e.pageX - canvasViewport.offsetLeft;
    panStartY = e.pageY - canvasViewport.offsetTop;
    scrollStartX = canvasViewport.scrollLeft;
    scrollStartY = canvasViewport.scrollTop;
  });

  window.addEventListener("mousemove", (e) => {
    if (!isPanning || !canvasViewport) return;
    e.preventDefault();
    const x = e.pageX - canvasViewport.offsetLeft;
    const y = e.pageY - canvasViewport.offsetTop;
    canvasViewport.scrollLeft = scrollStartX - (x - panStartX);
    canvasViewport.scrollTop = scrollStartY - (y - panStartY);
  });

  window.addEventListener("mouseup", () => {
    if (isPanning) {
      isPanning = false;
      if (canvasViewport) canvasViewport.classList.remove("is-panning");
    }
  });
}

async function loadDemoSample(e) {
  if (e && e.stopPropagation) e.stopPropagation();
  clearError();
  try {
    showToast("正在载入合成示例...");
    const res = await fetch("/sample_ecg.pdf");
    if (!res.ok) throw new Error("未能读取到示例文件");
    const blob = await res.blob();
    const file = new File([blob], "Apple_Watch_ECG_Demo.pdf", {
      type: "application/pdf",
    });
    handleFileSelect(file);
    await submitAnalysis();
  } catch (err) {
    showError("载入示例失败: " + err.message);
  }
}

async function submitAnalysis(e) {
  if (e && e.stopPropagation) e.stopPropagation();
  if (!selectedFile) return;
  clearError();

  activeRequest?.abort();
  const controller = new AbortController();
  activeRequest = controller;
  const files = [...selectedFiles];
  batchReports = [];
  activeBatchIndex = -1;
  const params = new URLSearchParams({
    format: "json",
    sex: document.getElementById("sex").value,
    placement: document.getElementById("placement").value,
    exclude: document.getElementById("exclude").value,
    include_identity: document.getElementById("include-identity").checked
      ? "1"
      : "0",
    calibrated: document.getElementById("calibrated").checked ? "1" : "0",
  });
  const btnSubmit = document.getElementById("btn-submit");
  const loading = document.getElementById("loading-indicator");
  const loadingText = document.getElementById("loading-text");
  const resultView = document.getElementById("result-view");

  btnSubmit.disabled = true;
  loading.style.display = "block";
  resultView.style.display = "none";

  try {
    if (files.length > 1 && params.get("exclude"))
      throw new Error(
        "批量分析不支持「排除干扰时段」，请清空该项后重试，或单份上传分析。",
      );
    const usedIds = new Map();
    for (let idx = 0; idx < files.length; idx++) {
      const file = files[idx];
      if (controller.signal.aborted) return;
      if (loadingText) {
        loadingText.textContent =
          files.length > 1
            ? `正在分析第 ${idx + 1} / ${files.length} 份记录...`
            : "正在还原心电波形并测量心率、QTc 与节律指标...";
      }
      const formData = new FormData();
      formData.append("file", file);
      let res = await fetch("/api/analyze?" + params, {
        method: "POST",
        body: formData,
        signal: controller.signal,
      });
      let data = await parseJsonSafe(res);
      if (activeRequest !== controller || controller.signal.aborted) return;
      if (!res.ok) {
        if (files.length === 1)
          throw new Error(
            data.error ||
              "未能完成解析，请确认上传的是完整的 Apple Watch 30 秒心电图文件",
          );
        batchReports.push({
          error: data.error || "无法分析",
          index: idx + 1,
        });
        continue;
      }
      const requestParams = new URLSearchParams(params);
      const count = (usedIds.get(data.record_id) || 0) + 1;
      usedIds.set(data.record_id, count);
      if (count > 1) {
        requestParams.set("record_suffix", String(count));
        res = await fetch("/api/analyze?" + requestParams, {
          method: "POST",
          body: formData,
          signal: controller.signal,
        });
        data = await parseJsonSafe(res);
        if (activeRequest !== controller || controller.signal.aborted) return;
        if (!res.ok) {
          batchReports.push({
            error: data.error || "无法分析",
            index: idx + 1,
          });
          continue;
        }
      }
      batchReports.push({
        report: data,
        request: { file, params: requestParams.toString() },
      });
    }
    const first = batchReports.findIndex((entry) => entry.report);
    if (first >= 0) showBatchRecord(first);
    else if (files.length > 1) showError("批量分析中的全部文件均未能成功解析");
    if (files.length > 1) renderBatchList();
  } catch (err) {
    if (err.name !== "AbortError") showError("分析失败: " + err.message);
  } finally {
    if (activeRequest === controller) {
      loading.style.display = "none";
      btnSubmit.disabled = false;
      activeRequest = null;
    }
  }
}

function showBatchRecord(index) {
  const entry = batchReports[index];
  if (!entry?.report) return;
  activeBatchIndex = index;
  analyzedRequest = entry.request;
  currentJsonData = entry.report;
  currentSvgData = entry.report.svg;
  renderResults(entry.report);
  if (batchReports.length > 1) renderBatchList();
}

function renderBatchList() {
  const container = document.getElementById("batch-list");
  container.replaceChildren();
  batchReports.forEach((entry, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className =
      "btn btn-secondary" + (index === activeBatchIndex ? " is-active" : "");
    if (index === activeBatchIndex) button.setAttribute("aria-current", "true");
    const hrTxt =
      entry.report?.rhythm?.hr_bpm != null
        ? `${entry.report.rhythm.hr_bpm} bpm`
        : "— bpm";
    button.textContent = entry.report
      ? `${index + 1}. ${entry.report.record_id} · ${hrTxt}`
      : `${index + 1}. 失败：${entry.error}`;
    button.disabled = !entry.report;
    button.addEventListener("click", () => showBatchRecord(index));
    container.appendChild(button);
  });
  document.getElementById("batch-results").hidden = false;
}

function downloadSummary() {
  const reports = batchReports
    .filter((entry) => entry.report)
    .map((entry) => entry.report)
    .sort((a, b) =>
      (a.watch.recorded_at || "").localeCompare(b.watch.recorded_at || ""),
    );
  if (!reports.length) return;
  const rows = reports.map((rep) => rep.summary);
  // Quote all fields and prevent spreadsheet formula execution in untrusted metadata.
  const csvCell = (value) => {
    let text =
      value == null
        ? ""
        : typeof value === "boolean"
          ? value
            ? "True"
            : "False"
          : String(value);
    if (typeof value === "string" && /^[=+@\-\t\r]/.test(text))
      text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  };
  const csv =
    "\ufeff" +
    [Object.keys(rows[0]), ...rows.map(Object.values)]
      .map((row) => row.map(csvCell).join(","))
      .join("\r\n") +
    "\r\n";
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([csv], { type: "text/csv;charset=utf-8" }),
  );
  a.download = "summary.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function renderResults(data) {
  const resultView = document.getElementById("result-view");
  resultView.style.display = "block";

  const w = data.watch || {};
  const id = data.identity || {};
  const rh = data.rhythm || {};
  const mo = data.morphology || {};
  const hv = data.hrv || {};
  const flags = [
    ...(data.flags || []),
    ...(data.morphology_alerts?.skipped || []),
    ...(data.notes || []),
  ];

  // 1. Patient Metadata Strip
  document.getElementById("meta-name").innerText =
    id.name || data.record_id || "心电图记录";
  document.getElementById("meta-age").innerText =
    w.age_at_recording != null
      ? `${w.age_at_recording} 岁`
      : id.dob
        ? `出生 ${id.dob}`
        : "未注明";
  document.getElementById("meta-time").innerText = w.recorded_at || "未注明";
  document.getElementById("meta-watch-bpm").innerText = w.reported_bpm
    ? `${w.reported_bpm} bpm`
    : "—";

  // 2. Severity Badge
  const statusBadge = document.getElementById("status-badge");
  const evaluation = data.assessment;
  statusBadge.className =
    "badge " +
    (evaluation.status === "urgent"
      ? "badge-alert"
      : evaluation.status === "normal"
        ? "badge-ok"
        : "badge-warn");
  statusBadge.innerText = evaluation.title;

  // 3. Telemetry Cell Values (Immediate, zero artificial delay)
  document.getElementById("val-hr").innerText =
    rh.hr_bpm != null ? rh.hr_bpm.toFixed(1) : "—";
  document.getElementById("sub-rr").innerText =
    `RR ${rh.rr_ms_min ?? "—"}–${rh.rr_ms_max ?? "—"} ms`;
  const tagHr = document.getElementById("tag-hr");
  if (rh.hr_bpm == null) {
    tagHr.className = "cell-status badge-info";
    tagHr.innerText = "未测出";
  } else if (rh.hr_bpm < 50) {
    tagHr.className = "cell-status badge-warn";
    tagHr.innerText = "心率偏慢 (<50)";
  } else if (rh.hr_bpm > 100) {
    tagHr.className = "cell-status badge-warn";
    tagHr.innerText = "心率偏快 (>100)";
  } else {
    tagHr.className = "cell-status badge-ok";
    tagHr.innerText = "50–100 参考范围";
  }

  document.getElementById("val-qrs").innerText = mo.qrs_ms ?? "—";
  applyEvaluation("tag-qrs", evaluation.qrs);
  document.getElementById("val-qtc").innerText = evaluation.qtc.value ?? "—";
  const subQt = document.getElementById("sub-qt");
  subQt.innerText = `${evaluation.qtc.formula} · QT\u00A0${mo.qt_ms ?? "—"}\u00A0ms`;
  subQt.title = `Bazett ${mo.qtc_bazett_ms ?? "—"} ms / Fridericia ${mo.qtc_fridericia_ms ?? "—"} ms`;
  applyEvaluation("tag-qtc", evaluation.qtc);
  document.getElementById("val-pr").innerText = mo.pr_ms ?? "—";
  applyEvaluation("tag-pr", evaluation.pr);

  document.getElementById("val-rmssd").innerText =
    hv.rmssd_ms != null ? hv.rmssd_ms.toFixed(1) : "—";
  document.getElementById("sub-hrv").innerText =
    `SDNN\u00A0${hv.sdnn_ms ?? "—"}\u00A0ms · pNN50\u00A0${hv.pnn50_pct ?? "—"}%`;

  const nEctopic = evaluation.premature;
  const nPauses = (rh.pauses || []).length;
  const nOdd = rh.n_odd || 0;
  document.getElementById("val-ectopic").innerText = nEctopic;
  const subEctopic = document.getElementById("sub-ectopic");
  const oddSuffix = nOdd > 0 ? ` · 异态\u00A0${nOdd}` : "";
  subEctopic.innerText = `同形\u00A0${rh.n_premature_same || 0} / 异形\u00A0${rh.n_premature_diff || 0} · 长间歇\u00A0${nPauses}${oddSuffix}`;
  subEctopic.title = `提前同形 ${rh.n_premature_same || 0} 拍，提前异形 ${rh.n_premature_diff || 0} 拍，形态异常 ${nOdd} 拍，长间歇 ${nPauses} 次`;
  const tagEctopic = document.getElementById("tag-ectopic");
  if (nEctopic > 0 && nPauses > 0) {
    tagEctopic.className = "cell-status badge-warn";
    tagEctopic.innerText = `${nEctopic} 拍早搏 · ${nPauses} 次长间歇`;
  } else if (nPauses > 0) {
    tagEctopic.className = "cell-status badge-warn";
    tagEctopic.innerText = `检出 ${nPauses} 次长间歇`;
  } else if (nEctopic > 0) {
    tagEctopic.className = "cell-status badge-warn";
    tagEctopic.innerText = `检出 ${nEctopic} 拍早搏`;
  } else if (nOdd > 0) {
    tagEctopic.className = "cell-status badge-warn";
    tagEctopic.innerText = `${nOdd} 拍形态异常`;
  } else {
    tagEctopic.className = "cell-status badge-ok";
    tagEctopic.innerText = "未见早搏或长间歇";
  }

  // 4. Mount SVG safely via DOMParser
  mountSafeSvg(document.getElementById("svg-output"), data.svg);
  resetCanvasZoom();

  // 5. Findings List with full clinical severity highlighting
  const findingsContainer = document.getElementById("findings-list");
  if (flags && flags.length > 0) {
    findingsContainer.innerHTML = flags
      .map((f) => {
        let cls = "";
        if (f.startsWith("【建议就医】")) {
          cls = "flag-alert";
        } else if (
          f.startsWith("【关注】") ||
          f.includes("提前搏动") ||
          f.includes("长间歇") ||
          f.includes("22 岁以下") ||
          f.includes("相差") ||
          f.includes("不一致")
        ) {
          cls = "flag-warning";
        }
        return `<div class="finding-row ${cls}"><div>${escapeHtml(f)}</div></div>`;
      })
      .join("");
  } else {
    findingsContainer.innerHTML = `<div class="finding-row flag-ok"><div>本次记录未触发早搏、长间歇或已评估项目的形态提醒（如有跳过评估项，请查看上方状态或 JSON 报告）。</div></div>`;
  }

  resultView.scrollIntoView({ behavior: "smooth" });
}

// Viewport Controls
const baseCanvasWidth = 1200;

function zoomCanvas(factor) {
  currentScale = Math.min(2.5, Math.max(0.6, currentScale * factor));
  applyCanvasZoom();
}
function resetCanvasZoom() {
  currentScale = 1.0;
  applyCanvasZoom();
}
function applyCanvasZoom() {
  const svg = document.querySelector("#svg-output svg");
  const levelEl = document.getElementById("zoom-level");
  if (levelEl) levelEl.innerText = `${Math.round(currentScale * 100)}%`;
  if (svg) {
    if (currentScale === 1.0) {
      svg.style.width = "100%";
      svg.style.maxWidth = "100%";
      svg.style.minWidth = "800px";
    } else {
      const newW = Math.round(baseCanvasWidth * currentScale);
      svg.style.width = `${newW}px`;
      svg.style.maxWidth = "none";
      svg.style.minWidth = `${newW}px`;
    }
  }
}
function scrollToSection(type) {
  const viewport = document.getElementById("canvas-viewport");
  if (!viewport) return;
  const target = viewport.querySelector(`[data-section="${type}"]`);
  if (target) {
    const vpRect = viewport.getBoundingClientRect();
    const tRect = target.getBoundingClientRect();

    // 1. Scroll container horizontally (and vertically if inner scroll is active)
    const maxScrollLeft = Math.max(
      0,
      viewport.scrollWidth - viewport.clientWidth,
    );
    if (maxScrollLeft > 2) {
      const desiredLeft =
        viewport.scrollLeft +
        (tRect.left - vpRect.left) -
        Math.max(12, (vpRect.width - tRect.width) / 2);
      viewport.scrollTo({
        left: Math.max(0, Math.min(maxScrollLeft, desiredLeft)),
        top:
          viewport.scrollHeight > viewport.clientHeight + 2
            ? Math.max(0, viewport.scrollTop + (tRect.top - vpRect.top) - 12)
            : viewport.scrollTop,
        behavior: "smooth",
      });
    }

    // 2. Scroll the main page vertically so the target card sits comfortably in view
    const headerOffset = 68;
    const desiredPageY =
      window.scrollY +
      tRect.top -
      Math.max(headerOffset, (window.innerHeight - tRect.height) / 2);
    window.scrollTo({
      top: Math.max(0, desiredPageY),
      behavior: "smooth",
    });

    // 3. Visual focus pulse on the target SVG card (helps on wide screens where both cards are visible)
    const cardFrame = target.querySelector("rect");
    if (cardFrame) {
      cardFrame.classList.remove("section-focus-pulse");
      void cardFrame.getBoundingClientRect();
      cardFrame.classList.add("section-focus-pulse");
      setTimeout(() => cardFrame.classList.remove("section-focus-pulse"), 1300);
    }
    return;
  }
  const scale = currentScale || 1.0;
  viewport.scrollTo({
    left: type === "poincare" ? Math.round(620 * scale) : 0,
    behavior: "smooth",
  });
}

// Exports
function downloadSvg() {
  if (!currentSvgData) return;
  const blob = new Blob([currentSvgData], {
    type: "image/svg+xml;charset=utf-8",
  });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = (currentJsonData?.record_id || "ecg") + "_dashboard.svg";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  showToast("已下载 SVG 看板");
}

function exportPng() {
  if (!currentSvgData) return;
  const recordId = currentJsonData?.record_id || "ecg";
  showToast("正在渲染高分辨率 PNG...");

  const parser = new DOMParser();
  const doc = parser.parseFromString(currentSvgData, "image/svg+xml");
  const svgEl = doc.documentElement;
  const viewBox = svgEl.getAttribute("viewBox")?.split(" ").map(Number);
  const w = viewBox ? viewBox[2] : 1200;
  const h = viewBox ? viewBox[3] : 850;

  const scale = 2; // 2x Retina Clarity
  const canvas = document.createElement("canvas");
  canvas.width = w * scale;
  canvas.height = h * scale;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const img = new Image();
  svgEl.setAttribute("width", String(w));
  svgEl.setAttribute("height", String(h));
  const svgBlob = new Blob([new XMLSerializer().serializeToString(svgEl)], {
    type: "image/svg+xml;charset=utf-8",
  });
  const url = URL.createObjectURL(svgBlob);

  img.onload = () => {
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    URL.revokeObjectURL(url);
    const pngUrl = canvas.toDataURL("image/png");
    const a = document.createElement("a");
    a.href = pngUrl;
    a.download = recordId + "_dashboard.png";
    a.click();
    showToast("已导出高清 PNG");
  };
  img.onerror = () => {
    URL.revokeObjectURL(url);
    showToast("PNG 生成失败，请改用「下载 SVG」");
  };
  img.src = url;
}

function downloadJson() {
  if (!currentJsonData) return;
  const { svg, code, ...report } = currentJsonData;
  const blob = new Blob([JSON.stringify(report, null, 2)], {
    type: "application/json",
  });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = (currentJsonData?.record_id || "ecg") + "_report.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  showToast("已下载 JSON 报告");
}

function applyEvaluation(id, result) {
  const el = document.getElementById(id);
  el.className =
    "cell-status " +
    (result.status === "normal"
      ? "badge-ok"
      : result.status === "urgent"
        ? "badge-alert"
        : result.status === "attention"
          ? "badge-warn"
          : "badge-info");
  el.innerText = {
    normal: "未触发提醒",
    attention: "需关注",
    urgent: "建议就医",
    unreliable: "波形不足（未评估）",
    unavailable: "未测出",
  }[result.status];
  el.title = result.reason;
}

async function downloadCsv() {
  if (!analyzedRequest) return;
  const recordId = currentJsonData.record_id;
  const params = new URLSearchParams(analyzedRequest.params);
  params.set("format", "csv");
  const form = new FormData();
  form.append("file", analyzedRequest.file);
  try {
    const response = await fetch("/api/analyze?" + params, {
      method: "POST",
      body: form,
    });
    if (!response.ok) throw new Error(await response.text());
    const url = URL.createObjectURL(await response.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = recordId + "_signal.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast("已下载信号 CSV");
  } catch (err) {
    showError("CSV 导出失败: " + err.message);
  }
}

function copyApiUrl() {
  const text = document.getElementById("shortcut-api-url").innerText;
  const btn = document.getElementById("copy-btn");
  navigator.clipboard
    .writeText(text)
    .then(() => {
      btn.innerText = "已复制";
      setTimeout(() => (btn.innerText = "复制地址"), 2000);
      showToast("已复制 API 接口地址");
    })
    .catch(() => {
      const input = document.createElement("input");
      input.value = text;
      document.body.appendChild(input);
      input.select();
      document.execCommand("copy");
      document.body.removeChild(input);
      showToast("已复制 API 接口地址");
    });
}

function showToast(msg) {
  const toast = document.getElementById("toast-msg");
  if (!toast) return;
  toast.innerText = msg;
  toast.classList.add("show");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 2400);
}

function escapeHtml(text) {
  if (!text) return "";
  return text.replace(
    /[&<>"']/g,
    (m) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;",
      })[m],
  );
}

function syncPrintOutput() {
  const output = document.getElementById("print-output");
  if (!output) return;
  mountSafeSvg(output, currentSvgData);
}

function printDashboard() {
  if (!currentSvgData) return;
  syncPrintOutput();
  window.print();
}

window.addEventListener("beforeprint", syncPrintOutput);
