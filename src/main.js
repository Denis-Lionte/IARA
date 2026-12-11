/**
 * @fileoverview Main application lifecycle, Time-Freeze state, sensor listeners,
 * and tactical HUD bindings for PHANTOM FIX (v1.1).
 */

import {
  latLonToLocalMeters,
  distance2D,
  circularStdDevDeg,
  normalizeAngleDeg
} from './geo.js';
import { MovingAverage2D, KalmanFilter2D, CircularEMA } from './filters.js';
import { GpsSimulator } from './simulator.js';
import { ARScene } from './arScene.js';
import { TelemetryAudio } from './audio.js';
import { DriftMinimap } from './minimap.js';
import { DriftLogger } from './logger.js';

const HEADING_JITTER_WINDOW = 30;

// DOM References
const launchOverlay = document.getElementById('launch-overlay');
const launchError = document.getElementById('launch-error');
const btnStartLive = document.getElementById('btn-start-live');
const btnStartSim = document.getElementById('btn-start-sim');
const hud = document.getElementById('hud');
const hudNotice = document.getElementById('hud-notice');

const modeBadge = document.getElementById('mode-badge');
const valSamples = document.getElementById('val-samples');
const valAccuracy = document.getElementById('val-accuracy');
const valHdgRaw = document.getElementById('val-hdg-raw');
const valHdgSmooth = document.getElementById('val-hdg-smooth');
const valHdgJitter = document.getElementById('val-hdg-jitter');
const btnFreeze = document.getElementById('btn-freeze');
const btnAudio = document.getElementById('btn-audio');

const valRawDrift = document.getElementById('val-raw-drift');
const valRawRmse = document.getElementById('val-raw-rmse');
const valSmaDrift = document.getElementById('val-sma-drift');
const valSmaRmse = document.getElementById('val-sma-rmse');
const valKalmanDrift = document.getElementById('val-kalman-drift');
const valKalmanRmse = document.getElementById('val-kalman-rmse');
const valGain = document.getElementById('val-gain');
const valGateRejects = document.getElementById('val-gate-rejects');
const valGateRate = document.getElementById('val-gate-rate');

const minimapWrapper = document.getElementById('minimap-wrapper');
const minimapCanvas = document.getElementById('minimap-canvas');

const btnRecord = document.getElementById('btn-record');
const recLabel = document.getElementById('rec-label');
const btnExport = document.getElementById('btn-export');
const btnOrigin = document.getElementById('btn-origin');
const btnSpike = document.getElementById('btn-spike');
const btnSettings = document.getElementById('btn-settings');

const settingsDrawer = document.getElementById('settings-drawer');
const btnCloseSettings = document.getElementById('btn-close-settings');
const chkRaw = document.getElementById('chk-raw');
const chkSma = document.getElementById('chk-sma');
const chkKalman = document.getElementById('chk-kalman');
const chkMinimap = document.getElementById('chk-minimap');
const chkGate = document.getElementById('chk-gate');
const sliderSma = document.getElementById('slider-sma');
const lblSmaVal = document.getElementById('lbl-sma-val');
const sliderKalman = document.getElementById('slider-kalman');
const lblKalmanVal = document.getElementById('lbl-kalman-val');
const sliderChi2 = document.getElementById('slider-chi2');
const lblChi2Val = document.getElementById('lbl-chi2-val');
const simScenarioRow = document.getElementById('sim-scenario-row');
const selectScenario = document.getElementById('select-scenario');
const btnSwitchMode = document.getElementById('btn-switch-mode');

// Core Modules
const smaFilter = new MovingAverage2D(5);
const kalmanFilter = new KalmanFilter2D({
  processNoiseQ: 0.5,
  gateEnabled: true,
  chi2Threshold: 9.21,
  maxConsecutiveRejects: 6
});
const headingFilter = new CircularEMA(0.2);
const simulator = new GpsSimulator({
  originLat: 47.6410,
  originLon: 26.2445,
  scenario: 'urban_canyon'
});
const audio = new TelemetryAudio();
const logger = new DriftLogger();
const minimap = new DriftMinimap(minimapCanvas);

let arScene = null;
let currentMode = 'sim';
let watchId = null;
let isFrozen = false;

let originLat = null;
let originLon = null;
let latestFix = null;

let latestHeadingRaw = null;
let latestHeadingSmooth = null;
const headingWindow = [];

