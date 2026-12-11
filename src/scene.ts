/**
 * @fileoverview Three.js 3D Lab Scene on a fixed depth plane (z = 0).
 * Renders the lab mat, Sterile Tip Box, 3 Reagent Beakers, Target Mixing Flask,
 * Biohazard Waste Bin, animated Micropipette, particle bursts, falling ejected tips,
 * and 3D wireframe trigger zones for Debug Mode.
 */

import * as THREE from 'three';
import type { ContainerId, ContainerState, PipetteState, ZoneHit } from './labState.ts';

interface BeakerVisual {
  id: ContainerId;
  x: number;
  radius: number;
  height: number;
  group: THREE.Group;
  liquidMesh: THREE.Mesh;
  liquidMat: THREE.MeshStandardMaterial;
  labelAnchor: THREE.Vector3;
  // Target-only extras
  goalRingMat?: THREE.MeshBasicMaterial;
  ghostLine?: THREE.Mesh;
}

interface FallingTip {
  mesh: THREE.Mesh;
  vy: number;
  age: number;
}

interface Particle {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  maxAge: number;
}

export interface LabelProjection {
  id: string;
  screenX: number;
  screenY: number;
  visible: boolean;
}

const STATION_X = {
  tipBox: -4.2,
  blue: -2.35,
  yellow: -0.75,
  clear: 0.85,
  target: 2.6,
  waste: 4.35
};

export class LabScene {
  public readonly scene = new THREE.Scene();
  public readonly camera: THREE.PerspectiveCamera;
  public readonly renderer: THREE.WebGLRenderer;

  private beakers = new Map<ContainerId, BeakerVisual>();
  private debugGroup = new THREE.Group();
  private debugBoxes = new Map<string, THREE.LineSegments>();

  // Micropipette parts
  private pipetteGroup = new THREE.Group();
  private plungerMesh!: THREE.Mesh;
  private tipConeMesh!: THREE.Mesh;
  private tipConeMat!: THREE.MeshStandardMaterial;
  private tipLiquidMesh!: THREE.Mesh;
  private tipLiquidMat!: THREE.MeshStandardMaterial;
  private tipPositionWorld = new THREE.Vector3();

