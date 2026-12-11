/**
 * @fileoverview Three.js + locar.js WebAR scene manager.
 * Renders the reference anchor 20m North of the local origin, an accuracy ring,
 * and three color-coded estimator markers (Raw, SMA, Kalman) showing apparent drift.
 * Includes webcam feed integration, DeviceOrientationControls, and desktop mouse-drag fallback.
 */

import * as THREE from 'three';
import { Webcam, DeviceOrientationControls, LocAR } from 'locar';

/**
 * Creates a crisp billboard canvas sprite label.
 *
 * @param {string} text
 * @param {string} borderColor
 * @returns {{ sprite: THREE.Sprite, texture: THREE.CanvasTexture, material: THREE.SpriteMaterial }}
 */
function createLabelSprite(text, borderColor) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 96;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
  ctx.beginPath();
  ctx.roundRect(8, 8, 240, 80, 18);
  ctx.fill();

  ctx.strokeStyle = borderColor;
  ctx.lineWidth = 6;
  ctx.stroke();

  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 34px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 49);

  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  const material = new THREE.SpriteMaterial({ map: texture, depthTest: false });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(2.4, 0.9, 1);

  return { sprite, texture, material };
}

export class ARScene {
  /**
   * @param {Object} [options]
   * @param {number} [options.anchorDistanceM=20] - Distance north of origin for the reference anchor.
   * @param {(status: { webcamOk: boolean, message?: string }) => void} [options.onStatus]
   */
  constructor({ anchorDistanceM = 20, onStatus = null } = {}) {
    this.anchorDistanceM = anchorDistanceM;
    this.onStatus = onStatus;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(
      65,
      window.innerWidth / window.innerHeight,
      0.1,
      1000
    );
    this.camera.position.set(0, 1.6, 0);
    this.camera.rotation.order = 'YXZ';

    this.renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.domElement.id = 'ar-canvas';
    this.renderer.domElement.style.position = 'fixed';
    this.renderer.domElement.style.inset = '0';
    this.renderer.domElement.style.zIndex = '1';

    this.locar = new LocAR(this.scene, this.camera, {
      gpsMinAccuracy: 1000,
      gpsMinDistance: 0
    });

    this.webcam = null;
    this.orientationControls = null;
    this.hasDeviceOrientation = false;
    this.gridHelper = null;

    // Mouse-drag fallback state for desktop
    this._isDragging = false;
    this._lastPointerX = 0;
    this._lastPointerY = 0;
    this._yaw = 0;
    this._pitch = -0.05;

    this._disposables = [];
    this._animFrameId = null;

    this._setupLights();
    this._setupAnchorAndMarkers();
    this._bindEvents();
  }

  /**
   * Mounts the WebGL canvas into the DOM and starts the render loop.
   *
   * @param {HTMLElement} [container=document.body]
   */
  mount(container = document.body) {
    container.appendChild(this.renderer.domElement);
    this._startLoop();
  }

  /**
   * Initializes the webcam feed via locar.js Webcam.
   * Falls back to a 3D ground grid if webcam is unavailable.
   *
   * @returns {Promise<boolean>} True if webcam started, false if fallback grid is used.
   */
  startWebcam() {
    return new Promise((resolve) => {
      try {
        this.webcam = new Webcam({ video: { facingMode: 'environment' } });

        this.webcam.on('webcamstarted', (ev) => {
          if (ev && ev.videoWidth && ev.videoHeight) {
            const aspect = window.innerWidth / window.innerHeight;
            this.camera.fov = LocAR.htov(75, aspect);
            this.camera.updateProjectionMatrix();
          }
          if (this.gridHelper) {
            this.gridHelper.visible = false;
          }
          this.onStatus?.({ webcamOk: true });
          resolve(true);
        });

        this.webcam.on('webcamerror', (err) => {
          this._enableGridFallback();
          this.onStatus?.({
            webcamOk: false,
            message: err?.message || 'Camera unavailable; using 3D grid background.'
          });
          resolve(false);
        });
      } catch (err) {
        this._enableGridFallback();
        this.onStatus?.({
          webcamOk: false,
          message: err?.message || 'Camera unavailable; using 3D grid background.'
        });
        resolve(false);
      }
    });
  }

  /**
   * Connects locar.js DeviceOrientationControls (after iOS permission gesture if needed).
   */
  startOrientationControls() {
    if (this.orientationControls) return;

    this.orientationControls = new DeviceOrientationControls(this.camera, {
      smoothingFactor: 0.25,
      enablePermissionDialog: false
    });

    this.orientationControls.on('deviceorientationgranted', () => {
      this.orientationControls?.connect();
    });

    this.orientationControls.on('deviceorientationerror', () => {
      // Desktop / unsupported browser -> mouse-drag fallback remains active
      this.hasDeviceOrientation = false;
    });

    this.orientationControls.init();
  }

