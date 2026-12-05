// 场景特效模块：击杀 / 命中 / 家具破坏的贴图化表现
// 贴图来源：Kenney "Particle Pack"（CC0 1.0，assets/vfx/LICENSE-Kenney-ParticlePack.txt）
// 所有贴图加载失败时自动回退到程序化 Canvas 贴图，保证 file:// / 断网也能运行。

const BASE = 'assets/vfx/';

const TEXTURE_FILES = [
  'circle_01', 'circle_03', 'circle_05',
  'scorch_01', 'scorch_02', 'scorch_03',
  'slash_01', 'slash_02', 'slash_03', 'slash_04',
  'fire_01', 'fire_02', 'flame_01', 'flame_03',
  'smoke_01', 'smoke_02', 'smoke_03', 'smoke_05', 'smoke_06', 'smoke_08', 'smoke_09',
  'spark_01', 'spark_03', 'spark_05',
  'star_01', 'star_04', 'star_07',
  'light_01', 'light_02', 'flare_01',
  'muzzle_01', 'muzzle_02', 'muzzle_03', 'muzzle_04',
  'dirt_01', 'dirt_02', 'dirt_03',
  'trace_01', 'trace_02', 'twirl_01', 'magic_01',
];

let THREE = null;
let textures = null;
let fallbacks = null;

