import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';

interface Tracer {
  mesh: THREE.Mesh;
  life: number;
  maxLife: number;
}

interface Particle {
  mesh: THREE.Object3D;
  vel: THREE.Vector3;
  life: number;
  gravity: number;
  spin?: THREE.Vector3;
  noFloor?: boolean;
}

interface ProjectileBullet {
  obj: THREE.Object3D;
  vel: THREE.Vector3;
  life: number;
}

interface BulletDecal {
  mesh: THREE.Mesh;
  life: number;
}

export class CombatEffects {
  public readonly group = new THREE.Group();
  private tracers: Tracer[] = [];
  private particles: Particle[] = [];
  private projectiles: ProjectileBullet[] = [];
  private decals: BulletDecal[] = [];
  private projectilePool: THREE.Object3D[] = [];
  private casingPool: THREE.Object3D[] = [];
  private readonly maxPoolSize = 24;
  private scratchLookTarget = new THREE.Vector3();

  private customBulletTemplate: THREE.Group | null = null;
  public customBulletName: string | null = null;
  private gltfLoader: GLTFLoader;

  private tracerGeo = new THREE.CylinderGeometry(0.008, 0.008, 1, 6);
  private tracerMatPlayer = new THREE.MeshBasicMaterial({
    color: 0xffdf8e,
    transparent: true,
    opacity: 0.9,
  });
  private tracerMatEnemy = new THREE.MeshBasicMaterial({
    color: 0xff6b4a,
    transparent: true,
    opacity: 0.9,
  });

  private sparkGeo = new THREE.BoxGeometry(0.025, 0.025, 0.025);
  private sparkMat = new THREE.MeshBasicMaterial({ color: 0xffb84d });
  private bloodMat = new THREE.MeshBasicMaterial({ color: 0x8b1111 });
  private dustMat = new THREE.MeshBasicMaterial({
    color: 0xa8a29e,
    transparent: true,
    opacity: 0.75,
  });

  private shellGeo = new THREE.CylinderGeometry(0.0055, 0.0055, 0.022, 8);
  private shellMat = new THREE.MeshStandardMaterial({
    color: 0xd4a64a,
    metalness: 0.9,
    roughness: 0.25,
  });

  private bulletTipGeo = new THREE.ConeGeometry(0.006, 0.018, 10);
  private bulletTipMat = new THREE.MeshStandardMaterial({
    color: 0xd97706,
    metalness: 0.88,
    roughness: 0.22,
  });
  private bulletBodyGeo = new THREE.CylinderGeometry(0.006, 0.006, 0.022, 10);