function showLaunchError(msg) {
  launchError.textContent = msg;
  launchError.classList.remove('hidden');
}

function showHudNotice(msg) {
  if (!msg) {
    hudNotice.classList.add('hidden');
    return;
  }
  hudNotice.textContent = msg;
  hudNotice.classList.remove('hidden');
}

function handleDeviceOrientation(event) {
  if (isFrozen) return;

  let rawHdg = null;
  if (typeof event.webkitCompassHeading === 'number' && !Number.isNaN(event.webkitCompassHeading)) {
    rawHdg = normalizeAngleDeg(event.webkitCompassHeading);
  } else if (event.alpha !== null && event.alpha !== undefined) {
    rawHdg = normalizeAngleDeg(360 - event.alpha);
  }

  if (rawHdg === null) return;

  latestHeadingRaw = rawHdg;
  latestHeadingSmooth = headingFilter.update(rawHdg);

  headingWindow.push(rawHdg);
  if (headingWindow.length > HEADING_JITTER_WINDOW) {
    headingWindow.shift();
  }
  const jitterStd = circularStdDevDeg(headingWindow);

  valHdgRaw.textContent = Math.round(latestHeadingRaw);
  valHdgSmooth.textContent = Math.round(latestHeadingSmooth);
  valHdgJitter.textContent = jitterStd.toFixed(1);
}

function processPositionFix(position) {
  if (isFrozen) return;
  if (!position || !position.coords) return;

  const { latitude: lat, longitude: lon, accuracy } = position.coords;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

  const acc = Number.isFinite(accuracy) && accuracy > 0 ? accuracy : 10;
  latestFix = { lat, lon, accuracy: acc };

  if (originLat === null || originLon === null) {
    originLat = lat;
    originLon = lon;
  }

  const rawLocal = latLonToLocalMeters(lat, lon, originLat, originLon);
  const smaLocal = smaFilter.update(rawLocal.x, rawLocal.z);
  const kalmanRes = kalmanFilter.update(rawLocal.x, rawLocal.z, acc);
  const kalmanLocal = { x: kalmanRes.x, z: kalmanRes.z };

  const rawDrift = distance2D(rawLocal.x, rawLocal.z);
  const smaDrift = distance2D(smaLocal.x, smaLocal.z);
  const kalmanDrift = distance2D(kalmanLocal.x, kalmanLocal.z);

  logger.logSample({
    mode: currentMode,
    rawLat: lat,
    rawLon: lon,
    accuracy: acc,
    headingRaw: latestHeadingRaw,
    headingSmooth: latestHeadingSmooth,
    rawX: rawLocal.x,
    rawZ: rawLocal.z,
    smaX: smaLocal.x,
    smaZ: smaLocal.z,
    kalmanX: kalmanLocal.x,
    kalmanZ: kalmanLocal.z,
    rawDrift,
    smaDrift,
    kalmanDrift,
    mahalanobisD2: kalmanRes.mahalanobisD2,
    rejected: kalmanRes.rejected
  });

  arScene?.updatePositions({
    raw: rawLocal,
    sma: smaLocal,
    kalman: kalmanLocal,
    accuracy: acc,
    sigmaP: kalmanRes.sigmaP,
    rejected: kalmanRes.rejected
  });

  minimap.update({
    raw: rawLocal,
    sma: smaLocal,
    kalman: kalmanLocal,
    accuracy: acc,
    rejected: kalmanRes.rejected
  });

  if (kalmanRes.rejected) {
    audio.playRejectAlert();
  } else {
    audio.playFixTick();
  }

  const stats = logger.getStats();
  valSamples.textContent = stats.count;
  valAccuracy.textContent = Math.round(acc);

  valRawDrift.textContent = `${rawDrift.toFixed(1)} m`;
  valRawRmse.textContent = `${stats.raw.rmse.toFixed(2)} m`;

  valSmaDrift.textContent = `${smaDrift.toFixed(1)} m`;
  valSmaRmse.textContent = `${stats.sma.rmse.toFixed(2)} m`;

  valKalmanDrift.textContent = `${kalmanDrift.toFixed(1)} m`;
  valKalmanRmse.textContent = `${stats.kalman.rmse.toFixed(2)} m`;

  valGain.textContent = `${stats.stabilityGainPct.toFixed(1)}%`;
  valGateRejects.textContent = String(stats.rejectedCount);
  valGateRate.textContent = `${stats.rejectionRatePct.toFixed(0)}%`;

  btnExport.disabled = stats.recordedCount === 0;
}

