// BlinkPulse – Live Drowsiness / Eye-Blink Rate Monitor
// MediaPipe Face Landmarker -> Eye Aspect Ratio (EAR) -> blink rate, PERCLOS, closure time

import {
  FaceLandmarker,
  FilesetResolver,
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs";

const WASM_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

// ----------------------------- Settings ---------------------------------
const CFG = {
  calibSeconds: 3,
  thresholdRatio: 0.72, // closed when EAR < baseline * ratio
  minBlink: 0.06, // s, shorter = noise
  maxBlink: 0.8, // s, longer = long closure, not a normal blink
  drowsyClosure: 1.5, // s of continuous closure -> drowsy
  window: 60, // s, rolling window for rate + PERCLOS
  perclosTired: 0.1,
  perclosDrowsy: 0.2,
  rateLow: 8, // blinks/min
  rateHigh: 30,
};

// Face Mesh eye landmarks: [corner, upper1, upper2, corner, lower2, lower1]
const LEFT_EYE = [362, 385, 387, 263, 373, 380];
const RIGHT_EYE = [33, 160, 158, 133, 153, 144];

window.__bp = true;
const $ = (id) => document.getElementById(id);
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const root = document.documentElement;
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

const el = {
  video: $("video"), overlay: $("overlay"), stage: $("stage"),
  placeholder: $("placeholder"), placeholderMsg: $("placeholderMsg"), cta: $("cta"), dotEye: $("dotEye"),
  pill: $("pill"), pillText: $("pillText"), timerChip: $("timerChip"), timer: $("timer"), stopBtn: $("stopBtn"),
  calib: $("calib"), calibDots: $("calibDots"), hint: $("hint"),
  rate: $("rate"), alertVal: $("alertVal"), perclos: $("perclos"), closed: $("closed"),
  blinks: $("blinks"), longClosures: $("longClosures"), session: $("session"), ear: $("ear"), wave: $("wave"),
  rowMonitor: $("rowMonitor"), rowCalib: $("rowCalib"), rowReset: $("rowReset"), rowSound: $("rowSound"),
  rowSerial: $("rowSerial"), serialState: $("serialState"), rowCsv: $("rowCsv"),
  sens: $("sens"), sensVal: $("sensVal"), closure: $("closure"), closureVal: $("closureVal"),
  themeBtn: $("themeBtn"), connectBtn: $("connectBtn"), connectPop: $("connectPop"),
};

const LABELS = {
  idle: "Ready", calibrating: "Calibrating", alert: "Alert",
  tired: "Tired", drowsy: "Drowsy", noface: "No face",
};
const HINTS = {
  idle: "Press Start to begin.",
  calibrating: "Look at the camera with your eyes open.",
  alert: "You look alert.",
  tired: "Signs of fatigue. Consider a short break.",
  drowsy: "Drowsiness detected. Please take a break.",
  noface: "Face the camera so your eyes are visible.",
};

// ------------------------------- State ----------------------------------
const S = {
  running: false, busy: false, landmarker: null, stream: null, raf: 0, lastVideoTime: -1,
  audio: null, soundOn: true, serial: null, lastSent: "", lastUI: 0, wake: null,
};
let M = freshMeasurements();

function freshMeasurements() {
  return {
    baseline: null, threshold: null, calibStart: 0, calibVals: [],
    closedSince: null, total: 0, longClosures: 0,
    blinkTimes: [], samples: [], closedCount: 0,
    earHist: [], lastHist: 0, ear: null, status: "idle",
    runStart: 0, sessionStart: 0, lastFrame: 0, lastBeep: 0, lastLog: 0, log: [],
  };
}

// ------------------------------ Theme -----------------------------------
const COL = { fg: "#ffffff", dim: "#2a2a2c", red: "#ff2d37", purple: "#a35cff", soft: "#c4a1ff" };

function refreshColors() {
  const cs = getComputedStyle(root);
  COL.fg = cs.getPropertyValue("--fg").trim() || COL.fg;
  COL.dim = cs.getPropertyValue("--dim").trim() || COL.dim;
  COL.red = cs.getPropertyValue("--red").trim() || COL.red;
  COL.purple = cs.getPropertyValue("--purple").trim() || COL.purple;
  COL.soft = cs.getPropertyValue("--purple-soft").trim() || COL.soft;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = cs.getPropertyValue("--bg").trim();
}

function toggleTheme() {
  const cur = root.dataset.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  const next = cur === "dark" ? "light" : "dark";
  root.dataset.theme = next;
  try { localStorage.setItem("bp-theme", next); } catch { /* ignore */ }
  refreshColors();
  drawWave();
}
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { refreshColors(); drawWave(); });

