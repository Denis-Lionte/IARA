/**
 * @fileoverview Synthetic 1 Hz GPS generator for indoor desk demos.
 * Combines Box-Muller Gaussian jitter with realistic accuracy fluctuations
 * and an on-demand multipath spike injector.
 */

import { localMetersToLatLon } from './geo.js';

/**
 * Generates a standard normal random variate N(0, 1) using the Box-Muller transform.
 *
 * @returns {number}
 */
function gaussianRandom() {
  let u = 0;
  let v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

export class GpsSimulator {
  /**
   * @param {Object} [options]
   * @param {number} [options.originLat=47.6410] - Base latitude for synthetic fixes.
   * @param {number} [options.originLon=26.2445] - Base longitude for synthetic fixes.
   * @param {number} [options.sigmaMeters=4.0] - Standard deviation of Gaussian drift (m).
   * @param {number} [options.intervalMs=1000] - Emission interval in milliseconds (1 Hz).
   */
  constructor({
    originLat = 47.6410,
    originLon = 26.2445,
    sigmaMeters = 4.0,
    intervalMs = 1000
  } = {}) {
    this.originLat = originLat;
    this.originLon = originLon;
    this.sigmaMeters = sigmaMeters;
    this.intervalMs = intervalMs;

    this._timerId = null;
    this._pendingSpikeMeters = 0;
    this._onTick = null;
  }

  /**
   * Updates the base coordinate around which synthetic fixes are generated.
   *
   * @param {number} lat
   * @param {number} lon
   */
  setOrigin(lat, lon) {
    this.originLat = lat;
    this.originLon = lon;
  }

  /**
   * Queues a synthetic multipath jump for the next emitted tick.
   *
   * @param {number} [meters=15] - Magnitude of the jump in meters.
   */
  triggerSpike(meters = 15) {
    this._pendingSpikeMeters = Math.max(1, Number(meters) || 15);
  }

  /**
   * Returns true if the simulator timer is active.
   *
   * @returns {boolean}
   */
  isRunning() {
    return this._timerId !== null;
  }

  /**
   * Starts emitting synthetic GeolocationPosition-like objects at 1 Hz.
   * Emits an initial clean-ish fix immediately so the origin locks right away.
   *
   * @param {(pos: { coords: { latitude: number, longitude: number, altitude: number, accuracy: number }, timestamp: number }) => void} onTick
   */
  start(onTick) {
    this.stop();
    this._onTick = onTick;

    // Emit initial anchor fix immediately at (originLat, originLon) with nominal accuracy
    if (this._onTick) {
      this._onTick({
        coords: {
          latitude: this.originLat,
          longitude: this.originLon,
          altitude: 0,
          accuracy: 5.0
        },
        timestamp: Date.now()
      });
    }

    this._timerId = window.setInterval(() => {
      this._emitNextTick();
    }, this.intervalMs);
  }

  /**
   * Stops the simulation loop.
   */
  stop() {
    if (this._timerId !== null) {
      window.clearInterval(this._timerId);
      this._timerId = null;
    }
  }

  /**
   * Computes and emits one synthetic GPS tick.
   * @private
   */
  _emitNextTick() {
    if (!this._onTick) return;

    let eastM = gaussianRandom() * this.sigmaMeters;
    let northM = gaussianRandom() * this.sigmaMeters;
    let accuracy = 4 + Math.random() * 8; // 4 to 12 m nominal

    if (this._pendingSpikeMeters > 0) {
      const angle = Math.random() * 2 * Math.PI;
      eastM += Math.cos(angle) * this._pendingSpikeMeters;
      northM += Math.sin(angle) * this._pendingSpikeMeters;
      accuracy = 20 + Math.random() * 10; // 20 to 30 m degraded accuracy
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