function stopPositionSources() {
  if (watchId !== null && navigator.geolocation) {
    navigator.geolocation.clearWatch(watchId);
    watchId = null;
  }
  simulator.stop();
}

function resetOriginAndFilters() {
  if (latestFix) {
    originLat = latestFix.lat;
    originLon = latestFix.lon;
  } else {
    originLat = null;
    originLon = null;
  }
  smaFilter.reset();
  kalmanFilter.reset();
  logger.resetStats();
  minimap.reset();
  arScene?.resetTrails();

  valSamples.textContent = '0';
  valRawDrift.textContent = '-- m';
  valRawRmse.textContent = '-- m';
  valSmaDrift.textContent = '-- m';
  valSmaRmse.textContent = '-- m';
  valKalmanDrift.textContent = '-- m';
  valKalmanRmse.textContent = '-- m';
  valGain.textContent = '0.0%';
  valGateRejects.textContent = '0';
  valGateRate.textContent = '0%';
}

function startLiveGps() {
  stopPositionSources();
  currentMode = 'live';
  updateModeUI();

  if (!window.isSecureContext && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
    showHudNotice('Live GPS & camera require HTTPS.');
  } else {
    showHudNotice('Acquiring GPS fix...');
  }

  if (!navigator.geolocation) {
    showHudNotice('Geolocation API not supported.');
    return;
  }

  watchId = navigator.geolocation.watchPosition(
    (pos) => {
      showHudNotice('');
      processPositionFix(pos);
    },
    (err) => {
      showHudNotice(`GPS Error (${err.code}): ${err.message}`);
    },
    {
      enableHighAccuracy: true,
      maximumAge: 0,
      timeout: 10000
    }
  );
}

function startSimMode() {
  stopPositionSources();
  currentMode = 'sim';
  updateModeUI();
  showHudNotice('');

  simulator.start(
    (pos) => {
      processPositionFix(pos);
    },
    (isDropped) => {
      if (isDropped && !isFrozen) {
        showHudNotice('SIGNAL DROPOUT (Tunnel) — Kalman covariance inflating');
      } else {
        showHudNotice('');
      }
    }
  );
}

function updateModeUI() {
  if (currentMode === 'live') {
    modeBadge.textContent = 'LIVE';
    modeBadge.className = 'mode-badge mode-live';
    btnSpike.classList.add('hidden');
    simScenarioRow.classList.add('hidden');
    btnSwitchMode.textContent = 'Switch to Indoor Sim Mode';
  } else {
    modeBadge.textContent = 'SIM';
    modeBadge.className = 'mode-badge mode-sim';
    btnSpike.classList.remove('hidden');
    simScenarioRow.classList.remove('hidden');
    btnSwitchMode.textContent = 'Switch to Live GPS Mode';
  }
}

async function requestOrientationPermissionIfNeeded() {
  if (
    typeof DeviceOrientationEvent !== 'undefined' &&
    typeof DeviceOrientationEvent.requestPermission === 'function'
  ) {
    try {
      const result = await DeviceOrientationEvent.requestPermission();
      if (result !== 'granted') {
        showHudNotice('Motion permission denied; drag screen to pan.');
      }
    } catch {
      showHudNotice('Compass unavailable; drag screen to pan.');
    }
  }
}

async function launchApp(mode) {
  launchError.classList.add('hidden');

  if (mode === 'live' && !window.isSecureContext && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
    showLaunchError('Live GPS Mode requires HTTPS on mobile browsers. Open over HTTPS or launch Indoor Sim Mode.');
    return;
  }

  // Must run directly inside click handler for iOS Safari
  await requestOrientationPermissionIfNeeded();

  window.addEventListener('deviceorientation', handleDeviceOrientation);

  arScene = new ARScene({
    anchorDistanceM: 20,
    onStatus: ({ webcamOk, message }) => {
      if (!webcamOk && message) {
        showHudNotice(message);
      }
    }
  });

  arScene.mount(document.body);
  arScene.startOrientationControls();
  await arScene.startWebcam();

  launchOverlay.classList.add('hidden');
  hud.classList.remove('hidden');

  if (mode === 'live') {
    startLiveGps();
  } else {
    startSimMode();
  }
}

