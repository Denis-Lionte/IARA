/**
 * @fileoverview Three.js + locar.js 3D AR scene for PHANTOM FIX (v1.1).
 * Renders:
 *  - True Anchor beacon 20m North at (0, 0, -20) with rotating crosshair reticle & drop-line
 *  - Raw (#ff3b5c), SMA (#ffb020), and Kalman (#00f5a0) beacons
 *  - Pre-allocated 60-sample fading 3D trail ribbons (zero GC churn)
 *  - Dashed tension tether line between Raw and Kalman
 *  - Breathing uncertainty halo around Kalman scaled by sigmaP = sqrt(Px + Pz)
 *  - Innovation Gate rejection effects (fracture line, ground shockwave ring, REJECTED sprite)
 */

import * as THREE from 'three';
import { Webcam, DeviceOrientationControls, LocAR } from 'locar';

const MAX_TRAIL_SAMPLES = 60;
const REJECT_EFFECT_DURATION_S = 2.2;

/**
 * Creates a crisp procedural canvas sprite label.
 * @param {string} text
 * @param {string} borderColor
 * @param {string} [textColor='#f8fafc']
 */
function createLabelSprite(text, borderColor, textColor = '#f8fafc') {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 84;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = 'rgba(6, 12, 22, 0.85)';
  ctx.beginPath();
  ctx.roundRect(8, 8, 240, 68, 12);
  ctx.fill();

  ctx.strokeStyle = borderColor;
  ctx.lineWidth = 5;
  ctx.stroke();

  ctx.fillStyle = textColor;
  ctx.font = 'bold 30px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 43);

  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: false
  });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(2.3, 0.76, 1);

  return { sprite, texture, material };
}

/**
 * Pre-allocated ring-buffer 3D trail ribbon using vertex colors.
 */
class TrailRibbon {
  /**
   * @param {THREE.Scene} scene
   * @param {number} colorHex
   * @param {number} yHeight
   */
  constructor(scene, colorHex, yHeight) {
    this.scene = scene;
    this.baseColor = new THREE.Color(colorHex);
    this.yHeight = yHeight;
    this.points = [];

    this.positions = new Float32Array(MAX_TRAIL_SAMPLES * 3);
    this.colors = new Float32Array(MAX_TRAIL_SAMPLES * 3);

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('color', new THREE.BufferAttribute(this.colors, 3));
    this.geometry.setDrawRange(0, 0);

    this.material = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.9
    });

    this.line = new THREE.Line(this.geometry, this.material);
    this.line.frustumCulled = false;
    this.scene.add(this.line);
  }

  /**
   * @param {number} worldX
   * @param {number} worldZ
   */
  push(worldX, worldZ) {
    this.points.push({ x: worldX, z: worldZ });
    if (this.points.length > MAX_TRAIL_SAMPLES) {
      this.points.shift();
    }

    const len = this.points.length;
    for (let i = 0; i < len; i++) {
      const pt = this.points[i];
      const idx = i * 3;
      this.positions[idx] = pt.x;
      this.positions[idx + 1] = this.yHeight;
      this.positions[idx + 2] = pt.z;

      // Intensity fade from tail (0.12) to head (1.0)
      const fade = 0.12 + 0.88 * ((i + 1) / len);
      this.colors[idx] = this.baseColor.r * fade;
      this.colors[idx + 1] = this.baseColor.g * fade;
      this.colors[idx + 2] = this.baseColor.b * fade;
    }

    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.color.needsUpdate = true;
    this.geometry.setDrawRange(0, len);
  }

  setVisible(visible) {
    this.line.visible = visible;
  }

  reset() {
    this.points.length = 0;
    this.geometry.setDrawRange(0, 0);
  }

  dispose() {
    this.scene.remove(this.line);
    this.geometry.dispose();
    this.material.dispose();
  }
}

