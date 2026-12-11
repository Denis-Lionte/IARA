/**
 * @fileoverview Main application wiring, sensor listeners, state loop, and HUD bindings
 * for GPS Drift & Smoothing Visualizer.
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

const valRawDrift = document.getElementById('val-raw-drift');
const valRawRmse = document.getElementById('val-raw-rmse');
const valSmaDrift = document.getElementById('val-sma-drift');
const valSmaRmse = document.getElementById('val-sma-rmse');
const valKalmanDrift = document.getElementById('val-kalman-drift');
const valKalmanRmse = document.getElementById('val-kalman-rmse');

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
const sliderSma = document.getElementById('slider-sma');
const lblSmaVal = document.getElementById('lbl-sma-val');
const sliderKalman = document.getElementById('slider-kalman');
const lblKalmanVal = document.getElementById('lbl-kalman-val');
const btnSwitchMode = document.getElementById('btn-switch-mode');

// Core Modules
const smaFilter = new MovingAverage2D(5);
const kalmanFilter = new KalmanFilter2D({ processNoiseQ: 0.5 });
const headingFilter = new CircularEMA(0.2);
const simulator = new GpsSimulator({ originLat: 47.6410, originLon: 26.2445 });
const logger = new DriftLogger();
const minimap = new DriftMinimap(minimapCanvas);

let arScene = null;
let currentMode = 'sim'; // 'live' | 'sim'
let watchId = null;

// Reference origin & latest fix state
let originLat = null;
let originLon = null;
let latestFix = null; // { lat, lon, accuracy }

// Heading state
let latestHeadingRaw = null;
let latestHeadingSmooth = null;
const headingWindow = [];

/**
 * Displays an inline error on the launch overlay (never uses alert).
 * @param {string} msg
 */
function showLaunchError(msg) {
  launchError.textContent = msg;
  launchError.classList.remove('hidden');
}

/**
 * Displays a non-blocking notice banner in the HUD.
 * @param {string} msg
 */
function showHudNotice(msg) {
  if (!msg) {
    hudNotice.classList.add('hidden');
    return;
  }
  hudNotice.textContent = msg;
  hudNotice.classList.remove('hidden');
}

/**
 * Updates heading telemetry UI from a DeviceOrientationEvent.
 * @param {DeviceOrientationEvent} event
 */
function handleDeviceOrientation(event) {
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

/**
 * Processes a single incoming GeolocationPosition (from Live GPS or Simulator).
 * @param {GeolocationPosition | { coords: Object }} position
 */
function processPositionFix(position) {
  if (!position || !position.coords) return;

  const { latitude: lat, longitude: lon, accuracy } = position.coords;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

  const acc = Number.isFinite(accuracy) && accuracy > 0 ? accuracy : 10;
  latestFix = { lat, lon, accuracy: acc };

  // Lock first valid fix as local tangent-plane origin (0, 0)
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
    kalmanDrift
  });

  // Update 3D AR Scene & 2D Mini-Map
  arScene?.updatePositions({
    raw: rawLocal,
    sma: smaLocal,
    kalman: kalmanLocal,
    accuracy: acc
  });

  minimap.update({
    raw: rawLocal,
    sma: smaLocal,
    kalman: kalmanLocal,
    accuracy: acc
  });

  // Update HUD Readouts
  const stats = logger.getStats();
  valSamples.textContent = stats.count;
  valAccuracy.textContent = Math.round(acc);

  valRawDrift.textContent = `${rawDrift.toFixed(1)} m`;
  valRawRmse.textContent = `${stats.raw.rmse.toFixed(2)} m`;

  valSmaDrift.textContent = `${smaDrift.toFixed(1)} m`;
  valSmaRmse.textContent = `${stats.sma.rmse.toFixed(2)} m`;

  valKalmanDrift.textContent = `${kalmanDrift.toFixed(1)} m`;
  valKalmanRmse.textContent = `${stats.kalman.rmse.toFixed(2)} m`;

  btnExport.disabled = stats.recordedCount === 0;
}

/**
 * Stops any active GPS source (live watchPosition or simulator).
 */
function stopPositionSources() {
  if (watchId !== null && navigator.geolocation) {
    navigator.geolocation.clearWatch(watchId);
    watchId = null;
  }
  simulator.stop();
}

/**
 * Resets origin, filters, stats, and minimap trails.
 */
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

  valSamples.textContent = '0';
  valRawDrift.textContent = '-- m';
  valRawRmse.textContent = '-- m';
  valSmaDrift.textContent = '-- m';
  valSmaRmse.textContent = '-- m';
  valKalmanDrift.textContent = '-- m';
  valKalmanRmse.textContent = '-- m';
}

/**
 * Starts Live GPS Geolocation watch.
 */
function startLiveGps() {
  stopPositionSources();
  currentMode = 'live';
  updateModeUI();

  if (!window.isSecureContext && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
    showHudNotice('Live GPS & camera require HTTPS. Switching to HTTPS or Sim Mode is recommended.');
  } else {
    showHudNotice('Waiting for GPS satellite fix...');
  }

  if (!navigator.geolocation) {
    showHudNotice('Geolocation API is not supported by this browser.');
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

/**
 * Starts 1 Hz Indoor Simulation Mode.
 */
function startSimMode() {
  stopPositionSources();
  currentMode = 'sim';
  updateModeUI();
  showHudNotice('');

  simulator.start((pos) => {
    processPositionFix(pos);
  });
}

/**
 * Syncs mode badge, Spike button visibility, and switch-mode button label.
 */
function updateModeUI() {
  if (currentMode === 'live') {
    modeBadge.textContent = 'LIVE';
    modeBadge.className = 'mode-badge mode-live';
    btnSpike.classList.add('hidden');
    btnSwitchMode.textContent = 'Switch to Indoor Sim Mode';
  } else {
    modeBadge.textContent = 'SIM';
    modeBadge.className = 'mode-badge mode-sim';
    btnSpike.classList.remove('hidden');
    btnSwitchMode.textContent = 'Switch to Live GPS Mode';
  }
}

/**
 * Requests iOS DeviceOrientation permission if required (must be called directly in click handler).
 * @returns {Promise<void>}
 */
async function requestOrientationPermissionIfNeeded() {
  if (
    typeof DeviceOrientationEvent !== 'undefined' &&
    typeof DeviceOrientationEvent.requestPermission === 'function'
  ) {
    try {
      const result = await DeviceOrientationEvent.requestPermission();
      if (result !== 'granted') {
        showHudNotice('Motion/compass permission denied; drag screen to look around.');
      }
    } catch (err) {
      showHudNotice('Compass permission unavailable; drag screen to look around.');
    }
  }
}

/**
 * Initializes the AR scene, permissions, and selected positioning mode.
 * @param {'live' | 'sim'} mode
 */
async function launchApp(mode) {
  launchError.classList.add('hidden');

  if (mode === 'live' && !window.isSecureContext && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
    showLaunchError('Live GPS Mode requires HTTPS on mobile browsers. Open this site over HTTPS or use Indoor Sim Mode.');
    return;
  }

  // Must run directly inside user click gesture for iOS Safari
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
  resetOriginAndFilters();
  if (latestFix) {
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
  simulator.triggerSpike(15);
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
  arScene?.dispose();
});
