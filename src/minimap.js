/**
 * @fileoverview 2D HTML5 Canvas top-down radar & scatter mini-map.
 * Plots the local origin (0, 0), reported GPS accuracy circle, and capped
 * ring-buffer trails (max 100 samples) for Raw, SMA, and Kalman estimators.
 */

const MAX_TRAIL_POINTS = 100;

export class DriftMinimap {
  /**
   * @param {HTMLCanvasElement} canvas
   */
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.sizeCss = 156;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.canvas.width = this.sizeCss * this.dpr;
    this.canvas.height = this.sizeCss * this.dpr;
    this.ctx.scale(this.dpr, this.dpr);

    this.trails = {
      raw: [],
      sma: [],
      kalman: []
    };

    this.visibility = {
      raw: true,
      sma: true,
      kalman: true
    };

    this.currentAccuracy = 5;
    this.render();
  }

  /**
   * Sets visibility for an estimator trail and dot.
   *
   * @param {'raw' | 'sma' | 'kalman'} key
   * @param {boolean} visible
   */
  setVisibility(key, visible) {
    this.visibility[key] = visible;
    this.render();
  }

  /**
   * Clears all stored trail points.
   */
  reset() {
    this.trails.raw.length = 0;
    this.trails.sma.length = 0;
    this.trails.kalman.length = 0;
    this.render();
  }

  /**
   * Pushes a new sample into the capped ring buffers and redraws the canvas.
   *
   * @param {{
   *   raw: { x: number, z: number },
   *   sma: { x: number, z: number },
   *   kalman: { x: number, z: number },
   *   accuracy: number
   * }} data
   */
  update({ raw, sma, kalman, accuracy }) {
    this.currentAccuracy = Math.max(1, Number.isFinite(accuracy) ? accuracy : 5);

    const pushCapped = (arr, pt) => {
      arr.push({ x: pt.x, z: pt.z });
      if (arr.length > MAX_TRAIL_POINTS) {
        arr.shift();
      }
    };

    pushCapped(this.trails.raw, raw);
    pushCapped(this.trails.sma, sma);
    pushCapped(this.trails.kalman, kalman);

    this.render();
  }

  /**
   * Redraws the radar grid, accuracy ring, trails, and latest estimator positions.
   */
  render() {
    const ctx = this.ctx;
    const size = this.sizeCss;
    const cx = size / 2;
    const cy = size / 2;
    const padding = 14;
    const plotRadiusPx = cx - padding;

    ctx.clearRect(0, 0, size, size);

    // Determine dynamic scale in meters so points & accuracy ring fit comfortably
    let maxDistM = Math.max(15, this.currentAccuracy * 1.15);
    const checkArr = (arr) => {
      for (let i = 0; i < arr.length; i++) {
        const d = Math.hypot(arr[i].x, arr[i].z);
        if (d > maxDistM) maxDistM = d * 1.15;
      }
    };
    if (this.visibility.raw) checkArr(this.trails.raw);
    if (this.visibility.sma) checkArr(this.trails.sma);
    if (this.visibility.kalman) checkArr(this.trails.kalman);

    const scalePxPerM = plotRadiusPx / maxDistM;

    // Background circle
    ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
    ctx.beginPath();
    ctx.arc(cx, cy, cx - 2, 0, Math.PI * 2);
    ctx.fill();

    // Concentric range rings
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
    ctx.lineWidth = 1;
    for (const frac of [0.33, 0.66, 1.0]) {
      ctx.beginPath();
      ctx.arc(cx, cy, plotRadiusPx * frac, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Crosshair axes
    ctx.beginPath();
    ctx.moveTo(cx - plotRadiusPx, cy);
    ctx.lineTo(cx + plotRadiusPx, cy);
    ctx.moveTo(cx, cy - plotRadiusPx);
    ctx.lineTo(cx, cy + plotRadiusPx);
    ctx.stroke();

    // Cardinal labels (N/E/S/W)
    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 9px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', cx, 8);
    ctx.fillText('S', cx, size - 8);
    ctx.fillText('E', size - 8, cy);
    ctx.fillText('W', 8, cy);

    // Scale label
    ctx.fillStyle = 'rgba(148, 163, 184, 0.75)';
    ctx.font = '9px ui-monospace, monospace';
    ctx.textAlign = 'left';
    ctx.fillText(`${Math.round(maxDistM)}m`, 6, size - 8);

    // Reported GPS Accuracy circle
    const accPx = Math.min(plotRadiusPx, this.currentAccuracy * scalePxPerM);
    ctx.fillStyle = 'rgba(56, 189, 248, 0.12)';
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, accPx, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Origin dot
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(cx, cy, 2.5, 0, Math.PI * 2);
    ctx.fill();

    // Draw trails & latest dots
    const drawSeries = (arr, colorRgb, hexColor) => {
      const len = arr.length;
      if (len === 0) return;

      for (let i = 0; i < len; i++) {
        const pt = arr[i];
        const px = cx + pt.x * scalePxPerM;
        const py = cy - pt.z * scalePxPerM; // +North is up
        const alpha = 0.15 + 0.65 * ((i + 1) / len);

        ctx.fillStyle = `rgba(${colorRgb}, ${alpha.toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(px, py, i === len - 1 ? 4 : 1.8, 0, Math.PI * 2);
        ctx.fill();
      }

      const last = arr[len - 1];
      const lx = cx + last.x * scalePxPerM;
      const ly = cy - last.z * scalePxPerM;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(lx, ly, 4, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = hexColor;
      ctx.beginPath();
      ctx.arc(lx, ly, 3.2, 0, Math.PI * 2);
      ctx.fill();
    };

    if (this.visibility.raw) drawSeries(this.trails.raw, '239, 68, 68', '#ef4444');
    if (this.visibility.sma) drawSeries(this.trails.sma, '245, 158, 11', '#f59e0b');
    if (this.visibility.kalman) drawSeries(this.trails.kalman, '34, 197, 94', '#22c55e');
  }
}
