/**
 * @fileoverview Strict micropipette state machine, volume-weighted RGB mixing,
 * per-beaker zone evaluation, and "Clean Transfer Challenge" protocol generator.
 */

export type PipetteState = 'NO_TIP' | 'CLEAN_TIP' | 'LOADED' | 'USED_DIRTY';

export type ContainerId = 'blue' | 'yellow' | 'clear' | 'target';

export type ZoneType =
  | 'NONE'
  | 'TIP_BOX'
  | 'WASTE_BIN'
  | 'ABOVE_LIQUID'
  | 'OPTIMAL_ZONE'
  | 'TOO_DEEP';

export interface ZoneHit {
  zone: ZoneType;
  containerId?: ContainerId;
}

export interface ContainerState {
  id: ContainerId;
  name: string;
  volume: number;
  maxVolume: number;
  r: number;
  g: number;
  b: number;
  contaminated: boolean;
}

export interface LoadedLiquid {
  volume: number;
  r: number;
  g: number;
  b: number;
  sourceId: ContainerId;
}

export interface ProtocolStep {
  reagentId: 'blue' | 'yellow' | 'clear';
  label: string;
  units: number;
  completedUnits: number;
}

export interface ProtocolChallenge {
  description: string;
  steps: ProtocolStep[];
  targetVolume: number;
  targetR: number;
  targetG: number;
  targetB: number;
}

export type LabEvent =
  | { type: 'tip_attach' }
  | { type: 'tip_eject' }
  | { type: 'aspirate'; containerId: ContainerId; r: number; g: number; b: number }
  | { type: 'dispense'; containerId: ContainerId; r: number; g: number; b: number }
  | { type: 'air_bubbles'; message: string }
  | { type: 'contaminate'; containerId: ContainerId; message: string }
  | { type: 'too_deep_warning'; message: string }
  | { type: 'error'; message: string }
  | { type: 'challenge_complete'; accuracyPct: number; bonus: number };

export const PIPETTE_UNIT_UL = 50;
export const TARGET_RGB_TOLERANCE = 32;

const REAGENT_DEFS: Record<'blue' | 'yellow' | 'clear', { name: string; r: number; g: number; b: number }> = {
  blue: { name: 'Blue Dye', r: 0, g: 102, b: 255 },
  yellow: { name: 'Yellow Dye', r: 255, g: 215, b: 0 },
  clear: { name: 'Clear Diluent', r: 220, g: 240, b: 255 }
};

export class LabSimulation {
  public pipetteState: PipetteState = 'NO_TIP';
  public loaded: LoadedLiquid | null = null;
  public lastTouchedReagent: ContainerId | null = null;
  public score = 0;
  public challengeCompleted = false;
  public lastAccuracyPct = 0;
  public isTooDeep = false;

  public containers: Record<ContainerId, ContainerState>;
  public challenge: ProtocolChallenge;

  private _contaminatedPairCache = new Set<string>();
  private _lastDeepWarningMs = 0;

  constructor() {
    this.containers = this._createInitialContainers();
    this.challenge = this._generateChallenge();
  }

  private _createInitialContainers(): Record<ContainerId, ContainerState> {
    return {
      blue: {
        id: 'blue',
        name: REAGENT_DEFS.blue.name,
        volume: 300,
        maxVolume: 400,
        r: REAGENT_DEFS.blue.r,
        g: REAGENT_DEFS.blue.g,
        b: REAGENT_DEFS.blue.b,
        contaminated: false
      },
      yellow: {
        id: 'yellow',
        name: REAGENT_DEFS.yellow.name,
        volume: 300,
        maxVolume: 400,
        r: REAGENT_DEFS.yellow.r,
        g: REAGENT_DEFS.yellow.g,
        b: REAGENT_DEFS.yellow.b,
        contaminated: false
      },
      clear: {
        id: 'clear',
        name: REAGENT_DEFS.clear.name,
        volume: 300,
        maxVolume: 400,
        r: REAGENT_DEFS.clear.r,
        g: REAGENT_DEFS.clear.g,
        b: REAGENT_DEFS.clear.b,
        contaminated: false
      },
      target: {
        id: 'target',
        name: 'Mixing Flask',
        volume: 0,
        maxVolume: 300,
        r: 220,
        g: 240,
        b: 255,
        contaminated: false
      }
    };
  }