  /**
   * Updates the 3D positions of Raw, SMA, Kalman markers and the accuracy ring.
   *
   * @param {Object} state
   * @param {{ x: number, z: number }} state.raw - Local East (x) and North (z) meters.
   * @param {{ x: number, z: number }} state.sma
   * @param {{ x: number, z: number }} state.kalman
   * @param {number} state.accuracy - Reported horizontal accuracy in meters.
   */
  updatePositions({ raw, sma, kalman, accuracy }) {
    const baseZ = -this.anchorDistanceM;

    // Map local East (+x) -> Three.js +x, local North (+z) -> Three.js -z
    this.rawGroup.position.set(raw.x, 0, baseZ - raw.z);
    this.smaGroup.position.set(sma.x, 0, baseZ - sma.z);
    this.kalmanGroup.position.set(kalman.x, 0, baseZ - kalman.z);

    const accRadius = Math.max(1, Number.isFinite(accuracy) ? accuracy : 5);
    this.accuracyRing.scale.set(accRadius, accRadius, 1);
  }

  /**
   * Toggles visibility of a specific estimator marker.
   *
   * @param {'raw' | 'sma' | 'kalman'} key
   * @param {boolean} visible
   */
  setMarkerVisibility(key, visible) {
    if (key === 'raw') this.rawGroup.visible = visible;
    if (key === 'sma') this.smaGroup.visible = visible;
    if (key === 'kalman') this.kalmanGroup.visible = visible;
  }

  /**
   * Cleans up renderer, webcam, controls, geometries, materials, and event listeners.
   */
  dispose() {
    if (this._animFrameId !== null) {
      cancelAnimationFrame(this._animFrameId);
      this._animFrameId = null;
    }

    window.removeEventListener('resize', this._onResize);
    window.removeEventListener('deviceorientation', this._onFirstOrientation);
    this.renderer.domElement.removeEventListener('pointerdown', this._onPointerDown);
    window.removeEventListener('pointermove', this._onPointerMove);
    window.removeEventListener('pointerup', this._onPointerUp);

    this.webcam?.dispose();
    this.orientationControls?.dispose();

    for (const item of this._disposables) {
      item.dispose?.();
    }
    this._disposables.length = 0;

    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  /** @private */
  _setupLights() {
    const ambient = new THREE.AmbientLight(0xffffff, 1.1);
    this.scene.add(ambient);

    const dir = new THREE.DirectionalLight(0xffffff, 1.4);
    dir.position.set(8, 16, 10);
    this.scene.add(dir);
  }

  /** @private */
  _enableGridFallback() {
    if (!this.gridHelper) {
      this.gridHelper = new THREE.GridHelper(80, 40, 0x38bdf8, 0x1e293b);
      this.gridHelper.position.y = 0;
      this.scene.add(this.gridHelper);
    }
    this.gridHelper.visible = true;
  }

  /** @private */
  _setupAnchorAndMarkers() {
    const baseZ = -this.anchorDistanceM;

    // 1. Reference Anchor (white ring + crosshair pole at (0, 0, -20))
    this.anchorGroup = new THREE.Group();
    this.anchorGroup.position.set(0, 0, baseZ);

    const poleGeo = new THREE.CylinderGeometry(0.05, 0.05, 2.2, 12);
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, emissive: 0x334155 });
    const pole = new THREE.Mesh(poleGeo, whiteMat);
    pole.position.y = 1.1;
    this.anchorGroup.add(pole);

