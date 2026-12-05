// 3A 氛围层：体积光柱 + 浮尘粒子 + 地面雾气 + 灯光闪烁 + 警报频闪
// 全部程序化生成，零外部素材，零额外依赖。

const LAMP_POSITIONS = [
  [-17, -13], [-17, 13], [0, -13], [0, 13], [17, -13], [17, 13],
  [-9, 0], [9, 0], [0, 0],
];

export function createAtmosphere(THREE, scene) {
  const group = new THREE.Group();
  group.name = 'atmosphere';
  scene.add(group);

  const state = {
    time: 0, alert: 0, intensity: 1, enabled: true, quality: 1,
  };
  const lights = [];
  const disposables = [];

  // ================= 1. 体积光柱 =================
  // 采用始终面向相机的软边锥形精灵：既没有硬轮廓，又几乎没有额外开销。
  function makeShaftTexture() {
    const w = 128, h = 256;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const x = c.getContext('2d');
    const img = x.createImageData(w, h);
    const d = img.data;
    for (let j = 0; j < h; j++) {
      const v = j / (h - 1);                     // 0 = 灯口，1 = 地面
      const halfW = 0.055 + v * 0.445;
      const vert = Math.pow(1 - v, 1.5) * Math.pow(Math.min(1, v / 0.05), 0.6);
      for (let i = 0; i < w; i++) {
        const u = (i / (w - 1)) - 0.5;
        const r = Math.abs(u) / halfW;
        const radial = r >= 1 ? 0 : Math.pow(1 - r * r, 1.7);
        const a = Math.min(1, radial * vert * 1.9);
        const k = (j * w + i) * 4;
        d[k] = 255; d[k + 1] = 243; d[k + 2] = 218;
        d[k + 3] = Math.round(a * 255);
      }
    }
    x.putImageData(img, 0, 0);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }
  const shaftTex = makeShaftTexture();
  disposables.push(shaftTex);

  const shafts = [];
  for (const [x, z] of LAMP_POSITIONS) {
    const mat = new THREE.SpriteMaterial({
      map: shaftTex, color: 0xfff0cf, transparent: true, opacity: 0.42,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    const sp = new THREE.Sprite(mat);
    sp.position.set(x, 2.65, z);
    sp.scale.set(3.6, 5.3, 1);
    sp.renderOrder = 2;
    sp.frustumCulled = false;
    group.add(sp);
    disposables.push(mat);
    shafts.push(sp);
  }

  // ================= 2. 浮尘粒子 =================
  const DUST_BOX = new THREE.Vector3(26, 7.2, 26);
  const DUST_COUNT = 1100;
  const dustGeo = new THREE.BufferGeometry();
  {
    const pos = new Float32Array(DUST_COUNT * 3);
    const seed = new Float32Array(DUST_COUNT);
    for (let i = 0; i < DUST_COUNT; i++) {
      pos[i * 3] = Math.random() * DUST_BOX.x;
      pos[i * 3 + 1] = Math.random() * DUST_BOX.y;
      pos[i * 3 + 2] = Math.random() * DUST_BOX.z;
      seed[i] = Math.random();
    }
    dustGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    dustGeo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
  }
  const dustMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uPlayer: { value: new THREE.Vector3() },
      uForward: { value: new THREE.Vector3(0, 0, -1) },
      uFlash: { value: 0 },
      uBox: { value: DUST_BOX.clone() },
      uPixelRatio: { value: 1 },
      uIntensity: { value: 1 },
      uCamPos: { value: new THREE.Vector3() },
    },
    vertexShader: `
      precision highp float;
      attribute float aSeed;
      uniform float uTime, uFlash, uPixelRatio, uIntensity;
      uniform vec3 uPlayer, uForward, uBox, uCamPos;
      varying float vGlow;
      varying float vFade;
      void main() {
        vec3 base = position;
        float t = uTime * (0.06 + aSeed * 0.09);
        base.y += t * 3.2;
        base.x += sin(uTime * (0.21 + aSeed * 0.4) + aSeed * 30.0) * 0.55;
        base.z += cos(uTime * (0.17 + aSeed * 0.35) + aSeed * 21.0) * 0.55;

        vec3 hbox = uBox * 0.5;
        vec3 rel = base - uPlayer;
        rel = mod(rel + hbox, uBox) - hbox;
        vec3 wp = uPlayer + rel;

        vec4 mv = viewMatrix * vec4(wp, 1.0);
        gl_Position = projectionMatrix * mv;

        float dist = length(wp - uPlayer);
        vec3 dir = normalize(wp - uPlayer + vec3(0.0, 1e-4, 0.0));
        // 手电锥体内的浮尘被点亮
        float cone = smoothstep(0.72, 0.98, dot(dir, normalize(uForward)));
        cone *= 1.0 - smoothstep(6.0, 20.0, dist);
        vGlow = 0.16 + cone * uFlash * 1.7;
        // 太靠近相机与超出箱体的粒子淡出
        vFade = smoothstep(0.25, 1.1, dist) * (1.0 - smoothstep(11.0, 13.0, dist));

        float size = (1.2 + aSeed * 2.4) * uPixelRatio * 9.0;
        gl_PointSize = clamp(size / max(0.35, -mv.z), 1.0, 26.0);
      }
    `,
    fragmentShader: `
      precision highp float;
      varying float vGlow;
      varying float vFade;
      uniform float uIntensity;
      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float d = dot(c, c);
        if (d > 0.25) discard;
        float a = (1.0 - d * 4.0);
        a *= a;
        float alpha = a * vGlow * vFade * uIntensity * 0.55;
        if (alpha < 0.002) discard;
        gl_FragColor = vec4(vec3(1.0, 0.97, 0.90) * alpha, alpha);
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const dust = new THREE.Points(dustGeo, dustMat);
  dust.frustumCulled = false;
  dust.renderOrder = 3;
  group.add(dust);
  disposables.push(dustGeo, dustMat);

  // ================= 3. 地面雾气 =================
  function makeFogTexture() {
    const s = 256;
    const c = document.createElement('canvas');
    c.width = c.height = s;
    const x = c.getContext('2d');
    x.fillStyle = '#000';
    x.fillRect(0, 0, s, s);
    for (let i = 0; i < 90; i++) {
      const r = 18 + Math.random() * 70;
      const cx = Math.random() * s, cy = Math.random() * s;
      const g = x.createRadialGradient(cx, cy, 0, cx, cy, r);
      const a = 0.05 + Math.random() * 0.13;
      g.addColorStop(0, 'rgba(255,255,255,' + a.toFixed(3) + ')');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      x.fillStyle = g;
      x.beginPath(); x.arc(cx, cy, r, 0, 6.2832); x.fill();
    }
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = THREE.NoColorSpace;
    return t;
  }
  const fogTex = makeFogTexture();
  disposables.push(fogTex);
  const fogLayers = [];
  const FOG_LEVELS = [[0.12, 0.055, 0.011], [0.55, 0.040, -0.008], [1.15, 0.030, 0.006]];
  for (let i = 0; i < FOG_LEVELS.length; i++) {
    const [y, opacity, speed] = FOG_LEVELS[i];
    const tex = fogTex.clone();
    tex.needsUpdate = true;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(3.2, 3.2);
    const mat = new THREE.MeshBasicMaterial({
      map: tex, transparent: true, opacity, depthWrite: false,
      blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
    });
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(56, 56), mat);
    plane.rotation.x = -Math.PI / 2;
    plane.position.y = y;
    plane.renderOrder = 1;
    group.add(plane);
    disposables.push(tex, mat, plane.geometry);
    fogLayers.push({ tex, speed, base: opacity });
  }

  // ================= 4. 灯光闪烁 =================
  function registerLight(light, opts) {
    const o = opts || {};
    lights.push({
      light,
      base: light.intensity,
      min: o.min === undefined ? 0.35 : o.min,
      rate: o.rate || (0.5 + Math.random() * 1.6),
      phase: Math.random() * 100,
      nextDrop: 2 + Math.random() * 9,
      drop: 0,
    });
  }

  // ================= 5. 警报频闪 =================
  const alertLight = new THREE.PointLight(0xff2418, 0, 46, 2);
  alertLight.position.set(0, 4.4, 0);
  group.add(alertLight);

  // ================= 更新 =================
  const camPos = new THREE.Vector3();
  const fwd = new THREE.Vector3();
  let dustPixelRatio = 1;

  function update(dt, ctx) {
    if (!state.enabled) return;
    state.time += dt;
    const t = state.time;
    const cam = ctx && ctx.camera;
    if (cam) { cam.getWorldPosition(camPos); }

    // 光柱：轻微呼吸 + 警报时变红变强
    const shaftK = state.intensity * (1 + state.alert * 0.4);
    for (let i = 0; i < shafts.length; i++) {
      const s = shafts[i];
      const breathe = 0.86 + 0.14 * Math.sin(t * 0.7 + i * 1.7);
      s.material.opacity = 0.42 * shaftK * breathe;
      const a = state.alert;
      s.material.color.setRGB(1, 0.94 - a * 0.22, 0.85 - a * 0.34);
    }

    // 浮尘
    const p = ctx && ctx.player;
    if (p) {
      dustMat.uniforms.uPlayer.value.set(p.pos.x, Math.min(4.6, (p.y || 0) + 3.2), p.pos.z);
      fwd.set(Math.sin(p.facing || 0), -0.12, Math.cos(p.facing || 0)).normalize();
      dustMat.uniforms.uForward.value.copy(fwd);
      dustMat.uniforms.uFlash.value = p.flashlight ? 1 : 0;
    }
    dustMat.uniforms.uTime.value = t;
    dustMat.uniforms.uCamPos.value.copy(camPos);
    dustMat.uniforms.uIntensity.value = state.intensity;
    dustMat.uniforms.uPixelRatio.value = dustPixelRatio;

    // 地面雾气缓慢流动
    for (const f of fogLayers) {
      f.tex.offset.x = t * f.speed;
      f.tex.offset.y = t * f.speed * 0.62;
      f.tex.rotation = Math.sin(t * 0.03) * 0.05;
    }

    // 灯光闪烁
    for (const L of lights) {
      L.nextDrop -= dt;
      if (L.nextDrop <= 0) {
        L.nextDrop = 3 + Math.random() * 11;
        L.drop = 0.06 + Math.random() * 0.22;
      }
      if (L.drop > 0) L.drop = Math.max(0, L.drop - dt);
      const flick = 0.5 + 0.5 * Math.sin(t * L.rate * 6.0 + L.phase);
      const dip = L.drop > 0 ? (Math.random() < 0.55 ? L.min : 1) : 1;
      L.light.intensity = L.base * (0.94 + 0.06 * flick) * dip * state.intensity;
    }

    // 警报频闪
    const a = state.alert;
    alertLight.intensity = a * (a > 0.02 ? (0.55 + 0.45 * Math.sin(t * 9.5)) * 1.5 : 0);
  }

  function setAlert(v) { state.alert = Math.max(0, Math.min(1, v)); }
  function setIntensity(v) { state.intensity = v; }
  function setPixelRatio(r) { dustPixelRatio = r; }
  function setEnabled(v) { state.enabled = v; group.visible = v; }

  function dispose() {
    for (const d of disposables) { if (d && d.dispose) d.dispose(); }
    scene.remove(group);
  }

  return { update, registerLight, setAlert, setIntensity, setPixelRatio, setEnabled, dispose, state, group };
}
