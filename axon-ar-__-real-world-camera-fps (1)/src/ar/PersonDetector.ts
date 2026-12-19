import * as tf from '@tensorflow/tfjs';
import * as cocoSsd from '@tensorflow-models/coco-ssd';

export type TargetingStatus = 'LOADING TARGETING...' | 'TARGETING ONLINE' | 'DETECTOR ERROR';
export type HitZone = 'HEAD' | 'BODY' | 'LEGS';

export interface TrackedPerson {
  id: number;
  // Normalized 0..1 coordinates mapped to the visible object-cover viewport
  x: number;
  y: number;
  w: number;
  h: number;
  vx: number;
  vy: number;
  score: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  eliminatedAt: number;
  hitFlashUntil: number;
  muzzleFlashUntil: number;
  nextFireAt: number;
  lastSeenAt: number;
  lastExtrapolatedAt: number;
  missedFrames: number;
}

export interface HitResult {
  hit: boolean;
  targetId: number;
  zone: HitZone;
  damage: number;
  eliminated: boolean;
  hitScreenX: number;
  hitScreenY: number;
}

export interface DamagePopup {
  id: number;
  x: number;
  y: number;
  damage: number;
  zone: HitZone;
  createdAt: number;
}

export const TARGET_MAX_HP = 3;
const RESPAWN_MS = 5000;
const TRACK_GRACE_MS = 550;

export class PersonDetectorTracker {
  private model: cocoSsd.ObjectDetection | null = null;
  private status: TargetingStatus = 'LOADING TARGETING...';
  private backendName: 'webgl' | 'cpu' | 'initializing' = 'initializing';
  private offscreenCanvas: HTMLCanvasElement;
  private offscreenCtx: CanvasRenderingContext2D;
  private targets: TrackedPerson[] = [];
  private nextTargetId = 1;
  private busy = false;
  private disposed = false;
  private revision = 0;

  constructor() {
    this.offscreenCanvas = document.createElement('canvas');
    this.offscreenCanvas.width = 256;
    this.offscreenCanvas.height = 192;
    this.offscreenCtx = this.offscreenCanvas.getContext('2d', { willReadFrequently: false })!;
  }

  public getStatus(): TargetingStatus {
    return this.status;
  }

  public getBackend(): string {
    return this.backendName;
  }

  public getDetectIntervalMs(): number {
    return this.backendName === 'cpu' ? 110 : 55;
  }

  public getTargets(): TrackedPerson[] {
    return this.targets;
  }

  public getRevision(): number {
    return this.revision;
  }

  /**
   * Initializes TensorFlow.js trying GPU (WebGL) first, falling back to CPU.
   * Never spawns fake bots if detection fails or nobody is in frame.
   */
  public async init(onStatusChange?: (status: TargetingStatus) => void): Promise<void> {
    this.status = 'LOADING TARGETING...';
    onStatusChange?.(this.status);

    try {
      let gpuOk = false;
      try {
        await tf.setBackend('webgl');
        await tf.ready();
        if (tf.getBackend() === 'webgl') {
          gpuOk = true;
          this.backendName = 'webgl';
        }
      } catch {
        gpuOk = false;
      }

      if (!gpuOk) {
        await tf.setBackend('cpu');
        await tf.ready();
        this.backendName = 'cpu';
      }

      this.model = await cocoSsd.load({ base: 'lite_mobilenet_v2' });

      // Warm up inference pipeline once
      this.offscreenCtx.fillStyle = '#000';
      this.offscreenCtx.fillRect(0, 0, this.offscreenCanvas.width, this.offscreenCanvas.height);
      await this.model.detect(this.offscreenCanvas, 1, 0.5);

      if (!this.disposed) {
        this.status = 'TARGETING ONLINE';
        onStatusChange?.(this.status);
      }
    } catch {
      if (this.backendName !== 'cpu') {
        try {
          await tf.setBackend('cpu');
          await tf.ready();
          this.backendName = 'cpu';
          this.model = await cocoSsd.load({ base: 'lite_mobilenet_v2' });
          if (!this.disposed) {
            this.status = 'TARGETING ONLINE';
            onStatusChange?.(this.status);
          }
          return;
        } catch {
          // fall through
        }
      }
      if (!this.disposed) {
        this.status = 'DETECTOR ERROR';
        onStatusChange?.(this.status);
      }
    }
  }

  /**
   * Fast frame detection mapped cleanly onto the visible object-cover camera viewport.
   */
  public async detectFrame(
    video: HTMLVideoElement,
    viewWidth: number,
    viewHeight: number,
    now: number,
    mirrored = false,
  ): Promise<void> {
    if (this.disposed || !this.model || this.busy || document.hidden) return;
    if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) return;