    const ringGeo = new THREE.RingGeometry(0.6, 0.8, 32);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9
    });
    const baseRing = new THREE.Mesh(ringGeo, ringMat);
    baseRing.rotation.x = -Math.PI / 2;
    baseRing.position.y = 0.03;
    this.anchorGroup.add(baseRing);

    const anchorLabel = createLabelSprite(`ANCHOR (${this.anchorDistanceM}m N)`, '#f8fafc');
    anchorLabel.sprite.position.y = 2.8;
    this.anchorGroup.add(anchorLabel.sprite);

    this.scene.add(this.anchorGroup);
    this._disposables.push(poleGeo, whiteMat, ringGeo, ringMat, anchorLabel.texture, anchorLabel.material);

    // 2. Accuracy Ring around Anchor (unit radius scaled dynamically by coords.accuracy)
    const accGeo = new THREE.RingGeometry(0.96, 1.0, 64);
    const accMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.35
    });
    this.accuracyRing = new THREE.Mesh(accGeo, accMat);
    this.accuracyRing.rotation.x = -Math.PI / 2;
    this.accuracyRing.position.set(0, 0.02, baseZ);
    this.accuracyRing.scale.set(5, 5, 1);
    this.scene.add(this.accuracyRing);
    this._disposables.push(accGeo, accMat);

    // 3. RAW Marker: red translucent octahedron
    this.rawGroup = new THREE.Group();
    const rawGeo = new THREE.OctahedronGeometry(0.65, 0);
    const rawMat = new THREE.MeshStandardMaterial({
      color: 0xef4444,
      emissive: 0x991b1b,
      transparent: true,
      opacity: 0.78,
      roughness: 0.3
    });
    const rawMesh = new THREE.Mesh(rawGeo, rawMat);
    rawMesh.position.y = 1.2;
    this.rawGroup.add(rawMesh);
    const rawLabel = createLabelSprite('RAW', '#ef4444');
    rawLabel.sprite.position.y = 2.4;
    this.rawGroup.add(rawLabel.sprite);
    this.rawGroup.position.set(0, 0, baseZ);
    this.scene.add(this.rawGroup);
    this._disposables.push(rawGeo, rawMat, rawLabel.texture, rawLabel.material);

    // 4. SMA Marker: amber sphere
    this.smaGroup = new THREE.Group();
    const smaGeo = new THREE.SphereGeometry(0.55, 24, 24);
    const smaMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0x92400e,
      roughness: 0.25
    });
    const smaMesh = new THREE.Mesh(smaGeo, smaMat);
    smaMesh.position.y = 1.2;
    this.smaGroup.add(smaMesh);
    const smaLabel = createLabelSprite('SMA', '#f59e0b');
    smaLabel.sprite.position.y = 2.3;
    this.smaGroup.add(smaLabel.sprite);
    this.smaGroup.position.set(0, 0, baseZ);
    this.scene.add(this.smaGroup);
    this._disposables.push(smaGeo, smaMat, smaLabel.texture, smaLabel.material);

    // 5. KALMAN Marker: green solid beacon box
    this.kalmanGroup = new THREE.Group();
    const kalmanGeo = new THREE.BoxGeometry(0.85, 1.15, 0.85);
    const kalmanMat = new THREE.MeshStandardMaterial({
      color: 0x22c55e,
      emissive: 0x166534,
      roughness: 0.2
    });
    const kalmanMesh = new THREE.Mesh(kalmanGeo, kalmanMat);
    kalmanMesh.position.y = 1.2;
    this.kalmanGroup.add(kalmanMesh);
    const kalmanLabel = createLabelSprite('KALMAN', '#22c55e');
    kalmanLabel.sprite.position.y = 2.45;
    this.kalmanGroup.add(kalmanLabel.sprite);
    this.kalmanGroup.position.set(0, 0, baseZ);
    this.scene.add(this.kalmanGroup);
    this._disposables.push(kalmanGeo, kalmanMat, kalmanLabel.texture, kalmanLabel.material);
  }

  /** @private */
  _bindEvents() {
    this._onResize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
    };

    this._onFirstOrientation = (ev) => {
      if (ev && (ev.alpha !== null || ev.beta !== null || ev.gamma !== null)) {
        this.hasDeviceOrientation = true;
      }
    };

    this._onPointerDown = (e) => {
      if (this.hasDeviceOrientation) return;
      this._isDragging = true;
      this._lastPointerX = e.clientX;
      this._lastPointerY = e.clientY;
    };

    this._onPointerMove = (e) => {
      if (!this._isDragging || this.hasDeviceOrientation) return;
      const dx = e.clientX - this._lastPointerX;
      const dy = e.clientY - this._lastPointerY;
      this._lastPointerX = e.clientX;
      this._lastPointerY = e.clientY;

      this._yaw -= dx * 0.004;
      this._pitch = Math.max(-1.3, Math.min(1.3, this._pitch - dy * 0.004));
      this.camera.rotation.y = this._yaw;
      this.camera.rotation.x = this._pitch;
    };

    this._onPointerUp = () => {
      this._isDragging = false;
    };

    window.addEventListener('resize', this._onResize);
    window.addEventListener('deviceorientation', this._onFirstOrientation);
    this.renderer.domElement.addEventListener('pointerdown', this._onPointerDown);
    window.addEventListener('pointermove', this._onPointerMove);
    window.addEventListener('pointerup', this._onPointerUp);
  }

  /** @private */
  _startLoop() {
    const tick = () => {
      this._animFrameId = requestAnimationFrame(tick);
      if (this.hasDeviceOrientation && this.orientationControls) {
        this.orientationControls.update();
      }
      this.renderer.render(this.scene, this.camera);
    };
    tick();
  }
}
