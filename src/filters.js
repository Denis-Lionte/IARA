/**
 * @fileoverview Signal-processing filters for PHANTOM FIX (v1.1):
 * - MovingAverage2D: Sliding-window arithmetic mean baseline.
 * - KalmanFilter2D: Accuracy-weighted 2D Kalman filter with Chi-Squared (Mahalanobis)
 *   innovation gating and consecutive-reject deadlock recovery.
 * - CircularEMA: Wraparound-safe compass heading smoother.
 */

import { normalizeAngleDeg } from './geo.js';

/**
 * 2D Simple Moving Average (SMA) over local tangent-plane coordinates (x, z).
 */
export class MovingAverage2D {
  /**
   * @param {number} [windowSize=5]
   */
  constructor(windowSize = 5) {
    this.windowSize = Math.max(1, Math.round(windowSize));
    /** @type {Array<{ x: number, z: number }>} */
    this.buffer = [];
  }

  /**
   * @param {number} n
   */
  setWindowSize(n) {
    this.windowSize = Math.max(1, Math.round(n));
    while (this.buffer.length > this.windowSize) {
      this.buffer.shift();
    }
  }

  reset() {
    this.buffer.length = 0;
  }

  /**
   * @param {number} x
   * @param {number} z
   * @returns {{ x: number, z: number }}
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

    return { x: sumX / len, z: sumZ / len };
  }
}

/**
 * Adaptive 2D Kalman Filter with Chi-Squared (Mahalanobis) Innovation Gating.
 *
 * Constant-position model:
 *   P_pred = P + Q
 *   R = max(1, accuracy)^2
 *   S = P_pred + R
 *   d^2 = (measX - x)^2 / S_x + (measZ - z)^2 / S_z
 *
 * If gateEnabled && d^2 > chi2Threshold (default 9.21 = 99% quantile for 2 DOF),
 * the fix is flagged as an outlier/spoof and rejected unless consecutiveRejects
 * reaches maxConsecutiveRejects (deadlock recovery for legitimate fast movement).
 */
export class KalmanFilter2D {
  /**
   * @param {Object} [options]
   * @param {number} [options.processNoiseQ=0.5]
   * @param {boolean} [options.gateEnabled=true]
   * @param {number} [options.chi2Threshold=9.21]
   * @param {number} [options.maxConsecutiveRejects=6]
   */
  constructor({
    processNoiseQ = 0.5,
    gateEnabled = true,
    chi2Threshold = 9.21,
    maxConsecutiveRejects = 6
  } = {}) {
    this.Q = Math.max(0.001, processNoiseQ);
    this.gateEnabled = gateEnabled;
    this.chi2Threshold = Math.max(1.0, chi2Threshold);
    this.maxConsecutiveRejects = Math.max(2, maxConsecutiveRejects);

    this.initialized = false;
    this.x = 0;
    this.z = 0;
    this.px = 1;
    this.pz = 1;
    this.consecutiveRejects = 0;
  }

  /** @param {number} q */
  setProcessNoise(q) {
    this.Q = Math.max(0.001, Number(q));
  }

  /** @param {boolean} enabled */
  setGateEnabled(enabled) {
    this.gateEnabled = Boolean(enabled);
  }

  /** @param {number} threshold */
  setChi2Threshold(threshold) {
    this.chi2Threshold = Math.max(1.0, Number(threshold));
  }

  reset() {
    this.initialized = false;
    this.x = 0;
    this.z = 0;
    this.px = 1;
    this.pz = 1;
    this.consecutiveRejects = 0;
  }

  /**
   * @param {number} measX
   * @param {number} measZ
   * @param {number} [accuracy=10]
   * @returns {{
   *   x: number,
   *   z: number,
   *   rejected: boolean,
   *   deadlockRecovered: boolean,
   *   mahalanobisD2: number,
   *   sigmaP: number,
   *   gainX: number,
   *   gainZ: number,
   *   varianceR: number
   * }}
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
      this.consecutiveRejects = 0;
      return {
        x: this.x,
        z: this.z,
        rejected: false,
        deadlockRecovered: false,
        mahalanobisD2: 0,
        sigmaP: Math.sqrt(this.px + this.pz),
        gainX: 1,
        gainZ: 1,
        varianceR: R
      };
    }

    // Predict step
    const predPx = this.px + this.Q;
    const predPz = this.pz + this.Q;

    // Innovation & Mahalanobis distance squared (2 DOF)
    const innovX = measX - this.x;
    const innovZ = measZ - this.z;
    const sx = predPx + R;
    const sz = predPz + R;
    const mahalanobisD2 = (innovX * innovX) / sx + (innovZ * innovZ) / sz;

    // Check Innovation Gate
    if (this.gateEnabled && mahalanobisD2 > this.chi2Threshold) {
      this.consecutiveRejects += 1;

      if (this.consecutiveRejects < this.maxConsecutiveRejects) {
        // Reject spike: keep state x, z, allow uncertainty covariance to inflate
        this.px = predPx;
        this.pz = predPz;
        return {
          x: this.x,
          z: this.z,
          rejected: true,
          deadlockRecovered: false,
          mahalanobisD2,
          sigmaP: Math.sqrt(this.px + this.pz),
          gainX: 0,
          gainZ: 0,
          varianceR: R
        };
      }

      // Deadlock recovery: user legitimately moved or state diverged permanently
      this.consecutiveRejects = 0;
      this.x = measX;
      this.z = measZ;
      this.px = R;
      this.pz = R;
      return {
        x: this.x,
        z: this.z,
        rejected: false,
        deadlockRecovered: true,
        mahalanobisD2,
        sigmaP: Math.sqrt(this.px + this.pz),
        gainX: 1,
        gainZ: 1,
        varianceR: R
      };
    }

    // Normal Kalman update
    this.consecutiveRejects = 0;
    const gainX = predPx / sx;
    const gainZ = predPz / sz;

    this.x = this.x + gainX * innovX;
    this.z = this.z + gainZ * innovZ;
    this.px = (1 - gainX) * predPx;
    this.pz = (1 - gainZ) * predPz;

    return {
      x: this.x,
      z: this.z,
      rejected: false,
      deadlockRecovered: false,
      mahalanobisD2,
      sigmaP: Math.sqrt(this.px + this.pz),
      gainX,
      gainZ,
      varianceR: R
    };
  }
}

/**
 * Circular Exponential Moving Average (EMA) for compass headings in degrees.
 */
export class CircularEMA {
  /**
   * @param {number} [alpha=0.2]
   */
  constructor(alpha = 0.2) {
    this.alpha = Math.min(1, Math.max(0.01, alpha));
    this.initialized = false;
    this.sinMean = 0;
    this.cosMean = 1;
  }

  /** @param {number} a */
  setAlpha(a) {
    this.alpha = Math.min(1, Math.max(0.01, Number(a)));
  }

  reset() {
    this.initialized = false;
    this.sinMean = 0;
    this.cosMean = 1;
  }

  /**
   * @param {number} headingDeg
   * @returns {number}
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

    return normalizeAngleDeg(Math.atan2(this.sinMean, this.cosMean) * (180 / Math.PI));
  }
}
