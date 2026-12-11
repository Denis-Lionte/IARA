/**
 * @fileoverview Game state & wave manager for PHANTOM FIX: Signal Hunter (v1.1).
 * Manages Signal Beacons (collectibles), Phantom Spoofs (timed threats),
 * score, combo multiplier, wave progression, and signal integrity.
 */

import { distance2D } from './geo.js';

export class GameEngine {
  constructor() {
    this.active = true;
    this.gameOver = false;
    this.score = 0;
    this.combo = 1;
    this.wave = 1;
    this.integrity = 100;
    this.capturedCount = 0;
    this.purgedCount = 0;

    /** @type {Array<{ id: string, type: 'beacon' | 'spoof', x: number, z: number, ttl: number, maxTtl: number }>} */
    this.targets = [];
    this._nextId = 1;
    this._spoofCooldown = 5.0;
  }

  reset() {
    this.gameOver = false;
    this.score = 0;
    this.combo = 1;
    this.wave = 1;
    this.integrity = 100;
    this.capturedCount = 0;
    this.purgedCount = 0;
    this.targets.length = 0;
    this._spoofCooldown = 5.0;
    this.ensureBeacons(3);
  }

  /**
   * Ensures at least `count` Signal Beacons exist around the player/anchor.
   * @param {number} [count=3]
   * @returns {Array<Object>} Newly spawned beacons
   */
  ensureBeacons(count = 3) {
    const spawned = [];
    const currentBeacons = this.targets.filter((t) => t.type === 'beacon').length;
    const needed = Math.max(0, count - currentBeacons);

    for (let i = 0; i < needed; i++) {
      // Spawn in a ring 12m..26m around the local origin (biased slightly North/front)
      const angle = (Math.random() - 0.5) * Math.PI * 1.5; // Mostly forward arc (-135°..+135° from North)
      const dist = 12 + Math.random() * 14;
      const x = Math.sin(angle) * dist;
      const z = Math.cos(angle) * dist; // +North

      const beacon = {
        id: `beacon-${this._nextId++}`,
        type: 'beacon',
        x,
        z,
        ttl: Infinity,
        maxTtl: Infinity
      };
      this.targets.push(beacon);
      spawned.push(beacon);
    }
    return spawned;
  }

  /**
   * Spawns a timed Phantom Spoof threat at (x, z).
   * @param {number} [x]
   * @param {number} [z]
   * @returns {Object | null}
   */
  spawnSpoof(x = null, z = null) {
    if (this.gameOver) return null;
    const activeSpoofs = this.targets.filter((t) => t.type === 'spoof').length;
    if (activeSpoofs >= 3) return null;

    if (x === null || z === null) {
      const angle = (Math.random() - 0.5) * Math.PI * 1.4;
      const dist = 10 + Math.random() * 15;
      x = Math.sin(angle) * dist;
      z = Math.cos(angle) * dist;
    }

    const ttl = Math.max(5.5, 9.5 - this.wave * 0.4);
    const spoof = {
      id: `spoof-${this._nextId++}`,
      type: 'spoof',
      x,
      z,
      ttl,
      maxTtl: ttl
    };
    this.targets.push(spoof);
    return spoof;
  }

  /**
   * Advances game timers (spoof countdowns, periodic spoof waves).
   * @param {number} dt - Delta time in seconds.
   * @returns {{ expiredSpoofs: string[], spawnedSpoofs: Object[], integrityChanged: boolean }}
   */
  tick(dt) {
    if (!this.active || this.gameOver) {
      return { expiredSpoofs: [], spawnedSpoofs: [], integrityChanged: false };
    }

    const expiredSpoofs = [];
    const spawnedSpoofs = [];
    let integrityChanged = false;

    for (let i = this.targets.length - 1; i >= 0; i--) {
      const t = this.targets[i];
      if (t.type === 'spoof') {
        t.ttl -= dt;
        if (t.ttl <= 0) {
          expiredSpoofs.push(t.id);
          this.targets.splice(i, 1);
          this.integrity = Math.max(0, this.integrity - 15);
          this.combo = 1;
          integrityChanged = true;
          if (this.integrity <= 0) {
            this.gameOver = true;
          }
        }
      }
    }

    if (!this.gameOver) {
      this._spoofCooldown -= dt;
      if (this._spoofCooldown <= 0) {
        const s = this.spawnSpoof();
        if (s) spawnedSpoofs.push(s);
        this._spoofCooldown = Math.max(3.5, 8.0 - this.wave * 0.55);
      }
    }

    return { expiredSpoofs, spawnedSpoofs, integrityChanged };
  }

  /**
   * Checks if the Kalman-smoothed player position is within capture radius of any beacon.
   * @param {number} kx
   * @param {number} kz
   * @param {number} [captureRadiusM=6.0]
   * @returns {Array<{ target: Object, points: number, leveledUp: boolean }>}
   */
  checkProximityCaptures(kx, kz, captureRadiusM = 6.0) {
    if (!this.active || this.gameOver) return [];
    const results = [];

    for (let i = this.targets.length - 1; i >= 0; i--) {
      const t = this.targets[i];
      if (t.type === 'beacon' && distance2D(kx, kz, t.x, t.z) <= captureRadiusM) {
        results.push(this.hitTarget(t.id, true));
      }
    }
    return results.filter(Boolean);
  }

  /**
   * Handles capturing a beacon or purging a phantom spoof by ID.
   * @param {string} targetId
   * @param {boolean} [isProximity=false]
   * @returns {{ target: Object, points: number, leveledUp: boolean, newBeacons: Object[] } | null}
   */
  hitTarget(targetId, isProximity = false) {
    if (!this.active || this.gameOver) return null;

    const idx = this.targets.findIndex((t) => t.id === targetId);
    if (idx === -1) return null;

    const target = this.targets[idx];
    this.targets.splice(idx, 1);

    let points = 0;
    let leveledUp = false;

    if (target.type === 'beacon') {
      const base = isProximity ? 250 : 100;
      points = base * this.combo;
      this.score += points;
      this.capturedCount += 1;
      this.combo = Math.min(5, this.combo + 1);
      this.integrity = Math.min(100, this.integrity + 4);

      const newWave = 1 + Math.floor(this.capturedCount / 4);
      if (newWave > this.wave) {
        this.wave = newWave;
        leveledUp = true;
      }
    } else {
      points = 150 * this.combo;
      this.score += points;
      this.purgedCount += 1;
      this.combo = Math.min(5, this.combo + 1);
      this.integrity = Math.min(100, this.integrity + 8);
    }

    const newBeacons = this.ensureBeacons(3);
    return { target, points, leveledUp, newBeacons };
  }
}
