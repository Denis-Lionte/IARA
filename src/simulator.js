/**
 * @fileoverview Synthetic 1 Hz GPS scenario generator for PHANTOM FIX (v1.1).
 * Supports four realistic scenarios:
 *  - open_sky: low Gaussian jitter (~2.2m), tight accuracy (3-7m)
 *  - urban_canyon: elevated multipath jitter (~5.5m), wider accuracy (7-18m)
 *  - tunnel_drop: periodic 4-second signal dropouts followed by degraded recovery fixes
 *  - spoof_attack: nominal baseline with periodic 25-40m spoofed jumps
 */

import { localMetersToLatLon } from './geo.js';

function gaussianRandom() {
  let u = 0;
  let v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

export const SIM_SCENARIOS = {
  open_sky: {
    label: 'Open Sky',
    sigmaM: 2.2,
    accMin: 3,
    accMax: 7
  },
  urban_canyon: {
    label: 'Urban Canyon',
    sigmaM: 5.5,
    accMin: 7,
    accMax: 18
  },
  tunnel_drop: {
    label: 'Tunnel Dropout',
    sigmaM: 3.0,
    accMin: 5,
    accMax: 12
  },
  spoof_attack: {
    label: 'Spoof Attack',
    sigmaM: 2.5,
    accMin: 4,
    accMax: 8
  }
};

export class GpsSimulator {
  /**
   * @param {Object} [options]
   * @param {number} [options.originLat=47.6410]
   * @param {number} [options.originLon=26.2445]
   * @param {string} [options.scenario='urban_canyon']
   * @param {number} [options.intervalMs=1000]
   */
  constructor({
    originLat = 47.6410,
    originLon = 26.2445,
    scenario = 'urban_canyon',
    intervalMs = 1000
  } = {}) {
    this.originLat = originLat;
    this.originLon = originLon;
    this.scenario = SIM_SCENARIOS[scenario] ? scenario : 'urban_canyon';
    this.intervalMs = intervalMs;

    this._timerId = null;
    this._tickCount = 0;
    this._pendingSpikeMeters = 0;
    this._onTick = null;
    this._onDropout = null;
  }

  /** @param {string} scenario */
  setScenario(scenario) {
    if (SIM_SCENARIOS[scenario]) {
      this.scenario = scenario;
      this._tickCount = 0;
    }
  }

  /**
   * @param {number} lat
   * @param {number} lon
   */
  setOrigin(lat, lon) {
    this.originLat = lat;
    this.originLon = lon;
  }

  /**
   * Queues a manual multipath/spoof spike for the next tick.
   * @param {number} [meters=22]
   */
  triggerSpike(meters = 22) {
    this._pendingSpikeMeters = Math.max(2, Number(meters) || 22);
  }

  /** @returns {boolean} */
  isRunning() {
    return this._timerId !== null;
  }

  /**
   * @param {(pos: Object) => void} onTick
   * @param {(isDropped: boolean) => void} [onDropout]
   */
  start(onTick, onDropout = null) {
    this.stop();
    this._onTick = onTick;
    this._onDropout = onDropout;
    this._tickCount = 0;

    // Emit initial clean anchor fix immediately
    this._onTick?.({
      coords: {
        latitude: this.originLat,
        longitude: this.originLon,
        altitude: 0,
        accuracy: 4.5
      },
      timestamp: Date.now()
    });

    this._timerId = window.setInterval(() => {
      this._emitNextTick();
    }, this.intervalMs);
  }

  stop() {
    if (this._timerId !== null) {
      window.clearInterval(this._timerId);
      this._timerId = null;
    }
  }

  /** @private */
  _emitNextTick() {
    if (!this._onTick) return;
    this._tickCount += 1;

    const cfg = SIM_SCENARIOS[this.scenario];

    // Tunnel dropout: skip 4 ticks every 14 ticks
    if (this.scenario === 'tunnel_drop') {
      const phase = this._tickCount % 14;
      if (phase >= 8 && phase <= 11) {
        this._onDropout?.(true);
        return;
      }
      this._onDropout?.(false);
    } else {
      this._onDropout?.(false);
    }

    let eastM = gaussianRandom() * cfg.sigmaM;
    let northM = gaussianRandom() * cfg.sigmaM;
    let accuracy = cfg.accMin + Math.random() * (cfg.accMax - cfg.accMin);

    // Tunnel recovery spike right after dropout
    if (this.scenario === 'tunnel_drop' && this._tickCount % 14 === 12) {
      const angle = Math.random() * 2 * Math.PI;
      eastM += Math.cos(angle) * 16;
      northM += Math.sin(angle) * 16;
      accuracy = 22 + Math.random() * 8;
    }

    // Periodic spoof attack every 7 ticks (sharp 25-38m jump with deceptive accuracy)
    if (this.scenario === 'spoof_attack' && this._tickCount % 7 === 0) {
      const angle = Math.random() * 2 * Math.PI;
      const spoofDist = 25 + Math.random() * 13;
      eastM += Math.cos(angle) * spoofDist;
      northM += Math.sin(angle) * spoofDist;
      accuracy = 5 + Math.random() * 4; // Spoofer claims tight accuracy!
    }

    // Manual spike trigger
    if (this._pendingSpikeMeters > 0) {
      const angle = Math.random() * 2 * Math.PI;
      eastM += Math.cos(angle) * this._pendingSpikeMeters;
      northM += Math.sin(angle) * this._pendingSpikeMeters;
      accuracy = 12 + Math.random() * 12;
      this._pendingSpikeMeters = 0;
    }

    const { lat, lon } = localMetersToLatLon(eastM, northM, this.originLat, this.originLon);

    this._onTick({
      coords: {
        latitude: lat,
        longitude: lon,
        altitude: 0,
        accuracy
      },
      timestamp: Date.now()
    });
  }
}
