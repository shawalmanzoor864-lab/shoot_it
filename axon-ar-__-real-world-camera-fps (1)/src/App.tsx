import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Pause,
  Play,
  RotateCw,
  Volume2,
  VolumeX,
  Upload,
  SwitchCamera,
  RotateCcw,
  Camera,
  Disc,
  Smartphone,
  Home,
  Trophy,
  Crosshair,
  Maximize,
  Minimize,
} from 'lucide-react';
import type {
  DamagePopup,
  PersonDetectorTracker,
  TargetingStatus,
  TrackedPerson,
} from './ar/PersonDetector';
import { ARViewModelRenderer } from './game/ARViewModelRenderer';
import { tacticalAudio } from './game/audio';
import { loadModelRecord, saveModelRecord, updateGunYawDeg } from './ar/modelStorage';

const MAG_SIZE = 15;
const RELOAD_MS = 1550;
const PLAYER_MAX_HP = 100;

export default function App() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const gunCanvasMountRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bulletFileInputRef = useRef<HTMLInputElement | null>(null);

  const detectorRef = useRef<PersonDetectorTracker | null>(null);
  const arGunRef = useRef<ARViewModelRenderer | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  // Start with fast loading bar until optimized gun.glb finishes loading, then show real-game New Game menu
  const [gameReady, setGameReady] = useState(false);
  const [screen, setScreen] = useState<'menu' | 'playing'>('menu');
  const [loadProgress, setLoadProgress] = useState(0);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [targetingStatus, setTargetingStatus] = useState<TargetingStatus>('LOADING TARGETING...');
  const [bestScore, setBestScore] = useState<number>(() => {
    try {
      const raw = window.localStorage.getItem('axon_ar_best_score');
      return raw ? Math.max(0, Number.parseInt(raw, 10) || 0) : 0;
    } catch {
      return 0;
    }
  });

  const [targets, setTargets] = useState<TrackedPerson[]>([]);
  const [popups, setPopups] = useState<DamagePopup[]>([]);
  const [nowTs, setNowTs] = useState<number>(() => performance.now());

  const [playerHp, setPlayerHp] = useState(PLAYER_MAX_HP);
  const [playerDead, setPlayerDead] = useState(false);
  const [damageFlash, setDamageFlash] = useState(0);

  const [score, setScore] = useState(0);
  const [kills, setKills] = useState(0);
  const [magAmmo, setMagAmmo] = useState(MAG_SIZE);
  const [reloading, setReloading] = useState(false);
  const [aiming, setAiming] = useState(false);
  const [paused, setPaused] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [hitMarker, setHitMarker] = useState<'none' | 'hit' | 'kill'>('none');
  const [muted, setMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [customModelName, setCustomModelName] = useState<string | null>(null);
  const [customBulletName, setCustomBulletName] = useState<string | null>(null);
  const [aimPoint, setAimPoint] = useState<{ x: number; y: number; locked: boolean }>({
    x: 0.5,
    y: 0.5,
    locked: false,
  });

  const playerDeadRef = useRef(false);
  const pausedRef = useRef(false);
  const magAmmoRef = useRef(MAG_SIZE);
  const reloadingRef = useRef(false);
  const lastShotRef = useRef(0);
  const popupIdRef = useRef(1);
  const cameraActiveRef = useRef(false);
  const facingRef = useRef<'environment' | 'user'>('environment');
  const aimingRef = useRef(false);
  const reloadTimeoutRef = useRef<number | null>(null);
  const aimPointRef = useRef<{ x: number; y: number }>({ x: 0.5, y: 0.5 });
  const lastAimStateRef = useRef<{ x: number; y: number; locked: boolean }>({
    x: 0.5,
    y: 0.5,
    locked: false,
  });
  const lastDetectorRevRef = useRef(-1);
  const hasPopupsRef = useRef(false);
  const damageFlashRef = useRef(0);

  useEffect(() => {
    pausedRef.current = paused;
    arGunRef.current?.setPaused(paused);
  }, [paused]);

  useEffect(() => {
    hasPopupsRef.current = popups.length > 0;
  }, [popups.length]);

  useEffect(() => {
    if (!cameraActive || playerDead || paused) return;
    const id = window.setInterval(() => {
      setElapsedSec((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [cameraActive, playerDead, paused]);

  useEffect(() => {
    playerDeadRef.current = playerDead;
  }, [playerDead]);

  useEffect(() => {
    magAmmoRef.current = magAmmo;
  }, [magAmmo]);

  useEffect(() => {
    reloadingRef.current = reloading;
  }, [reloading]);

  useEffect(() => {
    cameraActiveRef.current = cameraActive;
  }, [cameraActive]);

  useEffect(() => {
    facingRef.current = facingMode;
  }, [facingMode]);

  useEffect(() => {
    aimingRef.current = aiming;
  }, [aiming]);

  // Mount transparent 3D Hand+Gun renderer once, load gun+bullet models with progress bar,
  // and turn on the back camera as soon as the gun model is ready.
  useEffect(() => {
    if (!gunCanvasMountRef.current) return;
    let cancelled = false;
    const gunRenderer = new ARViewModelRenderer(gunCanvasMountRef.current);
    gunRenderer.setReloadCueCallback((cue) => {
      tacticalAudio.playReloadSegment(cue);
    });
    arGunRef.current = gunRenderer;

    void (async () => {
      setLoadProgress(6);
      const audioPreload = tacticalAudio.preload();

      const loadGunTask = (async () => {
        const savedGun = await loadModelRecord('gun');
        if (cancelled) return;
        if (savedGun) {
          try {
            setLoadProgress(45);
            const name = await gunRenderer.swapCustomModelBuffer(
              savedGun.buffer,
              savedGun.name,
              savedGun.yawDeg,
            );
            if (!cancelled) {
              setCustomModelName(name);
              setLoadProgress(88);
            }
          } catch {
            // ignore corrupt cached model
          }
        } else {
          try {
            const name = await gunRenderer.swapCustomModelUrl(
              '/models/gun.glb?v=opt1',
              'M4 Carbine',
              (pct) => {
                if (!cancelled) {
                  setLoadProgress(Math.max(8, Math.min(88, Math.round(pct * 0.88))));
                }
              },
            );
            if (!cancelled) {
              setCustomModelName(name);
              setLoadProgress(88);
            }
          } catch {
            if (!cancelled) setLoadProgress(88);
          }
        }
      })();

      const loadBulletTask = (async () => {
        const savedBullet = await loadModelRecord('bullet');
        if (cancelled) return;
        if (savedBullet) {
          try {
            const bName = await gunRenderer.swapCustomBulletBuffer(
              savedBullet.buffer,
              savedBullet.name,
            );
            if (!cancelled) setCustomBulletName(bName);
          } catch {
            // ignore corrupt cached bullet
          }
        } else {
          try {
            const bName = await gunRenderer.swapCustomBulletUrl(
              '/models/bullet.glb?v=opt1',
              '5.56 Bullet',
            );
            if (!cancelled) setCustomBulletName(bName);
          } catch {
            // ignore unavailable bullet
          }
        }
      })();

      await Promise.all([loadGunTask, loadBulletTask, audioPreload]);
      if (cancelled) return;
      setLoadProgress(100);
      setGameReady(true);
    })();

    return () => {
      cancelled = true;
      if (reloadTimeoutRef.current !== null) {
        window.clearTimeout(reloadTimeoutRef.current);
        reloadTimeoutRef.current = null;
      }
      tacticalAudio.stopReloadAudio();
      gunRenderer.setReloadCueCallback(null);
      gunRenderer.dispose();
      arGunRef.current = null;
    };
  }, []);

  // Track browser fullscreen state
  useEffect(() => {
    const onFsChange = () => {
      const doc = document as Document & { webkitFullscreenElement?: Element | null };
      setIsFullscreen(Boolean(document.fullscreenElement || doc.webkitFullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
    };
  }, []);

  const enterFullscreen = useCallback(async () => {
    try {
      const el = document.documentElement as HTMLElement & {
        webkitRequestFullscreen?: () => Promise<void> | void;
      };
      if (!document.fullscreenElement) {
        if (el.requestFullscreen) {
          await el.requestFullscreen();
        } else if (el.webkitRequestFullscreen) {
          await el.webkitRequestFullscreen();
        }
      }
      const orient = window.screen.orientation as ScreenOrientation & {
        lock?: (mode: string) => Promise<void>;
      };
      if (orient?.lock) {
        await orient.lock('landscape').catch(() => {});
      }
    } catch {
      // ignore if browser blocks fullscreen/orientation lock
    }
  }, []);

  const toggleFullscreen = useCallback(async () => {
    try {
      const doc = document as Document & {
        webkitFullscreenElement?: Element | null;
        webkitExitFullscreen?: () => Promise<void> | void;
      };
      if (document.fullscreenElement || doc.webkitFullscreenElement) {
        if (document.exitFullscreen) {
          await document.exitFullscreen();
        } else if (doc.webkitExitFullscreen) {
          await doc.webkitExitFullscreen();
        }
      } else {
        await enterFullscreen();
      }
    } catch {
      // ignore fullscreen errors
    }
  }, [enterFullscreen]);

  // Lazy-load TensorFlow.js Person Detector only after the player enters gameplay
  // so initial load, Loading screen, and New Game menu stay ultra-fast on mobile.
  useEffect(() => {
    if (screen !== 'playing' || detectorRef.current) return;
    let cancelled = false;
    void (async () => {
      const { PersonDetectorTracker: DetectorClass } = await import('./ar/PersonDetector');
      if (cancelled) return;
      const detector = new DetectorClass();
      detectorRef.current = detector;
      await detector.init((status) => {
        if (!cancelled) setTargetingStatus(status);
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [screen]);

  useEffect(() => {
    return () => {
      detectorRef.current?.dispose();
      detectorRef.current = null;
    };
  }, []);

  // Start / switch live back camera
  const startCamera = useCallback(async (mode: 'environment' | 'user') => {
    setCameraError(null);
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Camera not supported in this browser.');
      return false;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: mode },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraActive(true);
      return true;
    } catch {
      setCameraActive(false);
      setCameraError('Tap to allow back camera access.');
      return false;
    }
  }, []);

  // Stop camera stream safely when returning to menu
  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  }, []);

  // Automatically start back camera only when entering active gameplay
  useEffect(() => {
    if (!gameReady || screen !== 'playing') return;
    void startCamera(facingRef.current);
  }, [gameReady, screen, startCamera]);

  // Persist best score locally
  useEffect(() => {
    if (score > bestScore) {
      setBestScore(score);
      try {
        window.localStorage.setItem('axon_ar_best_score', String(score));
      } catch {
        // ignore storage errors
      }
    }
  }, [score, bestScore]);

  // Stop camera stream on unmount
  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  // Real-time AR person detection & return-fire loop
  useEffect(() => {
    let rafId = 0;
    let lastCombatTick = performance.now();
    let lastDetectTrigger = 0;

    const loop = (now: number) => {
      const dt = Math.min(0.1, (now - lastCombatTick) / 1000);
      lastCombatTick = now;

      if (!document.hidden && cameraActiveRef.current && !playerDeadRef.current && !pausedRef.current) {
        const video = videoRef.current;
        const detector = detectorRef.current;

        if (video && detector) {
          const interval = detector.getDetectIntervalMs();
          if (now - lastDetectTrigger >= interval) {
            lastDetectTrigger = now;
            void detector.detectFrame(
              video,
              window.innerWidth,
              window.innerHeight,
              now,
              facingRef.current === 'user',
            );
          }

          detector.stepCombat(now);
          const rev = detector.getRevision();
          const currentTargets = detector.getTargets();
          if (rev !== lastDetectorRevRef.current) {
            lastDetectorRevRef.current = rev;
            setTargets([...currentTargets]);
          }

          // Auto-orient 3D gun & crosshair toward detected person on screen
          const aliveTargets = currentTargets.filter((t) => t.alive);
          const blend = 1 - Math.exp((aimingRef.current ? -20 : -14) * dt);
          let nextLocked = false;
          if (aliveTargets.length > 0) {
            nextLocked = true;
            let best = aliveTargets[0];
            let bestDist = Infinity;
            for (const t of aliveTargets) {
              const cx = t.x + t.w * 0.5;
              const cy = t.y + t.h * 0.45;
              const d = Math.hypot(cx - 0.5, cy - 0.5) - t.w * t.h * 0.25;
              if (d < bestDist) {
                bestDist = d;
                best = t;
              }
            }
            const desiredX = Math.max(0.04, Math.min(0.96, best.x + best.w * 0.5));
            let desiredY: number;
            if (aimingRef.current) {
              // Snap to forehead right between and slightly above the eyes
              const pixelRatio =
                (best.h * window.innerHeight) / Math.max(1, best.w * window.innerWidth);
              const ratioT = Math.max(0, Math.min(1, (pixelRatio - 1.25) / 1.15));
              const foreheadFrac = 0.21 * (1 - ratioT) + 0.075 * ratioT;
              desiredY = Math.max(0.04, Math.min(0.88, best.y + best.h * foreheadFrac));
            } else {
              const minY = best.y + best.h * 0.14;
              const maxY = best.y + best.h * 0.84;
              desiredY = Math.max(0.06, Math.min(0.92, Math.max(minY, Math.min(maxY, 0.5))));
            }

            aimPointRef.current.x += (desiredX - aimPointRef.current.x) * blend;
            aimPointRef.current.y += (desiredY - aimPointRef.current.y) * blend;
            arGunRef.current?.setAutoAim(aimPointRef.current.x, aimPointRef.current.y, true);
          } else {
            aimPointRef.current.x += (0.5 - aimPointRef.current.x) * blend;
            aimPointRef.current.y += (0.5 - aimPointRef.current.y) * blend;
            arGunRef.current?.setAutoAim(0.5, 0.5, false);
          }

          // Only re-render crosshair when position moved perceptibly or lock state flipped
          const lastAim = lastAimStateRef.current;
          if (
            lastAim.locked !== nextLocked ||
            Math.abs(lastAim.x - aimPointRef.current.x) > 0.0012 ||
            Math.abs(lastAim.y - aimPointRef.current.y) > 0.0012
          ) {
            lastAim.x = aimPointRef.current.x;
            lastAim.y = aimPointRef.current.y;
            lastAim.locked = nextLocked;
            setAimPoint({ x: lastAim.x, y: lastAim.y, locked: nextLocked });
          }

          // Only tick UI timestamp while popups, flashes, or respawn timers are active
          let needsClockTick = hasPopupsRef.current;
          if (!needsClockTick) {
            for (const t of currentTargets) {
              if (!t.alive || now < t.hitFlashUntil || now < t.muzzleFlashUntil) {
                needsClockTick = true;
                break;
              }
            }
          }
          if (needsClockTick) {
            setNowTs(now);
          }
        }
      }

      if (damageFlashRef.current > 0.01) {
        const nextFlash = Math.max(0, damageFlashRef.current - dt * 2.4);
        damageFlashRef.current = nextFlash;
        setDamageFlash(nextFlash);
      } else if (damageFlashRef.current !== 0) {
        damageFlashRef.current = 0;
        setDamageFlash(0);
      }

      if (hasPopupsRef.current) {
        setPopups((prev) => {
          const filtered = prev.filter((p) => now - p.createdAt < 750);
          return filtered.length === prev.length ? prev : filtered;
        });
      }

      rafId = requestAnimationFrame(loop);
    };

    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, []);

  const handleEnableCameraTap = async () => {
    tacticalAudio.unlock();
    await startCamera(facingMode);
  };

  const handleSwitchCamera = async () => {
    tacticalAudio.unlock();
    const nextMode = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(nextMode);
    detectorRef.current?.resetTargets();
    await startCamera(nextMode);
  };

  const handleReload = useCallback(() => {
    tacticalAudio.unlock();
    if (!cameraActiveRef.current || playerDeadRef.current || pausedRef.current || reloadingRef.current) return;
    if (magAmmoRef.current >= MAG_SIZE) return;
    setReloading(true);
    setAiming(false);
    aimingRef.current = false;
    arGunRef.current?.setAiming(false);
    arGunRef.current?.startReload(RELOAD_MS / 1000);
    // Reload audio clicks are triggered frame-locked by ARViewModelRenderer

    if (reloadTimeoutRef.current !== null) {
      window.clearTimeout(reloadTimeoutRef.current);
    }
    reloadTimeoutRef.current = window.setTimeout(() => {
      reloadTimeoutRef.current = null;
      setMagAmmo(MAG_SIZE);
      setReloading(false);
    }, RELOAD_MS);
  }, []);

  const handleFire = useCallback(() => {
    tacticalAudio.unlock();
    if (!cameraActiveRef.current || playerDeadRef.current || pausedRef.current || reloadingRef.current) return;

    const now = performance.now();
    if (now - lastShotRef.current < 140) return;

    if (magAmmoRef.current <= 0) {
      lastShotRef.current = now;
      tacticalAudio.playDryFire();
      return;
    }

    lastShotRef.current = now;
    setMagAmmo((m) => Math.max(0, m - 1));

    const aimX = aimPointRef.current.x;
    const aimY = aimPointRef.current.y;
    arGunRef.current?.triggerFire(aimX, aimY);
    tacticalAudio.playPistolShot(false, 1);

    const detector = detectorRef.current;
    if (detector) {
      const res = detector.fireAtCrosshair(now, aimX, aimY);
      if (res.hit) {
        tacticalAudio.playHitMarker(res.eliminated);
        setHitMarker(res.eliminated ? 'kill' : 'hit');
        window.setTimeout(() => setHitMarker('none'), 160);

        if (res.eliminated) {
          setScore((s) => s + 200);
          setKills((k) => k + 1);
        }

        const pid = popupIdRef.current++;
        setPopups((prev) => [
          ...prev,
          {
            id: pid,
            x: aimX + (Math.random() - 0.5) * 0.03,
            y: Math.max(0.1, aimY - 0.05),
            damage: res.damage,
            zone: res.zone,
            createdAt: now,
          },
        ]);
        setTargets([...detector.getTargets()]);
      }
    }
  }, []);

  const handleNewGame = () => {
    tacticalAudio.unlock();
    void enterFullscreen();
    if (reloadTimeoutRef.current !== null) {
      window.clearTimeout(reloadTimeoutRef.current);
      reloadTimeoutRef.current = null;
    }
    tacticalAudio.stopReloadAudio();
    setPlayerHp(PLAYER_MAX_HP);
    setPlayerDead(false);
    setPaused(false);
    setElapsedSec(0);
    setDamageFlash(0);
    damageFlashRef.current = 0;
    setScore(0);
    setKills(0);
    setMagAmmo(MAG_SIZE);
    setReloading(false);
    setAiming(false);
    aimingRef.current = false;
    arGunRef.current?.setAiming(false);
    arGunRef.current?.setPaused(false);
    detectorRef.current?.resetTargets();
    setScreen('playing');
  };

  const handleReturnToMenu = () => {
    tacticalAudio.unlock();
    if (reloadTimeoutRef.current !== null) {
      window.clearTimeout(reloadTimeoutRef.current);
      reloadTimeoutRef.current = null;
    }
    tacticalAudio.stopReloadAudio();
    stopCamera();
    setPaused(false);
    setPlayerDead(false);
    setReloading(false);
    setAiming(false);
    aimingRef.current = false;
    arGunRef.current?.setAiming(false);
    arGunRef.current?.setPaused(false);
    detectorRef.current?.resetTargets();
    setScreen('menu');
  };

  const handleRestart = () => {
    tacticalAudio.unlock();
    if (reloadTimeoutRef.current !== null) {
      window.clearTimeout(reloadTimeoutRef.current);
      reloadTimeoutRef.current = null;
    }
    tacticalAudio.stopReloadAudio();
    setPlayerHp(PLAYER_MAX_HP);
    setPlayerDead(false);
    setPaused(false);
    setElapsedSec(0);
    setDamageFlash(0);
    damageFlashRef.current = 0;
    setScore(0);
    setKills(0);
    setMagAmmo(MAG_SIZE);
    setReloading(false);
    detectorRef.current?.resetTargets();
  };

  useEffect(() => {
    const unlockOnce = () => tacticalAudio.unlock();
    window.addEventListener('pointerdown', unlockOnce, { once: true, passive: true });
    return () => window.removeEventListener('pointerdown', unlockOnce);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!cameraActiveRef.current) return;
      if (e.code === 'KeyR') {
        handleReload();
      } else if (e.code === 'KeyE') {
        setAiming((a) => {
          const next = !a;
          aimingRef.current = next;
          arGunRef.current?.setAiming(next);
          return next;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleReload]);

  const handleModelSwap = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !arGunRef.current) return;
    try {
      const { name, buffer } = await arGunRef.current.swapCustomModelFile(file);
      setCustomModelName(name);
      await saveModelRecord({ slot: 'gun', name, buffer, yawDeg: 180 });
    } catch {
      // ignore invalid file
    }
    e.target.value = '';
  };

  const handleBulletSwap = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !arGunRef.current) return;
    try {
      const { name, buffer } = await arGunRef.current.swapCustomBulletFile(file);
      setCustomBulletName(name);
      await saveModelRecord({ slot: 'bullet', name, buffer });
    } catch {
      // ignore invalid file
    }
    e.target.value = '';
  };

  const handleRotateCustomModel = () => {
    if (!arGunRef.current) return;
    const deg = arGunRef.current.rotateCustomModel90();
    void updateGunYawDeg(deg);
  };

  const toggleMute = () => {
    const next = !muted;
    tacticalAudio.muted = next;
    setMuted(next);
  };

  const hpPct = Math.max(0, Math.min(100, (playerHp / PLAYER_MAX_HP) * 100));

  return (
    <div className="fixed inset-0 h-dvh w-full overflow-hidden bg-black text-white select-none">
      {/* 1. Live Back Camera Video */}
      <video
        ref={videoRef}
        playsInline
        muted
        autoPlay
        className={`absolute inset-0 h-full w-full object-cover ${
          facingMode === 'user' ? '-scale-x-100' : ''
        }`}
      />

      {/* 2. Real-Person AR Brackets, Health Bars & Damage Popups */}
      {cameraActive && !playerDead && (
        <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
          {targets.map((t) => {
            const leftPct = t.x * 100;
            const topPct = t.y * 100;
            const widthPct = t.w * 100;
            const heightPct = t.h * 100;
            const targetHpPct = Math.max(0, Math.min(100, (t.hp / t.maxHp) * 100));
            const isFlashingHit = nowTs < t.hitFlashUntil;
            const isMuzzleFlash = t.alive && nowTs < t.muzzleFlashUntil;
            const respawnSec = Math.max(1, Math.ceil((5000 - (nowTs - t.eliminatedAt)) / 1000));

            return (
              <div
                key={t.id}
                className="absolute"
                style={{
                  left: `${leftPct}%`,
                  top: `${topPct}%`,
                  width: `${widthPct}%`,
                  height: `${heightPct}%`,
                }}
              >
                {/* Health Bar above person */}
                <div className="absolute -top-3.5 left-0 right-0 flex justify-center">
                  <div className="h-1.5 w-full max-w-[96px] overflow-hidden rounded-sm border border-black/70 bg-black/70">
                    <div
                      className={`h-full transition-all duration-100 ${
                        t.alive ? 'bg-red-500' : 'bg-neutral-500'
                      }`}
                      style={{ width: `${targetHpPct}%` }}
                    />
                  </div>
                </div>

                {/* Red Corner Brackets + Red Hit Flash */}
                <div
                  className={`absolute inset-0 transition-colors ${
                    isFlashingHit
                      ? 'bg-red-600/50'
                      : !t.alive
                        ? 'bg-black/35'
                        : 'bg-transparent'
                  }`}
                >
                  <span className="absolute top-0 left-0 h-4 w-4 border-t-2 border-l-2 border-red-500" />
                  <span className="absolute top-0 right-0 h-4 w-4 border-t-2 border-r-2 border-red-500" />
                  <span className="absolute bottom-0 left-0 h-4 w-4 border-b-2 border-l-2 border-red-500" />
                  <span className="absolute bottom-0 right-0 h-4 w-4 border-b-2 border-r-2 border-red-500" />
                </div>

                {/* Enemy Return-Fire Muzzle Flash */}
                {isMuzzleFlash && (
                  <div
                    className="absolute left-1/2 top-[42%] h-7 w-7 -translate-x-1/2 -translate-y-1/2 rounded-full"
                    style={{
                      background:
                        'radial-gradient(circle, rgba(255,245,190,1) 0%, rgba(255,140,20,0.85) 55%, rgba(255,60,0,0) 100%)',
                    }}
                  />
                )}

                {/* ELIMINATED label + 5s respawn */}
                {!t.alive && (
                  <div className="font-mono-hud absolute inset-x-0 top-1/2 -translate-y-1/2 text-center">
                    <span className="rounded bg-red-600/90 px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-white shadow">
                      ELIMINATED {respawnSec}s
                    </span>
                  </div>
                )}
              </div>
            );
          })}

          {/* Floating Damage Popups: HEAD 200, BODY 175, LEGS 75 */}
          {popups.map((p) => {
            const age = (nowTs - p.createdAt) / 750;
            const yShift = age * 42;
            const opacity = Math.max(0, 1 - age);
            return (
              <div
                key={p.id}
                className="font-mono-hud absolute -translate-x-1/2 -translate-y-1/2 font-bold drop-shadow-[0_2px_4px_rgba(0,0,0,0.95)]"
                style={{
                  left: `${p.x * 100}%`,
                  top: `calc(${p.y * 100}% - ${yShift}px)`,
                  opacity,
                }}
              >
                <span
                  className={
                    p.zone === 'HEAD'
                      ? 'text-xl text-red-400'
                      : p.zone === 'BODY'
                        ? 'text-lg text-amber-300'
                        : 'text-base text-white'
                  }
                >
                  {p.damage}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* 3. Transparent 3D Hand + Gun Overlay */}
      <div
        ref={gunCanvasMountRef}
        className="pointer-events-none absolute inset-0 z-20 h-full w-full"
      />

      {/* 4. Screen Red Damage Vignette on Enemy Return Fire */}
      {damageFlash > 0.01 && (
        <div
          className="pointer-events-none absolute inset-0 z-30"
          style={{
            background: `radial-gradient(circle at center, rgba(220,38,38,0) 30%, rgba(220,38,38,${
              damageFlash * 0.8
            }) 100%)`,
          }}
        />
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept=".glb,.gltf"
        onChange={handleModelSwap}
        className="hidden"
      />
      <input
        ref={bulletFileInputRef}
        type="file"
        accept=".glb,.gltf"
        onChange={handleBulletSwap}
        className="hidden"
      />

      {/* 5. Clean Mobile Shooter HUD matching reference layout */}
      {gameReady && screen === 'playing' && cameraActive && !playerDead && (
        <div className="pointer-events-none absolute inset-0 z-40">
          {/* Top-Left: Circular Pause + Timer + Score + Vertical Yellow HP Bar */}
          <div className="safe-top-hud absolute left-3.5 flex flex-col items-start gap-2.5 sm:gap-3">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() =>
                  setPaused((p) => {
                    const next = !p;
                    if (next) tacticalAudio.stopReloadAudio();
                    return next;
                  })
                }
                aria-label={paused ? 'Resume' : 'Pause'}
                className="pointer-events-auto flex h-11 w-11 items-center justify-center rounded-full border-2 border-white/75 bg-black/25 text-white active:scale-95 active:bg-white/20"
              >
                {paused ? <Play className="ml-0.5 h-5 w-5" /> : <Pause className="h-5 w-5" />}
              </button>
              <div className="font-mono-hud flex flex-col leading-tight drop-shadow-[0_1px_3px_rgba(0,0,0,0.95)]">
                <span className="text-sm font-medium tracking-wide text-white">
                  {String(Math.floor(elapsedSec / 60)).padStart(2, '0')}:
                  {String(elapsedSec % 60).padStart(2, '0')}
                </span>
                <span className="mt-0.5 text-xs font-semibold tracking-wider text-white/95">
                  SCORE {score}
                </span>
                {targetingStatus !== 'TARGETING ONLINE' && (
                  <span
                    className={`mt-0.5 text-[10px] font-bold tracking-wider ${
                      targetingStatus === 'DETECTOR ERROR' ? 'text-red-400' : 'text-amber-300'
                    }`}
                  >
                    {targetingStatus}
                  </span>
                )}
              </div>
            </div>

            {/* Vertical Yellow Health Bar */}
            <div className="ml-3 flex flex-col items-center gap-1.5 drop-shadow-[0_1px_3px_rgba(0,0,0,0.95)]">
              <span className="font-mono-hud text-xs font-bold text-white">{playerHp}</span>
              <div className="flex h-44 w-1.5 flex-col justify-end overflow-hidden rounded-full bg-white/20 sm:h-56">
                <div
                  className={`w-full rounded-full transition-all duration-150 ${
                    hpPct <= 30 ? 'bg-red-500' : 'bg-amber-400'
                  }`}
                  style={{ height: `${hpPct}%` }}
                />
              </div>
            </div>
          </div>

          {/* Top-Right: Ammo Readout + Vertical Stacked Ammo Bar */}
          <div className="safe-top-hud absolute right-4 flex flex-col items-end gap-1.5 drop-shadow-[0_1px_3px_rgba(0,0,0,0.95)]">
            <div className="font-mono-hud flex items-baseline gap-1 leading-none">
              <span
                className={`text-2xl font-bold ${
                  reloading ? 'text-amber-300' : magAmmo <= 3 ? 'text-red-400' : 'text-white'
                }`}
              >
                {reloading ? 'RLD' : magAmmo}
              </span>
              <span className="text-xs font-semibold text-white/75">/ {MAG_SIZE}</span>
            </div>
            <div className="flex flex-col items-end gap-[3px]">
              {Array.from({ length: MAG_SIZE }).map((_, idx) => {
                // Bottom-to-top fill: spent rounds dim at the top, active rounds stay bright white below
                const roundNumber = MAG_SIZE - idx;
                const filled = roundNumber <= magAmmo;
                return (
                  <span
                    key={idx}
                    className={`h-[4px] w-4 rounded-[1px] transition-colors ${
                      filled ? 'bg-white' : 'bg-white/25'
                    }`}
                  />
                );
              })}
            </div>
          </div>

          {/* Dynamic Auto-Tracking Crosshair + Hitmarker */}
          <div
            className="absolute -translate-x-1/2 -translate-y-1/2"
            style={{
              left: `${aimPoint.x * 100}%`,
              top: `${aimPoint.y * 100}%`,
            }}
          >
            <div className="relative flex h-7 w-7 items-center justify-center">
              <span
                className={`absolute top-0 h-2 w-0.5 ${
                  aimPoint.locked ? 'bg-amber-300' : 'bg-white/90'
                }`}
              />
              <span
                className={`absolute bottom-0 h-2 w-0.5 ${
                  aimPoint.locked ? 'bg-amber-300' : 'bg-white/90'
                }`}
              />
              <span
                className={`absolute left-0 h-0.5 w-2 ${
                  aimPoint.locked ? 'bg-amber-300' : 'bg-white/90'
                }`}
              />
              <span
                className={`absolute right-0 h-0.5 w-2 ${
                  aimPoint.locked ? 'bg-amber-300' : 'bg-white/90'
                }`}
              />
              {aimPoint.locked && (
                <span className="h-1.5 w-1.5 rounded-full bg-red-500 ring-2 ring-amber-300/60" />
              )}
            </div>
            {hitMarker !== 'none' && (
              <svg
                viewBox="0 0 32 32"
                className={`absolute top-1/2 left-1/2 h-8 w-8 -translate-x-1/2 -translate-y-1/2 ${
                  hitMarker === 'kill' ? 'text-red-500' : 'text-white'
                }`}
              >
                <path
                  d="M6 6 L12 12 M26 6 L20 12 M6 26 L12 20 M26 26 L20 20"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                />
              </svg>
            )}
          </div>

          {/* Bottom-Left: Circular AIM Button (raised inside mobile safe area) */}
          <button
            type="button"
            onClick={() => {
              setAiming((a) => {
                const next = !a;
                aimingRef.current = next;
                arGunRef.current?.setAiming(next);
                return next;
              });
            }}
            aria-label="Aim"
            className={`font-mono-hud safe-bottom-controls pointer-events-auto absolute left-4 flex h-20 w-20 touch-manipulation items-center justify-center rounded-full border-2 text-xs font-bold tracking-widest transition-colors active:scale-95 sm:left-6 sm:h-24 sm:w-24 sm:text-sm ${
              aiming
                ? 'border-amber-300 bg-amber-500/35 text-amber-100'
                : 'border-white/85 bg-black/25 text-white active:bg-white/20'
            }`}
          >
            AIM
          </button>

          {/* Bottom-Right: Reload Circle Directly Above FIRE Button (raised inside mobile safe area) */}
          <div className="safe-bottom-controls pointer-events-auto absolute right-4 flex flex-col items-center gap-3 sm:right-6 sm:gap-4">
            <button
              type="button"
              onClick={handleReload}
              aria-label="Reload"
              className={`flex h-12 w-12 touch-manipulation items-center justify-center rounded-full border-2 transition-colors active:scale-95 sm:h-14 sm:w-14 ${
                reloading
                  ? 'border-amber-300 bg-amber-500/30 text-amber-200'
                  : 'border-white/85 bg-black/25 text-white active:bg-white/20'
              }`}
            >
              <RotateCw className={`h-5 w-5 sm:h-6 sm:w-6 ${reloading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onPointerDown={(e) => {
                e.preventDefault();
                handleFire();
              }}
              aria-label="Fire"
              className="font-mono-hud flex h-24 w-24 touch-manipulation items-center justify-center rounded-full border-2 border-white/90 bg-black/25 text-sm font-bold tracking-widest text-white active:scale-95 active:border-red-300 active:bg-red-500/40 sm:h-28 sm:w-28 sm:text-base"
            >
              FIRE
            </button>
          </div>
        </div>
      )}

      {/* 5b. Clean Pause Menu (keeps live gameplay HUD uncluttered) */}
      {screen === 'playing' && cameraActive && !playerDead && paused && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/65 p-5">
          <div className="w-full max-w-xs rounded-2xl border border-white/20 bg-neutral-950/95 p-5 text-center shadow-2xl">
            <div className="font-mono-hud text-sm font-bold tracking-widest text-white">PAUSED</div>
            <div className="font-mono-hud mt-1 text-xs text-neutral-400">
              SCORE {score} · KILLS {kills}
            </div>
            <div className="mt-4 flex flex-col gap-2">
              <button
                type="button"
                onClick={() => setPaused(false)}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-amber-400 px-4 py-2.5 text-sm font-bold text-neutral-950 active:scale-95"
              >
                <Play className="h-4 w-4" />
                Resume
              </button>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={handleSwitchCamera}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs font-medium text-white active:bg-white/15"
                >
                  <SwitchCamera className="h-3.5 w-3.5" />
                  Flip Cam
                </button>
                <button
                  type="button"
                  onClick={toggleMute}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs font-medium text-white active:bg-white/15"
                >
                  {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
                  {muted ? 'Unmute' : 'Mute'}
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  title={customModelName ? `Gun: ${customModelName}` : 'Upload Gun (.glb)'}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs font-medium text-white active:bg-white/15"
                >
                  <Upload className="h-3.5 w-3.5" />
                  Gun .glb
                </button>
                <button
                  type="button"
                  onClick={() => bulletFileInputRef.current?.click()}
                  title={customBulletName ? `Bullet: ${customBulletName}` : 'Upload Bullet (.glb)'}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs font-medium text-white active:bg-white/15"
                >
                  <Disc className="h-3.5 w-3.5" />
                  Bullet .glb
                </button>
              </div>
              {customModelName && (
                <button
                  type="button"
                  onClick={handleRotateCustomModel}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs font-medium text-amber-300 active:bg-white/15"
                >
                  Rotate Gun 90°
                </button>
              )}
              <button
                type="button"
                onClick={() => void toggleFullscreen()}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/5 px-4 py-2 text-xs font-medium text-white active:bg-white/15"
              >
                {isFullscreen ? <Minimize className="h-3.5 w-3.5" /> : <Maximize className="h-3.5 w-3.5" />}
                {isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
              </button>
              <button
                type="button"
                onClick={handleRestart}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/5 px-4 py-2 text-xs font-medium text-white active:bg-white/15"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Restart
              </button>
              <button
                type="button"
                onClick={handleReturnToMenu}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/5 px-4 py-2 text-xs font-medium text-neutral-300 active:bg-white/15"
              >
                <Home className="h-3.5 w-3.5" />
                Main Menu
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 6a. Loading Game Screen (shown until gun.glb finishes loading) */}
      {!gameReady && (
        <div className="absolute inset-0 z-50 flex flex-col items-center justify-center bg-neutral-950 p-6">
          <div className="w-full max-w-xs text-center">
            <div className="mb-8 flex flex-col items-center gap-3">
              <div className="relative flex h-16 w-16 items-center justify-center">
                <RotateCcw className="h-14 w-14 stroke-[1.3] text-amber-400/35" />
                <div className="animate-phone-rotate absolute flex items-center justify-center text-amber-300">
                  <Smartphone className="h-8 w-8 stroke-[1.75]" />
                </div>
              </div>
              <p className="text-sm font-medium tracking-wide text-white/90">
                Rotate your phone for better experience
              </p>
            </div>
            <div className="font-mono-hud text-sm font-bold tracking-[0.22em] text-white">
              LOADING GAME
            </div>
            <div className="mt-4 h-2 w-full overflow-hidden rounded-full bg-white/15">
              <div
                className="h-full rounded-full bg-amber-400 transition-all duration-150"
                style={{ width: `${loadProgress}%` }}
              />
            </div>
            <div className="font-mono-hud mt-2.5 text-xs font-semibold tracking-wider text-amber-300">
              {loadProgress}%
            </div>
          </div>
        </div>
      )}

      {/* 6a-2. Real-Game Main Menu / New Game Lobby (live 3D gun rendered behind scrim) */}
      {gameReady && screen === 'menu' && (
        <div
          className="absolute inset-0 z-40 flex flex-col justify-between p-6 sm:p-10"
          style={{
            background:
              'linear-gradient(100deg, rgba(8,9,11,0.92) 0%, rgba(8,9,11,0.72) 48%, rgba(8,9,11,0.28) 100%)',
          }}
        >
          {/* Top bar: subtle best score & compact utility controls */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-semibold tracking-widest text-amber-300">
              {bestScore > 0 && (
                <span className="font-mono-hud inline-flex items-center gap-1.5 rounded-lg border border-amber-400/25 bg-black/50 px-3 py-1.5">
                  <Trophy className="h-3.5 w-3.5" />
                  BEST {bestScore}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void toggleFullscreen()}
                aria-label={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
                title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
                className="flex h-10 w-10 items-center justify-center rounded-full border border-white/20 bg-black/45 text-white active:scale-95 active:bg-white/15"
              >
                {isFullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
              </button>
              <button
                type="button"
                onClick={toggleMute}
                aria-label={muted ? 'Unmute' : 'Mute'}
                className="flex h-10 w-10 items-center justify-center rounded-full border border-white/20 bg-black/45 text-white active:scale-95 active:bg-white/15"
              >
                {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
              </button>
              <button
                type="button"
                onClick={() =>
                  setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))
                }
                aria-label="Toggle Camera"
                title={facingMode === 'environment' ? 'Back Camera' : 'Front Camera'}
                className="flex h-10 w-10 items-center justify-center rounded-full border border-white/20 bg-black/45 text-white active:scale-95 active:bg-white/15"
              >
                <SwitchCamera className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Center-left hero title & NEW GAME CTA */}
          <div className="my-auto max-w-sm">
            <div className="font-mono-hud flex items-center gap-2 text-[11px] font-bold tracking-[0.26em] text-amber-400">
              <Crosshair className="h-3.5 w-3.5" />
              TACTICAL AR SHOOTER
            </div>
            <h1 className="font-display mt-2 text-5xl font-bold tracking-wider text-white sm:text-6xl">
              AXON-AR
            </h1>
            <div className="mt-7 flex flex-col gap-3">
              <button
                type="button"
                onClick={handleNewGame}
                className="font-display inline-flex w-full max-w-[240px] touch-manipulation items-center justify-center gap-3 rounded-xl bg-amber-400 px-7 py-4 text-lg font-bold tracking-[0.16em] text-neutral-950 shadow-lg shadow-amber-500/20 active:scale-95 active:bg-amber-300"
              >
                <Play className="h-5 w-5 fill-current" />
                NEW GAME
              </button>
            </div>
          </div>

          {/* Bottom spacer for balanced framing above the 3D weapon */}
          <div className="flex items-center justify-between text-[11px] font-medium tracking-wider text-white/45">
            <span>{facingMode === 'environment' ? 'BACK CAM READY' : 'FRONT CAM READY'}</span>
            <span>{customModelName ?? 'M4 CARBINE'}</span>
          </div>
        </div>
      )}

      {/* 6b. Minimal Camera Permission Prompt (only shown after tapping New Game if browser requires tap) */}
      {gameReady && screen === 'playing' && !cameraActive && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/80 p-5">
          <div className="w-full max-w-xs rounded-xl border border-white/10 bg-neutral-900 p-5 text-center shadow-2xl">
            <div className="font-mono-hud text-[10px] font-bold text-amber-400">
              {targetingStatus}
            </div>
            <p className="mt-2 text-xs text-neutral-300">
              {cameraError ?? 'Starting camera...'}
            </p>
            <button
              type="button"
              onClick={handleEnableCameraTap}
              className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-amber-500 px-4 py-2.5 text-sm font-bold text-neutral-950 active:scale-95"
            >
              <Camera className="h-4 w-4" />
              Enable Camera
            </button>
            <button
              type="button"
              onClick={handleReturnToMenu}
              className="mt-2 inline-flex w-full items-center justify-center gap-2 rounded-lg border border-white/15 bg-white/5 px-4 py-2 text-xs font-medium text-neutral-300 active:bg-white/15"
            >
              Main Menu
            </button>
          </div>
        </div>
      )}

      {/* 7. Player Defeated Overlay */}
      {screen === 'playing' && playerDead && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-red-950/80 p-5">
          <div className="w-full max-w-xs rounded-xl border border-red-500/40 bg-neutral-950/95 p-5 text-center shadow-2xl">
            <div className="font-mono-hud text-xs font-bold text-red-400">SIGNAL LOST</div>
            <div className="font-mono-hud mt-2 text-sm font-bold text-white">
              Score {score} · Kills {kills}
            </div>
            <button
              type="button"
              onClick={handleRestart}
              className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-red-600 px-4 py-2.5 text-sm font-semibold text-white active:scale-95"
            >
              <RotateCcw className="h-4 w-4" />
              Play Again
            </button>
            <button
              type="button"
              onClick={handleReturnToMenu}
              className="mt-2 inline-flex w-full items-center justify-center gap-2 rounded-lg border border-white/15 bg-white/5 px-4 py-2 text-xs font-medium text-neutral-300 active:bg-white/15"
            >
              <Home className="h-3.5 w-3.5" />
              Main Menu
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
