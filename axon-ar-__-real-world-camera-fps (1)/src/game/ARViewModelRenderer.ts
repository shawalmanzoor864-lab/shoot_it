import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { WeaponViewModel } from './viewmodel/WeaponViewModel';
import { CombatEffects } from './combat/CombatEffects';
import { detectSoftwareWebGL } from './postprocessing/BodycamShader';

const _muzzleWorld = new THREE.Vector3();
const _ejectLocal = new THREE.Vector3(0.036, 0.044, -0.055);
const _ejectWorld = new THREE.Vector3();
const _camDir = new THREE.Vector3();
const _camRight = new THREE.Vector3();
const _camUp = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _bulletDir = new THREE.Vector3();
const _targetWorld = new THREE.Vector3();

/**
 * Renders the 3D Hand + Gun ViewModel (and flying 3D bullets / casings)
 * on a transparent WebGL canvas over the live mobile camera.
 * Uses true render-on-demand ("render only when in motion") so the mobile GPU
 * stays cool, unthrottled, and instantly responsive the moment you fire.
 */
export class ARViewModelRenderer {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private viewModel: WeaponViewModel;
  private combatFx: CombatEffects;
  private isSoftwareGl: boolean;
  private isMobile: boolean;

  private clock = new THREE.Clock();
  private frameId = 0;
  private disposed = false;
  private dirty = true;

  private aiming = false;
  private paused = false;
  private reloading = false;
  private reloadStartMs = 0;
  private reloadDuration = 1.55;
  private reloadCueMask = 0;
  private onReloadCue: ((cue: 0 | 1 | 2) => void) | null = null;
  private camRecoilPitch = 0;
  private camRecoilYaw = 0;
  private baseFov = 74;
  private autoAimNormX = 0.5;
  private autoAimNormY = 0.5;
  private autoAimActive = false;

