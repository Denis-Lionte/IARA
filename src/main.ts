/**
 * @fileoverview Main entry point for the AR Pipetting & Mixing Trainer.
 * Coordinates webcam + MediaPipe HandLandmarker (with Mouse/Keyboard fallback),
 * LabScene 3D rendering, LabSimulation state machine, Web Audio, and DebugOverlay.
 */

import { LabAudio } from './audio.ts';
import { DebugOverlay } from './debugOverlay.ts';
import { HandTracker, type HandTrackingFrame } from './handTracker.ts';
import { LabSimulation, type ContainerId, type LabEvent } from './labState.ts';
import { LabScene } from './scene.ts';

const videoEl = document.getElementById('webcam-video') as HTMLVideoElement;
const threeCanvas = document.getElementById('three-canvas') as HTMLCanvasElement;
const debugCanvas = document.getElementById('debug-canvas') as HTMLCanvasElement;
const debugPanel = document.getElementById('debug-panel') as HTMLElement;

const hudScore = document.getElementById('hud-score') as HTMLElement;
const hudGoal = document.getElementById('hud-goal') as HTMLElement;
const swatchTarget = document.getElementById('swatch-target') as HTMLElement;
const swatchCurrent = document.getElementById('swatch-current') as HTMLElement;
const hudPipette = document.getElementById('hud-pipette') as HTMLElement;
const hudChecklist = document.getElementById('hud-checklist') as HTMLElement;

const btnNewChallenge = document.getElementById('btn-new-challenge') as HTMLButtonElement;
const btnReset = document.getElementById('btn-reset') as HTMLButtonElement;
const btnInputMode = document.getElementById('btn-input-mode') as HTMLButtonElement;
const btnDebug = document.getElementById('btn-debug') as HTMLButtonElement;

const toastEl = document.getElementById('toast') as HTMLElement;
const completeBanner = document.getElementById('complete-banner') as HTMLElement;
const completeSummary = document.getElementById('complete-summary') as HTMLElement;
const btnNextChallenge = document.getElementById('btn-next-challenge') as HTMLButtonElement;
const controlsHint = document.getElementById('controls-hint') as HTMLElement;

const dwellRing = document.getElementById('dwell-ring') as unknown as SVGSVGElement;
const dwellProgress = document.getElementById('dwell-progress') as unknown as SVGCircleElement;

const labelEls: Record<string, HTMLElement> = {
  tipBox: document.getElementById('lbl-tipBox') as HTMLElement,
  blue: document.getElementById('lbl-blue') as HTMLElement,
  yellow: document.getElementById('lbl-yellow') as HTMLElement,
  clear: document.getElementById('lbl-clear') as HTMLElement,
  target: document.getElementById('lbl-target') as HTMLElement,
  waste: document.getElementById('lbl-waste') as HTMLElement
};

const lab = new LabSimulation();
const audio = new LabAudio();
const scene = new LabScene(threeCanvas);
const tracker = new HandTracker();
const debugOverlay = new DebugOverlay(debugCanvas, debugPanel);

// Input state
let inputMode: 'webcam' | 'mouse' = 'mouse';
let webcamStream: MediaStream | null = null;
let handTrackerReady = false;

// Mouse fallback state
let mouseNormX = 0.5;
let mouseNormY = 0.45;
let mousePinched = false;
let prevPrimaryPinch = false;
let prevEjectPinch = false;

// Waste bin 1.0s dwell state
let wasteDwellSec = 0;
const DWELL_EJECT_SEC = 1.0;

// FPS & Toast timers
let toastTimer: number | null = null;
let lastFrameMs = performance.now();
let fpsSmooth = 60;

function showToast(msg: string, isError = false): void {
  toastEl.textContent = msg;
  toastEl.classList.toggle('error', isError);
  toastEl.classList.remove('hidden');
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.classList.add('hidden');
  }, 2000);
}

function handleLabEvents(events: LabEvent[]): void {
  for (const ev of events) {
    switch (ev.type) {
      case 'tip_attach':
        audio.playTipAttach();
        showToast('Sterile tip attached');
        break;
      case 'tip_eject':
        audio.playEject();
        scene.spawnEjectedTip();
        showToast('Tip ejected');
        break;
      case 'aspirate':
        audio.playAspirate();
        break;
      case 'dispense':
        audio.playDispense();
        scene.spawnParticles('droplet', scene.getTipWorldPosition(), { r: ev.r, g: ev.g, b: ev.b });
        break;
      case 'air_bubbles':
        audio.playError();
        scene.spawnParticles('bubble', scene.getTipWorldPosition());
        showToast(ev.message, true);
        break;
      case 'contaminate':
        audio.playError();
        scene.spawnParticles('smoke', scene.getTipWorldPosition());
        showToast(ev.message, true);
        break;
      case 'too_deep_warning':
        showToast(ev.message, false);
        break;
      case 'error':
        audio.playError();
        showToast(ev.message, true);
        break;
      case 'challenge_complete':
        audio.playSuccess();
        completeSummary.textContent = `Color Match Accuracy: ${ev.accuracyPct}% (+${ev.bonus} pts)`;
        completeBanner.classList.remove('hidden');
        break;
    }
  }
}

