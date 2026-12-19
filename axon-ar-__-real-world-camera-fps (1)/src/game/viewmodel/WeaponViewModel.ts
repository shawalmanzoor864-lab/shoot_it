import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import muzzleFlashFrontUrl from '../../assets/images/muzzle_flash_front_clean.png';
import muzzleFlashSideUrl from '../../assets/images/muzzle_flash_side_clean.png';

export interface ViewModelInput {
  dt: number;
  elapsed: number;
  moveSpeedNorm: number;
  sprinting: boolean;
  crouching: boolean;
  aiming: boolean;
  reloading: boolean;
  reloadProgress: number; // 0..1
  lookDeltaX: number;
  lookDeltaY: number;
  autoAimYaw?: number;
  autoAimPitch?: number;
  autoAimShiftX?: number;
}

/**
 * Modular First-Person Hand + Gun ViewModel.
 * Built with an articulated procedural tactical gloved hand + 9mm pistol by default,
 * and exposes `loadCustomModel()` to hot-swap any `.glb`/`.gltf` hand+gun asset
 * while preserving bodycam free-aim inertia, recoil, ADS, reload, and muzzle flash.
 */
export class WeaponViewModel {
  public readonly root = new THREE.Group();
  public readonly weaponPivot = new THREE.Group();

  private proceduralGroup = new THREE.Group();
  private customModelGroup: THREE.Group | null = null;
  private customMixer: THREE.AnimationMixer | null = null;
  private customIdleAction: THREE.AnimationAction | null = null;
  private customReloadAction: THREE.AnimationAction | null = null;
  private customFireAction: THREE.AnimationAction | null = null;
  private customAnimState: 'idle' | 'fire' | 'reload' = 'idle';
  private customYawOffset = Math.PI;

  // Articulated procedural sub-groups
  private slideGroup = new THREE.Group();
  private magazineGroup = new THREE.Group();
  private triggerMesh: THREE.Mesh | null = null;

  // Muzzle flash & tactical light
  private muzzleAnchor = new THREE.Object3D();
  private muzzleFlashGroup = new THREE.Group();
  private muzzleFrontMesh: THREE.Mesh | null = null;
  private muzzleSideGroup = new THREE.Group();
  private muzzleFrontMat: THREE.MeshBasicMaterial | null = null;
  private muzzleSideMat: THREE.MeshBasicMaterial | null = null;
  private muzzleLight: THREE.PointLight;
  public readonly flashlight: THREE.SpotLight;
  public readonly flashlightTarget = new THREE.Object3D();
  public flashlightOn = true;

  // Kinematic state
  private recoilZ = 0;
  private recoilPitch = 0;
  private recoilRoll = 0;
  private slideKick = 0;
  private muzzleTimer = 0;
  private muzzleStartMs = 0;
  private readonly muzzleDuration = 0.095;
  private muzzleBaseScale = 1.0;
  private fireStartMs = 0;
  private readonly fireAnimFallbackSec = 0.24;
  private swayX = 0;
  private swayY = 0;
  private freeAimYaw = 0;
  private freeAimPitch = 0;
  private adsBlend = 0;
  private sprintBlend = 0;
  private currentAimYaw = 0;
  private currentAimPitch = 0;
  private currentAimShiftX = 0;

  private gltfLoader: GLTFLoader;

  // Custom model override config (when swapping in a permanent file, set url here)
  public customModelName: string | null = null;

  constructor(camera: THREE.Camera) {
    this.root.name = 'ViewModelRoot';
    this.weaponPivot.name = 'WeaponPivot';
    this.root.add(this.weaponPivot);
    camera.add(this.root);

    // GLTFLoader ready for future 3D hand+gun .glb replacement
    this.gltfLoader = new GLTFLoader();
    const draco = new DRACOLoader();
    draco.setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.6/');
    this.gltfLoader.setDRACOLoader(draco);

    // Build procedural scaffold hidden by default so the old pistol never flashes while gun.glb loads
    this.buildProceduralHandsAndPistol();
    this.proceduralGroup.visible = false;
    this.weaponPivot.add(this.proceduralGroup);

    // Muzzle flash geometry + light
    this.buildMuzzleFlash();
    this.muzzleAnchor.position.set(0, 0.048, -0.22);
    this.weaponPivot.add(this.muzzleAnchor);
    this.muzzleAnchor.add(this.muzzleFlashGroup);

    this.muzzleLight = new THREE.PointLight(0xffb454, 0, 10, 2);
    this.muzzleAnchor.add(this.muzzleLight);

    // Weapon-mounted tactical flashlight
    this.flashlight = new THREE.SpotLight(0xfff5e4, 26, 26, Math.PI / 6.2, 0.52, 1.5);
    this.flashlight.position.set(0.01, -0.005, -0.14);
    this.flashlightTarget.position.set(0, -0.02, -8);
    this.weaponPivot.add(this.flashlight);
    this.weaponPivot.add(this.flashlightTarget);
    this.flashlight.target = this.flashlightTarget;
  }

