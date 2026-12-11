/**
 * @fileoverview MediaPipe HandLandmarker wrapper with mirrored coordinate mapping,
 * exponential smoothing, pinch hysteresis, and GPU->CPU delegate fallback.
 *
 * Tuning tip: If lighting or camera distance causes pinch flickering, adjust
 * PINCH_ENGAGE_THRESHOLD and PINCH_RELEASE_THRESHOLD below.
 */

import { FilesetResolver, HandLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';

/** Normalized 3D distance below which thumb (4) + index (8) pinch engages. */
export const PINCH_ENGAGE_THRESHOLD = 0.045;
/** Normalized 3D distance above which thumb (4) + index (8) pinch releases. */
export const PINCH_RELEASE_THRESHOLD = 0.065;

/** Normalized 3D distance thresholds for secondary eject pinch: thumb (4) + middle (12). */
export const EJECT_ENGAGE_THRESHOLD = 0.045;
export const EJECT_RELEASE_THRESHOLD = 0.065;

export interface HandTrackingFrame {
  detected: boolean;
  /** Mirrored normalized screen X in [0, 1] (0 = left edge, 1 = right edge). */
  normX: number;
  /** Normalized screen Y in [0, 1] (0 = top edge, 1 = bottom edge). */
  normY: number;
  pinchDistance: number;
  isPinched: boolean;
  ejectPinchDistance: number;
  isEjectPinched: boolean;
  landmarks: NormalizedLandmark[] | null;
}

export class HandTracker {
  private landmarker: HandLandmarker | null = null;
  private isPinched = false;
  private isEjectPinched = false;
  private smoothX = 0.5;
  private smoothY = 0.5;
  private readonly smoothingAlpha = 0.34;
  private lastVideoTime = -1;

  public statusText = 'Idle';
  public delegateUsed: 'GPU' | 'CPU' | 'NONE' = 'NONE';

  public async init(): Promise<void> {
    this.statusText = 'Loading MediaPipe WASM...';
    const vision = await FilesetResolver.forVisionTasks(
      'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.3.0/wasm'
    );

    const modelPath =
      'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

    try {
      this.landmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: modelPath, delegate: 'GPU' },
        runningMode: 'VIDEO',
        numHands: 1
      });
      this.delegateUsed = 'GPU';
      this.statusText = 'Ready (GPU)';
    } catch {
      this.landmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: modelPath, delegate: 'CPU' },
        runningMode: 'VIDEO',
        numHands: 1
      });
      this.delegateUsed = 'CPU';
      this.statusText = 'Ready (CPU Fallback)';
    }
  }

  public detect(video: HTMLVideoElement, timestampMs: number): HandTrackingFrame {
    if (!this.landmarker || video.readyState < 2) {
      return {
        detected: false,
        normX: this.smoothX,
        normY: this.smoothY,
        pinchDistance: 1,
        isPinched: false,
        ejectPinchDistance: 1,
        isEjectPinched: false,
        landmarks: null
      };
    }

    if (video.currentTime === this.lastVideoTime) {
      return {
        detected: false,
        normX: this.smoothX,
        normY: this.smoothY,
        pinchDistance: 1,
        isPinched: this.isPinched,
        ejectPinchDistance: 1,
        isEjectPinched: this.isEjectPinched,
        landmarks: null
      };
    }
    this.lastVideoTime = video.currentTime;

    const result = this.landmarker.detectForVideo(video, timestampMs);
    if (!result.landmarks || result.landmarks.length === 0) {
      return {
        detected: false,
        normX: this.smoothX,
        normY: this.smoothY,
        pinchDistance: 1,
        isPinched: this.isPinched,
        ejectPinchDistance: 1,
        isEjectPinched: this.isEjectPinched,
        landmarks: null
      };
    }

    const lm = result.landmarks[0];
    const wrist = lm[0];
    const middleMcp = lm[9];
    const thumbTip = lm[4];
    const indexTip = lm[8];
    const middleTip = lm[12];

    // Anchor at midpoint between wrist (0) and middle MCP (9), mirrored horizontally
    const rawMirroredX = 1 - (wrist.x + middleMcp.x) * 0.5;
    const rawY = (wrist.y + middleMcp.y) * 0.5;

    this.smoothX += (rawMirroredX - this.smoothX) * this.smoothingAlpha;
    this.smoothY += (rawY - this.smoothY) * this.smoothingAlpha;

    // Primary pinch (4 <-> 8) with hysteresis
    const pinchDistance = Math.hypot(
      thumbTip.x - indexTip.x,
      thumbTip.y - indexTip.y,
      (thumbTip.z ?? 0) - (indexTip.z ?? 0)
    );
    if (!this.isPinched && pinchDistance < PINCH_ENGAGE_THRESHOLD) {
      this.isPinched = true;
    } else if (this.isPinched && pinchDistance > PINCH_RELEASE_THRESHOLD) {
      this.isPinched = false;
    }

    // Secondary eject pinch (4 <-> 12) with hysteresis
    const ejectPinchDistance = Math.hypot(
      thumbTip.x - middleTip.x,
      thumbTip.y - middleTip.y,
      (thumbTip.z ?? 0) - (middleTip.z ?? 0)
    );
    if (!this.isEjectPinched && ejectPinchDistance < EJECT_ENGAGE_THRESHOLD) {
      this.isEjectPinched = true;
    } else if (this.isEjectPinched && ejectPinchDistance > EJECT_RELEASE_THRESHOLD) {
      this.isEjectPinched = false;
    }

    return {
      detected: true,
      normX: this.smoothX,
      normY: this.smoothY,
      pinchDistance,
      isPinched: this.isPinched,
      ejectPinchDistance,
      isEjectPinched: this.isEjectPinched,
      landmarks: lm
    };
  }

  public dispose(): void {
    this.landmarker?.close();
    this.landmarker = null;
  }
}