  private _generateChallenge(): ProtocolChallenge {
    const presets: Array<Array<{ reagentId: 'blue' | 'yellow' | 'clear'; units: number }>> = [
      [
        { reagentId: 'blue', units: 2 },
        { reagentId: 'yellow', units: 1 }
      ],
      [
        { reagentId: 'blue', units: 1 },
        { reagentId: 'yellow', units: 2 }
      ],
      [
        { reagentId: 'blue', units: 1 },
        { reagentId: 'yellow', units: 1 },
        { reagentId: 'clear', units: 1 }
      ],
      [
        { reagentId: 'blue', units: 2 },
        { reagentId: 'clear', units: 2 }
      ],
      [
        { reagentId: 'yellow', units: 2 },
        { reagentId: 'clear', units: 1 }
      ]
    ];

    const chosen = presets[Math.floor(Math.random() * presets.length)];
    let totalVol = 0;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;

    const steps: ProtocolStep[] = chosen.map((item) => {
      const def = REAGENT_DEFS[item.reagentId];
      const vol = item.units * PIPETTE_UNIT_UL;
      totalVol += vol;
      sumR += def.r * vol;
      sumG += def.g * vol;
      sumB += def.b * vol;

      return {
        reagentId: item.reagentId,
        label: `${item.units}× ${def.name.split(' ')[0]} (${vol} µL)`,
        units: item.units,
        completedUnits: 0
      };
    });

    return {
      description: `Goal: ${steps.map((s) => s.label).join(' + ')}`,
      steps,
      targetVolume: totalVol,
      targetR: Math.round(sumR / totalVol),
      targetG: Math.round(sumG / totalVol),
      targetB: Math.round(sumB / totalVol)
    };
  }

  public resetLab(newChallenge = false): void {
    this.pipetteState = 'NO_TIP';
    this.loaded = null;
    this.lastTouchedReagent = null;
    this.challengeCompleted = false;
    this.lastAccuracyPct = 0;
    this.isTooDeep = false;
    this._contaminatedPairCache.clear();
    this.containers = this._createInitialContainers();
    if (newChallenge) {
      this.challenge = this._generateChallenge();
    } else {
      this.challenge.steps.forEach((s) => {
        s.completedUnits = 0;
      });
    }
  }

  public newChallenge(): void {
    this.resetLab(true);
  }

  /**
   * Called continuously when hovering/moving inside zones to check tip pickup,
   * cross-contamination on dip, and TOO_DEEP depth warnings.
   */
  public evaluateHover(hit: ZoneHit): LabEvent[] {
    const events: LabEvent[] = [];

    // Tip Box auto-pickup when NO_TIP
    if (hit.zone === 'TIP_BOX' && this.pipetteState === 'NO_TIP') {
      this.pipetteState = 'CLEAN_TIP';
      this.loaded = null;
      this.lastTouchedReagent = null;
      events.push({ type: 'tip_attach' });
      return events;
    }

    // Check TOO_DEEP status
    this.isTooDeep = hit.zone === 'TOO_DEEP';
    if (this.isTooDeep && this.pipetteState !== 'NO_TIP') {
      const now = performance.now();
      if (now - this._lastDeepWarningMs > 2500) {
        this._lastDeepWarningMs = now;
        events.push({
          type: 'too_deep_warning',
          message: 'Too deep — wipe tip risk'
        });
      }
    }

    // Check dip cross-contamination in source reagent beakers
    if (
      (hit.zone === 'OPTIMAL_ZONE' || hit.zone === 'TOO_DEEP') &&
      hit.containerId &&
      hit.containerId !== 'target'
    ) {
      if (
        (this.pipetteState === 'USED_DIRTY' || this.pipetteState === 'LOADED') &&
        this.lastTouchedReagent !== null &&
        this.lastTouchedReagent !== hit.containerId
      ) {
        const key = `${hit.containerId}:${this.lastTouchedReagent}`;
        const beaker = this.containers[hit.containerId];
        if (!beaker.contaminated || !this._contaminatedPairCache.has(key)) {
          this._contaminatedPairCache.add(key);
          beaker.contaminated = true;
          beaker.r = 92;
          beaker.g = 68;
          beaker.b = 44;
          this.score -= 25;
          events.push({
            type: 'contaminate',
            containerId: hit.containerId,
            message: `Cross-contamination in ${beaker.name}! (-25 pts)`
          });
        }
      }
    }

    return events;
  }

  /**
   * Ejects any attached tip (valid everywhere, best over WASTE_BIN).
   */
  public ejectTip(overWasteBin: boolean): LabEvent[] {
    if (this.pipetteState === 'NO_TIP') return [];
    this.pipetteState = 'NO_TIP';
    this.loaded = null;
    this.lastTouchedReagent = null;
    this.isTooDeep = false;
    if (overWasteBin) {
      this.score += 10;
    }
    return [{ type: 'tip_eject' }];
  }