  constructor(container: HTMLElement) {
    this.container = container;
    this.isSoftwareGl = detectSoftwareWebGL();
    this.isMobile =
      /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || window.innerWidth <= 960;

    this.renderer = new THREE.WebGLRenderer({
      alpha: true,
      antialias: !this.isSoftwareGl && !this.isMobile,
      powerPreference: 'high-performance',
    });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.18;
    // Mobile DPR capped at 1.25 for cool, instant GPU response without visible blur
    const maxDpr = this.isMobile ? 1.25 : 1.5;
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, maxDpr));

    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h);

    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    this.camera = new THREE.PerspectiveCamera(74, w / Math.max(1, h), 0.02, 30);
    this.camera.rotation.order = 'YXZ';
    this.scene.add(this.camera);

    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x3b332b, 1.15);
    this.scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff1dc, 1.9);
    keyLight.position.set(1.8, 3.0, 2.2);
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.85);
    rimLight.position.set(-2.0, 1.5, -1.5);
    this.scene.add(rimLight);

    this.viewModel = new WeaponViewModel(this.camera);
    // Remove unused SpotLight shader branch on every PBR fragment in AR mode
    this.viewModel.removeFlashlightForAR();

    this.combatFx = new CombatEffects();
    this.scene.add(this.combatFx.group);

    this.applyResponsiveFraming(w, h);

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    window.addEventListener('resize', this.handleResize);
    this.startLoop();
  }

  private applyResponsiveFraming(w: number, h: number): void {
    const aspect = w / Math.max(1, h);
    this.camera.aspect = aspect;

    if (aspect < 0.85) {
      this.baseFov = 86;
      this.viewModel.root.position.set(-0.032, -0.014, 0.02);
      this.viewModel.root.scale.setScalar(0.92);
    } else {
      this.baseFov = 74;
      this.viewModel.root.position.set(0, 0, 0);
      this.viewModel.root.scale.setScalar(1.0);
    }
    this.camera.fov = this.aiming ? this.baseFov - 14 : this.baseFov;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  private handleResize = (): void => {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h);
    this.applyResponsiveFraming(w, h);
  };

  private computeAutoAim(): { yaw: number; pitch: number; shiftX: number } {
    if (!this.autoAimActive) return { yaw: 0, pitch: 0, shiftX: 0 };
    const ndcX = this.autoAimNormX * 2 - 1;
    const ndcY = 1 - this.autoAimNormY * 2;
    const tanHalfV = Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5));
    const tanHalfH = tanHalfV * this.camera.aspect;
    const targetDist = 2.6;
    const worldX = ndcX * tanHalfH * targetDist;
    const worldY = ndcY * tanHalfV * targetDist;
    const gunOriginX = 0.05;
    const gunOriginY = -0.11;
    const dx = worldX - gunOriginX;
    const dy = worldY - gunOriginY;
    const dz = -targetDist;

    return {
      yaw: THREE.MathUtils.clamp(-Math.atan2(dx, -dz), -0.68, 0.68),
      pitch: THREE.MathUtils.clamp(Math.atan2(dy, Math.hypot(dx, -dz)), -0.52, 0.52),
      shiftX: THREE.MathUtils.clamp(ndcX * 0.045, -0.045, 0.045),
    };
  }

  public triggerFire(aimNormX = 0.5, aimNormY = 0.5): void {
    this.viewModel.triggerFire();
    this.camRecoilPitch += this.aiming ? 0.018 : 0.03;
    this.camRecoilYaw += (Math.random() - 0.5) * 0.012;

    this.viewModel.getMuzzleWorldPosition(_muzzleWorld);
    this.camera.getWorldDirection(_camDir);
    _camRight.crossVectors(_camDir, _up).normalize();
    _camUp.crossVectors(_camRight, _camDir).normalize();

    // Eject custom bullet.glb out of the rifle's right-side ejection port and let it fall cleanly
    _ejectWorld.copy(_ejectLocal);
    this.viewModel.weaponPivot.localToWorld(_ejectWorld);
    this.combatFx.spawnShellCasing(_ejectWorld, _camRight, _camUp, true);

    // Fire 3D bullet projectile (integrated bullet.glb) toward aim point
    const ndcX = aimNormX * 2 - 1;
    const ndcY = 1 - aimNormY * 2;
    const tanHalfV = Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5));
    const tanHalfH = tanHalfV * this.camera.aspect;
    const targetDist = 8.0;
    _targetWorld.set(
      ndcX * tanHalfH * targetDist,
      ndcY * tanHalfV * targetDist,
      -targetDist,
    );
    _bulletDir.subVectors(_targetWorld, _muzzleWorld).normalize();
    this.combatFx.spawnProjectileBullet(_muzzleWorld, _bulletDir);

    this.dirty = true;
    // Draw frame 0 immediately on tap so muzzle flash & kick stay locked to gunshot audio
    if (!this.paused && !this.disposed && !this.isSoftwareGl) {
      this.stepAndRender(0);
    }
  }

  public setReloadCueCallback(cb: ((cue: 0 | 1 | 2) => void) | null): void {
    this.onReloadCue = cb;
  }

  public startReload(durationSec = 1.55): void {
    this.reloading = true;
    this.reloadStartMs = performance.now();
    this.reloadDuration = Math.max(0.4, durationSec);
    this.reloadCueMask = 0;
    this.aiming = false;
    this.dirty = true;
    this.viewModel.startReloadAnimation(this.reloadDuration);
  }

  public setAiming(aim: boolean): void {
    if (this.aiming === aim) return;
    this.aiming = aim;
    this.dirty = true;
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
    if (!paused) {
      this.clock.getDelta();
      this.dirty = true;
    }
  }

  public setAutoAim(normX: number, normY: number, active: boolean): void {
    if (
      this.autoAimActive === active &&
      Math.abs(this.autoAimNormX - normX) < 0.0008 &&
      Math.abs(this.autoAimNormY - normY) < 0.0008
    ) {
      return;
    }
    this.autoAimNormX = normX;
    this.autoAimNormY = normY;
    this.autoAimActive = active;
    this.dirty = true;
  }

  public async swapCustomModelFile(file: File): Promise<{ name: string; buffer: ArrayBuffer }> {
    const buffer = await this.viewModel.loadCustomModelFromFile(file);
    this.dirty = true;
    return { name: file.name, buffer };
  }

  public async swapCustomModelBuffer(
    buffer: ArrayBuffer,
    name: string,
    yawDeg?: number,
  ): Promise<string> {
    await this.viewModel.loadCustomModelFromBuffer(buffer, name, yawDeg);
    this.dirty = true;
    return name;
  }

  public async swapCustomModelUrl(
    url: string,
    label: string,
    onProgress?: (pct: number) => void,
  ): Promise<string> {
    await this.viewModel.loadCustomModelFromUrl(url, label, onProgress);
    this.dirty = true;
    return label;
  }

  public rotateCustomModel90(): number {
    const deg = this.viewModel.rotateCustomModel90();
    this.dirty = true;
    return deg;
  }

  public async swapCustomBulletFile(file: File): Promise<{ name: string; buffer: ArrayBuffer }> {
    return this.combatFx.loadCustomBulletFromFile(file);
  }

  public async swapCustomBulletBuffer(buffer: ArrayBuffer, name: string): Promise<string> {
    return this.combatFx.loadCustomBulletFromBuffer(buffer, name);
  }

  public async swapCustomBulletUrl(url: string, name: string): Promise<string> {
    return this.combatFx.loadCustomBulletFromUrl(url, name);
  }

  public resetToProceduralModel(): void {
    this.viewModel.resetToProceduralModel();
    this.dirty = true;
  }

  public getCustomModelName(): string | null {
    return this.viewModel.customModelName;
  }

  private stepAndRender(dt: number): void {
    const elapsed = this.clock.elapsedTime;
    let reloadProgress = 0;

    if (this.reloading) {
      const elapsedSec = Math.max(0, (performance.now() - this.reloadStartMs) / 1000);
      reloadProgress = Math.min(1, elapsedSec / this.reloadDuration);

      // Fire each reload sound click on the exact rendered animation frame (never drifts)
      if ((this.reloadCueMask & 1) === 0 && reloadProgress >= 0.22) {
        this.reloadCueMask |= 1;
        this.onReloadCue?.(0);
      }
      if ((this.reloadCueMask & 2) === 0 && reloadProgress >= 0.56) {
        this.reloadCueMask |= 2;
        this.onReloadCue?.(1);
      }
      if ((this.reloadCueMask & 4) === 0 && reloadProgress >= 0.74) {
        this.reloadCueMask |= 4;
        this.onReloadCue?.(2);
      }

      if (reloadProgress >= 1) {
        this.reloading = false;
        reloadProgress = 0;
      }
    }

    const targetFov = this.aiming ? this.baseFov - 14 : this.baseFov;
    const auto = this.computeAutoAim();

    // True render-on-demand: skip WebGL render completely when nothing is moving!
    const hasCamMotion =
      Math.abs(this.camRecoilPitch) > 0.0004 ||
      Math.abs(this.camRecoilYaw) > 0.0004 ||
      Math.abs(this.camera.fov - targetFov) > 0.05;
    const hasModelMotion = this.viewModel.isAnimating(
      this.aiming,
      this.reloading,
      auto.yaw,
      auto.pitch,
      auto.shiftX,
    );
    const hasFx = this.combatFx.hasActiveEffects();

    if (!this.dirty && !hasCamMotion && !hasModelMotion && !hasFx) {
      return;
    }

    this.camRecoilPitch = THREE.MathUtils.damp(this.camRecoilPitch, 0, 14, dt);
    this.camRecoilYaw = THREE.MathUtils.damp(this.camRecoilYaw, 0, 14, dt);
    if (Math.abs(this.camRecoilPitch) < 0.0003) this.camRecoilPitch = 0;
    if (Math.abs(this.camRecoilYaw) < 0.0003) this.camRecoilYaw = 0;
    this.camera.rotation.set(this.camRecoilPitch, this.camRecoilYaw, 0);

    if (Math.abs(this.camera.fov - targetFov) > 0.05) {
      this.camera.fov = THREE.MathUtils.damp(this.camera.fov, targetFov, 14, dt);
      this.camera.updateProjectionMatrix();
    } else if (this.camera.fov !== targetFov) {
      this.camera.fov = targetFov;
      this.camera.updateProjectionMatrix();
    }

    this.viewModel.update({
      dt,
      elapsed,
      moveSpeedNorm: 0,
      sprinting: false,
      crouching: false,
      aiming: this.aiming,
      reloading: this.reloading,
      reloadProgress,
      lookDeltaX: 0,
      lookDeltaY: 0,
      autoAimYaw: auto.yaw,
      autoAimPitch: auto.pitch,
      autoAimShiftX: auto.shiftX,
    });

    this.combatFx.update(dt);
    this.renderer.render(this.scene, this.camera);
    this.dirty = false;
  }

  private startLoop(): void {
    const tick = () => {
      if (this.disposed) return;
      if (this.paused || document.hidden) {
        if (!this.isSoftwareGl) {
          this.frameId = requestAnimationFrame(tick);
        } else {
          this.frameId = window.setTimeout(tick, 120);
        }
        return;
      }

      // Allow real dt up to 0.2s so bullets & recoil run at true real-world speed even on low-FPS phones
      const dt = Math.min(this.clock.getDelta(), 0.2);
      this.stepAndRender(dt);

      if (this.isSoftwareGl) {
        this.afterDraw(tick);
      } else {
        this.frameId = requestAnimationFrame(tick);
      }
    };

    this.frameId = requestAnimationFrame(tick);
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) return;
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);
    window.removeEventListener('resize', this.handleResize);
    this.combatFx.dispose();
    this.scene.environment?.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode) {
      this.renderer.domElement.parentNode.removeChild(this.renderer.domElement);
    }
  }
}