// ------------------------- Widget builders ------------------------------
// Dial: 270 degree arc of dots, last lit dot is red (Nothing-style)
function makeDial(host, n = 32) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 120 120");
  svg.setAttribute("class", "dial-svg");
  svg.setAttribute("aria-hidden", "true");
  const dots = [];
  for (let i = 0; i < n; i++) {
    const a = ((135 + (270 * i) / (n - 1)) * Math.PI) / 180;
    const c = document.createElementNS(NS, "circle");
    c.setAttribute("cx", (60 + 49 * Math.cos(a)).toFixed(2));
    c.setAttribute("cy", (60 + 49 * Math.sin(a)).toFixed(2));
    c.setAttribute("r", "2.7");
    c.style.setProperty("--t", ((i / (n - 1)) * 100).toFixed(0) + "%");
    svg.appendChild(c);
    dots.push(c);
  }
  host.prepend(svg);
  let last = -1;
  return (frac) => {
    const on = Math.round(clamp(frac) * n);
    if (on === last) return;
    last = on;
    dots.forEach((c, i) => c.setAttribute("class", i < on ? (i === on - 1 ? "on tip" : "on") : ""));
  };
}

// Linear dot meter; dots past warnFrom turn red
function makeMeter(host, n = 20, warnFrom = 1) {
  const dots = [];
  for (let i = 0; i < n; i++) {
    const d = document.createElement("i");
    d.style.setProperty("--t", ((i / (n - 1)) * 100).toFixed(0) + "%");
    host.appendChild(d);
    dots.push(d);
  }
  let last = -1;
  return (frac) => {
    const on = Math.round(clamp(frac) * n);
    if (on === last) return;
    last = on;
    dots.forEach((d, i) => (d.className = i < on ? (i / (n - 1) >= warnFrom ? "on warn" : "on") : ""));
  };
}

const setDialRate = makeDial($("dialRate"));
const setDialAlert = makeDial($("dialAlert"));
const setMeterPerclos = makeMeter($("meterPerclos"), 20, CFG.perclosDrowsy / 0.3);
const setMeterClosed = makeMeter($("meterClosed"), 20, 0.7);