function updateHud(): void {
  hudScore.textContent = String(lab.score);
  hudGoal.textContent = lab.challenge.description;
  swatchTarget.style.backgroundColor = `rgb(${lab.challenge.targetR}, ${lab.challenge.targetG}, ${lab.challenge.targetB})`;

  const tgt = lab.containers.target;
  swatchCurrent.style.backgroundColor =
    tgt.volume > 0 ? `rgb(${tgt.r}, ${tgt.g}, ${tgt.b})` : 'transparent';

  hudPipette.textContent = lab.loaded
    ? `Tip: LOADED (${lab.loaded.volume}µL)`
    : `Tip: ${lab.pipetteState}`;

  hudChecklist.innerHTML = lab.challenge.steps
    .map((s) => {
      const done = s.completedUnits >= s.units;
      return `<span class="check-step ${done ? 'done' : ''}">${s.label} (${s.completedUnits}/${s.units})</span>`;
    })
    .join('');

  // Update projected world-space labels
  const projections = scene.getLabelProjections();
  for (const p of projections) {
    const el = labelEls[p.id];
    if (!el) continue;
    el.classList.toggle('hidden', !p.visible);
    el.style.left = `${p.screenX}px`;
    el.style.top = `${p.screenY}px`;

    if (p.id === 'blue' || p.id === 'yellow' || p.id === 'clear' || p.id === 'target') {
      const st = lab.containers[p.id as ContainerId];
      const volEl = el.querySelector('.wl-vol');
      const badgeEl = el.querySelector('.wl-badge');
      if (volEl) volEl.textContent = `${st.volume} / ${st.maxVolume} µL`;
      if (badgeEl) badgeEl.classList.toggle('hidden', !st.contaminated);
    }
  }
}

async function enableWebcamMode(): Promise<void> {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showToast('Webcam API unavailable — using Mouse Fallback', true);
    setMouseMode();
    return;
  }

  try {
    webcamStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false
    });
    videoEl.srcObject = webcamStream;
    await videoEl.play();

    if (!handTrackerReady) {
      showToast('Loading MediaPipe HandLandmarker...');
      await tracker.init();
      handTrackerReady = true;
    }

    inputMode = 'webcam';
    btnInputMode.textContent = 'Input: Webcam';
    btnInputMode.classList.add('active');
    controlsHint.textContent =
      'Webcam Mode: Pinch Thumb+Index to Aspirate/Dispense • Pinch Thumb+Middle or Dwell over Bin to Eject • D = Debug';
    showToast(`Hand tracking ready (${tracker.delegateUsed})`);
  } catch {
    showToast('Webcam unavailable or denied — Mouse Fallback active', true);
    setMouseMode();
  }
}

function setMouseMode(): void {
  if (webcamStream) {
    webcamStream.getTracks().forEach((t) => t.stop());
    webcamStream = null;
  }
  videoEl.srcObject = null;
  inputMode = 'mouse';
  btnInputMode.textContent = 'Input: Mouse';
  btnInputMode.classList.remove('active');
  controlsHint.textContent =
    'Mouse Mode: Move cursor • Left Click / Space = Pinch Plunger • E = Eject Tip • D = Debug';
}

// Mouse & Keyboard Fallback Listeners
window.addEventListener('pointermove', (e) => {
  if (inputMode !== 'mouse') return;
  mouseNormX = e.clientX / Math.max(1, window.innerWidth);
  mouseNormY = e.clientY / Math.max(1, window.innerHeight);
});

window.addEventListener('pointerdown', (e) => {
  audio.unlock();
  if (inputMode !== 'mouse') return;
  if ((e.target as HTMLElement).closest('button')) return;
  if (e.button === 0) mousePinched = true;
});

window.addEventListener('pointerup', () => {
  if (inputMode !== 'mouse') return;
  mousePinched = false;
});

window.addEventListener('keydown', (e) => {
  audio.unlock();
  if (e.code === 'Space' && inputMode === 'mouse') {
    e.preventDefault();
    mousePinched = true;
  } else if (e.key === 'e' || e.key === 'E') {
    const hit = scene.evaluateZoneHit(lab.containers);
    handleLabEvents(lab.ejectTip(hit.zone === 'WASTE_BIN'));
  } else if (e.key === 'd' || e.key === 'D') {
    const on = debugOverlay.toggle();
    scene.setDebugVisible(on);
    btnDebug.classList.toggle('active', on);
  }
});

