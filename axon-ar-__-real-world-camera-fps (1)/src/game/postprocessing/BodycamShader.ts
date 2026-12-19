import * as THREE from 'three';

/**
 * Custom Bodycam Optical Lens Shader:
 * - Subtle wide-angle barrel distortion
 * - Edge chromatic aberration
 * - Fine digital sensor grain
 * - Optical lens vignette
 */
export const BodycamLensShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uDistortion: { value: 0.085 },
    uChromatic: { value: 0.0022 },
    uGrain: { value: 0.028 },
    uDamage: { value: 0.0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uDistortion;
    uniform float uChromatic;
    uniform float uGrain;
    uniform float uDamage;
    varying vec2 vUv;

    float rand(vec2 co) {
      return fract(sin(dot(co.xy, vec2(12.9898, 78.233))) * 43758.5453);
    }

    vec2 barrelDistort(vec2 uv, float k) {
      vec2 centered = uv * 2.0 - 1.0;
      float r2 = dot(centered, centered);
      centered *= 1.0 + k * r2;
      centered *= 0.94; // Slight zoom-in to hide corner clamping
      return centered * 0.5 + 0.5;
    }

    void main() {
      vec2 distUv = barrelDistort(vUv, uDistortion);

      if (distUv.x < 0.0 || distUv.x > 1.0 || distUv.y < 0.0 || distUv.y > 1.0) {
        gl_FragColor = vec4(0.01, 0.01, 0.012, 1.0);
        return;
      }

      vec2 dir = distUv - 0.5;
      float edgeDist = length(dir);
      float ca = uChromatic * (1.0 + uDamage * 2.5) * edgeDist;

      float r = texture2D(tDiffuse, distUv + dir * ca).r;
      float g = texture2D(tDiffuse, distUv).g;
      float b = texture2D(tDiffuse, distUv - dir * ca).b;
      vec3 col = vec3(r, g, b);

      // Subtle sensor grain
      float noise = (rand(vUv + fract(uTime)) - 0.5) * uGrain;
      col += noise;

      // Bodycam lens corner vignette
      float vig = smoothstep(0.95, 0.32, edgeDist);
      col *= mix(0.62, 1.0, vig);

      // Red impact tint on damage
      col.r = mix(col.r, min(1.0, col.r + 0.35), uDamage * edgeDist * 1.4);

      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

export function detectSoftwareWebGL(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return false;
  }
}

export function createPlaceholderSceneTexture(): THREE.DataTexture {
  const data = new Uint8Array([20, 22, 26, 255]);
  const tex = new THREE.DataTexture(data, 1, 1);
  tex.needsUpdate = true;
  return tex;
}