// Placeholder: dot-matrix eye
function buildDotEye(host) {
  const NS = "http://www.w3.org/2000/svg";
  const cols = 29, rows = 13, gap = 10;
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${(cols - 1) * gap + 10} ${(rows - 1) * gap + 10}`);
  const cx = (cols - 1) / 2, cy = (rows - 1) / 2;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const nx = (x - cx) / cx, ny = (y - cy) / cy;
      const lid = 1 - Math.pow(Math.abs(nx), 1.7);
      if (Math.abs(ny) > lid * 0.95) continue;
      const d2 = (x - cx) ** 2 + (y - cy) ** 2;
      const c = document.createElementNS(NS, "circle");
      c.setAttribute("cx", 5 + x * gap);
      c.setAttribute("cy", 5 + y * gap);
      let r = 2.2, fill = "rgba(255,255,255,0.22)";
      if (d2 <= 16) { fill = "#b794ff"; r = 3; }
      if (d2 <= 2) { fill = "#ff2d37"; r = 3.4; }
      c.setAttribute("r", r);
      c.setAttribute("fill", fill);
      svg.appendChild(c);
    }
  }
  host.appendChild(svg);
}
buildDotEye(el.dotEye);

const calibDots = Array.from({ length: 12 }, () => {
  const i = document.createElement("i");
  el.calibDots.appendChild(i);
  return i;
});
const setCalib = (frac) => {
  const on = Math.round(clamp(frac) * calibDots.length);
  calibDots.forEach((d, k) => d.classList.toggle("on", k < on));
};

// Dot-matrix waveform of eye openness
function drawWave() {
  const c = el.wave;
  const dpr = window.devicePixelRatio || 1;
  const w = c.clientWidth, h = c.clientHeight;
  if (!w || !h) return;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
  }
  const g = c.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);

  const step = w > 420 ? 12 : 10;
  const cols = Math.floor(w / step), rows = Math.floor(h / step);
  const r = step * 0.28;
  const maxV = 0.45;
  const data = M.earHist.slice(-cols);
  const offset = cols - data.length;
  const thRow = M.threshold ? Math.round(clamp(M.threshold / maxV) * rows) : -1;

  for (let x = 0; x < cols; x++) {
    const v = x >= offset ? data[x - offset] : null;
    const filled = v === null ? 0 : Math.round(clamp(v / maxV) * rows);
    for (let y = 0; y < rows; y++) {
      g.globalAlpha = 1;
      g.fillStyle = y < filled ? COL.purple : COL.dim;
      if (y === thRow - 1) {
        g.fillStyle = COL.red;
        g.globalAlpha = y < filled ? 1 : 0.55;
      }
      g.beginPath();
      g.arc(x * step + step / 2, h - (y * step + step / 2), r, 0, Math.PI * 2);
      g.fill();
    }
  }
  g.globalAlpha = 1;
}

// ------------------------------ Helpers ---------------------------------
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function eyeEAR(lm, idx, w, h) {
  const p = idx.map((i) => ({ x: lm[i].x * w, y: lm[i].y * h }));
  return (dist(p[1], p[5]) + dist(p[2], p[4])) / (2 * dist(p[0], p[3]) + 1e-9);
}
const eyePoints = (lm, idx, w, h) => idx.map((i) => ({ x: lm[i].x * w, y: lm[i].y * h }));
const fmtTime = (s) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const paintRange = (inp) => inp.style.setProperty("--p", ((inp.value - inp.min) / (inp.max - inp.min)) * 100 + "%");

// ------------------------------- Audio ----------------------------------
function ensureAudio() {
  if (!S.audio) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) S.audio = new AC();
  }
  if (S.audio && S.audio.state === "suspended") S.audio.resume();
}

function beep() {
  if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
  if (!S.soundOn || !S.audio) return;
  const t = S.audio.currentTime;
  const osc = S.audio.createOscillator();
  const gain = S.audio.createGain();
  osc.type = "sine";
  osc.frequency.value = 880;
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.35, t + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
  osc.connect(gain).connect(S.audio.destination);
  osc.start(t);
  osc.stop(t + 0.4);
}

// ----------------------------- Web Serial -------------------------------
// Optional: sends "D\n" when drowsy, "A\n" otherwise (Arduino / ESP32 buzzer)
async function connectSerial() {
  try {
    const port = await navigator.serial.requestPort();
    await port.open({ baudRate: 9600 });
    S.serial = { port, writer: port.writable.getWriter() };
    el.serialState.textContent = "Connected";
    el.rowSerial.disabled = true;
  } catch (e) {
    if (e.name !== "NotFoundError") window.alert("Could not open serial port: " + e.message);
  }
}

function sendSerial(state) {
  if (!S.serial) return;
  const ch = state === "drowsy" ? "D" : "A";
  if (ch === S.lastSent) return;
  S.lastSent = ch;
  S.serial.writer.write(new TextEncoder().encode(ch + "\n")).catch(() => {});
}

// ------------------------------- Model ----------------------------------
async function loadModel() {
  if (S.landmarker) return;
  const fileset = await FilesetResolver.forVisionTasks(WASM_URL);
  const make = (delegate) =>
    FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: MODEL_URL, delegate },
      runningMode: "VIDEO",
      numFaces: 1,
    });
  try {
    S.landmarker = await make("GPU");
  } catch {
    S.landmarker = await make("CPU");
  }
}

// ------------------------- Wake lock (keep screen on) -------------------
async function lockScreen() {
  try {
    if ("wakeLock" in navigator) S.wake = await navigator.wakeLock.request("screen");
  } catch { /* ignore */ }
}
function unlockScreen() {
  try { S.wake && S.wake.release(); } catch { /* ignore */ }
  S.wake = null;
}
document.addEventListener("visibilitychange", () => {
  if (S.running && document.visibilityState === "visible") lockScreen();
});

// ----------------------------- Start / Stop -----------------------------
function setBusy(b) {
  S.busy = b;
  el.cta.disabled = b;
  el.rowMonitor.disabled = b;
  if (b) el.cta.textContent = "Loading…";
}

function setRunningUI(on) {
  el.rowMonitor.setAttribute("aria-checked", String(on));
  el.rowCalib.disabled = !on;
  el.rowReset.disabled = !on;
  el.stage.classList.toggle("live", on);
  el.pill.hidden = !on;
  el.timerChip.hidden = !on;
  el.stopBtn.hidden = !on;
  el.cta.textContent = "Start";
}

async function start() {
  if (S.busy || S.running) return;
  setBusy(true);
  setPlaceholder("Loading face model…", false);
  try {
    if (!window.isSecureContext) throw new Error("INSECURE");
    ensureAudio();
    await loadModel();
    S.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    el.video.srcObject = S.stream;
    await el.video.play();
    el.overlay.width = el.video.videoWidth;
    el.overlay.height = el.video.videoHeight;

    M = freshMeasurements();
    const now = performance.now() / 1000;
    M.calibStart = now;
    M.runStart = now;
    S.running = true;
    S.lastVideoTime = -1;
    S.lastSent = "";
    setRunningUI(true);
    setStatus("calibrating");
    el.rowCsv.disabled = true;
    lockScreen();
    loop();
  } catch (e) {
    cleanupStream();
    setRunningUI(false);
    setPlaceholder(friendlyError(e), true);
    el.cta.textContent = "Try again";
  }
  setBusy(false);
  if (!S.running && el.cta.textContent === "Loading…") el.cta.textContent = "Start";
}

function stop() {
  S.running = false;
  cancelAnimationFrame(S.raf);
  cleanupStream();
  unlockScreen();
  sendSerial("alert");
  setRunningUI(false);
  el.calib.hidden = true;
  el.rowCsv.disabled = M.log.length === 0;
  setPlaceholder("Your video never leaves your device.", false);
  setStatus("idle");
  renderIdle();
}

function toggleMonitor() {
  if (S.busy) return;
  S.running ? stop() : start();
}

function cleanupStream() {
  if (S.stream) S.stream.getTracks().forEach((t) => t.stop());
  S.stream = null;
  el.video.srcObject = null;
  const g = el.overlay.getContext("2d");
  g.clearRect(0, 0, el.overlay.width, el.overlay.height);
}

function setPlaceholder(msg, isError) {
  el.placeholderMsg.textContent = msg;
  el.placeholder.classList.toggle("error", isError);
}

function friendlyError(e) {
  if (e.message === "INSECURE")
    return "Camera needs HTTPS or localhost. Open this page from your deployed link or http://localhost.";
  if (e.name === "NotAllowedError") return "Camera permission denied. Allow camera access and try again.";
  if (e.name === "NotFoundError") return "No camera found on this device.";
  if (e.name === "NotReadableError") return "Camera is busy. Close other apps using it.";
  return "Something went wrong: " + (e.message || e.name);
}

// ------------------------------- Main loop ------------------------------
function loop() {
  if (!S.running) return;
  S.raf = requestAnimationFrame(loop);
  if (el.video.readyState < 2 || el.video.currentTime === S.lastVideoTime) return;
  S.lastVideoTime = el.video.currentTime;

  const now = performance.now() / 1000;
  const res = S.landmarker.detectForVideo(el.video, performance.now());
  const w = el.video.videoWidth, h = el.video.videoHeight;
  const g = el.overlay.getContext("2d");
  g.clearRect(0, 0, w, h);

  // After the tab was hidden, forget any half-finished closure
  if (M.lastFrame && now - M.lastFrame > 1) M.closedSince = null;
  M.lastFrame = now;

  const faceFound = res.faceLandmarks && res.faceLandmarks.length > 0;
  let isClosed = false;

  if (faceFound) {
    const lm = res.faceLandmarks[0];
    const ear = (eyeEAR(lm, LEFT_EYE, w, h) + eyeEAR(lm, RIGHT_EYE, w, h)) / 2;
    M.ear = ear;
    if (now - M.lastHist >= 0.1) {
      M.earHist.push(ear);
      if (M.earHist.length > 150) M.earHist.shift();
      M.lastHist = now;
    }

    if (M.baseline === null) {
      M.calibVals.push(ear);
      if (now - M.calibStart >= CFG.calibSeconds && M.calibVals.length > 10) {
        const sorted = [...M.calibVals].sort((a, b) => a - b);
        M.baseline = sorted[Math.floor(sorted.length / 2)];
        updateThreshold();
        M.sessionStart = now;
      }
    } else {
      isClosed = ear < M.threshold;
      M.samples.push([now, isClosed]);
      if (isClosed) M.closedCount++;

      if (isClosed) {
        if (M.closedSince === null) M.closedSince = now;
      } else if (M.closedSince !== null) {
        const d = now - M.closedSince;
        if (d >= CFG.minBlink && d <= CFG.maxBlink) {
          M.total++;
          M.blinkTimes.push(now);
        } else if (d > CFG.maxBlink) {
          M.longClosures++;
        }
        M.closedSince = null;
      }
    }

    drawEyes(g, lm, w, h, isClosed);
  } else {
    M.closedSince = null;
    M.ear = null;
  }

  // rolling window cleanup
  while (M.samples.length && now - M.samples[0][0] > CFG.window) {
    if (M.samples[0][1]) M.closedCount--;
    M.samples.shift();
  }
  while (M.blinkTimes.length && now - M.blinkTimes[0] > CFG.window) M.blinkTimes.shift();

  const m = computeMetrics(now);
  const next = decide(m, faceFound);
  if (next !== M.status) setStatus(next);

  if (next === "drowsy" && now - M.lastBeep > 0.9) {
    beep();
    M.lastBeep = now;
  }

  // log once per second
  if (M.baseline !== null && now - M.lastLog >= 1) {
    M.log.push([
      new Date().toLocaleTimeString("en-GB"),
      M.ear === null ? "" : M.ear.toFixed(3),
      m.rate.toFixed(1), (m.perclos * 100).toFixed(1), M.total, next,
    ]);
    M.lastLog = now;
    el.rowCsv.disabled = false;
  }

  // throttle DOM updates to ~10 Hz
  if (now - S.lastUI > 0.1) {
    renderUI(m, now);
    S.lastUI = now;
  }
}

function computeMetrics(now) {
  const elapsed = M.baseline === null ? 0 : Math.min(CFG.window, now - M.sessionStart);
  const rate = elapsed > 0 ? (M.blinkTimes.length * 60) / Math.max(elapsed, 1) : 0;
  const perclos = M.samples.length ? M.closedCount / M.samples.length : 0;
  const closure = M.closedSince !== null ? now - M.closedSince : 0;
  return { elapsed, rate, perclos, closure };
}

function decide(m, faceFound) {
  if (M.baseline === null) return "calibrating";
  if (!faceFound) return "noface";
  if (m.closure >= CFG.drowsyClosure || (m.perclos >= CFG.perclosDrowsy && m.elapsed > 10)) return "drowsy";
  if (m.elapsed > 20 && (m.perclos >= CFG.perclosTired || m.rate < CFG.rateLow || m.rate > CFG.rateHigh))
    return "tired";
  return "alert";
}

// Heuristic 0-100 index: drops as PERCLOS and current closure grow
function alertness(m) {
  if (M.baseline === null) return null;
  const p = clamp(m.perclos / CFG.perclosDrowsy);
  const c = clamp(m.closure / CFG.drowsyClosure);
  return Math.round(100 * (1 - 0.7 * p - 0.3 * c));
}

function updateThreshold() {
  if (M.baseline !== null) M.threshold = M.baseline * CFG.thresholdRatio;
}

function setStatus(state) {
  M.status = state;
  el.stage.dataset.state = state;
  el.pillText.textContent = LABELS[state];
  el.hint.textContent = HINTS[state];
  sendSerial(state);
}

// -------------------------------- Drawing -------------------------------
function drawEyes(g, lm, w, h, closed) {
  const col = closed ? COL.red : COL.soft;
  g.lineWidth = Math.max(1.5, w / 520);
  g.lineJoin = "round";
  g.strokeStyle = col;
  g.fillStyle = col;
  for (const idx of [LEFT_EYE, RIGHT_EYE]) {
    const pts = eyePoints(lm, idx, w, h);
    g.beginPath();
    pts.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
    g.closePath();
    g.stroke();
    pts.forEach((p) => {
      g.beginPath();
      g.arc(p.x, p.y, Math.max(2, w / 340), 0, Math.PI * 2);
      g.fill();
    });
  }
}

function renderUI(m, now) {
  const measured = M.baseline !== null && m.elapsed >= 5;
  el.rate.textContent = measured ? Math.round(m.rate) : "--";
  setDialRate(measured ? m.rate / 40 : 0);

  const a = alertness(m);
  el.alertVal.textContent = a === null ? "--" : a;
  setDialAlert(a === null ? 0 : a / 100);

  el.perclos.textContent = Math.round(m.perclos * 100);
  setMeterPerclos(m.perclos / 0.3);
  el.closed.textContent = m.closure.toFixed(1);
  setMeterClosed(m.closure / CFG.drowsyClosure);

  el.blinks.textContent = M.total;
  el.longClosures.textContent = `${M.longClosures} long closure${M.longClosures === 1 ? "" : "s"}`;
  const t = fmtTime(Math.max(0, now - M.runStart));
  el.session.textContent = t;
  el.timer.textContent = t;
  el.ear.textContent = M.ear === null ? "--" : M.ear.toFixed(2);

  if (M.baseline === null) {
    el.calib.hidden = false;
    setCalib((now - M.calibStart) / CFG.calibSeconds);
  } else {
    el.calib.hidden = true;
  }
  drawWave();
}

function renderIdle() {
  el.rate.textContent = "--";
  el.alertVal.textContent = "--";
  el.ear.textContent = "--";
  el.closed.textContent = "0.0";
  el.perclos.textContent = "0";
  setDialRate(0); setDialAlert(0); setMeterPerclos(0); setMeterClosed(0);
  M.earHist = [];
  drawWave();
}

// ------------------------------- Actions --------------------------------
function recalibrate() {
  if (!S.running) return;
  M.baseline = null;
  M.threshold = null;
  M.calibVals = [];
  M.calibStart = performance.now() / 1000;
  M.closedSince = null;
  setStatus("calibrating");
}

function resetCounters() {
  if (!S.running) return;
  const now = performance.now() / 1000;
  M.total = 0;
  M.longClosures = 0;
  M.blinkTimes = [];
  M.samples = [];
  M.closedCount = 0;
  M.sessionStart = now;
  M.runStart = now;
}

function exportCSV() {
  if (!M.log.length) return;
  const rows = [["time", "ear", "blink_rate_per_min", "perclos_pct", "total_blinks", "status"], ...M.log];
  const blob = new Blob([rows.map((r) => r.join(",")).join("\n")], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `blinkpulse-session-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function toggleSound() {
  S.soundOn = !S.soundOn;
  el.rowSound.setAttribute("aria-checked", String(S.soundOn));
  if (S.soundOn) ensureAudio();
}

// -------------------------------- Dock ----------------------------------
const navLinks = [...document.querySelectorAll("[data-target]")];
const dockItems = navLinks.filter((a) => a.classList.contains("dock-item"));

function setActive(id) {
  dockItems.forEach((a) => {
    if (a.dataset.target === id) a.setAttribute("aria-current", "true");
    else a.removeAttribute("aria-current");
  });
}

navLinks.forEach((a) =>
  a.addEventListener("click", (ev) => {
    ev.preventDefault();
    const id = a.dataset.target;
    const target = $(id);
    target.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
    setActive(id);
    target.classList.remove("flash");
    void target.offsetWidth;
    target.classList.add("flash");
    setPop(false);
  })
);

const seen = new Set();
const io = new IntersectionObserver(
  (entries) => {
    entries.forEach((e) => (e.isIntersecting ? seen.add(e.target.id) : seen.delete(e.target.id)));
    if (window.scrollY < 80) return setActive("monitor");
    const order = ["monitor", "insights", "controls"];
    const pick = [...order].reverse().find((id) => seen.has(id));
    if (pick) setActive(pick);
  },
  { rootMargin: "-45% 0px -45% 0px" }
);
["monitor", "insights", "controls"].forEach((id) => io.observe($(id)));
window.addEventListener("scroll", () => { if (window.scrollY < 80) setActive("monitor"); }, { passive: true });
setActive("monitor");

// Social popover
function setPop(open) {
  el.connectPop.dataset.open = String(open);
  el.connectBtn.setAttribute("aria-expanded", String(open));
}
el.connectBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  const open = el.connectPop.dataset.open !== "true";
  setPop(open);
  if (open) el.connectPop.querySelector("a").focus({ preventScroll: true });
});
document.addEventListener("click", (e) => {
  if (el.connectPop.dataset.open === "true" && !el.connectPop.contains(e.target)) setPop(false);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && el.connectPop.dataset.open === "true") {
    setPop(false);
    el.connectBtn.focus();
  }
});

