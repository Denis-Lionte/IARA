/**
 * @fileoverview Lightweight real-time smoothing filters for 2D GPS coordinates
 * and circular compass headings.
 */

import { normalizeAngleDeg } from './geo.js';

/**
 * 2D Simple Moving Average (SMA) over local tangent-plane coordinates (x, z).
 * Computes the arithmetic mean of the most recent N samples.
 */
export class MovingAverage2D {
  /**
   * @param {number} [windowSize=5] - Number of recent samples to average.
   */
  constructor(windowSize = 5) {
    this.windowSize = Math.max(1, Math.round(windowSize));
    /** @type {Array<{ x: number, z: number }>} */
    this.buffer = [];
  }

  /**
   * Updates the sliding window size and trims older samples if necessary.
   *
   * @param {number} n - New window size (>= 1).
   */
  setWindowSize(n) {
    this.windowSize = Math.max(1, Math.round(n));
    while (this.buffer.length > this.windowSize) {
      this.buffer.shift();
    }
  }

  /**
   * Clears all buffered samples.
   */
  reset() {
    this.buffer.length = 0;
  }

  /**
   * Pushes a new (x, z) sample and returns the smoothed position.
   *
   * @param {number} x - Local East coordinate in meters.
   * @param {number} z - Local North coordinate in meters.
   * @returns {{ x: number, z: number }} Smoothed (x, z) in meters.
   */
  update(x, z) {
    this.buffer.push({ x, z });
    if (this.buffer.length > this.windowSize) {
      this.buffer.shift();
    }

    let sumX = 0;
    let sumZ = 0;
    const len = this.buffer.length;
    for (let i = 0; i < len; i++) {
      sumX += this.buffer[i].x;
      sumZ += this.buffer[i].z;
    }

    return {
      x: sumX / len,
      z: sumZ / len
    };
  }
}

/**
 * Lightweight diagonal-covariance 2D Kalman Filter for stationary/low-velocity GPS smoothing.
 *
 * State model (constant position):
 *   x_k = x_{k-1} + w_k,   w_k ~ N(0, Q)
 *   z_k = z_{k-1} + v_k,   v_k ~ N(0, R_k)
 *
 * Measurement variance R_k is dynamically weighted by the device's reported
 * horizontal accuracy (sigma = max(1, accuracy)):
 *   R_k = sigma^2
 * This causes low-accuracy multipath spikes to produce a small Kalman gain K,
 * automatically down-weighting noisy fixes.
 */
export class KalmanFilter2D {
  /**
   * @param {Object} [options]
   * @param {number} [options.processNoiseQ=0.5] - Process noise variance Q (m^2 per step).
   */
  constructor({ processNoiseQ = 0.5 } = {}) {
    this.Q = Math.max(0.001, processNoiseQ);
    this.initialized = false;
    this.x = 0;
    this.z = 0;
    this.px = 1;
    this.pz = 1;
  }

  /**
   * Updates the process noise variance Q.
   *
   * @param {number} q - Process noise variance (m^2).
   */
  setProcessNoise(q) {
    this.Q = Math.max(0.001, Number(q));
  }

  /**
   * Resets filter state so the next measurement re-initializes the estimate.
   */
  reset() {
    this.initialized = false;
    this.x = 0;
    this.z = 0;
    this.px = 1;
    this.pz = 1;
  }

  /**
   * Incorporates a new local-meter GPS fix with reported accuracy.
   *
   * @param {number} measX - Measured East coordinate in meters.
   * @param {number} measZ - Measured North coordinate in meters.
   * @param {number} [accuracy=10] - Reported horizontal accuracy (1-sigma) in meters.
   * @returns {{ x: number, z: number, gainX: number, gainZ: number, varianceR: number }}
   */
  update(measX, measZ, accuracy = 10) {
    const clampedAcc = Math.max(1.0, Number.isFinite(accuracy) ? accuracy : 10);
    const R = clampedAcc * clampedAcc;

    if (!this.initialized) {
      this.x = measX;
      this.z = measZ;
      this.px = R;
      this.pz = R;
      this.initialized = true;
      return { x: this.x, z: this.z, gainX: 1, gainZ: 1, varianceR: R };
    }

    // Predict step (constant-position model: x_pred = x, P_pred = P + Q)
    const predPx = this.px + this.Q;
    const predPz = this.pz + this.Q;

    // Update step: K = P_pred / (P_pred + R)
    const gainX = predPx / (predPx + R);
    const gainZ = predPz / (predPz + R);

    this.x = this.x + gainX * (measX - this.x);
    this.z = this.z + gainZ * (measZ - this.z);

    this.px = (1 - gainX) * predPx;
    this.pz = (1 - gainZ) * predPz;

    return {
      x: this.x,
      z: this.z,
      gainX,
      gainZ,
      varianceR: R
    };
  }
}

/**
 * Circular Exponential Moving Average (EMA) for compass headings in degrees.
 * Smooths sin(theta) and cos(theta) independently and recovers the angle via atan2,
 * completely avoiding the 359° -> 0° wraparound discontinuity.
 */
export class CircularEMA {
  /**
   * @param {number} [alpha=0.2] - Smoothing factor in (0, 1]. Higher = more responsive.
   */
  constructor(alpha = 0.2) {
    this.alpha = Math.min(1, Math.max(0.01, alpha));
    this.initialized = false;
    this.sinMean = 0;
    this.cosMean = 1;
  }

  /**
   * Sets the EMA smoothing factor.
   *
   * @param {number} a - Smoothing factor in (0, 1].
   */
  setAlpha(a) {
    this.alpha = Math.min(1, Math.max(0.01, Number(a)));
  }

  /**
   * Resets internal vector state.
   */
  reset() {
    this.initialized = false;
    this.sinMean = 0;
    this.cosMean = 1;
  }

  /**
   * Updates the circular EMA with a new compass heading in degrees.
   *
   * @param {number} headingDeg - Raw heading in degrees.
   * @returns {number} Smoothed heading in [0, 360).
   */
  update(headingDeg) {
    const rad = normalizeAngleDeg(headingDeg) * (Math.PI / 180);
    const s = Math.sin(rad);
    const c = Math.cos(rad);

    if (!this.initialized) {
      this.sinMean = s;
      this.cosMean = c;
      this.initialized = true;
    } else {
      this.sinMean = this.alpha * s + (1 - this.alpha) * this.sinMean;
      this.cosMean = this.alpha * c + (1 - this.alpha) * this.cosMean;
    }

    const smoothedRad = Math.atan2(this.sinMean, this.cosMean);
    return normalizeAngleDeg(smoothedRad * (180 / Math.PI));
  }
}