export class ARScene {
  /**
   * @param {Object} [options]
   * @param {number} [options.anchorDistanceM=20]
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

    // Desktop drag fallback
    this._isDragging = false;
    this._lastPointerX = 0;
    this._lastPointerY = 0;
    this._yaw = 0;
    this._pitch = -0.05;

    this._disposables = [];
    this._activeRejections = [];
    this.gameTargets = new Map();
    this._raycaster = new THREE.Raycaster();
    this._pointerNdc = new THREE.Vector2();
    this._animFrameId = null;
    this._lastFrameTime = performance.now();
    this._sigmaP = 2.0;

    this._setupLights();
    this._setupAnchorAndMarkers();
    this._setupTrailsAndTether();
    this._bindEvents();
  }

  mount(container = document.body) {
    container.appendChild(this.renderer.domElement);
    this._startLoop();
  }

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
            message: err?.message || 'Camera unavailable; using 3D tactical grid.'
          });
          resolve(false);
        });
      } catch (err) {
        this._enableGridFallback();
        this.onStatus?.({
          webcamOk: false,
          message: err?.message || 'Camera unavailable; using 3D tactical grid.'
        });
        resolve(false);
      }
    });
  }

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
      this.hasDeviceOrientation = false;
    });

    this.orientationControls.init();
  }

  /**
   * Updates marker positions, 3D trails, tension tether, uncertainty halo, and accuracy ring.
   */
  updatePositions({ raw, sma, kalman, accuracy, sigmaP = 2.0, rejected = false }) {
    const baseZ = -this.anchorDistanceM;

    const rawWx = raw.x;
    const rawWz = baseZ - raw.z;
    const smaWx = sma.x;
    const smaWz = baseZ - sma.z;
    const kalmanWx = kalman.x;
    const kalmanWz = baseZ - kalman.z;

    this.rawGroup.position.set(rawWx, 0, rawWz);
    this.smaGroup.position.set(smaWx, 0, smaWz);
    this.kalmanGroup.position.set(kalmanWx, 0, kalmanWz);

    // Trails
    this.rawTrail.push(rawWx, rawWz);
    this.smaTrail.push(smaWx, smaWz);
    this.kalmanTrail.push(kalmanWx, kalmanWz);

    // Tension tether between Raw and Kalman
    this.tetherPositions[0] = rawWx;
    this.tetherPositions[1] = 1.2;
    this.tetherPositions[2] = rawWz;
    this.tetherPositions[3] = kalmanWx;
    this.tetherPositions[4] = 1.2;
    this.tetherPositions[5] = kalmanWz;
    this.tetherGeo.attributes.position.needsUpdate = true;
    this.tetherLine.computeLineDistances();

    // Kalman breathing uncertainty halo
    this._sigmaP = Math.max(0.6, sigmaP);

    // Accuracy ring around True Anchor
    const accRadius = Math.max(1, Number.isFinite(accuracy) ? accuracy : 5);
    this.accuracyRing.scale.set(accRadius, accRadius, 1);

    // Trigger Innovation Gate rejection FX at the rejected phantom point
    if (rejected) {
      this._spawnRejectionEffect(kalmanWx, kalmanWz, rawWx, rawWz);
    }
  }

  setMarkerVisibility(key, visible) {
    if (key === 'raw') {
      this.rawGroup.visible = visible;
      this.rawTrail.setVisible(visible);
      this.tetherLine.visible = visible && this.kalmanGroup.visible;
    }
    if (key === 'sma') {
      this.smaGroup.visible = visible;
      this.smaTrail.setVisible(visible);
    }
    if (key === 'kalman') {
      this.kalmanGroup.visible = visible;
      this.kalmanTrail.setVisible(visible);
      this.tetherLine.visible = visible && this.rawGroup.visible;
    }
  }

  resetTrails() {
    this.rawTrail.reset();
    this.smaTrail.reset();
    this.kalmanTrail.reset();
  }