// -------------------------------- Wiring --------------------------------
el.cta.addEventListener("click", start);
el.stopBtn.addEventListener("click", stop);
el.rowMonitor.addEventListener("click", toggleMonitor);
el.rowCalib.addEventListener("click", recalibrate);
el.rowReset.addEventListener("click", resetCounters);
el.rowSound.addEventListener("click", toggleSound);
el.rowCsv.addEventListener("click", exportCSV);
el.themeBtn.addEventListener("click", toggleTheme);

if ("serial" in navigator) {
  el.rowSerial.closest("li").hidden = false;
  el.rowSerial.addEventListener("click", connectSerial);
}

el.sens.addEventListener("input", () => {
  CFG.thresholdRatio = parseFloat(el.sens.value);
  el.sensVal.textContent = CFG.thresholdRatio.toFixed(2);
  updateThreshold();
  paintRange(el.sens);
});
el.closure.addEventListener("input", () => {
  CFG.drowsyClosure = parseFloat(el.closure.value);
  el.closureVal.textContent = CFG.drowsyClosure.toFixed(1) + " s";
  paintRange(el.closure);
});

// Keyboard shortcuts: S start/stop, C recalibrate, R reset, M mute
window.addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target.closest && e.target.closest("input, textarea, select")) return;
  const k = e.key.toLowerCase();
  if (k === "s") toggleMonitor();
  else if (k === "c") recalibrate();
  else if (k === "r") resetCounters();
  else if (k === "m") toggleSound();
});

