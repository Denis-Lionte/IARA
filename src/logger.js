/**
 * @fileoverview Session recorder, running drift statistics (mean, RMSE),
 * and RFC-4180 CSV exporter.
 */

/**
 * Pads a number to 2 digits with leading zero.
 * @param {number} n
 * @returns {string}
 */
function pad2(n) {
  return String(n).padStart(2, '0');
}

export class DriftLogger {
  constructor() {
    this.isRecording = false;
    this.sessionStartMs = Date.now();
    /** @type {Array<Object>} */
    this.recordedRows = [];

    this.resetStats();
  }

  /**
   * Resets running drift statistics (used when re-anchoring the origin).
   * Does not discard previously recorded CSV rows unless clearRecording() is called.
   */
  resetStats() {
    this.sampleCount = 0;
    this.stats = {
      raw: { sumDrift: 0, sumSqDrift: 0 },
      sma: { sumDrift: 0, sumSqDrift: 0 },
      kalman: { sumDrift: 0, sumSqDrift: 0 }
    };
  }

  /**
   * Clears all recorded CSV rows and resets stats.
   */
  clearAll() {
    this.recordedRows.length = 0;
    this.sessionStartMs = Date.now();
    this.resetStats();
  }

  /**
   * Starts recording incoming samples for CSV export.
   */
  startRecording() {
    if (this.recordedRows.length === 0) {
      this.sessionStartMs = Date.now();
    }
    this.isRecording = true;
  }

  /**
   * Pauses recording incoming samples.
   */
  stopRecording() {
    this.isRecording = false;
  }

  /**
   * Updates running statistics and optionally appends a row to the CSV buffer.
   *
   * @param {Object} sample
   */
  logSample(sample) {
    this.sampleCount += 1;
    this.stats.raw.sumDrift += sample.rawDrift;
    this.stats.raw.sumSqDrift += sample.rawDrift * sample.rawDrift;

    this.stats.sma.sumDrift += sample.smaDrift;
    this.stats.sma.sumSqDrift += sample.smaDrift * sample.smaDrift;

    this.stats.kalman.sumDrift += sample.kalmanDrift;
    this.stats.kalman.sumSqDrift += sample.kalmanDrift * sample.kalmanDrift;

    if (this.isRecording) {
      const nowMs = Date.now();
      const elapsedS = (nowMs - this.sessionStartMs) / 1000;
      this.recordedRows.push({
        timestamp_iso: new Date(nowMs).toISOString(),
        elapsed_s: elapsedS.toFixed(3),
        mode: sample.mode,
        raw_lat: sample.rawLat.toFixed(7),
        raw_lon: sample.rawLon.toFixed(7),
        accuracy_m: sample.accuracy.toFixed(2),
        heading_raw_deg: sample.headingRaw !== null ? sample.headingRaw.toFixed(2) : '',
        heading_smooth_deg: sample.headingSmooth !== null ? sample.headingSmooth.toFixed(2) : '',
        raw_x_m: sample.rawX.toFixed(3),
        raw_z_m: sample.rawZ.toFixed(3),
        sma_x_m: sample.smaX.toFixed(3),
        sma_z_m: sample.smaZ.toFixed(3),
        kalman_x_m: sample.kalmanX.toFixed(3),
        kalman_z_m: sample.kalmanZ.toFixed(3),
        raw_drift_m: sample.rawDrift.toFixed(3),
        sma_drift_m: sample.smaDrift.toFixed(3),
        kalman_drift_m: sample.kalmanDrift.toFixed(3)
      });
    }
  }

  /**
   * Computes current mean drift and RMSE for each estimator.
   *
   * @returns {{
   *   count: number,
   *   recordedCount: number,
   *   raw: { mean: number, rmse: number },
   *   sma: { mean: number, rmse: number },
   *   kalman: { mean: number, rmse: number }
   * }}
   */
  getStats() {
    const n = this.sampleCount;
    const calc = (s) => {
      if (n === 0) return { mean: 0, rmse: 0 };
      return {
        mean: s.sumDrift / n,
        rmse: Math.sqrt(s.sumSqDrift / n)
      };
    };

    return {
      count: n,
      recordedCount: this.recordedRows.length,
      raw: calc(this.stats.raw),
      sma: calc(this.stats.sma),
      kalman: calc(this.stats.kalman)
    };
  }

  /**
   * Builds and downloads the recorded session as `gps-drift-YYYYMMDD-HHMMSS.csv`.
   *
   * @returns {boolean} True if export succeeded, false if no rows were recorded.
   */
  exportCsv() {
    if (this.recordedRows.length === 0) {
      return false;
    }

    const columns = [
      'timestamp_iso',
      'elapsed_s',
      'mode',
      'raw_lat',
      'raw_lon',
      'accuracy_m',
      'heading_raw_deg',
      'heading_smooth_deg',
      'raw_x_m',
      'raw_z_m',
      'sma_x_m',
      'sma_z_m',
      'kalman_x_m',
      'kalman_z_m',
      'raw_drift_m',
      'sma_drift_m',
      'kalman_drift_m'
    ];

    const lines = [columns.join(',')];
    for (let i = 0; i < this.recordedRows.length; i++) {
      const row = this.recordedRows[i];
      lines.push(columns.map((col) => row[col]).join(','));
    }

    const now = new Date();
    const filename =
      `gps-drift-${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}` +
      `-${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}.csv`;

    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);

    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);

    // Defer revocation briefly so mobile browsers can start the download
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  }
}