  private decalGeo = new THREE.CircleGeometry(0.035, 8);
  private decalMat = new THREE.MeshBasicMaterial({
    color: 0x111111,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  constructor() {
    this.tracerGeo.rotateX(Math.PI / 2);
    this.bulletTipGeo.rotateX(-Math.PI / 2);
    this.bulletBodyGeo.rotateX(Math.PI / 2);

    this.gltfLoader = new GLTFLoader();
    const draco = new DRACOLoader();
    draco.setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.6/');
    this.gltfLoader.setDRACOLoader(draco);
  }

  public hasActiveEffects(): boolean {
    return (
      this.projectiles.length > 0 ||
      this.particles.length > 0 ||
      this.tracers.length > 0
    );
  }

  public async loadCustomBulletFromUrl(url: string, name = 'bullet.glb'): Promise<string> {
    const res = await fetch(url);
    if (!res.ok) throw new Error('Failed to fetch bullet model');
    const buffer = await res.arrayBuffer();
    return this.loadCustomBulletFromBuffer(buffer, name);
  }

  public async loadCustomBulletFromFile(file: File): Promise<{ name: string; buffer: ArrayBuffer }> {
    const buffer = await file.arrayBuffer();
    const name = await this.loadCustomBulletFromBuffer(buffer, file.name);
    return { name, buffer };
  }

  public async loadCustomBulletFromBuffer(buffer: ArrayBuffer, name: string): Promise<string> {
    return new Promise((resolve, reject) => {
      this.gltfLoader.parse(
        buffer.slice(0),
        '',
        (gltf) => {
          const model = gltf.scene;
          model.traverse((child) => {
            if ((child as THREE.Mesh).isMesh) {
              child.castShadow = false;
              child.receiveShadow = false;
            }
          });
          const box = new THREE.Box3().setFromObject(model);
          const size = box.getSize(new THREE.Vector3());
          const center = box.getCenter(new THREE.Vector3());
          const maxDim = Math.max(size.x, size.y, size.z, 0.001);
          const scale = 0.044 / maxDim;

          model.scale.setScalar(scale);
          model.position.sub(center.multiplyScalar(scale));

          const wrapper = new THREE.Group();
          const orientGroup = new THREE.Group();
          orientGroup.add(model);
          // Align bullet's longest axis (+X in Bullet.glb) with +Z so lookAt(dir) aims nose-first
          if (size.x >= size.z && size.x >= size.y) {
            orientGroup.rotation.y = -Math.PI / 2;
          } else if (size.y >= size.z && size.y >= size.x) {
            orientGroup.rotation.x = Math.PI / 2;
          }
          wrapper.add(orientGroup);

          this.customBulletTemplate = wrapper;
          this.customBulletName = name;
          // Clear old pooled clones and pre-warm 3 bullets + 3 casings so the first shots have zero hitch
          this.clearPools();
          for (let i = 0; i < 3; i++) {
            this.projectilePool.push(wrapper.clone());
            this.casingPool.push(wrapper.clone());
          }
          resolve(name);
        },
        reject,
      );
    });
  }

  private clearPools(): void {
    this.projectilePool = [];
    this.casingPool = [];
  }

  private acquireBulletObject(pool: THREE.Object3D[]): THREE.Object3D {
    const reused = pool.pop();
    if (reused) {
      reused.visible = true;
      return reused;
    }
    if (this.customBulletTemplate) {
      return this.customBulletTemplate.clone();
    }
    const grp = new THREE.Group();
    const tip = new THREE.Mesh(this.bulletTipGeo, this.bulletTipMat);
    tip.position.z = 0.018;
    const body = new THREE.Mesh(this.bulletBodyGeo, this.shellMat);
    grp.add(tip, body);
    return grp;
  }

  private releaseBulletObject(obj: THREE.Object3D, pool: THREE.Object3D[]): void {
    this.group.remove(obj);
    obj.visible = false;
    if (pool.length < this.maxPoolSize) {
      pool.push(obj);
    }
  }

  public spawnProjectileBullet(origin: THREE.Vector3, dir: THREE.Vector3): void {
    const bulletObj = this.acquireBulletObject(this.projectilePool);

    bulletObj.position.copy(origin);
    this.scratchLookTarget.copy(origin).add(dir);
    bulletObj.lookAt(this.scratchLookTarget);

    this.group.add(bulletObj);
    this.projectiles.push({
      obj: bulletObj,
      vel: new THREE.Vector3().copy(dir).normalize().multiplyScalar(16),
      life: 0.55,
    });
  }

  public spawnTracer(start: THREE.Vector3, end: THREE.Vector3, isEnemy = false): void {
    const dist = start.distanceTo(end);
    if (dist < 0.2) return;
    const len = Math.min(dist, 2.2);
    const mesh = new THREE.Mesh(
      this.tracerGeo,
      (isEnemy ? this.tracerMatEnemy : this.tracerMatPlayer).clone(),
    );
    mesh.scale.set(1, 1, len);
    mesh.position.copy(start).lerp(end, 0.45);
    mesh.lookAt(end);
    this.group.add(mesh);
    this.tracers.push({ mesh, life: 0.08, maxLife: 0.08 });
  }

  public spawnImpact(point: THREE.Vector3, normal: THREE.Vector3, isBlood: boolean): void {
    const count = isBlood ? 9 : 7;
    for (let i = 0; i < count; i++) {
      const mat = isBlood ? this.bloodMat : i % 2 === 0 ? this.sparkMat : this.dustMat;
      const mesh = new THREE.Mesh(this.sparkGeo, mat);
      mesh.position.copy(point);
      const scale = isBlood ? 1.1 : 0.7 + Math.random() * 0.8;
      mesh.scale.setScalar(scale);

      const vel = new THREE.Vector3(
        normal.x * (1.8 + Math.random() * 2.5) + (Math.random() - 0.5) * 3.0,
        normal.y * (1.8 + Math.random() * 2.5) + Math.random() * 2.2,
        normal.z * (1.8 + Math.random() * 2.5) + (Math.random() - 0.5) * 3.0,
      );
      this.group.add(mesh);
      this.particles.push({
        mesh,
        vel,
        life: isBlood ? 0.38 : 0.26,
        gravity: 9.8,
      });
    }

    if (!isBlood) {
      if (this.decals.length > 48) {
        const old = this.decals.shift();
        if (old) this.group.remove(old.mesh);
      }
      const decal = new THREE.Mesh(this.decalGeo, this.decalMat);
      decal.position.copy(point).addScaledVector(normal, 0.012);
      const target = point.clone().add(normal);
      decal.lookAt(target);
      this.group.add(decal);
      this.decals.push({ mesh: decal, life: 16 });
    }
  }

  public spawnShellCasing(
    origin: THREE.Vector3,
    rightDir: THREE.Vector3,
    upDir: THREE.Vector3,
    noFloor = false,
  ): void {
    const obj: THREE.Object3D = this.customBulletTemplate
      ? this.acquireBulletObject(this.casingPool)
      : this.casingPool.pop() ?? new THREE.Mesh(this.shellGeo, this.shellMat);
    obj.visible = true;

    obj.position.copy(origin);
    obj.rotation.set(
      Math.random() * Math.PI,
      Math.random() * Math.PI,
      Math.random() * Math.PI,
    );

    const vel = new THREE.Vector3()
      .addScaledVector(rightDir, 0.85 + Math.random() * 0.45)
      .addScaledVector(upDir, 0.72 + Math.random() * 0.38);

    this.group.add(obj);
    this.particles.push({
      mesh: obj,
      vel,
      life: noFloor ? 1.25 : 0.9,
      gravity: noFloor ? 5.2 : 9.8,
      spin: new THREE.Vector3(14 + Math.random() * 6, 18 + Math.random() * 8, 10 + Math.random() * 6),
      noFloor,
    });
  }

  public update(dt: number): void {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const b = this.projectiles[i];
      b.life -= dt;
      if (b.life <= 0) {
        this.releaseBulletObject(b.obj, this.projectilePool);
        this.projectiles.splice(i, 1);
      } else {
        b.obj.position.addScaledVector(b.vel, dt);
      }
    }

    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const t = this.tracers[i];
      t.life -= dt;
      if (t.life <= 0) {
        this.group.remove(t.mesh);
        (t.mesh.material as THREE.Material).dispose();
        this.tracers.splice(i, 1);
      } else {
        (t.mesh.material as THREE.MeshBasicMaterial).opacity = t.life / t.maxLife;
      }
    }

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      const minY = p.noFloor ? -1.8 : -0.5;
      if (p.life <= 0 || p.mesh.position.y < minY) {
        if (p.spin) {
          this.releaseBulletObject(p.mesh, this.casingPool);
        } else {
          this.group.remove(p.mesh);
        }
        this.particles.splice(i, 1);
      } else {
        p.vel.y -= p.gravity * dt;
        p.mesh.position.addScaledVector(p.vel, dt);
        if (!p.noFloor && p.mesh.position.y < 0.02) {
          p.mesh.position.y = 0.02;
          p.vel.y *= -0.35;
          p.vel.x *= 0.6;
          p.vel.z *= 0.6;
        }
        if (p.spin) {
          p.mesh.rotation.x += p.spin.x * dt;
          p.mesh.rotation.y += p.spin.y * dt;
          p.mesh.rotation.z += p.spin.z * dt;
        }
      }
    }