    this.busy = true;
    try {
      const vw = video.videoWidth;
      const vh = video.videoHeight;

      // GPU uses 300px width for crisp range; CPU uses 208px for fast framerate
      const detW = this.backendName === 'cpu' ? 208 : 300;
      const detH = Math.max(140, Math.round((vh / vw) * detW));
      if (this.offscreenCanvas.width !== detW || this.offscreenCanvas.height !== detH) {
        this.offscreenCanvas.width = detW;
        this.offscreenCanvas.height = detH;
      }

      this.offscreenCtx.drawImage(video, 0, 0, detW, detH);
      const predictions = await this.model.detect(this.offscreenCanvas, 8, 0.34);

      const videoAspect = vw / vh;
      const viewAspect = viewWidth / Math.max(1, viewHeight);

      let scaleX = 1;
      let scaleY = 1;
      let offsetX = 0;
      let offsetY = 0;

      if (viewAspect > videoAspect) {
        const renderedH = viewWidth / videoAspect;
        scaleX = 1;
        scaleY = renderedH / viewHeight;
        offsetY = (viewHeight - renderedH) / (2 * viewHeight);
      } else {
        const renderedW = viewHeight * videoAspect;
        scaleX = renderedW / viewWidth;
        scaleY = 1;
        offsetX = (viewWidth - renderedW) / (2 * viewWidth);
      }

      const rawPeople = predictions
        .filter((p) => p.class === 'person' && p.score >= 0.34)
        .map((p) => {
          const [bx, by, bw, bh] = p.bbox;
          const nxRaw = bx / detW;
          const ny = (by / detH) * scaleY + offsetY;
          const nw = (bw / detW) * scaleX;
          const nh = (bh / detH) * scaleY;
          let nx = nxRaw * scaleX + offsetX;
          if (mirrored) {
            nx = 1 - (nx + nw);
          }
          return { x: nx, y: ny, w: nw, h: nh, score: p.score };
        });

      this.updateTracker(rawPeople, now);
    } catch {
      // Ignore transient single-frame inference failures
    } finally {
      this.busy = false;
    }
  }

  /**
   * Velocity-predictive IoU + centroid matcher so fast-moving real people stay locked.
   */
  private updateTracker(
    detections: { x: number; y: number; w: number; h: number; score: number }[],
    now: number,
  ): void {
    const matchedDet = new Set<number>();
    const matchedTarget = new Set<number>();
    const scoredPairs: { tIdx: number; dIdx: number; cost: number }[] = [];

    for (let ti = 0; ti < this.targets.length; ti++) {
      const t = this.targets[ti];
      const dtSec = Math.min(0.3, (now - t.lastSeenAt) / 1000);
      const predX = t.x + t.vx * dtSec;
      const predY = t.y + t.vy * dtSec;
      const tCx = predX + t.w * 0.5;
      const tCy = predY + t.h * 0.5;

      for (let di = 0; di < detections.length; di++) {
        const d = detections[di];
        const dCx = d.x + d.w * 0.5;
        const dCy = d.y + d.h * 0.5;

        const dist = Math.hypot(tCx - dCx, tCy - dCy);
        const iou = computeIoU(predX, predY, t.w, t.h, d.x, d.y, d.w, d.h);

        if (iou > 0.06 || dist < Math.max(0.3, Math.max(t.w, d.w) * 0.9)) {
          const cost = dist - iou * 0.5;
          scoredPairs.push({ tIdx: ti, dIdx: di, cost });
        }
      }
    }

    scoredPairs.sort((a, b) => a.cost - b.cost);

    for (const pair of scoredPairs) {
      if (matchedTarget.has(pair.tIdx) || matchedDet.has(pair.dIdx)) continue;
      matchedTarget.add(pair.tIdx);
      matchedDet.add(pair.dIdx);

      const t = this.targets[pair.tIdx];
      const d = detections[pair.dIdx];
      const dtSec = Math.max(0.016, (now - t.lastSeenAt) / 1000);

      // Tight, snappy blending for fast movement tracking
      const alpha = 0.68;
      const newX = t.x + (d.x - t.x) * alpha;
      const newY = t.y + (d.y - t.y) * alpha;
      const newW = t.w + (d.w - t.w) * alpha;
      const newH = t.h + (d.h - t.h) * alpha;

      t.vx = ((newX - t.x) / dtSec) * 0.7 + t.vx * 0.3;
      t.vy = ((newY - t.y) / dtSec) * 0.7 + t.vy * 0.3;
      t.x = newX;
      t.y = newY;
      t.w = newW;
      t.h = newH;
      t.score = d.score;
      t.lastSeenAt = now;
      t.lastExtrapolatedAt = now;
      t.missedFrames = 0;
    }

    const kept: TrackedPerson[] = [];
    for (let ti = 0; ti < this.targets.length; ti++) {
      const t = this.targets[ti];
      if (!matchedTarget.has(ti)) {
        t.missedFrames += 1;
        if (now - t.lastSeenAt > TRACK_GRACE_MS) {
          continue;
        }
        const coastDt = Math.min(0.08, (now - t.lastExtrapolatedAt) / 1000);
        t.x = Math.max(-0.2, Math.min(0.95, t.x + t.vx * coastDt));
        t.y = Math.max(-0.2, Math.min(0.95, t.y + t.vy * coastDt));
        t.vx *= 0.85;
        t.vy *= 0.85;
        t.lastExtrapolatedAt = now;
      }

      if (!t.alive && now - t.eliminatedAt >= RESPAWN_MS) {
        t.alive = true;
        t.hp = t.maxHp;
        t.nextFireAt = now + 1400 + Math.random() * 1400;
      }

      kept.push(t);
    }

    for (let di = 0; di < detections.length; di++) {
      if (matchedDet.has(di)) continue;
      const d = detections[di];
      kept.push({
        id: this.nextTargetId++,
        x: d.x,
        y: d.y,
        w: d.w,
        h: d.h,
        vx: 0,
        vy: 0,
        score: d.score,
        hp: TARGET_MAX_HP,
        maxHp: TARGET_MAX_HP,
        alive: true,
        eliminatedAt: 0,
        hitFlashUntil: 0,
        muzzleFlashUntil: 0,
        nextFireAt: now + 1400 + Math.random() * 1500,
        lastSeenAt: now,
        lastExtrapolatedAt: now,
        missedFrames: 0,
      });
    }

    if (kept.length > 0 || this.targets.length > 0) {
      this.revision += 1;
    }
    this.targets = kept;
  }

  /**
   * Advances 5-second respawn timers for eliminated targets.
   * Returns true if any target state changed so the UI only re-renders when needed.
   */
  public stepCombat(now: number): boolean {
    let changed = false;
    for (const t of this.targets) {
      if (!t.alive && now - t.eliminatedAt >= RESPAWN_MS) {
        t.alive = true;
        t.hp = t.maxHp;
        changed = true;
      }
    }
    if (changed) {
      this.revision += 1;
    }
    return changed;
  }

  /**
   * Evaluates center crosshair (0.5, 0.5) against alive real persons.
   * Damage popups: HEAD = 200, BODY = 175, LEGS = 75.
   * Eliminates the person on the 3rd hit (3 shots).
   */
  public fireAtCrosshair(now: number, aimX = 0.5, aimY = 0.5): HitResult {
    const padX = 0.025;
    const padY = 0.025;

    let bestTarget: TrackedPerson | null = null;
    let bestArea = Infinity;

    for (const t of this.targets) {
      if (!t.alive) continue;
      if (
        aimX >= t.x - padX &&
        aimX <= t.x + t.w + padX &&
        aimY >= t.y - padY &&
        aimY <= t.y + t.h + padY
      ) {
        const area = t.w * t.h;
        if (area < bestArea) {
          bestArea = area;
          bestTarget = t;
        }
      }
    }

    if (!bestTarget) {
      return {
        hit: false,
        targetId: -1,
        zone: 'BODY',
        damage: 0,
        eliminated: false,
        hitScreenX: aimX,
        hitScreenY: aimY,
      };
    }

    const relY = Math.max(0, Math.min(1, (aimY - bestTarget.y) / Math.max(0.01, bestTarget.h)));
    let zone: HitZone = 'BODY';
    let damage = 175;

    if (relY <= 0.25) {
      zone = 'HEAD';
      damage = 200;
    } else if (relY >= 0.7) {
      zone = 'LEGS';
      damage = 75;
    }

    bestTarget.hp = Math.max(0, bestTarget.hp - 1);
    bestTarget.hitFlashUntil = now + 220;

    let eliminated = false;
    if (bestTarget.hp <= 0) {
      bestTarget.alive = false;
      bestTarget.eliminatedAt = now;
      eliminated = true;
    }
    this.revision += 1;

    return {
      hit: true,
      targetId: bestTarget.id,
      zone,
      damage,
      eliminated,
      hitScreenX: aimX,
      hitScreenY: aimY,
    };
  }

  public resetTargets(): void {
    this.targets = [];
    this.revision += 1;
  }

  public dispose(): void {
    this.disposed = true;
    this.model?.dispose();
    this.model = null;
  }
}

function computeIoU(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
): number {
  const x1 = Math.max(ax, bx);
  const y1 = Math.max(ay, by);
  const x2 = Math.min(ax + aw, bx + bw);
  const y2 = Math.min(ay + ah, by + bh);
  if (x2 <= x1 || y2 <= y1) return 0;
  const inter = (x2 - x1) * (y2 - y1);
  const union = aw * ah + bw * bh - inter;
  return union > 0 ? inter / union : 0;
}