function proceduralTexture(kind) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const x = c.getContext('2d');
  const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  if (kind === 'ring') {
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(0.58, 'rgba(255,255,255,0)');
    g.addColorStop(0.78, 'rgba(255,255,255,0.95)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
  } else {
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.35, 'rgba(255,255,255,0.72)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
  }
  x.fillStyle = g;
  x.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// 尽早加载，和角色/道具/贴图并行，不阻塞开始按钮。
export async function loadVFX(three) {
  THREE = three;
  textures = {};
  fallbacks = {};
  fallbacks.glow = proceduralTexture('glow');
  fallbacks.ring = proceduralTexture('ring');
  await Promise.all(TEXTURE_FILES.map(name => new Promise(resolve => {
    new THREE.TextureLoader().load(BASE + name + '.png', t => {
      t.colorSpace = THREE.SRGBColorSpace;
      textures[name] = t;
      resolve();
    }, undefined, () => resolve());
  })));
  if (window.KANSHAN_DEBUG) {
    console.log('[Kanshan] CC0 VFX 贴图已载入 ' + Object.keys(textures).length + '/' + TEXTURE_FILES.length);
  }
  return Object.keys(textures).length;
}

function get(name, kind) {
  if (textures && textures[name]) return textures[name];
  return fallbacks[kind || 'glow'];
}

// 注意：addFX 由 game.js 提供，负责把对象挂进场景、推进生命周期并回收。
export function createVFX(three, scene, addFX) {
  const T = three;

  function sprite(map, color, size, x, y, z, life, opts) {
    const o = opts || {};
    // 烟尘 / 血雾必须用正常混合：加色混合下暗色几乎不产生任何效果，等于没有烟
    const normal = o.blend === 'normal';
    const sp = new T.Sprite(new T.SpriteMaterial({
      map, color, transparent: true, opacity: 1,
      depthWrite: false, blending: normal ? T.NormalBlending : T.AdditiveBlending,
      rotation: o.rotation || 0,
    }));
    sp.scale.set(size, o.height || size, 1);
    sp.position.set(x, y, z);
    if (o.vx || o.vy || o.vz) {
      // 复用 game.js updateFX 的重力 / 位移逻辑（不设 bloodDecal，不会留血迹）
      sp.userData.blood = true;
      sp.userData.vx = o.vx || 0;
      sp.userData.vy = o.vy || 0;
      sp.userData.vz = o.vz || 0;
    }
    addFX(sp, life, o.opacity === undefined ? 1 : o.opacity);
    return sp;
  }

  function ring(color, size, x, y, z, life) {
    const sp = sprite(get('circle_01', 'ring'), color, size, x, y, z, life, { opacity: 0.9 });
    sp.userData.expand = true;   // 复用 game.js updateFX 的扩散逻辑
    return sp;
  }

  // —— 击杀爆发：三类敌人有不同配色与节奏 ——
  const KILL_STYLE = {
    juan: { main: 0xff3b30, sub: 0xffb08a, smoke: 0x4a1410 },
    guo:  { main: 0xff9f0a, sub: 0xffe08a, smoke: 0x3a2a14 },
    hr:   { main: 0xe0342c, sub: 0xffffff, smoke: 0x161a24 },
  };

  function killBurst(x, z, type, power) {
    const p = Math.max(1, Math.min(5, power || 1));
    const st = KILL_STYLE[type] || KILL_STYLE.juan;

    sprite(get('star_01'), st.sub, 3.0 + p * 0.45, x, 1.35, z, 0.18);
    sprite(get('light_01'), 0xffffff, 2.2 + p * 0.35, x, 1.35, z, 0.14);
    ring(st.main, 1.1 + p * 0.22, x, 0.12, z, 0.48);

    // 血雾：暗红、正常混合 —— 加色混合下深红会变成粉色光斑，完全没有"血"的重量
    const nMist = 7 + p;
    for (let i = 0; i < nMist; i++) {
      const a = Math.random() * 6.2832, r = Math.random() * 0.8;
      sprite(get(i % 3 === 0 ? 'smoke_03' : 'smoke_09'), st.main,
        0.9 + Math.random() * 1.1, x + Math.cos(a) * r, 1.0 + Math.random() * 0.9, z + Math.sin(a) * r,
        0.5 + Math.random() * 0.45,
        { blend: 'normal', opacity: 0.6,
          vx: Math.cos(a) * 1.6, vy: 0.9 + Math.random() * 2.0, vz: Math.sin(a) * 1.6 });
    }

    const nSpark = 10 + p * 2;
    for (let i = 0; i < nSpark; i++) {
      const a = Math.random() * 6.2832, sp = 3 + Math.random() * 4 * p;
      sprite(get('spark_01'), i % 3 === 0 ? st.sub : st.main,
        0.2 + Math.random() * 0.26, x, 1.2 + Math.random() * 0.5, z,
        0.38 + Math.random() * 0.32,
        { vx: Math.cos(a) * sp, vy: 1 + Math.random() * 4, vz: Math.sin(a) * sp });
    }

    // 地面扬尘：正常混合，暗色才压得住
    for (let i = 0; i < 6; i++) {
      const a = Math.random() * 6.2832;
      sprite(get('smoke_01'), st.smoke, 1.3 + Math.random() * 1.5,
        x + Math.cos(a) * 0.6, 0.7 + Math.random() * 0.6, z + Math.sin(a) * 0.6,
        0.7 + Math.random() * 0.5,
        { blend: 'normal', vx: Math.cos(a) * 0.8, vy: 0.5 + Math.random() * 1.0, vz: Math.sin(a) * 0.8, opacity: 0.42 });
    }

    const scorch = new T.Mesh(
      new T.PlaneGeometry(2.0 + p * 0.35, 2.0 + p * 0.35),
      new T.MeshBasicMaterial({ map: get('scorch_01'), color: 0x2a120c,
        transparent: true, opacity: 0.8, depthWrite: false })
    );
    scorch.rotation.x = -Math.PI / 2;
    scorch.position.set(x, 0.024, z);
    scorch.renderOrder = 2;
    addFX(scorch, 6, 0.8);
  }

  // —— 近战斩击弧 ——
  function slash(x, z, facing) {
    return sprite(get('slash_01'), 0xd8f0ff, 2.6, x, 1.05, z, 0.24,
      { rotation: -(facing || 0), opacity: 0.95 });
  }

  // —— 枪口爆闪：亮核 + 星芒 + 硝烟（原来只用一张软光斑，几乎看不出是开枪） ——
  function muzzle(x, z, y) {
    const yy = y === undefined ? 1.05 : y;
    const r = Math.random() * 6.2832;
    sprite(get('muzzle_01'), 0xffd8a2, 1.35, x, yy, z, 0.085, { rotation: r });
    sprite(get('muzzle_03'), 0xfff3d0, 0.9, x, yy, z, 0.075, { rotation: r + 1.1 });
    sprite(get('flare_01'), 0xffe9b0, 1.15, x, yy, z, 0.13, { opacity: 0.85 });
    sprite(get('smoke_02'), 0x9a978e, 0.55, x, yy, z, 0.6,
      { blend: 'normal', opacity: 0.22, vy: 0.55, vx: Math.sin(r) * 0.35, vz: Math.cos(r) * 0.35 });
  }

  // —— 命中火花 ——
  function hit(x, z, color) {
    const c = color || 0xff7744;
    sprite(get('spark_03'), c, 1.4, x, 1.1, z, 0.2);
    sprite(get('spark_05'), 0xfff0c0, 0.75, x, 1.15, z, 0.12, { rotation: Math.random() * 6.2832 });
    for (let i = 0; i < 5; i++) {
      const a = Math.random() * 6.2832, sp = 2 + Math.random() * 3.4;
      sprite(get('spark_01'), i % 2 ? c : 0xffe0a0, 0.16 + Math.random() * 0.18,
        x, 1.1, z, 0.22 + Math.random() * 0.22,
        { vx: Math.cos(a) * sp, vy: 0.8 + Math.random() * 2.4, vz: Math.sin(a) * sp });
    }
  }

  // —— 弹着点灰尘：子弹在墙面/家具上打出的一小团粉尘 ——
  function dust(x, y, z, scale) {
    const s = scale || 1;
    sprite(get('dirt_01'), 0x6a6055, 0.3 * s, x, y, z, 0.3,
      { blend: 'normal', opacity: 0.5, rotation: Math.random() * 6.2832 });
    for (let i = 0; i < 4; i++) {
      const a = Math.random() * 6.2832;
      sprite(get('smoke_06'), 0xb2aca2, (0.26 + Math.random() * 0.3) * s,
        x, y, z, 0.42 + Math.random() * 0.3,
        { blend: 'normal', opacity: 0.32,
          vx: Math.cos(a) * 0.9 * s, vy: 0.25 + Math.random() * 0.6, vz: Math.sin(a) * 0.9 * s });
    }
  }

  // —— 弹孔：贴花池循环复用，按命中面法线贴上去，能长期留在墙上 ——
  const MARKS_MAX = 26;
  const marks = [];
  function impactMark(x, y, z, nx, ny, nz, scale) {
    let m;
    if (marks.length >= MARKS_MAX) m = marks.shift();
    else {
      m = new T.Mesh(new T.PlaneGeometry(1, 1), new T.MeshBasicMaterial({
        map: get('scorch_02'), color: 0x241d19, transparent: true,
        depthWrite: false, opacity: 0.8, side: T.DoubleSide,
      }));
      m.frustumCulled = false;
      m.renderOrder = 3;
      scene.add(m);
    }
    const s = scale || 0.22;
    m.scale.set(s, s, s);
    m.position.set(x + nx * 0.015, y + ny * 0.015, z + nz * 0.015);
    m.lookAt(x + nx, y + ny, z + nz);   // 平面 +Z 朝向法线
    m.rotateZ(Math.random() * 6.2832);
    m.material.opacity = 0.5 + Math.random() * 0.3;
    m.visible = true;
    marks.push(m);
  }

  // —— 家具碎裂烟尘 ——
  function impact(x, z) {
    for (let i = 0; i < 9; i++) {
      const a = Math.random() * 6.2832;
      sprite(get('smoke_05'), 0x8a8a94, 1.0 + Math.random() * 1.1,
        x + Math.cos(a) * 0.5, 0.6 + Math.random() * 0.8, z + Math.sin(a) * 0.5,
        0.5 + Math.random() * 0.4,
        { blend: 'normal', vx: Math.cos(a) * 1.5, vy: 0.8 + Math.random() * 1.4, vz: Math.sin(a) * 1.5, opacity: 0.5 });
    }
    // 崩起的碎屑
    for (let i = 0; i < 7; i++) {
      const a = Math.random() * 6.2832, sp = 2 + Math.random() * 3.5;
      sprite(get('dirt_02'), 0x8a6a45, 0.14 + Math.random() * 0.16,
        x, 0.5 + Math.random() * 0.6, z, 0.4 + Math.random() * 0.3,
        { blend: 'normal', opacity: 0.75,
          vx: Math.cos(a) * sp, vy: 1.5 + Math.random() * 2.5, vz: Math.sin(a) * sp });
    }
  }

  // —— 冲锋击飞：撞击瞬间的方向性冲击爆发 ——
  function launch(x, z, dirX, dirZ, type) {
    const st = KILL_STYLE[type] || KILL_STYLE.juan;
    const l = Math.hypot(dirX, dirZ) || 1;
    const nx = dirX / l, nz = dirZ / l;
    const ang = -Math.atan2(nz, nx);   // 世界 x/z → 屏幕朝向

    // 撞击点强闪光 + 星芒
    sprite(get('light_02'), 0xffffff, 3.6, x, 1.25, z, 0.18, { opacity: 0.95 });
    sprite(get('star_04'), st.sub, 3.8, x, 1.25, z, 0.26,
      { rotation: Math.random() * 6.2832, opacity: 0.9 });

    // 两道交叉冲击弧，顺着击飞方向撕开
    sprite(get('slash_02'), 0xe4f7ff, 3.4, x, 1.2, z, 0.22,
      { rotation: ang, opacity: 0.95 });
    sprite(get('slash_03'), st.main, 2.6, x, 1.2, z, 0.28,
      { rotation: ang + 0.85, opacity: 0.72 });

    // 地面冲击环（快速扩散）
    const ringSp = sprite(get('circle_03', 'ring'), 0xbfe9ff, 1.4, x, 0.12, z, 0.45,
      { opacity: 0.95 });
    ringSp.userData.expand = true;

    // 沿击飞方向呈扇形喷射的火花
    for (let i = 0; i < 14; i++) {
      const spread = (Math.random() - 0.5) * 1.5;
      const ca = Math.cos(spread) * nx - Math.sin(spread) * nz;
      const sa = Math.sin(spread) * nx + Math.cos(spread) * nz;
      const sp = 5 + Math.random() * 7;
      sprite(get('spark_03'), i % 3 === 0 ? 0xffffff : st.main,
        0.24 + Math.random() * 0.3, x, 1.0 + Math.random() * 0.6, z,
        0.3 + Math.random() * 0.25,
        { vx: ca * sp, vy: 1.5 + Math.random() * 3.5, vz: sa * sp });
    }

    // 撞击点的烟尘，略微向击飞反方向翻卷
    for (let i = 0; i < 5; i++) {
      const a = Math.random() * 6.2832;
      sprite(get('smoke_05'), 0x9aa4ad, 1.0 + Math.random() * 1.2,
        x + Math.cos(a) * 0.4, 0.7 + Math.random() * 0.6, z + Math.sin(a) * 0.4,
        0.5 + Math.random() * 0.35,
        { blend: 'normal', vx: Math.cos(a) * 1.2 - nx * 1.5, vy: 0.5 + Math.random(),
          vz: Math.sin(a) * 1.2 - nz * 1.5, opacity: 0.55 });
    }
  }

  // —— 击飞途中的拖尾残影 ——
  function trail(x, y, z, type) {
    const st = KILL_STYLE[type] || KILL_STYLE.juan;
    const sp = sprite(get('light_01'), st.sub, 1.6, x, y, z, 0.18, { opacity: 0.5 });
    sp.userData.spin = 4;
  }

  // —— 击飞落地的冲击波与烟尘 ——
  function land(x, z, type) {
    const st = KILL_STYLE[type] || KILL_STYLE.juan;
    const r = sprite(get('circle_05', 'ring'), st.sub, 1.0, x, 0.12, z, 0.5,
      { opacity: 0.9 });
    r.userData.expand = true;
    for (let i = 0; i < 6; i++) {
      const a = Math.random() * 6.2832;
      sprite(get('smoke_05'), 0x7a7f88, 1.0 + Math.random() * 0.8,
        x + Math.cos(a) * 0.4, 0.35 + Math.random() * 0.3, z + Math.sin(a) * 0.4,
        0.55 + Math.random() * 0.35,
        { blend: 'normal', vx: Math.cos(a) * 2.2, vy: 0.4 + Math.random() * 0.8,
          vz: Math.sin(a) * 2.2, opacity: 0.5 });
    }
  }

  return { killBurst, slash, muzzle, hit, impact, launch, trail, land, dust, impactMark };
}