window.addEventListener("resize", drawWave);
window.addEventListener("pagehide", () => S.running && stop());

// init
paintRange(el.sens);
paintRange(el.closure);
refreshColors();
drawWave();

// =========================================================================
// Interactivity layer: toasts, ripples, tilt, ambient glow, scroll reveal
// =========================================================================
const canHover = matchMedia("(hover: hover) and (pointer: fine)").matches;

// ---- Toast ----
const toastEl = document.createElement("div");
toastEl.className = "toast";
toastEl.setAttribute("role", "status");
toastEl.setAttribute("aria-live", "polite");
document.body.appendChild(toastEl);
let toastTimer = 0;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.dataset.show = "true";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastEl.dataset.show = "false"), 2200);
}

// Toasts for switches (works for clicks and keyboard shortcuts alike)
const watchSwitch = (node, onMsg, offMsg) =>
  new MutationObserver(() => toast(node.getAttribute("aria-checked") === "true" ? onMsg : offMsg))
    .observe(node, { attributes: true, attributeFilter: ["aria-checked"] });
watchSwitch(el.rowMonitor, "Monitoring started", "Monitoring stopped");
watchSwitch(el.rowSound, "Alarm sound on", "Alarm sound muted");

// Calibration progress toasts
let prevState = M.status;
new MutationObserver(() => {
  const s = el.stage.dataset.state;
  if (s === "calibrating") toast("Calibrating. Look at the camera");
  else if (prevState === "calibrating" && s === "alert") toast("Calibrated. You look alert");
  prevState = s;
}).observe(el.stage, { attributes: true, attributeFilter: ["data-state"] });