window.addEventListener('keyup', (e) => {
  if (e.code === 'Space' && inputMode === 'mouse') {
    mousePinched = false;
  }
});

// HUD Button Listeners
btnNewChallenge.addEventListener('click', () => {
  audio.unlock();
  completeBanner.classList.add('hidden');
  lab.newChallenge();
  updateHud();
});

btnNextChallenge.addEventListener('click', () => {
  audio.unlock();
  completeBanner.classList.add('hidden');
  lab.newChallenge();
  updateHud();
});

btnReset.addEventListener('click', () => {
  audio.unlock();
  completeBanner.classList.add('hidden');
  lab.resetLab(false);
  updateHud();
});

btnInputMode.addEventListener('click', () => {
  audio.unlock();
  if (inputMode === 'mouse') {
    enableWebcamMode().catch(() => setMouseMode());
  } else {
    setMouseMode();
  }
});

btnDebug.addEventListener('click', () => {
  audio.unlock();
  const on = debugOverlay.toggle();
  scene.setDebugVisible(on);
  btnDebug.classList.toggle('active', on);
});

window.addEventListener('resize', () => {
  scene.resize(window.innerWidth, window.innerHeight);
  debugOverlay.resize(window.innerWidth, window.innerHeight);
});

// Main Animation & Simulation Loop
function tick(nowMs: number): void {
  requestAnimationFrame(tick);
  const dt = Math.min(0.1, (nowMs - lastFrameMs) / 1000);
  lastFrameMs = nowMs;
  if (dt > 0) {
    fpsSmooth = fpsSmooth * 0.9 + (1 / dt) * 0.1;
  }

  let frame: HandTrackingFrame = {
    detected: false,
    normX: mouseNormX,
    normY: mouseNormY,
    pinchDistance: mousePinched ? 0.02 : 0.1,
    isPinched: mousePinched,
    ejectPinchDistance: 0.1,
    isEjectPinched: false,
    landmarks: null
  };

  if (inputMode === 'webcam' && handTrackerReady) {
    frame = tracker.detect(videoEl, nowMs);
  }

  const worldPos = scene.screenNormToWorld(frame.normX, frame.normY);
  scene.setPipetteTarget(worldPos, frame.isPinched);

  const zoneHit = scene.evaluateZoneHit(lab.containers);
  handleLabEvents(lab.evaluateHover(zoneHit));

  // Primary pinch edge detection (engage = dispense, release = aspirate)
  if (frame.isPinched && !prevPrimaryPinch) {
    handleLabEvents(lab.handlePinchEngage(zoneHit));
  } else if (!frame.isPinched && prevPrimaryPinch) {
    handleLabEvents(lab.handlePinchRelease(zoneHit));
  }
  prevPrimaryPinch = frame.isPinched;

  // Secondary pinch eject (thumb 4 <-> middle 12)
  if (frame.isEjectPinched && !prevEjectPinch) {
    handleLabEvents(lab.ejectTip(zoneHit.zone === 'WASTE_BIN'));
  }
  prevEjectPinch = frame.isEjectPinched;

  // 1.0s Waste Bin dwell ejection
  if (zoneHit.zone === 'WASTE_BIN' && lab.pipetteState !== 'NO_TIP') {
    wasteDwellSec += dt;
    const pct = Math.min(1, wasteDwellSec / DWELL_EJECT_SEC);
    dwellRing.classList.remove('hidden');
    dwellRing.style.left = `${frame.normX * window.innerWidth}px`;
    dwellRing.style.top = `${frame.normY * window.innerHeight}px`;
    dwellProgress.style.strokeDashoffset = String(113.1 * (1 - pct));

    if (wasteDwellSec >= DWELL_EJECT_SEC) {
      wasteDwellSec = 0;
      dwellRing.classList.add('hidden');
      handleLabEvents(lab.ejectTip(true));
    }
  } else {
    wasteDwellSec = 0;
    dwellRing.classList.add('hidden');
  }

  scene.syncState(lab.containers, lab.pipetteState, lab.loaded, lab.isTooDeep, lab.challenge);
  scene.updateAndRender(dt);
  updateHud();

  debugOverlay.render(frame.landmarks, {
    fps: fpsSmooth,
    trackingStatus: inputMode === 'webcam' ? tracker.statusText : 'Mouse Fallback',
    inputMode,
    pinchDistance: frame.pinchDistance,
    isPinched: frame.isPinched,
    pipetteState: lab.pipetteState,
    loaded: lab.loaded,
    zoneHit
  });
}

// Start in Mouse Fallback immediately, or attempt webcam if user clicks Input: Webcam
updateHud();
requestAnimationFrame(tick);