    for (let i = this.decals.length - 1; i >= 0; i--) {
      const d = this.decals[i];
      d.life -= dt;
      if (d.life <= 0) {
        this.group.remove(d.mesh);
        this.decals.splice(i, 1);
      }
    }
  }

  public clear(): void {
    this.projectiles.forEach((b) => this.releaseBulletObject(b.obj, this.projectilePool));
    this.tracers.forEach((t) => {
      this.group.remove(t.mesh);
      (t.mesh.material as THREE.Material).dispose();
    });
    this.particles.forEach((p) => {
      if (p.spin) {
        this.releaseBulletObject(p.mesh, this.casingPool);
      } else {
        this.group.remove(p.mesh);
      }
    });
    this.decals.forEach((d) => this.group.remove(d.mesh));
    this.projectiles = [];
    this.tracers = [];
    this.particles = [];
    this.decals = [];
  }

  public dispose(): void {
    this.clear();
    this.clearPools();
    this.tracerGeo.dispose();
    this.tracerMatPlayer.dispose();
    this.tracerMatEnemy.dispose();
    this.sparkGeo.dispose();
    this.sparkMat.dispose();
    this.bloodMat.dispose();
    this.dustMat.dispose();
    this.shellGeo.dispose();
    this.shellMat.dispose();
    this.bulletTipGeo.dispose();
    this.bulletTipMat.dispose();
    this.bulletBodyGeo.dispose();
    this.decalGeo.dispose();
    this.decalMat.dispose();
  }
}