  /**
   * Handles primary pinch engage (dispense if LOADED) or release (aspirate if CLEAN_TIP).
   * Using engage for dispense and release for aspirate mimics real micropipette mechanics!
   */
  public handlePinchEngage(hit: ZoneHit): LabEvent[] {
    const events: LabEvent[] = [];

    if (this.pipetteState === 'NO_TIP') {
      this.score -= 10;
      events.push({ type: 'error', message: 'Attach a sterile tip first! (-10 pts)' });
      return events;
    }

    // Dispense when LOADED and over/inside any container
    if (this.pipetteState === 'LOADED' && this.loaded && hit.containerId) {
      const dest = this.containers[hit.containerId];
      if (dest.volume + this.loaded.volume > dest.maxVolume) {
        events.push({ type: 'error', message: `${dest.name} is full!` });
        return events;
      }

      const prevVol = dest.volume;
      const addVol = this.loaded.volume;
      const newVol = prevVol + addVol;

      // Volume-weighted RGB mixing
      dest.r = Math.round((dest.r * prevVol + this.loaded.r * addVol) / newVol);
      dest.g = Math.round((dest.g * prevVol + this.loaded.g * addVol) / newVol);
      dest.b = Math.round((dest.b * prevVol + this.loaded.b * addVol) / newVol);
      dest.volume = newVol;

      if (this.loaded.sourceId !== 'target' && this.containers[this.loaded.sourceId].contaminated) {
        dest.contaminated = true;
      }

      // Update challenge progress if dispensed into target flask
      if (dest.id === 'target') {
        const step = this.challenge.steps.find((s) => s.reagentId === this.loaded?.sourceId);
        if (step) {
          step.completedUnits += 1;
        }
      }

      const dispR = this.loaded.r;
      const dispG = this.loaded.g;
      const dispB = this.loaded.b;

      this.pipetteState = 'USED_DIRTY';
      this.loaded = null;

      events.push({
        type: 'dispense',
        containerId: dest.id,
        r: dispR,
        g: dispG,
        b: dispB
      });

      this._checkChallengeCompletion(events);
      return events;
    }

    return events;
  }

  public handlePinchRelease(hit: ZoneHit): LabEvent[] {
    const events: LabEvent[] = [];

    if (this.pipetteState === 'NO_TIP') return events;

    if (this.pipetteState === 'CLEAN_TIP' || this.pipetteState === 'USED_DIRTY') {
      if (hit.zone === 'ABOVE_LIQUID' && hit.containerId) {
        this.score -= 10;
        events.push({ type: 'air_bubbles', message: 'Drawing air! Submerge tip below meniscus (-10 pts)' });
        return events;
      }

      if ((hit.zone === 'OPTIMAL_ZONE' || hit.zone === 'TOO_DEEP') && hit.containerId) {
        const src = this.containers[hit.containerId];

        if (src.volume < PIPETTE_UNIT_UL) {
          events.push({ type: 'error', message: `${src.name} is empty!` });
          return events;
        }

        // Cannot aspirate cleanly with a dirty tip from another reagent
        if (
          this.pipetteState === 'USED_DIRTY' &&
          this.lastTouchedReagent !== null &&
          this.lastTouchedReagent !== src.id
        ) {
          src.contaminated = true;
          src.r = 92;
          src.g = 68;
          src.b = 44;
          this.score -= 25;
          events.push({
            type: 'contaminate',
            containerId: src.id,
            message: `Cross-contamination in ${src.name}! (-25 pts)`
          });
          return events;
        }

        src.volume -= PIPETTE_UNIT_UL;
        this.pipetteState = 'LOADED';
        this.lastTouchedReagent = src.id;
        this.loaded = {
          volume: PIPETTE_UNIT_UL,
          r: src.r,
          g: src.g,
          b: src.b,
          sourceId: src.id
        };

        events.push({
          type: 'aspirate',
          containerId: src.id,
          r: src.r,
          g: src.g,
          b: src.b
        });
      }
    }

    return events;
  }

  private _checkChallengeCompletion(events: LabEvent[]): void {
    if (this.challengeCompleted) return;
    const target = this.containers.target;

    if (target.volume === this.challenge.targetVolume && !target.contaminated) {
      const dr = target.r - this.challenge.targetR;
      const dg = target.g - this.challenge.targetG;
      const db = target.b - this.challenge.targetB;
      const rgbDist = Math.sqrt(dr * dr + dg * dg + db * db);

      if (rgbDist <= TARGET_RGB_TOLERANCE) {
        this.challengeCompleted = true;
        const maxDist = 441.67;
        const accuracyPct = Math.max(0, Math.min(100, 100 - (rgbDist / maxDist) * 100));
        this.lastAccuracyPct = Number(accuracyPct.toFixed(1));
        const bonus = 150;
        this.score += bonus;
        events.push({
          type: 'challenge_complete',
          accuracyPct: this.lastAccuracyPct,
          bonus
        });
      }
    }
  }
}
