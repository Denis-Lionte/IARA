/**
 * @fileoverview Professor Demo Debug Overlay (`D` key or HUD button):
 *  1. 2D mirrored canvas drawing 21 MediaPipe hand landmarks, bone connections,
 *     and a color-coded pinch line between thumb (4) and index (8).
 *  2. Toggles 3D wireframe trigger-zone meshes in LabScene.
 *  3. Monospace telemetry readout (FPS, tracking status, pinch distance + thresholds,
 *     pipette state, loaded volume/RGB, and currently intersected zone).
 */

import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import { PINCH_ENGAGE_THRESHOLD, PINCH_RELEASE_THRESHOLD } from './handTracker.ts';
import type { LoadedLiquid, PipetteState, ZoneHit } from './labState.ts';

const HAND_CONNECTIONS: Array<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17]
];

export interface DebugTelemetry {
  fps: number;
  trackingStatus: string;
  inputMode: 'webcam' | 'mouse';
  pinchDistance: number;
  isPinched: boolean;
  pipetteState: PipetteState;
  loaded: LoadedLiquid | null;
  zoneHit: ZoneHit;
}

export class DebugOverlay {
  public enabled = false;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private panelEl: HTMLElement;

  constructor(canvas: HTMLCanvasElement, panelEl: HTMLElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not initialize 2D debug canvas');
    this.ctx = ctx;
    this.panelEl = panelEl;
    this.resize(window.innerWidth, window.innerHeight);
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.canvas.classList.toggle('hidden', !enabled);
    this.panelEl.classList.toggle('hidden', !enabled);
    if (!enabled) {
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
  }

  public toggle(): boolean {
    this.setEnabled(!this.enabled);
    return this.enabled;
  }

  public resize(width: number, height: number): void {
    this.canvas.width = width;
    this.canvas.height = height;
  }

  public render(landmarks: NormalizedLandmark[] | null, telemetry: DebugTelemetry): void {
    if (!this.enabled) return;

    const w = this.canvas.width;
    const h = this.canvas.height;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, w, h);

    if (landmarks && landmarks.length >= 21) {
      // Bone connections (mirrored X)
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.75)';
      ctx.lineWidth = 2;
      for (const [a, b] of HAND_CONNECTIONS) {
        const la = landmarks[a];
        const lb = landmarks[b];
        ctx.beginPath();
        ctx.moveTo((1 - la.x) * w, la.y * h);
        ctx.lineTo((1 - lb.x) * w, lb.y * h);
        ctx.stroke();
      }

      // Highlighted pinch line between thumb tip (4) and index tip (8)
      const t4 = landmarks[4];
      const i8 = landmarks[8];
      ctx.strokeStyle = telemetry.isPinched ? '#22c55e' : '#f43f5e';
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.moveTo((1 - t4.x) * w, t4.y * h);
      ctx.lineTo((1 - i8.x) * w, i8.y * h);
      ctx.stroke();

      // 21 landmarks
      for (let i = 0; i < landmarks.length; i++) {
        const lm = landmarks[i];
        ctx.fillStyle = i === 4 || i === 8 || i === 12 ? '#facc15' : '#f8fafc';
        ctx.beginPath();
        ctx.arc((1 - lm.x) * w, lm.y * h, i === 4 || i === 8 ? 5 : 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    const loadedText = telemetry.loaded
      ? `${telemetry.loaded.volume}µL (${telemetry.loaded.r},${telemetry.loaded.g},${telemetry.loaded.b})`
      : '0µL';
    const zoneText = telemetry.zoneHit.containerId
      ? `${telemetry.zoneHit.zone} [${telemetry.zoneHit.containerId}]`
      : telemetry.zoneHit.zone;

    this.panelEl.textContent =
      `FPS: ${telemetry.fps.toFixed(0)} | MODE: ${telemetry.inputMode.toUpperCase()}\n` +
      `TRACK: ${telemetry.trackingStatus}\n` +
      `PINCH: ${telemetry.pinchDistance.toFixed(3)} (eng<${PINCH_ENGAGE_THRESHOLD}, rel>${PINCH_RELEASE_THRESHOLD}) ${telemetry.isPinched ? '[PINCHED]' : ''}\n` +
      `STATE: ${telemetry.pipetteState} | LOAD: ${loadedText}\n` +
      `ZONE : ${zoneText}`;
  }
}
