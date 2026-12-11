/**
 * @fileoverview Sweeping 2D radar scatter mini-map for PHANTOM FIX (v1.1).
 * Plots local origin (0, 0), accuracy ring, 100-sample capped estimator trails,
 * recent rejected spike blips, and a continuous radar sweep beam.
 */

const MAX_TRAIL_POINTS = 100;
const MAX_REJECTED_BLIPS = 25;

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

    this.trails = { raw: [], sma: [], kalman: [] };
    this.rejectedBlips = [];
    this.gameTargets = [];
    this.visibility = { raw: true, sma: true, kalman: true };
    this.currentAccuracy = 5;
    this.sweepAngle = 0;
    this._rafId = null;

    this._startSweep();
  }

  setVisibility(key, visible) {
    this.visibility[key] = visible;
  }

  setGameTargets(targets) {
    this.gameTargets = targets || [];
  }

  reset() {
    this.trails.raw.length = 0;
    this.trails.sma.length = 0;
    this.trails.kalman.length = 0;
    this.rejectedBlips.length = 0;
  }

  update({ raw, sma, kalman, accuracy, rejected = false }) {
    this.currentAccuracy = Math.max(1, Number.isFinite(accuracy) ? accuracy : 5);

    const pushCapped = (arr, pt) => {
      arr.push({ x: pt.x, z: pt.z });
      if (arr.length > MAX_TRAIL_POINTS) arr.shift();
    };

    pushCapped(this.trails.raw, raw);
    pushCapped(this.trails.sma, sma);
    pushCapped(this.trails.kalman, kalman);

    if (rejected) {
      this.rejectedBlips.push({ x: raw.x, z: raw.z, age: 0 });
      if (this.rejectedBlips.length > MAX_REJECTED_BLIPS) {
        this.rejectedBlips.shift();
      }
    }
  }

  dispose() {
    if (this._rafId !== null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
  }

  /** @private */
  _startSweep() {
    let last = performance.now();
    const frame = (now) => {
      this._rafId = requestAnimationFrame(frame);
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      this.sweepAngle = (this.sweepAngle + dt * 1.6) % (Math.PI * 2);
      this.render();
    };
    this._rafId = requestAnimationFrame(frame);
  }

  render() {
    const ctx = this.ctx;
    const size = this.sizeCss;
    const cx = size / 2;
    const cy = size / 2;
    const padding = 14;
    const plotRadiusPx = cx - padding;

    ctx.clearRect(0, 0, size, size);

    // Dynamic range calculation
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

    // Radar background
    ctx.fillStyle = 'rgba(6, 12, 22, 0.88)';
    ctx.beginPath();
    ctx.arc(cx, cy, cx - 2, 0, Math.PI * 2);
    ctx.fill();

    // Sweeping radar beam sector
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, plotRadiusPx, this.sweepAngle - 0.55, this.sweepAngle);
    ctx.closePath();
    ctx.fillStyle = 'rgba(0, 245, 160, 0.12)';
    ctx.fill();
    ctx.restore();

    // Range rings
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
    ctx.lineWidth = 1;
    for (const frac of [0.33, 0.66, 1.0]) {
      ctx.beginPath();
      ctx.arc(cx, cy, plotRadiusPx * frac, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Crosshairs
    ctx.beginPath();
    ctx.moveTo(cx - plotRadiusPx, cy);
    ctx.lineTo(cx + plotRadiusPx, cy);
    ctx.moveTo(cx, cy - plotRadiusPx);
    ctx.lineTo(cx, cy + plotRadiusPx);
    ctx.stroke();

    // Cardinal markers
    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 9px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', cx, 8);
    ctx.fillText('S', cx, size - 8);
    ctx.fillText('E', size - 8, cy);
    ctx.fillText('W', 8, cy);

    ctx.fillStyle = 'rgba(148, 163, 184, 0.75)';
    ctx.textAlign = 'left';
    ctx.fillText(`${Math.round(maxDistM)}m`, 6, size - 8);

    // Reported Accuracy Circle
    const accPx = Math.min(plotRadiusPx, this.currentAccuracy * scalePxPerM);
    ctx.fillStyle = 'rgba(56, 189, 248, 0.1)';
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, accPx, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Origin crosshair dot
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(cx, cy, 2.5, 0, Math.PI * 2);
    ctx.fill();

    // Game targets: Beacons (cyan diamonds) & Spoofs (pulsing crimson triangles)
    for (let i = 0; i < this.gameTargets.length; i++) {
      const t = this.gameTargets[i];
      const tx = cx + t.x * scalePxPerM;
      const ty = cy - t.z * scalePxPerM;
      if (t.type === 'beacon') {
        ctx.fillStyle = '#38bdf8';
        ctx.beginPath();
        ctx.moveTo(tx, ty - 4.5);
        ctx.lineTo(tx + 4.5, ty);
        ctx.lineTo(tx, ty + 4.5);
        ctx.lineTo(tx - 4.5, ty);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.fillStyle = '#ff3b5c';
        ctx.beginPath();
        ctx.moveTo(tx, ty - 5);
        ctx.lineTo(tx + 4.5, ty + 3.5);
        ctx.lineTo(tx - 4.5, ty + 3.5);
        ctx.closePath();
        ctx.fill();
      }
    }

    // Rejected spike blips (crimson X)
    for (let i = 0; i < this.rejectedBlips.length; i++) {
      const b = this.rejectedBlips[i];
      const bx = cx + b.x * scalePxPerM;
      const by = cy - b.z * scalePxPerM;
      const alpha = 0.25 + 0.75 * ((i + 1) / this.rejectedBlips.length);
      ctx.strokeStyle = `rgba(255, 59, 92, ${alpha.toFixed(2)})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(bx - 3, by - 3);
      ctx.lineTo(bx + 3, by + 3);
      ctx.moveTo(bx + 3, by - 3);
      ctx.lineTo(bx - 3, by + 3);
      ctx.stroke();
    }

    const drawSeries = (arr, colorRgb, hexColor) => {
      const len = arr.length;
      if (len === 0) return;

      for (let i = 0; i < len; i++) {
        const pt = arr[i];
        const px = cx + pt.x * scalePxPerM;
        const py = cy - pt.z * scalePxPerM;
        const alpha = 0.15 + 0.65 * ((i + 1) / len);

        ctx.fillStyle = `rgba(${colorRgb}, ${alpha.toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(px, py, i === len - 1 ? 3.8 : 1.7, 0, Math.PI * 2);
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
      ctx.arc(lx, ly, 3.1, 0, Math.PI * 2);
      ctx.fill();
    };

    if (this.visibility.raw) drawSeries(this.trails.raw, '255, 59, 92', '#ff3b5c');
    if (this.visibility.sma) drawSeries(this.trails.sma, '255, 176, 32', '#ffb020');
    if (this.visibility.kalman) drawSeries(this.trails.kalman, '0, 245, 160', '#00f5a0');
  }
}