// Reset / export feedback
const afterAction = (fn) => () => { if (S.running) toast(fn); };
el.rowReset.addEventListener("click", afterAction("Counters reset"));
el.rowCsv.addEventListener("click", () => { if (M.log.length) toast("CSV exported"); });
el.themeBtn.addEventListener("click", () => toast((root.dataset.theme || "dark") === "dark" ? "Dark theme" : "Light theme"));
window.addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || (e.target.closest && e.target.closest("input, textarea, select"))) return;
  if (e.key.toLowerCase() === "r" && S.running) toast("Counters reset");
});

// Blink counter tile pulses on every blink
const blinkTile = el.blinks.closest(".tile");
new MutationObserver(() => {
  if (el.blinks.textContent === "0") return;
  blinkTile.classList.remove("is-hot");
  void blinkTile.offsetWidth;
  blinkTile.classList.add("is-hot");
}).observe(el.blinks, { childList: true, characterData: true, subtree: true });

// ---- Ripple on buttons and rows ----
document.addEventListener("pointerdown", (e) => {
  if (reduceMotion) return;
  const host = e.target.closest(".row:not(:disabled), .cta, .chip-btn");
  if (!host) return;
  const r = host.getBoundingClientRect();
  const dot = document.createElement("span");
  dot.className = "ripple";
  dot.style.left = e.clientX - r.left + "px";
  dot.style.top = e.clientY - r.top + "px";
  dot.style.setProperty("--r", Math.ceil(Math.max(r.width, r.height) / 5));
  host.appendChild(dot);
  dot.addEventListener("animationend", () => dot.remove());
});