  // Dynamic animations
  private fallingTips: FallingTip[] = [];
  private particles: Particle[] = [];
  private particleGeo = new THREE.SphereGeometry(0.045, 8, 8);
  private raycaster = new THREE.Raycaster();
  private planeZ0 = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);

  private targetPipettePos = new THREE.Vector3(0, 1.8, 0);
  private plungerDepress = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.camera = new THREE.PerspectiveCamera(46, window.innerWidth / window.innerHeight, 0.1, 100);
    this.camera.position.set(0, 1.65, 9.6);
    this.camera.lookAt(0, 0.75, 0);

    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setClearColor(0x000000, 0);

    this._setupLights();
    this._setupLabMat();
    this._setupTipBox();
    this._setupBeaker('blue', STATION_X.blue, 0.56, 1.55);
    this._setupBeaker('yellow', STATION_X.yellow, 0.56, 1.55);
    this._setupBeaker('clear', STATION_X.clear, 0.56, 1.55);
    this._setupTargetFlask(STATION_X.target);
    this._setupWasteBin();
    this._setupPipette();
    this._setupDebugZones();

    this.debugGroup.visible = false;
    this.scene.add(this.debugGroup);
  }

  public resize(width: number, height: number): void {
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  }

  public setDebugVisible(visible: boolean): void {
    this.debugGroup.visible = visible;
  }

  /**
   * Maps normalized screen coordinates [0..1, 0..1] onto the fixed z = 0 depth plane.
   */
  public screenNormToWorld(normX: number, normY: number): THREE.Vector3 {
    const ndc = new THREE.Vector2(normX * 2 - 1, -(normY * 2 - 1));
    this.raycaster.setFromCamera(ndc, this.camera);
    const out = new THREE.Vector3();
    this.raycaster.ray.intersectPlane(this.planeZ0, out);
    // Clamp within comfortable desk bounds
    out.x = THREE.MathUtils.clamp(out.x, -5.2, 5.2);
    out.y = THREE.MathUtils.clamp(out.y, 0.15, 3.6);
    out.z = 0;
    return out;
  }

  public setPipetteTarget(worldPos: THREE.Vector3, isPinched: boolean): void {
    // Offset upward slightly so the user's hand doesn't occlude the tip
    this.targetPipettePos.set(worldPos.x, worldPos.y + 0.55, 0);
    this.plungerDepress = isPinched ? 1 : 0;
  }

  public getTipWorldPosition(): THREE.Vector3 {
    this.tipPositionWorld.copy(this.pipetteGroup.position);
    this.tipPositionWorld.y -= 1.05; // Bottom of disposable tip
    return this.tipPositionWorld;
  }

  /**
   * Evaluates which trigger zone the micropipette tip currently intersects on z = 0.
   */
  public evaluateZoneHit(containers: Record<ContainerId, ContainerState>): ZoneHit {
    const tip = this.getTipWorldPosition();

    // 1. Tip Box pickup zone
    if (Math.abs(tip.x - STATION_X.tipBox) < 0.72 && tip.y >= 0.35 && tip.y <= 1.35) {
      return { zone: 'TIP_BOX' };
    }

    // 2. Biohazard Waste Bin eject zone
    if (Math.abs(tip.x - STATION_X.waste) < 0.75 && tip.y >= 0.4 && tip.y <= 1.75) {
      return { zone: 'WASTE_BIN' };
    }

    // 3. Beakers & Target Flask
    for (const [id, vis] of this.beakers.entries()) {
      if (Math.abs(tip.x - vis.x) <= vis.radius * 0.92) {
        const state = containers[id];
        const fillFrac = state.volume / state.maxVolume;
        const liquidTopY = fillFrac * (vis.height * 0.85);

        if (tip.y > vis.height + 0.35 || tip.y < 0.02) {
          continue;
        }

        if (state.volume <= 0 || tip.y > liquidTopY + 0.04) {
          return { zone: 'ABOVE_LIQUID', containerId: id };
        }

        if (tip.y <= 0.25 && fillFrac > 0.2) {
          return { zone: 'TOO_DEEP', containerId: id };
        }

        return { zone: 'OPTIMAL_ZONE', containerId: id };
      }
    }

    return { zone: 'NONE' };
  }

  public syncState(
    containers: Record<ContainerId, ContainerState>,
    pipetteState: PipetteState,
    loaded: { volume: number; r: number; g: number; b: number } | null,
    isTooDeep: boolean,
    targetGoal: { targetVolume: number; targetR: number; targetG: number; targetB: number }
  ): void {
    // Update beaker & target flask liquids
    for (const [id, vis] of this.beakers.entries()) {
      const st = containers[id];
      const frac = THREE.MathUtils.clamp(st.volume / st.maxVolume, 0, 1);
      vis.liquidMesh.visible = frac > 0.005;
      vis.liquidMesh.scale.y = Math.max(0.001, frac);
      vis.liquidMat.color.setRGB(st.r / 255, st.g / 255, st.b / 255);

      if (id === 'target' && vis.goalRingMat && vis.ghostLine) {
        vis.goalRingMat.color.setRGB(
          targetGoal.targetR / 255,
          targetGoal.targetG / 255,
          targetGoal.targetB / 255
        );
        const goalFrac = THREE.MathUtils.clamp(targetGoal.targetVolume / st.maxVolume, 0.05, 1);
        vis.ghostLine.position.y = goalFrac * (vis.height * 0.85);
      }
    }

    // Update pipette tip visibility & loaded liquid
    const hasTip = pipetteState !== 'NO_TIP';
    this.tipConeMesh.visible = hasTip;

    if (isTooDeep && hasTip) {
      this.tipConeMat.emissive.setHex(0xfacc15);
      this.tipConeMat.emissiveIntensity = 0.6;
    } else if (pipetteState === 'USED_DIRTY') {
      this.tipConeMat.emissive.setHex(0x94a3b8);
      this.tipConeMat.emissiveIntensity = 0.15;
    } else {
      this.tipConeMat.emissive.setHex(0x000000);
      this.tipConeMat.emissiveIntensity = 0;
    }

    if (pipetteState === 'LOADED' && loaded) {
      this.tipLiquidMesh.visible = true;
      this.tipLiquidMat.color.setRGB(loaded.r / 255, loaded.g / 255, loaded.b / 255);
    } else {
      this.tipLiquidMesh.visible = false;
    }
  }

  public spawnEjectedTip(): void {
    const tipGeo = new THREE.ConeGeometry(0.085, 0.52, 14);
    tipGeo.rotateX(Math.PI);
    const tipMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      transparent: true,
      opacity: 0.78
    });
    const mesh = new THREE.Mesh(tipGeo, tipMat);
    mesh.position.copy(this.pipetteGroup.position);
    mesh.position.y -= 0.85;
    this.scene.add(mesh);
    this.fallingTips.push({ mesh, vy: -0.5, age: 0 });
  }

  public spawnParticles(
    kind: 'droplet' | 'bubble' | 'smoke',
    origin: THREE.Vector3,
    rgb?: { r: number; g: number; b: number }
  ): void {
    const count = kind === 'smoke' ? 14 : 8;
    for (let i = 0; i < count; i++) {
      let color = 0x38bdf8;
      if (kind === 'droplet' && rgb) {
        color = (rgb.r << 16) | (rgb.g << 8) | rgb.b;
      } else if (kind === 'smoke') {
        color = 0x5c442c;
      } else if (kind === 'bubble') {
        color = 0xe0f2fe;
      }

      const mat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: kind === 'smoke' ? 0.75 : 0.9
      });
      const mesh = new THREE.Mesh(this.particleGeo, mat);
      mesh.position.copy(origin);
      if (kind === 'smoke') {
        mesh.scale.setScalar(2.0);
      }

      this.scene.add(mesh);
      this.particles.push({
        mesh,
        mat,
        vx: (Math.random() - 0.5) * (kind === 'smoke' ? 1.8 : 0.9),
        vy: kind === 'droplet' ? -1.4 - Math.random() * 0.8 : 0.9 + Math.random() * 1.2,
        vz: (Math.random() - 0.5) * 0.5,
        age: 0,
        maxAge: kind === 'smoke' ? 0.95 : 0.55
      });
    }
  }

  public getLabelProjections(): LabelProjection[] {
    const out: LabelProjection[] = [];
    const width = window.innerWidth;
    const height = window.innerHeight;
    const temp = new THREE.Vector3();

    const projectPoint = (id: string, wx: number, wy: number) => {
      temp.set(wx, wy, 0).project(this.camera);
      const visible = temp.z < 1;
      out.push({
        id,
        screenX: (temp.x * 0.5 + 0.5) * width,
        screenY: (-temp.y * 0.5 + 0.5) * height,
        visible
      });
    };

    projectPoint('tipBox', STATION_X.tipBox, 1.15);
    for (const [id, vis] of this.beakers.entries()) {
      projectPoint(id, vis.x, vis.height + 0.45);
    }
    projectPoint('waste', STATION_X.waste, 1.65);

    return out;
  }

  public updateAndRender(dt: number): void {
    // Smooth pipette motion & plunger depression
    this.pipetteGroup.position.lerp(this.targetPipettePos, Math.min(1, dt * 18));
    const targetPlungerY = 0.82 - this.plungerDepress * 0.16;
    this.plungerMesh.position.y = THREE.MathUtils.lerp(
      this.plungerMesh.position.y,
      targetPlungerY,
      Math.min(1, dt * 20)
    );

    // Falling ejected tips (gravity)
    for (let i = this.fallingTips.length - 1; i >= 0; i--) {
      const ft = this.fallingTips[i];
      ft.age += dt;
      ft.vy -= 9.8 * dt;
      ft.mesh.position.y += ft.vy * dt;
      ft.mesh.rotation.z += dt * 2.5;
      if (ft.age > 0.8 || ft.mesh.position.y < -0.5) {
        this.scene.remove(ft.mesh);
        ft.mesh.geometry.dispose();
        (ft.mesh.material as THREE.Material).dispose();
        this.fallingTips.splice(i, 1);
      }
    }

    // Particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.age += dt;
      if (p.age >= p.maxAge) {
        this.scene.remove(p.mesh);
        p.mat.dispose();
        this.particles.splice(i, 1);
      } else {
        p.mesh.position.x += p.vx * dt;
        p.mesh.position.y += p.vy * dt;
        p.mesh.position.z += p.vz * dt;
        p.mat.opacity = 1 - p.age / p.maxAge;
      }
    }

    this.renderer.render(this.scene, this.camera);
  }

  private _setupLights(): void {
    const ambient = new THREE.AmbientLight(0xffffff, 1.2);
    this.scene.add(ambient);

    const dir = new THREE.DirectionalLight(0xffffff, 1.5);
    dir.position.set(3, 8, 6);
    this.scene.add(dir);

    const rim = new THREE.DirectionalLight(0x93c5fd, 0.7);
    rim.position.set(-5, 4, -3);
    this.scene.add(rim);
  }

  private _setupLabMat(): void {
    const matGeo = new THREE.PlaneGeometry(11.5, 2.8);
    matGeo.rotateX(-Math.PI / 2);
    const matMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      transparent: true,
      opacity: 0.45,
      roughness: 0.85
    });
    const mat = new THREE.Mesh(matGeo, matMat);
    mat.position.set(0, -0.02, 0);
    this.scene.add(mat);
  }

  private _setupTipBox(): void {
    const group = new THREE.Group();
    group.position.set(STATION_X.tipBox, 0, 0);

    const boxGeo = new THREE.BoxGeometry(1.1, 0.55, 0.85);
    const boxMat = new THREE.MeshStandardMaterial({
      color: 0x0ea5e9,
      transparent: true,
      opacity: 0.72,
      roughness: 0.25
    });
    const box = new THREE.Mesh(boxGeo, boxMat);
    box.position.y = 0.275;
    group.add(box);

    // Little sterile tip cones inside the rack
    const tipGeo = new THREE.ConeGeometry(0.06, 0.28, 10);
    const tipMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, transparent: true, opacity: 0.85 });
    for (let ix = -1; ix <= 1; ix++) {
      for (let iz = -1; iz <= 1; iz++) {
        const t = new THREE.Mesh(tipGeo, tipMat);
        t.position.set(ix * 0.28, 0.58, iz * 0.22);
        group.add(t);
      }
    }

    this.scene.add(group);
  }

  private _setupBeaker(id: ContainerId, x: number, radius: number, height: number): void {
    const group = new THREE.Group();
    group.position.set(x, 0, 0);

    // Glass wall
    const glassGeo = new THREE.CylinderGeometry(radius, radius * 0.96, height, 28, 1, true);
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0xe2e8f0,
      transparent: true,
      opacity: 0.28,
      roughness: 0.1,
      metalness: 0.05,
      side: THREE.DoubleSide
    });
    const glassMesh = new THREE.Mesh(glassGeo, glassMat);
    glassMesh.position.y = height / 2;
    group.add(glassMesh);

    // Bottom disk
    const baseGeo = new THREE.CircleGeometry(radius * 0.96, 28);
    baseGeo.rotateX(-Math.PI / 2);
    const baseMesh = new THREE.Mesh(baseGeo, glassMat);
    baseMesh.position.y = 0.01;
    group.add(baseMesh);

    // Rim torus
    const rimGeo = new THREE.TorusGeometry(radius, 0.032, 10, 32);
    rimGeo.rotateX(Math.PI / 2);
    const rimMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.2 });
    const rimMesh = new THREE.Mesh(rimGeo, rimMat);
    rimMesh.position.y = height;
    group.add(rimMesh);

    // Inner liquid cylinder pivoted at bottom face
    const maxLiquidH = height * 0.85;
    const liqGeo = new THREE.CylinderGeometry(radius * 0.88, radius * 0.85, maxLiquidH, 24);
    liqGeo.translate(0, maxLiquidH / 2, 0);
    const liqMat = new THREE.MeshStandardMaterial({
      color: 0x0066ff,
      transparent: true,
      opacity: 0.82,
      roughness: 0.18
    });
    const liqMesh = new THREE.Mesh(liqGeo, liqMat);
    liqMesh.position.y = 0.02;
    group.add(liqMesh);

    this.scene.add(group);
    this.beakers.set(id, {
      id,
      x,
      radius,
      height,
      group,
      liquidMesh: liqMesh,
      liquidMat: liqMat,
      labelAnchor: new THREE.Vector3(x, height + 0.45, 0)
    });
  }

  private _setupTargetFlask(x: number): void {
    const radius = 0.64;
    const height = 1.65;
    this._setupBeaker('target', x, radius, height);
    const vis = this.beakers.get('target');
    if (!vis) return;

    // Goal color swatch ring around base
    const goalGeo = new THREE.TorusGeometry(radius + 0.1, 0.045, 10, 36);
    goalGeo.rotateX(Math.PI / 2);
    const goalMat = new THREE.MeshBasicMaterial({ color: 0x00ff88 });
    const goalRing = new THREE.Mesh(goalGeo, goalMat);
    goalRing.position.y = 0.04;
    vis.group.add(goalRing);

    // Ghost target volume ring
    const ghostGeo = new THREE.TorusGeometry(radius * 0.94, 0.018, 8, 32);
    ghostGeo.rotateX(Math.PI / 2);
    const ghostMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.7
    });
    const ghostLine = new THREE.Mesh(ghostGeo, ghostMat);
    ghostLine.position.y = 0.7;
    vis.group.add(ghostLine);

    vis.goalRingMat = goalMat;
    vis.ghostLine = ghostLine;
  }

  private _setupWasteBin(): void {
    const group = new THREE.Group();
    group.position.set(STATION_X.waste, 0, 0);

    const binGeo = new THREE.CylinderGeometry(0.55, 0.44, 1.2, 20, 1, true);
    const binMat = new THREE.MeshStandardMaterial({
      color: 0xdc2626,
      transparent: true,
      opacity: 0.75,
      side: THREE.DoubleSide
    });
    const bin = new THREE.Mesh(binGeo, binMat);
    bin.position.y = 0.6;
    group.add(bin);

    const rimGeo = new THREE.TorusGeometry(0.55, 0.04, 10, 28);
    rimGeo.rotateX(Math.PI / 2);
    const rimMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.3 });
    const rim = new THREE.Mesh(rimGeo, rimMat);
    rim.position.y = 1.2;
    group.add(rim);

    this.scene.add(group);
  }

  private _setupPipette(): void {
    // Barrel body
    const barrelGeo = new THREE.CylinderGeometry(0.11, 0.09, 0.95, 16);
    const barrelMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.3 });
    const barrel = new THREE.Mesh(barrelGeo, barrelMat);
    barrel.position.y = 0.25;
    this.pipetteGroup.add(barrel);

    // Grip collar
    const collarGeo = new THREE.CylinderGeometry(0.145, 0.145, 0.16, 16);
    const collarMat = new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.25 });
    const collar = new THREE.Mesh(collarGeo, collarMat);
    collar.position.y = 0.56;
    this.pipetteGroup.add(collar);

    // Animated plunger rod on top
    const plungerGeo = new THREE.CylinderGeometry(0.045, 0.045, 0.36, 12);
    const plungerMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.2 });
    this.plungerMesh = new THREE.Mesh(plungerGeo, plungerMat);
    this.plungerMesh.position.y = 0.82;
    this.pipetteGroup.add(this.plungerMesh);

    // Narrow nozzle
    const nozzleGeo = new THREE.CylinderGeometry(0.055, 0.032, 0.36, 12);
    const nozzleMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.3 });
    const nozzle = new THREE.Mesh(nozzleGeo, nozzleMat);
    nozzle.position.y = -0.38;
    this.pipetteGroup.add(nozzle);

    // Disposable translucent tip cone
    const tipGeo = new THREE.ConeGeometry(0.075, 0.55, 16);
    tipGeo.rotateX(Math.PI);
    this.tipConeMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      transparent: true,
      opacity: 0.55,
      roughness: 0.15
    });
    this.tipConeMesh = new THREE.Mesh(tipGeo, this.tipConeMat);
    this.tipConeMesh.position.y = -0.78;
    this.tipConeMesh.visible = false;
    this.pipetteGroup.add(this.tipConeMesh);

    // Inner liquid inside disposable tip
    const tipLiqGeo = new THREE.ConeGeometry(0.045, 0.32, 12);
    tipLiqGeo.rotateX(Math.PI);
    this.tipLiquidMat = new THREE.MeshStandardMaterial({
      color: 0x0066ff,
      transparent: true,
      opacity: 0.9
    });
    this.tipLiquidMesh = new THREE.Mesh(tipLiqGeo, this.tipLiquidMat);
    this.tipLiquidMesh.position.y = -0.88;
    this.tipLiquidMesh.visible = false;
    this.pipetteGroup.add(this.tipLiquidMesh);

    this.pipetteGroup.position.set(0, 2.0, 0);
    this.scene.add(this.pipetteGroup);
  }

  private _setupDebugZones(): void {
    const addWireBox = (id: string, x: number, yCenter: number, w: number, h: number, color: number) => {
      const box = new THREE.BoxGeometry(w, h, 0.8);
      const edges = new THREE.EdgesGeometry(box);
      const mat = new THREE.LineBasicMaterial({ color });
      const wire = new THREE.LineSegments(edges, mat);
      wire.position.set(x, yCenter, 0);
      this.debugGroup.add(wire);
      this.debugBoxes.set(id, wire);
    };

    addWireBox('TIP_BOX', STATION_X.tipBox, 0.85, 1.4, 1.0, 0x38bdf8);
    addWireBox('WASTE_BIN', STATION_X.waste, 1.1, 1.45, 1.35, 0xef4444);

    for (const [id, vis] of this.beakers.entries()) {
      addWireBox(`${id}_ABOVE`, vis.x, vis.height * 0.78, vis.radius * 1.8, vis.height * 0.5, 0xfbbf24);
      addWireBox(`${id}_OPT`, vis.x, vis.height * 0.38, vis.radius * 1.8, vis.height * 0.35, 0x22c55e);
      addWireBox(`${id}_DEEP`, vis.x, 0.14, vis.radius * 1.8, 0.25, 0xf43f5e);
    }
  }

  public dispose(): void {
    this.particleGeo.dispose();
    this.renderer.dispose();
  }
}
