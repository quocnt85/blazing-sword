import { RibbonBatch } from './ribbons';

interface Particle {
  alive: boolean;
  ambient: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  width: number;
  grav: number;
  drag: number;
  /** attractor (point + strength 1/s^2); 0 disables */
  ax: number;
  ay: number;
  ak: number;
}

export const MAX_PARTICLES = 700;
export const MAX_AMBIENT = 150;

export interface BurstOptions {
  life?: number;
  /** px, already scaled by the caller */
  width?: number;
  /** direction cone: unit dir + half angle (rad); omit for full circle */
  dirX?: number;
  dirY?: number;
  spread?: number;
  ambient?: boolean;
  grav?: number;
  drag?: number;
}

/** Pooled spark simulation in world px (Y up). Bursts always find room; ambient emission is capped separately. */
export class SparkSystem {
  private readonly pool: Particle[] = [];
  private ambientAlive = 0;
  private accum: Record<string, number> = {};

  constructor(private readonly batch: RibbonBatch) {
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.pool.push({
        alive: false, ambient: false, x: 0, y: 0, vx: 0, vy: 0, life: 0, maxLife: 1,
        width: 3, grav: 0, drag: 2, ax: 0, ay: 0, ak: 0,
      });
    }
  }

  private acquire(ambient: boolean): Particle | null {
    if (ambient && this.ambientAlive >= MAX_AMBIENT) return null;
    let free: Particle | null = null;
    for (let i = 0; i < this.pool.length; i++) {
      if (!this.pool[i].alive) {
        free = this.pool[i];
        break;
      }
    }
    if (!free && !ambient) {
      // pool saturated: steal an ambient particle so bursts are never dropped
      for (let i = 0; i < this.pool.length; i++) {
        if (this.pool[i].ambient) {
          free = this.pool[i];
          this.ambientAlive--;
          break;
        }
      }
    }
    if (!free) return null;
    free.alive = true;
    free.ambient = ambient;
    if (ambient) this.ambientAlive++;
    return free;
  }

  public burst(x: number, y: number, count: number, speed: number, o: BurstOptions = {}): void {
    const life = o.life ?? 0.6;
    const hasDir = o.dirX !== undefined && o.dirY !== undefined;
    const base = hasDir ? Math.atan2(o.dirY as number, o.dirX as number) : 0;
    const spread = hasDir ? (o.spread ?? 0.6) : Math.PI;
    for (let i = 0; i < count; i++) {
      const p = this.acquire(!!o.ambient);
      if (!p) break;
      const ang = base + (Math.random() * 2 - 1) * spread;
      const spd = speed * (0.25 + Math.random() * 0.75);
      p.x = x;
      p.y = y;
      p.vx = Math.cos(ang) * spd;
      p.vy = Math.sin(ang) * spd;
      p.maxLife = life * (0.55 + Math.random() * 0.7);
      p.life = p.maxLife;
      p.width = (o.width ?? 3) * (0.7 + Math.random() * 0.8);
      p.grav = o.grav ?? 0;
      p.drag = o.drag ?? 2.2;
      p.ak = 0;
    }
  }

  /** Particle pulled toward (tx, ty): spawned on a ring and swallowed by the energy ball. */
  public spawnAttracted(tx: number, ty: number, radius: number, life: number, width: number): void {
    const p = this.acquire(true);
    if (!p) return;
    const ang = Math.random() * Math.PI * 2;
    const r = radius * (0.6 + Math.random() * 0.6);
    p.x = tx + Math.cos(ang) * r;
    p.y = ty + Math.sin(ang) * r;
    // tangential swirl so they spiral in
    const sw = r * 1.4;
    p.vx = -Math.sin(ang) * sw;
    p.vy = Math.cos(ang) * sw;
    p.maxLife = life;
    p.life = life;
    p.width = width;
    p.grav = 0;
    p.drag = 1.2;
    p.ax = tx;
    p.ay = ty;
    p.ak = 60;
  }

  /** Fractional-rate emitter: calls spawn() floor(rate*dt + remainder) times. */
  public emit(key: string, perSecond: number, dt: number, spawn: () => void): void {
    const a = (this.accum[key] ?? 0) + perSecond * dt;
    const n = Math.floor(a);
    this.accum[key] = a - n;
    for (let i = 0; i < n; i++) spawn();
  }

  public clear(): void {
    for (const p of this.pool) p.alive = false;
    this.ambientAlive = 0;
  }

  /** sizeK scales streak length with hand size. */
  public update(dt: number, sizeK: number): void {
    this.batch.begin();
    for (let i = 0; i < this.pool.length; i++) {
      const p = this.pool[i];
      if (!p.alive) continue;
      p.life -= dt;
      if (p.life <= 0) {
        p.alive = false;
        if (p.ambient) this.ambientAlive--;
        continue;
      }
      if (dt > 0) {
        const damp = Math.exp(-p.drag * dt);
        p.vx *= damp;
        p.vy *= damp;
        p.vy -= p.grav * dt;
        if (p.ak > 0) {
          p.vx += (p.ax - p.x) * p.ak * dt;
          p.vy += (p.ay - p.y) * p.ak * dt;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
      }
      const speed = Math.hypot(p.vx, p.vy);
      const streak = Math.min(Math.max(speed * 0.035, p.width * 1.6), 110 * sizeK);
      const inv = speed > 1e-3 ? streak / speed : 0;
      const tx = p.x - p.vx * inv;
      const ty = p.y - p.vy * inv;
      const life01 = p.life / p.maxLife;
      const alpha = Math.min(1, life01 * 2.2);
      this.batch.segment(p.x, p.y, 24, tx, ty, 24, p.width, p.width * 0.25, alpha, life01, 0, 1);
    }
    this.batch.end();
  }
}