// ---- Scroll reveal with stagger ----
const revealEls = [...document.querySelectorAll(".reveal")];
revealEls.forEach((n, i) => {
  if (n.classList.contains("tile")) n.style.setProperty("--d", (i % 8) * 70 + "ms");
});
if ("IntersectionObserver" in window) {
  const rio = new IntersectionObserver(
    (entries) => entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); rio.unobserve(e.target); } }),
    { threshold: 0.12, rootMargin: "0px 0px -6% 0px" }
  );
  revealEls.forEach((n) => rio.observe(n));
} else {
  revealEls.forEach((n) => n.classList.add("in"));
}

// ---- Pointer effects (mouse/trackpad only) ----
if (canHover && !reduceMotion) {
  // Ambient glow follows the pointer
  let raf = 0, nx = 0, ny = 0;
  window.addEventListener("pointermove", (e) => {
    nx = e.clientX / innerWidth - 0.5;
    ny = e.clientY / innerHeight - 0.5;
    if (raf) return;
    raf = requestAnimationFrame(() => {
      root.style.setProperty("--px", nx.toFixed(3));
      root.style.setProperty("--py", ny.toFixed(3));
      raf = 0;
    });
  }, { passive: true });

  // Tiles: tilt towards the pointer + spotlight glow
  document.querySelectorAll(".tile").forEach((tile) => {
    tile.addEventListener("pointermove", (e) => {
      const r = tile.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width;
      const y = (e.clientY - r.top) / r.height;
      tile.style.setProperty("--mx", x * 100 + "%");
      tile.style.setProperty("--my", y * 100 + "%");
      tile.style.setProperty("--rx", ((0.5 - y) * 7).toFixed(2) + "deg");
      tile.style.setProperty("--ry", ((x - 0.5) * 7).toFixed(2) + "deg");
    });
    tile.addEventListener("pointerleave", () => {
      tile.style.setProperty("--rx", "0deg");
      tile.style.setProperty("--ry", "0deg");
    });
  });

  // Start button is slightly magnetic
  const mag = el.cta;
  mag.addEventListener("pointermove", (e) => {
    const r = mag.getBoundingClientRect();
    const dx = (e.clientX - (r.left + r.width / 2)) * 0.18;
    const dy = (e.clientY - (r.top + r.height / 2)) * 0.25;
    mag.style.translate = `${dx}px ${dy}px`;
  });
  mag.addEventListener("pointerleave", () => (mag.style.translate = ""));
}

// Re-draw the waveform once fonts/layout settle (colours depend on theme vars)
requestAnimationFrame(() => { refreshColors(); drawWave(); });
