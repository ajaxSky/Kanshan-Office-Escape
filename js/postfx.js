// 3A 观感后处理管线（零依赖，手写 EffectComposer）
// 场景 → HDR 离屏缓冲 → 亮度提取 → 高斯泛光（宽窄两级）→ 合成：
// ACES 色调映射 / 电影级调色（lift-gamma-gain + 冷暖分离）/ 暗角 / 色散 /
// 冲击径向模糊 / 胶片颗粒 / 镜头污渍 / 受伤红屏 / 低血量心跳压暗 / 淡入淡出
//
// 关键点：three r160 在渲染到 RenderTarget 时会自动关闭 toneMapping 并使用线性色彩空间，
// 因此离屏缓冲里保存的是「线性 HDR」值，泛光与调色都在最终 Pass 一次性完成。

export function createPostFX(THREE, renderer, scene, camera) {
  const isWebGL2 = !!(renderer.capabilities && renderer.capabilities.isWebGL2);
  const rtType = isWebGL2 ? THREE.HalfFloatType : THREE.UnsignedByteType;

  const quadScene = new THREE.Scene();
  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quadGeo = new THREE.BufferGeometry();
  quadGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  quadGeo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));
  const quad = new THREE.Mesh(quadGeo, null);
  quad.frustumCulled = false;
  quadScene.add(quad);

  const VERT = `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
  `;

  // 注意：three 会为所有 ShaderMaterial 注入自带色调映射函数（RRTAndODTFit 等），
  // 因此这里一律使用 kb 前缀，避免符号重复定义导致着色器编译失败。
  const COMMON = `
    vec3 kbLuma(vec3 c) { return vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))); }
    vec3 kbRRT(vec3 v) {
      vec3 a = v * (v + 0.0245786) - 0.000090537;
      vec3 b = (0.983729 * v + 0.4329510) * v + 0.238081;
      return a / b;
    }
    vec3 kbAces(vec3 color) {
      const mat3 KB_IN = mat3(
        vec3(0.59719, 0.07600, 0.02840),
        vec3(0.35458, 0.90834, 0.13383),
        vec3(0.04823, 0.01566, 0.83777));
      const mat3 KB_OUT = mat3(
        vec3( 1.60475, -0.10208, -0.00327),
        vec3(-0.53108,  1.10813, -0.07276),
        vec3(-0.07367, -0.00605,  1.07602));
      color = KB_IN * color;
      color = kbRRT(color);
      color = KB_OUT * color;
      return clamp(color, 0.0, 1.0);
    }
    vec3 kbSRGB(vec3 c) {
      c = max(c, vec3(0.0));
      return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
    }
  `;

  // ---------- 亮度提取（HDR 阈值 + 软膝盖） ----------
  const brightMat = new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      uThreshold: { value: 1.18 },
      uKnee: { value: 0.5 },
      uClamp: { value: 12.0 },
    },
    vertexShader: VERT,
    fragmentShader: `
      precision highp float;
      uniform sampler2D tDiffuse;
      uniform float uThreshold, uKnee, uClamp;
      varying vec2 vUv;
      void main() {
        vec3 c = min(texture2D(tDiffuse, vUv).rgb, vec3(uClamp));
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        float soft = clamp(l - uThreshold + uKnee, 0.0, 2.0 * uKnee);
        soft = soft * soft / (4.0 * uKnee + 1e-4);
        float contrib = max(soft, l - uThreshold) / max(l, 1e-4);
        gl_FragColor = vec4(c * contrib, 1.0);
      }
    `,
    depthTest: false, depthWrite: false,
  });

  // ---------- 13 抽样高斯模糊 ----------
  const blurMat = new THREE.ShaderMaterial({
    uniforms: { tDiffuse: { value: null }, uDir: { value: new THREE.Vector2(1, 0) } },
    vertexShader: VERT,
    fragmentShader: `
      precision highp float;
      uniform sampler2D tDiffuse;
      uniform vec2 uDir;
      varying vec2 vUv;
      void main() {
        float w[7];
        w[0] = 0.1964825501511404;
        w[1] = 0.1746812293679733;
        w[2] = 0.1210209234178650;
        w[3] = 0.0656168116081049;
        w[4] = 0.0278194762607889;
        w[5] = 0.0092307281151861;
        w[6] = 0.0023967164957674;
        vec3 sum = texture2D(tDiffuse, vUv).rgb * w[0];
        for (int i = 1; i < 7; i++) {
          vec2 o = uDir * float(i);
          sum += texture2D(tDiffuse, vUv + o).rgb * w[i];
          sum += texture2D(tDiffuse, vUv - o).rgb * w[i];
        }
        gl_FragColor = vec4(sum, 1.0);
      }
    `,
    depthTest: false, depthWrite: false,
  });

  // ---------- SSAO（屏幕空间环境光遮蔽） ----------
  // 深度来自场景 RT 的 DepthTexture（three r160 的 MSAA 解析会一并拷贝深度，
  // 本项目 samples=0，直接挂 DepthTexture 即可）。AO 在 0.5 分辨率上算，
  // 再用现有的 13 抽样高斯做两趟模糊，最后在合成 Pass 里乘到场景色上。
  // 采样核：半球内的固定向量（越远的样本半径越大），逐像素用哈希旋转打散。
  const AO_KERNEL = [];
  for (let i = 0; i < 12; i++) {
    const v = new THREE.Vector3(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 0.9 + 0.1);
    v.normalize().multiplyScalar(0.32 + 0.68 * (i / 12));
    AO_KERNEL.push(v);
  }
  const aoMat = new THREE.ShaderMaterial({
    uniforms: {
      tDepth: { value: null },
      uResolution: { value: new THREE.Vector2(2, 2) },
      uProj: { value: new THREE.Vector2(1, 1) },          // P[0][0], P[1][1]
      uProjMatrix: { value: new THREE.Matrix4() },        // view → clip
      uNear: { value: 0.1 },
      uFar: { value: 220 },
      uRadius: { value: 0.55 },
      uBias: { value: 0.035 },
      uIntensity: { value: 1.15 },
      uMaxPx: { value: 42.0 },
      uKernel: { value: AO_KERNEL },
    },
    vertexShader: VERT,
    fragmentShader: `
      precision highp float;
      uniform sampler2D tDepth;
      uniform vec2 uResolution;
      uniform vec2 uProj;
      uniform mat4 uProjMatrix;
      uniform float uNear, uFar, uRadius, uBias, uIntensity, uMaxPx;
      uniform vec3 uKernel[12];
      varying vec2 vUv;

      float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
      // 深度缓冲 → 视空间 z（负值，相机看向 -z）
      float viewZ(float d) { return (uNear * uFar) / ((uFar - uNear) * d - uFar); }
      vec3 viewPos(vec2 uv) {
        float z = viewZ(texture2D(tDepth, uv).x);
        vec2 ndc = uv * 2.0 - 1.0;
        return vec3(ndc.x * (-z) / uProj.x, ndc.y * (-z) / uProj.y, z);
      }

      void main() {
        float dC = texture2D(tDepth, vUv).x;
        // 天空 / 背景：不参与遮蔽
        if (dC >= 0.99999) { gl_FragColor = vec4(1.0); return; }
        vec3 P = viewPos(vUv);

        // 由深度导数重建法线（取较平的一侧，避免边缘处法线劈裂）
        vec2 texel = 1.0 / uResolution;
        vec3 Px = viewPos(vUv + vec2(texel.x, 0.0)), Pxl = viewPos(vUv - vec2(texel.x, 0.0));
        vec3 Py = viewPos(vUv + vec2(0.0, texel.y)), Pyt = viewPos(vUv - vec2(0.0, texel.y));
        vec3 ddx = abs(Px.z - P.z) < abs(P.z - Pxl.z) ? Px - P : P - Pxl;
        vec3 ddy = abs(Py.z - P.z) < abs(P.z - Pyt.z) ? Py - P : P - Pyt;
        vec3 N = normalize(cross(ddx, ddy));
        if (N.z < 0.0) N = -N;   // 朝向相机

        // 逐像素随机旋转，配合后面的模糊打散噪声
        float r1 = hash(vUv * uResolution);
        float r2 = hash(vUv * uResolution + 19.19);
        vec3 randVec = normalize(vec3(r1 * 2.0 - 1.0, r2 * 2.0 - 1.0, 0.0));
        vec3 T = normalize(randVec - N * dot(randVec, N));
        vec3 B = cross(N, T);
        mat3 TBN = mat3(T, B, N);

        // 世界半径 → 屏幕像素半径（按中心深度换算，限幅避免近处过大）
        float radiusPx = clamp(uRadius * uProj.y * 0.5 * uResolution.y / max(-P.z, 1e-3), 3.0, uMaxPx);

        float occ = 0.0;
        for (int i = 0; i < 12; i++) {
          vec3 samplePos = P + (TBN * uKernel[i]) * uRadius;
          vec4 offset = uProjMatrix * vec4(samplePos, 1.0);
          offset.xyz /= max(offset.w, 1e-4);
          vec2 suv = offset.xy * 0.5 + 0.5;
          if (suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0) continue;
          float sampleZ = viewZ(texture2D(tDepth, suv).x);
          // 深度差越大越可能是"背景"，权重衰减（抑制前景物体边缘的黑色光晕）
          // 平方衰减：超过半径的样本贡献迅速趋零，剪影处的黑边更轻
          float rangeCheck = smoothstep(0.0, 1.0, uRadius / max(abs(P.z - sampleZ), 1e-4));
          rangeCheck *= rangeCheck;
          occ += (sampleZ >= samplePos.z + uBias ? 1.0 : 0.0) * rangeCheck;
        }
        float ao = clamp(1.0 - (occ / 12.0) * uIntensity, 0.0, 1.0);
        ao = pow(ao, 1.25);
        gl_FragColor = vec4(ao, ao, ao, 1.0);
      }
    `,
    depthTest: false, depthWrite: false,
  });

  // ---------- 最终合成 ----------
  const compMat = new THREE.ShaderMaterial({
    uniforms: {
      tScene: { value: null },
      tBloom: { value: null },
      tDirt: { value: null },
      tAO: { value: null },
      uAO: { value: 0 },
      uResolution: { value: new THREE.Vector2(1, 1) },
      uTime: { value: 0 },
      uExposure: { value: 1.5 },
      uBloom: { value: 0.58 },
      uBloomDirt: { value: 0.5 },
      uGrain: { value: 0.026 },
      uVignette: { value: 0.50 },
      uAberration: { value: 0.0016 },
      uSaturation: { value: 0.86 },
      uContrast: { value: 1.09 },
      uLift: { value: -0.012 },
      uGamma: { value: 1.06 },
      uGain: { value: 1.02 },
      uShadowTint: { value: new THREE.Vector3(0.82, 0.94, 1.14) },
      uHighlightTint: { value: new THREE.Vector3(1.08, 1.0, 0.90) },
      uPulse: { value: 0 },
      uDamage: { value: 0 },
      uDanger: { value: 0 },
      uFade: { value: 0 },
      uDesat: { value: 0 },
    },
    vertexShader: VERT,
    fragmentShader: `
      precision highp float;
      uniform sampler2D tScene, tBloom, tDirt, tAO;
      uniform vec2 uResolution;
      uniform float uTime, uExposure, uBloom, uBloomDirt, uGrain, uVignette;
      uniform float uAberration, uSaturation, uContrast, uLift, uGamma, uGain;
      uniform float uPulse, uDamage, uDanger, uFade, uDesat, uAO;
      uniform vec3 uShadowTint, uHighlightTint;
      varying vec2 vUv;
      ${COMMON}
      void main() {
        vec2 uv = vUv;
        vec2 d = uv - 0.5;
        float r2 = dot(d, d);

        // —— 色散：越靠边缘越明显，受冲击/受伤放大 ——
        // 上限 0.05：再大就会把画面边缘的 RGB 通道彻底拆开，看起来像坏掉的显示器
        float ca = min((uAberration + uPulse * 0.0075 + uDamage * 0.005) * r2 * 4.0, 0.05);
        vec3 base;
        base.r = texture2D(tScene, uv - d * ca).r;
        base.g = texture2D(tScene, uv).g;
        base.b = texture2D(tScene, uv + d * ca).b;

        // —— 冲击径向模糊（砸碎家具 / 受击时的镜头冲击） ——
        if (uPulse > 0.002) {
          vec3 acc = base;
          float wsum = 1.0;
          for (int i = 1; i <= 6; i++) {
            float f = float(i) / 6.0;
            float w = 1.0 - f;
            acc += texture2D(tScene, uv - d * f * uPulse * 0.085).rgb * w;
            wsum += w;
          }
          base = mix(base, acc / wsum, uPulse * 0.9);
        }

        // —— 泛光 + 镜头污渍 ——
        vec3 bloom = texture2D(tBloom, uv).rgb;
        float dirt = texture2D(tDirt, uv).r;
        bloom *= mix(1.0, dirt * 2.1, uBloomDirt);
        vec3 col = base + bloom * uBloom;

        // —— 环境光遮蔽：按乘性近似压在色调映射之前 ——
        if (uAO > 0.001) col *= mix(1.0, texture2D(tAO, uv).r, uAO);

        // —— 曝光 + ACES 电影级色调映射（/0.6 与 three 内置实现保持一致）——
        col = kbAces(col * (uExposure / 0.6));

        // —— 调色：lift / gamma / gain ——
        col = clamp(col + uLift, 0.0, 1.0);
        col = pow(col, vec3(1.0 / uGamma));
        col = clamp(col * uGain, 0.0, 1.0);

        // —— 冷暖分离（暗部偏青、亮部偏暖） ——
        float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
        col *= mix(uShadowTint, uHighlightTint, smoothstep(0.0, 0.72, l));

        // —— 对比度与饱和度 ——
        col = clamp((col - 0.5) * uContrast + 0.5, 0.0, 1.0);
        col = mix(kbLuma(col), col, uSaturation - uDesat);

        // —— 受伤红屏 / 低血量心跳压暗 ——
        float beat = 0.5 + 0.5 * sin(uTime * 6.0);
        vec3 hurt = mix(col, vec3(l * 1.5, l * 0.22, l * 0.24), uDamage * 0.62);
        hurt = mix(hurt, hurt * vec3(0.62, 0.16, 0.17), uDanger * (0.30 + 0.22 * beat));
        col = hurt;

        // —— 暗角 ——
        float vig = 1.0 - uVignette * smoothstep(0.10, 0.78, r2 * 1.35);
        vig *= 1.0 - uDanger * 0.24 * (0.55 + 0.45 * beat);
        vig *= 1.0 - uPulse * 0.16;
        col *= vig;

        // —— 胶片颗粒 + 抖动（消除色带） ——
        float n = fract(sin(dot(uv * uResolution + vec2(uTime * 173.0, uTime * 91.0), vec2(12.9898, 78.233))) * 43758.5453);
        col += (n - 0.5) * uGrain * (1.0 - 0.35 * l);
        col += (n - 0.5) / 255.0;

        col *= (1.0 - uFade);
        gl_FragColor = vec4(kbSRGB(col), 1.0);
      }
    `,
    depthTest: false, depthWrite: false,
  });

  // ---------- 镜头污渍贴图（程序化生成，无需外部素材） ----------
  function makeDirtTexture() {
    const size = 512;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const x = c.getContext('2d');
    x.fillStyle = '#8a8a8a';
    x.fillRect(0, 0, size, size);
    // 大颗粒灰尘
    for (let i = 0; i < 60; i++) {
      const r = 3 + Math.random() * 16;
      const gx = Math.random() * size, gy = Math.random() * size;
      const g = x.createRadialGradient(gx, gy, 0, gx, gy, r);
      const a = 0.10 + Math.random() * 0.5;
      g.addColorStop(0, 'rgba(255,255,255,' + a.toFixed(3) + ')');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      x.fillStyle = g;
      x.beginPath(); x.arc(gx, gy, r, 0, 6.2832); x.fill();
    }
    // 划痕
    x.lineCap = 'round';
    for (let i = 0; i < 16; i++) {
      x.strokeStyle = 'rgba(255,255,255,' + (0.05 + Math.random() * 0.16).toFixed(3) + ')';
      x.lineWidth = 0.5 + Math.random() * 1.6;
      const sx = Math.random() * size, sy = Math.random() * size;
      x.beginPath();
      x.moveTo(sx, sy);
      x.quadraticCurveTo(sx + (Math.random() - 0.5) * 220, sy + (Math.random() - 0.5) * 220, sx + (Math.random() - 0.5) * 420, sy + (Math.random() - 0.5) * 420);
      x.stroke();
    }
    // 边缘脏污（镜头四周更容易积灰）
    const vg = x.createRadialGradient(size / 2, size / 2, size * 0.22, size / 2, size / 2, size * 0.62);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(0,0,0,0.75)');
    x.fillStyle = vg;
    x.fillRect(0, 0, size, size);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.NoColorSpace;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    return t;
  }
  compMat.uniforms.tDirt.value = makeDirtTexture();

  // ---------- 渲染目标 ----------
  let sceneRT = null, bloomA = null, bloomB = null, aoA = null, aoB = null;
  let rw = 1, rh = 1;
  let quality = 1;
  let cssW = 2, cssH = 2;

  function makeRT(w, h, withDepth, typeOverride) {
    const rt = new THREE.WebGLRenderTarget(Math.max(2, w), Math.max(2, h), {
      type: typeOverride || rtType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: !!withDepth,
      stencilBuffer: false,
      generateMipmaps: false,
      // 半浮点 HDR RT 上开 MSAA 的显存与解析开销极高，且最终 Pass 会重采样；
      // 默认关闭，靠低分辨率泛光与颗粒掩盖锯齿。
      samples: 0,
    });
    rt.texture.colorSpace = THREE.NoColorSpace;
    return rt;
  }

  function disposeRT() {
    if (sceneRT) { if (sceneRT.depthTexture) sceneRT.depthTexture.dispose(); sceneRT.dispose(); }
    if (bloomA) bloomA.dispose();
    if (bloomB) bloomB.dispose();
    if (aoA) aoA.dispose();
    if (aoB) aoB.dispose();
    sceneRT = bloomA = bloomB = aoA = aoB = null;
  }

  function applySize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(2, Math.floor(cssW * dpr * quality));
    const h = Math.max(2, Math.floor(cssH * dpr * quality));
    if (w === rw && h === rh && sceneRT) return;
    rw = w; rh = h;
    disposeRT();
    sceneRT = makeRT(w, h, true);
    // 深度纹理：SSAO 用（samples=0 时可直接挂，MSAA 时 r160 也会解析深度）
    if (isWebGL2) {
      const dt = new THREE.DepthTexture(w, h);
      dt.format = THREE.DepthFormat;
      dt.type = THREE.UnsignedIntType;
      dt.minFilter = THREE.NearestFilter;
      dt.magFilter = THREE.NearestFilter;
      sceneRT.depthTexture = dt;
    }
    // AO 缓冲：半分辨率、单通道数据即可（这里用 8 位 RGBA，够用且省）
    const aw = Math.max(2, Math.floor(w * 0.5)), ah = Math.max(2, Math.floor(h * 0.5));
    aoA = makeRT(aw, ah, false, THREE.UnsignedByteType);
    aoB = makeRT(aw, ah, false, THREE.UnsignedByteType);
    aoMat.uniforms.uResolution.value.set(aw, ah);
    const bw = Math.max(2, Math.floor(w / 3)), bh = Math.max(2, Math.floor(h / 3));
    bloomA = makeRT(bw, bh, false);
    bloomB = makeRT(bw, bh, false);
    compMat.uniforms.uResolution.value.set(w, h);
  }

  function setSize(w, h) {
    cssW = Math.max(2, w); cssH = Math.max(2, h);
    applySize();
  }

  function blit(material, target) {
    quad.material = material;
    renderer.setRenderTarget(target);
    renderer.render(quadScene, quadCam);
  }

  const state = {
    enabled: true,
    time: 0,
    // 注意：render() 每帧都会把 state 里的值写进 uniform，所以调参必须改这里，
    // 只改上面 uniform 的初值不会生效（第一轮踩过这个坑：曝光/泛光的调整其实没起作用）。
    // 这两个值是实测过的基线：配合泛光阈值 1.18，过曝像素为 0。
    exposure: 1.5,
    bloom: 0.58,
    ssao: true,        // 环境光遮蔽总开关（?ssao=0 可关；性能降档时自动关）
    ao: 0.55,          // 遮蔽强度：0 = 无效果，1 = 全量相乘
    aoRadius: 0.8,     // 世界空间采样半径（米；本场景家具放大到 1.85 倍，半径也要相应放大）
    aoBias: 0.035,
    grain: 0.026,
    vignette: 0.50,
    aberration: 0.0016,
    saturation: 0.86,
    contrast: 1.09,
    desat: 0,
    pulse: 0,
    damage: 0,
    danger: 0,
    fade: 0,
    dirt: 0.55,
  };

  let prevOutputColorSpace = null;

  function render(dt) {
    if (!state.enabled || !sceneRT) {
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
      return;
    }
    // 场景 → HDR 线性缓冲（three 会自动关闭 toneMapping 并保持线性）
    renderer.setRenderTarget(sceneRT);
    renderer.render(scene, camera);

    // —— SSAO：半分辨率计算 + 复用泛光模糊材质做两趟高斯 ——
    let aoTex = null;
    if (state.ssao && isWebGL2 && sceneRT.depthTexture && aoA) {
      const ua = aoMat.uniforms;
      ua.tDepth.value = sceneRT.depthTexture;
      ua.uProj.value.set(camera.projectionMatrix.elements[0], camera.projectionMatrix.elements[5]);
      ua.uProjMatrix.value.copy(camera.projectionMatrix);
      ua.uNear.value = camera.near;
      ua.uFar.value = camera.far;
      ua.uRadius.value = state.aoRadius;
      ua.uBias.value = state.aoBias;
      blit(aoMat, aoA);
      blurMat.uniforms.tDiffuse.value = aoA.texture;
      blurMat.uniforms.uDir.value.set(1.2 / aoA.width, 0);
      blit(blurMat, aoB);
      blurMat.uniforms.tDiffuse.value = aoB.texture;
      blurMat.uniforms.uDir.value.set(0, 1.2 / aoA.height);
      blit(blurMat, aoA);
      aoTex = aoA.texture;
    }

    // 亮度提取 → 半分辨率泛光缓冲
    brightMat.uniforms.tDiffuse.value = sceneRT.texture;
    blit(brightMat, bloomA);

    // 单级高斯（横 → 竖）：配合 1/3 分辨率缓冲，泛光半径接近原两级方案，
    // 但全屏模糊 Pass 从 4 趟降到 2 趟。
    const px = 1.6 / bloomA.width, py = 1.6 / bloomA.height;
    blurMat.uniforms.tDiffuse.value = bloomA.texture;
    blurMat.uniforms.uDir.value.set(px, 0);
    blit(blurMat, bloomB);
    blurMat.uniforms.tDiffuse.value = bloomB.texture;
    blurMat.uniforms.uDir.value.set(0, py);
    blit(blurMat, bloomA);

    // 合成到画布
    const u = compMat.uniforms;
    u.tScene.value = sceneRT.texture;
    u.tBloom.value = bloomA.texture;
    u.tAO.value = aoTex;
    u.uAO.value = aoTex ? state.ao : 0;
    u.uTime.value = state.time;
    u.uExposure.value = state.exposure;
    u.uBloom.value = state.bloom;
    u.uBloomDirt.value = state.dirt;
    u.uGrain.value = state.grain;
    u.uVignette.value = state.vignette;
    u.uAberration.value = state.aberration;
    u.uSaturation.value = state.saturation;
    u.uContrast.value = state.contrast;
    u.uDesat.value = state.desat;
    u.uPulse.value = state.pulse;
    u.uDamage.value = state.damage;
    u.uDanger.value = state.danger;
    u.uFade.value = state.fade;
    blit(compMat, null);
    renderer.setRenderTarget(null);
  }

  function update(dt) {
    state.time += dt;
  }

  function setQuality(q) {
    if (q === quality) return;
    quality = q;
    // 降档到 0.5 时关掉 SSAO（它是最贵的一档 Pass），恢复后再打开
    state.ssao = ssaoAllowed && q >= 0.72;
    applySize();
  }

  function enable(on) {
    if (on === state.enabled) return;
    state.enabled = on;
    if (on) {
      prevOutputColorSpace = renderer.outputColorSpace;
      renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    } else if (prevOutputColorSpace !== null) {
      renderer.outputColorSpace = prevOutputColorSpace;
    }
  }

  function dispose() {
    disposeRT();
    brightMat.dispose(); blurMat.dispose(); compMat.dispose();
    quadGeo.dispose();
    if (compMat.uniforms.tDirt.value) compMat.uniforms.tDirt.value.dispose();
  }

  // 线性输出：最终 Pass 自己完成 sRGB 编码，避免二次转换
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;

  // ?ssao=0 可关闭环境光遮蔽（低配机器 / 对比用）
  const ssaoAllowed = (() => {
    try { return new URLSearchParams(location.search).get('ssao') !== '0'; } catch (e) { return true; }
  })();
  if (!ssaoAllowed) state.ssao = false;
  state.ssao = state.ssao && isWebGL2;

  return { render, update, setSize, setQuality, enable, dispose, state, aoMat, aoRT: () => aoA };
}