  /**
   * Spawns a 3D Signal Beacon or Phantom Spoof target at local ENU (x, z).
   * @param {{ id: string, type: 'beacon' | 'spoof', x: number, z: number }} target
   */
  addGameTarget(target) {
    if (this.gameTargets.has(target.id)) return;

    const isSpoof = target.type === 'spoof';
    const colorHex = isSpoof ? 0xff3b5c : 0x38bdf8;
    const borderCss = isSpoof ? '#ff3b5c' : '#38bdf8';

    const group = new THREE.Group();
    // Local ENU: +x East, +z North -> Three.js (x, 0, -z)
    group.position.set(target.x, 0, -target.z);

    const geo = isSpoof
      ? new THREE.IcosahedronGeometry(0.85, 0)
      : new THREE.OctahedronGeometry(0.8, 0);
    const mat = new THREE.MeshStandardMaterial({
      color: colorHex,
      emissive: isSpoof ? 0x991b1b : 0x0284c7,
      emissiveIntensity: 0.65,
      wireframe: isSpoof,
      roughness: 0.2
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.y = 1.65;
    group.add(mesh);

    // Invisible larger hitbox sphere so mobile tapping/aiming feels responsive
    const hitGeo = new THREE.SphereGeometry(1.75, 12, 12);
    const hitMat = new THREE.MeshBasicMaterial({ visible: false });
    const hitMesh = new THREE.Mesh(hitGeo, hitMat);
    hitMesh.position.y = 1.65;
    hitMesh.userData = { targetId: target.id, targetType: target.type };
    group.add(hitMesh);

    const ringGeo = new THREE.RingGeometry(0.95, 1.15, 32);
    const ringMat = new THREE.MeshBasicMaterial({
      color: colorHex,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.65
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.05;
    group.add(ring);

    const label = createLabelSprite(isSpoof ? 'SPOOF!' : 'SIGNAL', borderCss);
    label.sprite.position.y = 3.0;
    label.sprite.userData = { targetId: target.id, targetType: target.type };
    group.add(label.sprite);

    this.scene.add(group);
    this.gameTargets.set(target.id, {
      id: target.id,
      type: target.type,
      group,
      mesh,
      hitMesh,
      ring,
      geo,
      mat,
      hitGeo,
      hitMat,
      ringGeo,
      ringMat,
      labelTex: label.texture,
      labelMat: label.material,
      phase: Math.random() * Math.PI * 2
    });
  }

  /**
   * Removes a 3D game target and disposes its GPU resources.
   * @param {string} id
   */
  removeGameTarget(id) {
    const item = this.gameTargets.get(id);
    if (!item) return;

    this.scene.remove(item.group);
    item.geo.dispose();
    item.mat.dispose();
    item.hitGeo.dispose();
    item.hitMat.dispose();
    item.ringGeo.dispose();
    item.ringMat.dispose();
    item.labelTex.dispose();
    item.labelMat.dispose();
    this.gameTargets.delete(id);
  }

  clearGameTargets() {
    for (const id of Array.from(this.gameTargets.keys())) {
      this.removeGameTarget(id);
    }
  }

  setGameTargetsVisible(visible) {
    for (const item of this.gameTargets.values()) {
      item.group.visible = visible;
    }
  }

  /**
   * Raycasts against active game targets from a screen tap position.
   * @param {number} clientX
   * @param {number} clientY
   * @returns {string | null} Hit target ID or null.
   */
  raycastTargetAtClientPoint(clientX, clientY) {
    this._pointerNdc.x = (clientX / window.innerWidth) * 2 - 1;
    this._pointerNdc.y = -(clientY / window.innerHeight) * 2 + 1;
    return this._raycastNdc(this._pointerNdc);
  }

  /**
   * Raycasts against active game targets from the center tactical reticle (0, 0).
   * @returns {string | null}
   */
  raycastCenterTarget() {
    this._pointerNdc.set(0, 0);
    return this._raycastNdc(this._pointerNdc);
  }

  /** @private */
  _raycastNdc(ndc) {
    const candidates = [];
    for (const item of this.gameTargets.values()) {
      if (item.group.visible) {
        candidates.push(item.hitMesh);
      }
    }
    if (candidates.length === 0) return null;

    this._raycaster.setFromCamera(ndc, this.camera);
    const hits = this._raycaster.intersectObjects(candidates, false);
    if (hits.length > 0 && hits[0].object?.userData?.targetId) {
      return hits[0].object.userData.targetId;
    }
    return null;
  }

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

    this.rawTrail.dispose();
    this.smaTrail.dispose();
    this.kalmanTrail.dispose();
    this.clearGameTargets();

    for (const fx of this._activeRejections) {
      this._disposeRejectionEffect(fx);
    }
    this._activeRejections.length = 0;

    for (const item of this._disposables) {
      item.dispose?.();
    }
    this._disposables.length = 0;

    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  /** @private */
  _setupLights() {
    const ambient = new THREE.AmbientLight(0xffffff, 1.15);
    this.scene.add(ambient);

    const dir = new THREE.DirectionalLight(0xffffff, 1.4);
    dir.position.set(8, 16, 10);
    this.scene.add(dir);
  }

  /** @private */
  _enableGridFallback() {
    if (!this.gridHelper) {
      this.gridHelper = new THREE.GridHelper(90, 45, 0x00f5a0, 0x0f172a);
      this.gridHelper.position.y = 0;
      this.scene.add(this.gridHelper);
    }
    this.gridHelper.visible = true;
  }

  /** @private */
  _setupAnchorAndMarkers() {
    const baseZ = -this.anchorDistanceM;

    // 1. True Anchor Beacon at (0, 0, -20): rotating crosshair reticle ring + vertical drop-line
    this.anchorGroup = new THREE.Group();
    this.anchorGroup.position.set(0, 0, baseZ);

    const dropGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 2.8, 0)
    ]);
    const dropMat = new THREE.LineBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.55
    });
    const dropLine = new THREE.Line(dropGeo, dropMat);
    this.anchorGroup.add(dropLine);