  private buildProceduralHandsAndPistol(): void {
    const g = this.proceduralGroup;

    // Materials with calibrated PBR roughness/metalness contrast
    const matPolymer = new THREE.MeshStandardMaterial({
      color: 0x1b1d21,
      roughness: 0.72,
      metalness: 0.08,
    });
    const matGripTextured = new THREE.MeshStandardMaterial({
      color: 0x131518,
      roughness: 0.92,
      metalness: 0.04,
    });
    const matSlideMetal = new THREE.MeshStandardMaterial({
      color: 0x2b3038,
      roughness: 0.28,
      metalness: 0.86,
    });
    const matBarrelSteel = new THREE.MeshStandardMaterial({
      color: 0x454a52,
      roughness: 0.22,
      metalness: 0.92,
    });
    const matTritium = new THREE.MeshStandardMaterial({
      color: 0x84cc16,
      emissive: 0x84cc16,
      emissiveIntensity: 1.8,
      roughness: 0.3,
    });
    const matGlove = new THREE.MeshStandardMaterial({
      color: 0x202226,
      roughness: 0.85,
      metalness: 0.05,
    });
    const matKnuckle = new THREE.MeshStandardMaterial({
      color: 0x121316,
      roughness: 0.45,
      metalness: 0.25,
    });
    const matSleeve = new THREE.MeshStandardMaterial({
      color: 0x2e3338,
      roughness: 0.88,
      metalness: 0.02,
    });
    const matSkin = new THREE.MeshStandardMaterial({
      color: 0xa97e64,
      roughness: 0.76,
      metalness: 0.0,
    });
    const matLens = new THREE.MeshStandardMaterial({
      color: 0xdbeafe,
      emissive: 0xfff3d6,
      emissiveIntensity: 1.1,
      roughness: 0.1,
      metalness: 0.2,
    });

    const gunGroup = new THREE.Group();
    gunGroup.name = 'ProceduralPistol';

    // 1. Polymer lower frame & dust cover
    const frame = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.024, 0.185), matPolymer);
    frame.position.set(0, 0.02, -0.045);
    gunGroup.add(frame);

    // Grip angled backward
    const grip = new THREE.Mesh(new THREE.BoxGeometry(0.031, 0.108, 0.044), matGripTextured);
    grip.position.set(0, -0.038, 0.024);
    grip.rotation.x = 0.26;
    gunGroup.add(grip);

    // Trigger guard
    const guardBottom = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.006, 0.048), matPolymer);
    guardBottom.position.set(0, -0.005, -0.024);
    gunGroup.add(guardBottom);
    const guardFront = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.026, 0.006), matPolymer);
    guardFront.position.set(0, 0.006, -0.046);
    gunGroup.add(guardFront);

    // Trigger
    this.triggerMesh = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.017, 0.007), matBarrelSteel);
    this.triggerMesh.position.set(0, 0.007, -0.018);
    this.triggerMesh.rotation.x = -0.25;
    gunGroup.add(this.triggerMesh);

    // Underbarrel tactical flashlight unit
    const lightBody = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.068, 12), matSlideMetal);
    lightBody.rotation.x = Math.PI / 2;
    lightBody.position.set(0, -0.003, -0.108);
    gunGroup.add(lightBody);

    const lightBezel = new THREE.Mesh(new THREE.CylinderGeometry(0.0135, 0.0135, 0.012, 12), matBarrelSteel);
    lightBezel.rotation.x = Math.PI / 2;
    lightBezel.position.set(0, -0.003, -0.144);
    gunGroup.add(lightBezel);

    const lightLens = new THREE.Mesh(new THREE.CircleGeometry(0.011, 12), matLens);
    lightLens.rotation.y = Math.PI;
    lightLens.position.set(0, -0.003, -0.151);
    gunGroup.add(lightLens);

    // 2. Magazine (animates out/in on reload)
    this.magazineGroup.position.set(0, -0.042, 0.025);
    const magBody = new THREE.Mesh(new THREE.BoxGeometry(0.023, 0.1, 0.034), matSlideMetal);
    magBody.rotation.x = 0.26;
    const magBaseplate = new THREE.Mesh(new THREE.BoxGeometry(0.033, 0.014, 0.046), matPolymer);
    magBaseplate.position.set(0, -0.052, 0.014);
    magBaseplate.rotation.x = 0.26;
    this.magazineGroup.add(magBody, magBaseplate);
    gunGroup.add(this.magazineGroup);

    // 3. Reciprocating Machined Slide
    this.slideGroup.position.set(0, 0.046, -0.046);
    const slideMain = new THREE.Mesh(new THREE.BoxGeometry(0.033, 0.03, 0.196), matSlideMetal);
    this.slideGroup.add(slideMain);

    // Slide rear serration ribs
    for (let i = 0; i < 6; i++) {
      const rib = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.022, 0.003), matPolymer);
      rib.position.set(0, 0, 0.058 + i * 0.0065);
      this.slideGroup.add(rib);
    }

    // Ejection port recess & brass barrel hood
    const port = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.012, 0.036), matBarrelSteel);
    port.position.set(0.009, 0.011, -0.008);
    this.slideGroup.add(port);

    // Outer barrel tip
    const barrelTip = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.03, 12), matBarrelSteel);
    barrelTip.rotation.x = Math.PI / 2;
    barrelTip.position.set(0, 0.0, -0.102);
    this.slideGroup.add(barrelTip);

    // Front & rear iron sights with luminous tritium dots
    const frontSight = new THREE.Mesh(new THREE.BoxGeometry(0.005, 0.008, 0.008), matSlideMetal);
    frontSight.position.set(0, 0.019, -0.088);
    const frontDot = new THREE.Mesh(new THREE.SphereGeometry(0.0018, 8, 8), matTritium);
    frontDot.position.set(0, 0.0205, -0.0835);
    this.slideGroup.add(frontSight, frontDot);

    const rearLeft = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.008, 0.009), matSlideMetal);
    rearLeft.position.set(-0.0075, 0.019, 0.086);
    const rearRight = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.008, 0.009), matSlideMetal);
    rearRight.position.set(0.0075, 0.019, 0.086);
    const rearDotL = new THREE.Mesh(new THREE.SphereGeometry(0.0015, 8, 8), matTritium);
    rearDotL.position.set(-0.0075, 0.02, 0.0908);
    const rearDotR = new THREE.Mesh(new THREE.SphereGeometry(0.0015, 8, 8), matTritium);
    rearDotR.position.set(0.0075, 0.02, 0.0908);
    this.slideGroup.add(rearLeft, rearRight, rearDotL, rearDotR);

    gunGroup.add(this.slideGroup);
    g.add(gunGroup);

    // 4. Right Firing Hand + Forearm Sleeve
    const rightHand = new THREE.Group();
    rightHand.name = 'RightHand';

    // Palm wrapping right side & backstrap
    const rPalm = new THREE.Mesh(new THREE.BoxGeometry(0.044, 0.072, 0.056), matGlove);
    rPalm.position.set(0.006, -0.032, 0.032);
    rPalm.rotation.x = 0.24;
    rightHand.add(rPalm);

    // Carbon knuckle protector
    const rKnuckle = new THREE.Mesh(new THREE.BoxGeometry(0.046, 0.022, 0.022), matKnuckle);
    rKnuckle.position.set(0.007, -0.004, 0.008);
    rKnuckle.rotation.x = 0.24;
    rightHand.add(rKnuckle);

    // Wrapped fingers (middle, ring, pinky)
    for (let f = 0; f < 3; f++) {
      const finger = new THREE.Mesh(new THREE.BoxGeometry(0.038, 0.015, 0.024), matGlove);
      finger.position.set(-0.002, -0.024 - f * 0.018, 0.004 + f * 0.005);
      finger.rotation.x = 0.24;
      rightHand.add(finger);
    }

    // Trigger finger resting cleanly on trigger
    const rIndex = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.013, 0.044), matGlove);
    rIndex.position.set(0.017, 0.008, -0.006);
    rIndex.rotation.y = 0.14;
    rightHand.add(rIndex);

    // Right thumb
    const rThumb = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.016, 0.042), matGlove);
    rThumb.position.set(-0.018, 0.006, 0.024);
    rThumb.rotation.x = -0.25;
    rightHand.add(rThumb);

    // Wrist & Tactical Jacket Sleeve extending back-right
    const rWrist = new THREE.Mesh(new THREE.CylinderGeometry(0.029, 0.032, 0.05, 12), matSkin);
    rWrist.rotation.x = Math.PI / 2 - 0.18;
    rWrist.rotation.z = 0.18;
    rWrist.position.set(0.025, -0.056, 0.088);
    rightHand.add(rWrist);

    const rForearm = new THREE.Mesh(new THREE.CylinderGeometry(0.039, 0.049, 0.34, 12), matSleeve);
    rForearm.rotation.x = Math.PI / 2 - 0.22;
    rForearm.rotation.z = 0.28;
    rForearm.position.set(0.092, -0.105, 0.245);
    rightHand.add(rForearm);

    g.add(rightHand);

    // 5. Left Support Hand + Forearm Sleeve (Weaver / Isosceles support grip)
    const leftHand = new THREE.Group();
    leftHand.name = 'LeftHand';

    const lPalm = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.064, 0.052), matGlove);
    lPalm.position.set(-0.024, -0.034, 0.016);
    lPalm.rotation.x = 0.22;
    leftHand.add(lPalm);

    const lKnuckle = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.052, 0.018), matKnuckle);
    lKnuckle.position.set(-0.025, -0.032, -0.006);
    lKnuckle.rotation.x = 0.22;
    leftHand.add(lKnuckle);

    // Left fingers wrapping front of right fingers
    for (let f = 0; f < 3; f++) {
      const lFinger = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.014, 0.016), matGlove);
      lFinger.position.set(-0.008, -0.026 - f * 0.016, -0.009 + f * 0.004);
      leftHand.add(lFinger);
    }

    // Left thumb forward along frame
    const lThumb = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.015, 0.05), matGlove);
    lThumb.position.set(-0.02, 0.012, -0.022);
    leftHand.add(lThumb);

    const lForearm = new THREE.Mesh(new THREE.CylinderGeometry(0.037, 0.048, 0.36, 12), matSleeve);
    lForearm.rotation.x = Math.PI / 2 - 0.16;
    lForearm.rotation.z = -0.34;
    lForearm.position.set(-0.125, -0.105, 0.22);
    leftHand.add(lForearm);

    g.add(leftHand);
  }

  private buildMuzzleFlash(): void {
    const texLoader = new THREE.TextureLoader();

    const frontTex = texLoader.load(muzzleFlashFrontUrl);
    frontTex.colorSpace = THREE.SRGBColorSpace;
    const sideTex = texLoader.load(muzzleFlashSideUrl);
    sideTex.colorSpace = THREE.SRGBColorSpace;

    // Front star blast facing camera at the muzzle tip
    this.muzzleFrontMat = new THREE.MeshBasicMaterial({
      map: frontTex,
      color: 0xffffff,
      transparent: true,
      opacity: 1.0,
      toneMapped: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.muzzleFrontMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.28, 0.28),
      this.muzzleFrontMat,
    );
    this.muzzleFrontMesh.position.set(0, 0, -0.02);
    this.muzzleFlashGroup.add(this.muzzleFrontMesh);

    // 3 crossed longitudinal flame-jet + spark planes stretching forward along -Z
    this.muzzleSideMat = new THREE.MeshBasicMaterial({
      map: sideTex,
      color: 0xffffff,
      transparent: true,
      opacity: 0.96,
      toneMapped: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const jetLength = 0.42;
    const jetHeight = 0.24;
    const jetGeo = new THREE.PlaneGeometry(jetLength, jetHeight);
    for (let i = 0; i < 3; i++) {
      const slot = new THREE.Group();
      slot.rotation.z = (i * Math.PI) / 3;
      const jet = new THREE.Mesh(jetGeo, this.muzzleSideMat);
      // rotation.y = +PI/2 maps local +X to -Z so flame base (u=0) sits at muzzle tip z=0
      jet.rotation.y = Math.PI / 2;
      jet.position.set(0, 0, -jetLength * 0.5 + 0.01);
      slot.add(jet);
      this.muzzleSideGroup.add(slot);
    }
    this.muzzleFlashGroup.add(this.muzzleSideGroup);
    this.muzzleFlashGroup.visible = false;
  }

  /**
   * Hot-swap the procedural hand+gun with a custom `.glb` / `.gltf` 3D model!
   * Preserves all recoil, ADS, bodycam sway, reload animation, and muzzle flash.
   */
  public async loadCustomModelFromUrl(
    url: string,
    label = 'Custom 3D Model',
    onProgress?: (pct: number) => void,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      this.gltfLoader.load(
        url,
        (gltf) => {
          onProgress?.(100);
          this.applyCustomScene(gltf.scene, gltf.animations, label);
          resolve();
        },
        (evt) => {
          if (evt.total > 0) {
            onProgress?.(Math.min(99, Math.round((evt.loaded / evt.total) * 100)));
          }
        },
        reject,
      );
    });
  }

  public async loadCustomModelFromFile(file: File): Promise<ArrayBuffer> {
    const buffer = await file.arrayBuffer();
    await this.loadCustomModelFromBuffer(buffer, file.name);
    return buffer;
  }

  public async loadCustomModelFromBuffer(
    buffer: ArrayBuffer,
    label: string,
    yawDeg?: number,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      this.gltfLoader.parse(
        buffer.slice(0),
        '',
        (gltf) => {
          this.applyCustomScene(gltf.scene, gltf.animations, label, yawDeg);
          resolve();
        },
        reject,
      );
    });
  }

  private applyCustomScene(
    model: THREE.Group,
    animations: THREE.AnimationClip[],
    label: string,
    yawDeg?: number,
  ): void {
    if (this.customModelGroup) {
      this.weaponPivot.remove(this.customModelGroup);
    }
    this.customReloadAction = null;
    this.customFireAction = null;
    this.customMixer = null;

    // Normalize scale & center so arbitrary user GLBs fit the FPS view cleanly
    const box = new THREE.Box3().setFromObject(model);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 0.001);
    const targetSize = 0.58;
    const scale = targetSize / maxDim;

    model.scale.setScalar(scale);
    model.position.sub(center.multiplyScalar(scale));

    model.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        child.castShadow = false;
        child.receiveShadow = false;
      }
    });

    // Wrapper oriented forward away from camera (-Z) into the back-camera scene
    this.customModelGroup = new THREE.Group();
    this.customYawOffset =
      typeof yawDeg === 'number' ? THREE.MathUtils.degToRad(yawDeg) : Math.PI;
    this.customModelGroup.rotation.y = this.customYawOffset;
    this.customModelGroup.add(model);
    this.weaponPivot.add(this.customModelGroup);

    this.proceduralGroup.visible = false;
    this.customModelName = label;
    this.muzzleAnchor.position.set(0, 0.042, -0.27);

    this.customIdleAction = null;
    this.customReloadAction = null;
    this.customFireAction = null;
    this.customAnimState = 'idle';

    // Prepare animations WITHOUT auto-looping: idle holds frame 0 (hands on gun), fire/reload play once
    if (animations && animations.length > 0) {
      this.customMixer = new THREE.AnimationMixer(model);

      const combined = animations.find((c) => /allanims/i.test(c.name));
      let idleClip: THREE.AnimationClip;
      let reloadClip: THREE.AnimationClip;
      let fireClip: THREE.AnimationClip | null = null;

      if (combined && combined.duration >= 4.0) {
        // Combined timeline (30fps): frame 0 = idle grip, 0..7 = fire, 9..68 = reload
        idleClip = THREE.AnimationUtils.subclip(combined, 'idle', 0, 1, 30);
        fireClip = THREE.AnimationUtils.subclip(combined, 'fire', 0, 7, 30);
        reloadClip = THREE.AnimationUtils.subclip(combined, 'reload', 9, 68, 30);
      } else {
        reloadClip =
          animations.find((c) => /reload|load|mag|ammo/i.test(c.name)) ?? animations[0];
        fireClip = animations.find((c) => /fire|shoot|recoil/i.test(c.name)) ?? null;
        idleClip = THREE.AnimationUtils.subclip(fireClip ?? reloadClip, 'idle', 0, 1, 30);
      }

      this.customIdleAction = this.customMixer.clipAction(idleClip);
      this.customIdleAction.setLoop(THREE.LoopOnce, 1);
      this.customIdleAction.clampWhenFinished = true;

      this.customReloadAction = this.customMixer.clipAction(reloadClip);
      this.customReloadAction.setLoop(THREE.LoopOnce, 1);
      this.customReloadAction.clampWhenFinished = true;

      if (fireClip && fireClip !== reloadClip) {
        this.customFireAction = this.customMixer.clipAction(fireClip);
        this.customFireAction.setLoop(THREE.LoopOnce, 1);
        this.customFireAction.clampWhenFinished = true;
      }

      // Snap cleanly to resting grip pose frame 0
      this.applyCustomIdlePose();
    }
  }

  private applyCustomIdlePose(): void {
    if (!this.customMixer || !this.customIdleAction) return;
    this.customFireAction?.stop();
    this.customReloadAction?.stop();
    this.customIdleAction.reset();
    this.customIdleAction.setEffectiveWeight(1);
    this.customIdleAction.play();
    this.customIdleAction.paused = true;
    this.customIdleAction.time = 0;
    this.customMixer.update(0);
    this.customAnimState = 'idle';
  }

  public rotateCustomModel90(): number {
    this.customYawOffset = (this.customYawOffset + Math.PI / 2) % (Math.PI * 2);
    if (this.customModelGroup) {
      this.customModelGroup.rotation.y = this.customYawOffset;
    }
    return Math.round(THREE.MathUtils.radToDeg(this.customYawOffset));
  }

  public startReloadAnimation(durationSec = 1.65): void {
    this.customIdleAction?.stop();
    this.customFireAction?.stop();
    if (this.customReloadAction && this.customMixer) {
      const clipDur = this.customReloadAction.getClip().duration || durationSec;
      this.customReloadAction.reset();
      this.customReloadAction.setEffectiveWeight(1);
      this.customReloadAction.paused = false;
      this.customReloadAction.timeScale = clipDur / Math.max(0.25, durationSec);
      this.customReloadAction.play();
      this.customAnimState = 'reload';
    }
  }

  public resetToProceduralModel(): void {
    if (this.customModelGroup) {
      this.weaponPivot.remove(this.customModelGroup);
      this.customModelGroup = null;
    }
    this.customMixer = null;
    this.customIdleAction = null;
    this.customReloadAction = null;
    this.customFireAction = null;
    this.customAnimState = 'idle';
    this.proceduralGroup.visible = true;
    this.customModelName = null;
    this.muzzleAnchor.position.set(0, 0.048, -0.22);
  }

  public triggerFire(): void {
    this.recoilZ = 0.068;
    this.recoilPitch = 0.22;
    this.recoilRoll = (Math.random() - 0.5) * 0.06;
    this.slideKick = 0.038;
    const nowMs = performance.now();
    this.muzzleStartMs = nowMs;
    this.muzzleTimer = this.muzzleDuration;
    this.muzzleBaseScale = 0.88 + Math.random() * 0.36;
    this.muzzleFlashGroup.visible = true;
    this.muzzleFlashGroup.scale.setScalar(this.muzzleBaseScale);
    if (this.muzzleFrontMesh) {
      this.muzzleFrontMesh.rotation.z = Math.random() * Math.PI * 2;
    }
    this.muzzleSideGroup.rotation.z = Math.random() * Math.PI * 2;
    if (this.muzzleFrontMat) this.muzzleFrontMat.opacity = 1.0;
    if (this.muzzleSideMat) this.muzzleSideMat.opacity = 0.96;
    this.muzzleLight.intensity = 22;

    if (this.customFireAction && this.customAnimState !== 'reload') {
      this.customIdleAction?.stop();
      this.customReloadAction?.stop();
      this.customFireAction.reset();
      this.customFireAction.setEffectiveWeight(1);
      this.customFireAction.paused = true;
      this.customFireAction.time = 0;
      this.customFireAction.play();
      this.customMixer?.update(0);
      this.fireStartMs = nowMs;
      this.customAnimState = 'fire';
    }
  }

  public toggleFlashlight(): boolean {
    this.flashlightOn = !this.flashlightOn;
    this.flashlight.intensity = this.flashlightOn ? 26 : 0;
    return this.flashlightOn;
  }

  public removeFlashlightForAR(): void {
    this.flashlightOn = false;
    this.flashlight.intensity = 0;
    this.weaponPivot.remove(this.flashlight);
    this.weaponPivot.remove(this.flashlightTarget);
  }

  public isAnimating(
    aiming: boolean,
    reloading: boolean,
    targetYaw = 0,
    targetPitch = 0,
    targetShiftX = 0,
  ): boolean {
    const adsTarget = aiming && !reloading ? 1 : 0;
    if (this.customAnimState !== 'idle') return true;
    if (reloading) return true;
    if (this.muzzleTimer > 0) return true;
    if (Math.abs(this.recoilZ) > 0.0004) return true;
    if (Math.abs(this.recoilPitch) > 0.0004) return true;
    if (Math.abs(this.recoilRoll) > 0.0004) return true;
    if (Math.abs(this.slideKick) > 0.0004) return true;
    if (Math.abs(this.adsBlend - adsTarget) > 0.002) return true;
    if (Math.abs(this.currentAimYaw - targetYaw) > 0.0008) return true;
    if (Math.abs(this.currentAimPitch - targetPitch) > 0.0008) return true;
    if (Math.abs(this.currentAimShiftX - targetShiftX) > 0.0004) return true;
    return false;
  }

  public getMuzzleWorldPosition(target: THREE.Vector3): THREE.Vector3 {
    return this.muzzleAnchor.getWorldPosition(target);
  }

  public update(input: ViewModelInput): void {
    const { dt, aiming, reloading, reloadProgress } = input;
    const nowMs = performance.now();

    if (this.customMixer) {
      if (this.customAnimState === 'fire') {
        if (this.customFireAction) {
          const clipDur = Math.max(
            0.05,
            this.customFireAction.getClip().duration || this.fireAnimFallbackSec,
          );
          const elapsedSec = Math.max(0, (nowMs - this.fireStartMs) / 1000);
          if (elapsedSec >= clipDur) {
            this.applyCustomIdlePose();
          } else {
            this.customFireAction.paused = true;
            this.customFireAction.time = elapsedSec;
            this.customMixer.update(0);
          }
        } else {
          this.applyCustomIdlePose();
        }
      } else if (this.customAnimState === 'reload') {
        if (reloading && this.customReloadAction) {
          const clipDur = this.customReloadAction.getClip().duration || 1.9667;
          const clampedProgress = Math.max(0, Math.min(1, reloadProgress));
          this.customReloadAction.paused = true;
          this.customReloadAction.time = clampedProgress * Math.max(0.001, clipDur - 0.001);
          this.customMixer.update(0);
        } else {
          this.applyCustomIdlePose();
        }
      }
    }

    // Muzzle flash wall-clock burst decay (crisp on both 15fps mobile and 60fps laptop)
    if (this.muzzleTimer > 0) {
      const flashElapsedSec = Math.max(0, (nowMs - this.muzzleStartMs) / 1000);
      const remaining = this.muzzleDuration - flashElapsedSec;
      this.muzzleTimer = remaining;
      if (remaining <= 0) {
        this.muzzleTimer = 0;
        this.muzzleFlashGroup.visible = false;
        this.muzzleLight.intensity = 0;
      } else {
        const life = remaining / this.muzzleDuration;
        const easeOut = Math.pow(life, 0.75);
        const s = this.muzzleBaseScale * (0.72 + 0.38 * easeOut);
        this.muzzleFlashGroup.scale.setScalar(s);
        if (this.muzzleFrontMat) this.muzzleFrontMat.opacity = Math.min(1, easeOut * 1.15);
        if (this.muzzleSideMat) this.muzzleSideMat.opacity = Math.min(1, easeOut * 1.08);
        this.muzzleLight.intensity = 22 * life;
      }
    }

    // Smooth ADS blend (snap residual to stop idle redraws)
    const adsTarget = aiming && !reloading ? 1 : 0;
    this.adsBlend = THREE.MathUtils.damp(this.adsBlend, adsTarget, 14, dt);
    if (Math.abs(this.adsBlend - adsTarget) < 0.0015) this.adsBlend = adsTarget;

    // Zero continuous idle/gyro gun movement — only crisp recoil on fire
    this.freeAimYaw = 0;
    this.freeAimPitch = 0;
    this.swayX = 0;
    this.swayY = 0;

    // Spring-like recoil recovery (snap tiny residuals to 0)
    this.recoilZ = THREE.MathUtils.damp(this.recoilZ, 0, 16, dt);
    this.recoilPitch = THREE.MathUtils.damp(this.recoilPitch, 0, 14, dt);
    this.recoilRoll = THREE.MathUtils.damp(this.recoilRoll, 0, 14, dt);
    this.slideKick = THREE.MathUtils.damp(this.slideKick, 0, 28, dt);
    if (Math.abs(this.recoilZ) < 0.0003) this.recoilZ = 0;
    if (Math.abs(this.recoilPitch) < 0.0003) this.recoilPitch = 0;
    if (Math.abs(this.recoilRoll) < 0.0003) this.recoilRoll = 0;
    if (Math.abs(this.slideKick) < 0.0003) this.slideKick = 0;

    // Procedural slide blowback
    this.slideGroup.position.z = -0.046 + this.slideKick;
    if (this.triggerMesh) {
      this.triggerMesh.rotation.x = -0.25 - this.slideKick * 6;
    }

    // Base steady hipfire pose vs ADS pose (pulled back toward camera so arms end cleanly at elbow joint)
    const isCustom = Boolean(this.customModelGroup);
    const hipX = isCustom ? 0.048 : 0.072;
    const hipY = isCustom ? -0.128 : -0.132;
    const hipZ = isCustom ? -0.20 : -0.25;
    const hipRoll = isCustom ? 0.0 : 0.14;

    const adsX = 0.0;
    const adsY = isCustom ? -0.088 : -0.064;
    const adsZ = isCustom ? -0.16 : -0.22;
    const adsRoll = 0.0;

    let targetX = THREE.MathUtils.lerp(hipX, adsX, this.adsBlend);
    let targetY = THREE.MathUtils.lerp(hipY, adsY, this.adsBlend);
    let targetZ = THREE.MathUtils.lerp(hipZ, adsZ, this.adsBlend);
    let targetRoll = THREE.MathUtils.lerp(hipRoll, adsRoll, this.adsBlend);
    let targetPitch = 0;
    const targetYaw = 0;

    // Reload animation: custom GLB plays its own gun-load clip; procedural tilts & drops mag
    if (reloading) {
      if (!isCustom || !this.customReloadAction) {
        const p = reloadProgress;
        const tiltEnv = Math.sin(Math.min(1, p) * Math.PI);
        targetPitch += tiltEnv * 0.55;
        targetRoll -= tiltEnv * 0.68;
        targetY -= tiltEnv * 0.025;
        targetX -= tiltEnv * 0.02;

        let magDrop = 0;
        if (p > 0.12 && p < 0.45) {
          magDrop = (p - 0.12) / 0.33;
        } else if (p >= 0.45 && p < 0.8) {
          magDrop = 1 - (p - 0.45) / 0.35;
        }
        this.magazineGroup.position.y = -0.042 - magDrop * 0.22;
        this.magazineGroup.position.z = 0.025 + magDrop * 0.05;

        if (p > 0.82 && p < 0.96) {
          const rack = Math.sin(((p - 0.82) / 0.14) * Math.PI);
          this.slideGroup.position.z = -0.046 + rack * 0.036;
        }
      }
    } else {
      this.magazineGroup.position.set(0, -0.042, 0.025);
    }

    // Smoothly orient toward detected target direction when target is on screen
    const desiredAimYaw = input.autoAimYaw ?? 0;
    const desiredAimPitch = input.autoAimPitch ?? 0;
    const desiredAimShiftX = input.autoAimShiftX ?? 0;
    this.currentAimYaw = THREE.MathUtils.damp(this.currentAimYaw, desiredAimYaw, 13, dt);
    this.currentAimPitch = THREE.MathUtils.damp(this.currentAimPitch, desiredAimPitch, 13, dt);
    this.currentAimShiftX = THREE.MathUtils.damp(this.currentAimShiftX, desiredAimShiftX, 11, dt);
    if (Math.abs(this.currentAimYaw - desiredAimYaw) < 0.0006) {
      this.currentAimYaw = desiredAimYaw;
    }
    if (Math.abs(this.currentAimPitch - desiredAimPitch) < 0.0006) {
      this.currentAimPitch = desiredAimPitch;
    }
    if (Math.abs(this.currentAimShiftX - desiredAimShiftX) < 0.0003) {
      this.currentAimShiftX = desiredAimShiftX;
    }

    this.weaponPivot.position.set(
      targetX + this.currentAimShiftX * (1 - this.adsBlend * 0.5),
      targetY,
      targetZ + this.recoilZ,
    );
    this.weaponPivot.rotation.set(
      targetPitch + this.recoilPitch + this.currentAimPitch,
      targetYaw + this.currentAimYaw,
      targetRoll + this.recoilRoll,
    );
  }
}