// Launch Buttons
btnStartLive.addEventListener('click', () => {
  launchApp('live').catch((err) => {
    showLaunchError(err?.message || 'Failed to initialize Live GPS Mode.');
  });
});

btnStartSim.addEventListener('click', () => {
  launchApp('sim').catch((err) => {
    showLaunchError(err?.message || 'Failed to initialize Indoor Sim Mode.');
  });
});

// Top Tactical Controls
btnFreeze.addEventListener('click', () => {
  isFrozen = !isFrozen;
  btnFreeze.classList.toggle('active-freeze', isFrozen);
  btnFreeze.textContent = isFrozen ? 'FROZEN' : 'FREEZE';
  showHudNotice(isFrozen ? 'TIME-FREEZE ACTIVE — Drag/rotate to inspect 3D trails' : '');
});

btnAudio.addEventListener('click', () => {
  const muted = audio.toggleMute();
  btnAudio.classList.toggle('active-audio', !muted);
  btnAudio.textContent = muted ? 'AUDIO: OFF' : 'AUDIO: ON';
});

// Bottom Controls
btnRecord.addEventListener('click', () => {
  if (logger.isRecording) {
    logger.stopRecording();
    btnRecord.classList.remove('btn-recording');
    recLabel.textContent = 'Record';
  } else {
    logger.startRecording();
    btnRecord.classList.add('btn-recording');
    recLabel.textContent = 'Stop';
  }
});

btnExport.addEventListener('click', () => {
  logger.exportCsv();
});

btnOrigin.addEventListener('click', () => {
  audio.playReanchor();
  resetOriginAndFilters();
  if (latestFix && !isFrozen) {
    processPositionFix({
      coords: {
        latitude: latestFix.lat,
        longitude: latestFix.lon,
        accuracy: latestFix.accuracy
      }
    });
  }
});

btnSpike.addEventListener('click', () => {
  simulator.triggerSpike(22);
});

// Settings Drawer
btnSettings.addEventListener('click', () => {
  const isHidden = settingsDrawer.classList.toggle('hidden');
  btnSettings.setAttribute('aria-expanded', String(!isHidden));
});

btnCloseSettings.addEventListener('click', () => {
  settingsDrawer.classList.add('hidden');
  btnSettings.setAttribute('aria-expanded', 'false');
});

chkRaw.addEventListener('change', (e) => {
  const visible = e.target.checked;
  arScene?.setMarkerVisibility('raw', visible);
  minimap.setVisibility('raw', visible);
});

chkSma.addEventListener('change', (e) => {
  const visible = e.target.checked;
  arScene?.setMarkerVisibility('sma', visible);
  minimap.setVisibility('sma', visible);
});

chkKalman.addEventListener('change', (e) => {
  const visible = e.target.checked;
  arScene?.setMarkerVisibility('kalman', visible);
  minimap.setVisibility('kalman', visible);
});

chkMinimap.addEventListener('change', (e) => {
  minimapWrapper.classList.toggle('hidden', !e.target.checked);
});

chkGate.addEventListener('change', (e) => {
  kalmanFilter.setGateEnabled(e.target.checked);
});

sliderSma.addEventListener('input', (e) => {
  const val = Number(e.target.value);
  lblSmaVal.textContent = String(val);
  smaFilter.setWindowSize(val);
});

sliderKalman.addEventListener('input', (e) => {
  const val = Number(e.target.value);
  lblKalmanVal.textContent = val.toFixed(2);
  kalmanFilter.setProcessNoise(val);
});

sliderChi2.addEventListener('input', (e) => {
  const val = Number(e.target.value);
  lblChi2Val.textContent = val.toFixed(2);
  kalmanFilter.setChi2Threshold(val);
});

selectScenario.addEventListener('change', (e) => {
  simulator.setScenario(e.target.value);
  resetOriginAndFilters();
});

btnSwitchMode.addEventListener('click', () => {
  originLat = null;
  originLon = null;
  latestFix = null;
  resetOriginAndFilters();

  if (currentMode === 'sim') {
    startLiveGps();
  } else {
    startSimMode();
  }
});

window.addEventListener('beforeunload', () => {
  stopPositionSources();
  window.removeEventListener('deviceorientation', handleDeviceOrientation);
  minimap.dispose();
  audio.dispose();
  arScene?.dispose();
});