    const reticleGeo = new THREE.RingGeometry(0.65, 0.85, 4);
    const reticleMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9
    });
    this.anchorReticle = new THREE.Mesh(reticleGeo, reticleMat);
    this.anchorReticle.rotation.x = -Math.PI / 2;
    this.anchorReticle.position.y = 0.04;
    this.anchorGroup.add(this.anchorReticle);

    const anchorLabel = createLabelSprite(`ANCHOR ${this.anchorDistanceM}m N`, '#e2e8f0');
    anchorLabel.sprite.position.y = 3.2;
    this.anchorGroup.add(anchorLabel.sprite);

    this.scene.add(this.anchorGroup);
    this._disposables.push(dropGeo, dropMat, reticleGeo, reticleMat, anchorLabel.texture, anchorLabel.material);

    // 2. Accuracy Ring around True Anchor
    const accGeo = new THREE.RingGeometry(0.96, 1.0, 64);
    const accMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.3
    });
    this.accuracyRing = new THREE.Mesh(accGeo, accMat);
    this.accuracyRing.rotation.x = -Math.PI / 2;
    this.accuracyRing.position.set(0, 0.02, baseZ);
    this.accuracyRing.scale.set(5, 5, 1);
    this.scene.add(this.accuracyRing);
    this._disposables.push(accGeo, accMat);

    // 3. RAW Marker: #ff3b5c crimson translucent octahedron
    this.rawGroup = new THREE.Group();
    const rawGeo = new THREE.OctahedronGeometry(0.62, 0);
    const rawMat = new THREE.MeshStandardMaterial({
      color: 0xff3b5c,
      emissive: 0x991b1b,
      transparent: true,
      opacity: 0.78,
      roughness: 0.3
    });
    const rawMesh = new THREE.Mesh(rawGeo, rawMat);
    rawMesh.position.y = 1.2;
    this.rawGroup.add(rawMesh);
    const rawLabel = createLabelSprite('RAW', '#ff3b5c');
    rawLabel.sprite.position.y = 2.3;
    this.rawGroup.add(rawLabel.sprite);
    this.rawGroup.position.set(0, 0, baseZ);
    this.scene.add(this.rawGroup);
    this._disposables.push(rawGeo, rawMat, rawLabel.texture, rawLabel.material);

    // 4. SMA Marker: #ffb020 amber sphere
    this.smaGroup = new THREE.Group();
    const smaGeo = new THREE.SphereGeometry(0.52, 24, 24);
    const smaMat = new THREE.MeshStandardMaterial({
      color: 0xffb020,
      emissive: 0x92400e,
      roughness: 0.25
    });
    const smaMesh = new THREE.Mesh(smaGeo, smaMat);
    smaMesh.position.y = 1.2;
    this.smaGroup.add(smaMesh);
    const smaLabel = createLabelSprite('SMA', '#ffb020');
    smaLabel.sprite.position.y = 2.25;
    this.smaGroup.add(smaLabel.sprite);
    this.smaGroup.position.set(0, 0, baseZ);
    this.scene.add(this.smaGroup);
    this._disposables.push(smaGeo, smaMat, smaLabel.texture, smaLabel.material);

    // 5. KALMAN Core: #00f5a0 neon emerald beacon + breathing uncertainty halo
    this.kalmanGroup = new THREE.Group();
    const kalmanGeo = new THREE.BoxGeometry(0.82, 1.15, 0.82);
    const kalmanMat = new THREE.MeshStandardMaterial({
      color: 0x00f5a0,
      emissive: 0x059669,
      roughness: 0.2
    });
    const kalmanMesh = new THREE.Mesh(kalmanGeo, kalmanMat);
    kalmanMesh.position.y = 1.2;
    this.kalmanGroup.add(kalmanMesh);

    const haloGeo = new THREE.RingGeometry(0.92, 1.0, 48);
    const haloMat = new THREE.MeshBasicMaterial({
      color: 0x00f5a0,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.45
    });
    this.kalmanHalo = new THREE.Mesh(haloGeo, haloMat);
    this.kalmanHalo.rotation.x = -Math.PI / 2;
    this.kalmanHalo.position.y = 0.05;
    this.kalmanGroup.add(this.kalmanHalo);

    const kalmanLabel = createLabelSprite('KALMAN', '#00f5a0');
    kalmanLabel.sprite.position.y = 2.45;
    this.kalmanGroup.add(kalmanLabel.sprite);
    this.kalmanGroup.position.set(0, 0, baseZ);
    this.scene.add(this.kalmanGroup);
    this._disposables.push(kalmanGeo, kalmanMat, haloGeo, haloMat, kalmanLabel.texture, kalmanLabel.material);
  }

  /** @private */
  _setupTrailsAndTether() {
    this.rawTrail = new TrailRibbon(this.scene, 0xff3b5c, 0.14);
    this.smaTrail = new TrailRibbon(this.scene, 0xffb020, 0.18);
    this.kalmanTrail = new TrailRibbon(this.scene, 0x00f5a0, 0.22);

    // Dashed tension tether from Raw to Kalman
    this.tetherPositions = new Float32Array(6);
    this.tetherGeo = new THREE.BufferGeometry();
    this.tetherGeo.setAttribute('position', new THREE.BufferAttribute(this.tetherPositions, 3));

    this.tetherMat = new THREE.LineDashedMaterial({
      color: 0xf43f5e,
      dashSize: 0.5,
      gapSize: 0.35,
      transparent: true,
      opacity: 0.65
    });
    this.tetherLine = new THREE.Line(this.tetherGeo, this.tetherMat);
    this.tetherLine.frustumCulled = false;
    this.scene.add(this.tetherLine);
    this._disposables.push(this.tetherGeo, this.tetherMat);
  }

  /**
   * Spawns a 2.2s Innovation Gate rejection visual:
   *  - Crimson fracture line from Kalman core to rejected phantom point
   *  - Expanding ground shockwave ring at rejected point
   *  - Floating "REJECTED" sprite
   * @private
   */
  _spawnRejectionEffect(kx, kz, rx, rz) {
    // 1. Fracture line
    const lineGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(kx, 1.2, kz),
      new THREE.Vector3(rx, 1.2, rz)
    ]);
    const lineMat = new THREE.LineBasicMaterial({
      color: 0xff3b5c,
      transparent: true,
      opacity: 1.0
    });
    const line = new THREE.Line(lineGeo, lineMat);
    this.scene.add(line);

    // 2. Ground shockwave ring
    const ringGeo = new THREE.RingGeometry(0.85, 1.0, 32);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xff3b5c,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.95
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(rx, 0.06, rz);
    this.scene.add(ring);

    // 3. Temporary REJECTED sprite
    const label = createLabelSprite('REJECTED', '#ff3b5c', '#fecdd3');
    label.sprite.position.set(rx, 3.0, rz);
    this.scene.add(label.sprite);

    this._activeRejections.push({
      age: 0,
      line,
      lineGeo,
      lineMat,
      ring,
      ringGeo,
      ringMat,
      sprite: label.sprite,
      spriteTex: label.texture,
      spriteMat: label.material
    });
  }

  /** @private */
  _disposeRejectionEffect(fx) {
    this.scene.remove(fx.line);
    this.scene.remove(fx.ring);
    this.scene.remove(fx.sprite);
    fx.lineGeo.dispose();
    fx.lineMat.dispose();
    fx.ringGeo.dispose();
    fx.ringMat.dispose();
    fx.spriteTex.dispose();
    fx.spriteMat.dispose();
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
    const tick = (now) => {
      this._animFrameId = requestAnimationFrame(tick);
      const dt = Math.min(0.1, (now - this._lastFrameTime) / 1000);
      this._lastFrameTime = now;

      if (this.hasDeviceOrientation && this.orientationControls) {
        this.orientationControls.update();
      }

      // Rotate True Anchor reticle slowly
      if (this.anchorReticle) {
        this.anchorReticle.rotation.z += dt * 0.6;
      }

      // Breathing Kalman uncertainty halo
      if (this.kalmanHalo) {
        const pulse = 1 + 0.08 * Math.sin(now * 0.004);
        const radius = this._sigmaP * pulse;
        this.kalmanHalo.scale.set(radius, radius, 1);
      }

      // Animate floating/spinning game targets
      for (const item of this.gameTargets.values()) {
        const speed = item.type === 'spoof' ? 2.6 : 1.3;
        item.mesh.rotation.y += dt * speed;
        item.mesh.position.y = 1.65 + Math.sin(now * 0.003 + item.phase) * 0.22;
        const ringPulse = 1 + 0.14 * Math.sin(now * 0.005 + item.phase);
        item.ring.scale.set(ringPulse, ringPulse, 1);
      }

      // Animate & clean up Innovation Gate rejection effects
      for (let i = this._activeRejections.length - 1; i >= 0; i--) {
        const fx = this._activeRejections[i];
        fx.age += dt;
        const t = fx.age / REJECT_EFFECT_DURATION_S;

        if (t >= 1) {
          this._disposeRejectionEffect(fx);
          this._activeRejections.splice(i, 1);
        } else {
          const fade = 1 - t;
          fx.lineMat.opacity = fade;
          fx.ringMat.opacity = fade * 0.9;
          const ringScale = 0.8 + t * 5.5;
          fx.ring.scale.set(ringScale, ringScale, 1);
          fx.spriteMat.opacity = fade;
          fx.sprite.position.y = 3.0 + t * 1.1;
        }
      }

      this.renderer.render(this.scene, this.camera);
    };
    this._animFrameId = requestAnimationFrame(tick);
  }
}
