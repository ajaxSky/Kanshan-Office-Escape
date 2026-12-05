// 人物 3D 模型系统 + 3A 级程序化动画
//
// 骨骼：8 根层级骨（torso → spine → neck → head，spine 挂双臂，torso 挂双腿），
//       GPU 蒙皮权重按身体分区平滑分配，因此模型没有切口、能自然弯曲。
//
// 动画：姿态权重混合状态机（等价于 AnimationMixer.crossFadeTo，但无需动画剪辑）：
//       每个状态生成一份「姿态」，按权重加权求和 → 天然支持任意时刻打断与交叉淡入淡出。
//       在此之上叠加二次运动（弹簧阻尼的肢体滞后）、挤压拉伸（squash & stretch）、
//       逐个体随机化步态（相位 / 步频 / 左右不对称 / 髋部摆动）。
//
// 任何一个模型加载失败时，都会自动退回程序化模型，不影响游戏运行。
let THREE = null;
let deathEuler = null;
let GLTFLoaderClass = null;
let SkeletonUtils = null;
let loaded = false;
let loading = false;
const ctx = { player: null, scene: null };
const models = { kanshan: null, juan: null, guo: null, hr: null };
const articulated = { kanshan: null, juan: null, guo: null, hr: null };

const MODEL_URLS = {
  kanshan: '../assets/models/看山.glb',
  juan: '../assets/models/卷王.glb',
  guo: '../assets/models/甩锅侠.glb',
  hr: '../assets/models/HR.glb',
};
// 敌人改用自带完整骨骼动画（Idle/Walk/Run/Attack/HitReact/Death）的 CC0 模型，
// 由 AnimationMixer 直接驱动 —— 程序化 8 骨动画仅作为加载失败的兜底。
// 来源：Quaternius「Ultimate Monsters」系列，License CC0 1.0（poly.pizza / quaternius.com）。
const ANIM_MODEL_URLS = {
  juan: '../assets/models/zombie_runner.glb',
  guo: '../assets/models/alien.glb',
  hr: '../assets/models/zombie_hulk.glb',
};
// 按材质名指定基色（线性 RGB）。'*' 匹配全部材质。
//   卷王：丧尸原色；甩锅侠：模型自带基色过暗，直接给橙色系；HR：压成黑灰。
const ANIM_TINTS = {
  juan: null,
  guo: { Alien_Main: [0.80, 0.36, 0.06], Alien_Secondary: [0.44, 0.17, 0.03], Tongue: [0.56, 0.12, 0.10] },
  hr: { '*': [0.40, 0.43, 0.52] },
};
const HEIGHTS = { kanshan: 2.35, juan: 2.45, guo: 2.5, hr: 2.8 };
// name -> { template, clips: { idle/walk/run/attack/hit/death } }
const animated = {};

// 敌人模型来源：'skinned' = 自带骨骼动画的 CC0 模型（默认）；
// 'legacy' = 原来的静态模型 + 程序化 8 骨动画。可用 config.js 的 ENEMY_MODE 或 URL 参数 ?enemy=legacy 切换。
const ENEMY_MODE = (() => {
  const url = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('enemy') : null;
  const cfg = typeof window !== 'undefined' && window.KANSHAN_CONFIG ? window.KANSHAN_CONFIG.ENEMY_MODE : null;
  return (url || cfg) === 'legacy' ? 'legacy' : 'skinned';
})();

// 骨骼顺序必须与 skinIndex 的编号一致
const BONE_NAMES = ['torso', 'spine', 'neck', 'head', 'armL', 'armR', 'legL', 'legR'];

export function initCharacterModels(three, gltfLoaderClass, scene, player) {
  THREE = three;
  GLTFLoaderClass = gltfLoaderClass;
  ctx.scene = scene;
  ctx.player = player;
}

function hideLoadTip(text) {
  const tip = document.getElementById('loadTip');
  if (!tip) return;
  if (text) tip.textContent = text;
  tip.classList.add('hidden');
}

function normalizeScene(src, targetHeight) {
  const root = new THREE.Group();
  const model = src.clone(true);
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const h = size.y || 1;
  const sc = targetHeight / h;
  model.scale.multiplyScalar(sc);
  model.position.set(-((box.min.x + box.max.x) / 2) * sc, -box.min.y * sc, -((box.min.z + box.max.z) / 2) * sc);
  model.traverse(o => {
    if (!o.isMesh) return;
    o.frustumCulled = false;
    o.receiveShadow = true;
    o.castShadow = false;
    if (o.material) {
      o.material = o.material.clone();
      o.material.side = THREE.DoubleSide;
    }
  });
  root.add(model);
  return root;
}

function smoothstep(a, b, x) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

// ======================================================================
//          带骨骼动画的敌人模型（Quaternius CC0，AnimationMixer 驱动）
// ======================================================================

// 把模型的剪辑名映射到规范状态名。剪辑名可能是 "Attack" 也可能是
// "EnemyArmature|EnemyArmature|Attack" 这样的嵌套前缀，取最后一段再匹配。
const CLIP_ALIASES = {
  idle: [/^flying_?idle$/i, /^idle$/i],
  walk: [/^walk$/i, /^fast_?flying$/i],
  run: [/^run$/i, /^fast_?flying$/i, /^run_?arms$/i],
  attack: [/^punch$/i, /^attack$/i, /^headbutt$/i, /^idle_?attack$/i, /attack$/i],
  hit: [/^hitreact$/i, /^hitrecieve$/i, /^hit_?react$/i],
  death: [/^death$/i],
};

function buildClipMap(clips) {
  const base = (clips || []).map(c => ({ key: (c.name || '').split('|').pop(), clip: c }));
  const map = {};
  for (const canon of Object.keys(CLIP_ALIASES)) {
    for (const re of CLIP_ALIASES[canon]) {
      const found = base.find(b => re.test(b.key));
      if (found) { map[canon] = found.clip; break; }
    }
  }
  return map;
}

// 归一化带骨骼的模板：只缩放到目标身高，不 clone（每个敌人实例用 SkeletonUtils.clone）。
function normalizeSkinned(src, targetHeight) {
  const root = new THREE.Group();
  const model = src;
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const h = size.y || 1;
  const sc = targetHeight / h;
  model.scale.multiplyScalar(sc);
  model.position.set(-((box.min.x + box.max.x) / 2) * sc, -box.min.y * sc, -((box.min.z + box.max.z) / 2) * sc);
  model.traverse(o => {
    if (!o.isMesh) return;
    o.frustumCulled = false;
    if (o.material) {
      o.material.side = THREE.DoubleSide;
      // 源文件带 Blender 默认的 metalness 0.4，会让皮肤/布料丢掉漫反射而发黑
      o.material.metalness = 0;
    }
    // 模板的材质只保存共享的贴图/参数；每个实例在 makeZombieVisual 里 clone 后再染色。
  });
  root.add(model);
  return root;
}

async function loadAnimatedEnemy(name, url) {
  const loader = new GLTFLoaderClass();
  const href = new URL(url, import.meta.url).href;
  const gltf = await new Promise((resolve, reject) => loader.load(href, resolve, undefined, reject));
  const clips = buildClipMap(gltf.animations || []);
  if (!clips.idle && !clips.walk) throw new Error('无可用骨骼动画剪辑');
  const template = normalizeSkinned(gltf.scene, HEIGHTS[name]);
  animated[name] = { template, clips };
}

// 逐帧动作切换：循环态用交叉淡入淡出，一击态（攻击/受击/死亡）用 LoopOnce。
//死亡剪辑播放完毕后 clamp 在最后一帧，形成倒地尸体。
export function playEnemyAction(v, want, fade) {
  const actions = v.actions;
  if (!actions || !actions[want]) want = v.actions.idle ? 'idle' : null;
  if (!want || v.animState === want) return;
  const from = actions[v.animState], to = actions[want];
  if (!to) return;
  const oneShot = want === 'attack' || want === 'hit' || want === 'death';
  if (oneShot) {
    to.setLoop(THREE.LoopOnce, 1);
    to.clampWhenFinished = want === 'death';
    to.reset();
  } else {
    to.setLoop(THREE.LoopRepeat, Infinity);
  }
  to.enabled = true;
  // crossFadeFrom 只安排淡入淡出，不会替目标动作调用 play()：
  // 少了这一步，新动作永远不会被 mixer 更新，旧动作淡出后模型就定格在原地。
  to.play();
  if (from && from !== to && from.isRunning()) to.crossFadeFrom(from, fade === undefined ? 0.16 : fade, false);
  v.animState = want;
}


// 为每个顶点计算平滑骨骼权重：按身体高度分区 + 左右平滑分离。
// 关键点：不再给躯干设权重下限，否则四肢永远只能拿到 30% 左右的影响，动作必然发僵。
function articulate(src, targetHeight) {
  const root = normalizeScene(src, targetHeight);
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const midX = (box.min.x + box.max.x) / 2;
  const h = box.max.y - box.min.y;
  const w = box.max.x - box.min.x;
  const minY = box.min.y;

  const pivots = {
    torso: new THREE.Vector3(midX, minY + h * 0.44, 0),
    spine: new THREE.Vector3(midX, minY + h * 0.60, 0),
    neck:  new THREE.Vector3(midX, minY + h * 0.80, 0),
    head:  new THREE.Vector3(midX, minY + h * 0.90, 0),
    armL:  new THREE.Vector3(midX - w * 0.23, minY + h * 0.76, 0),
    armR:  new THREE.Vector3(midX + w * 0.23, minY + h * 0.76, 0),
    legL:  new THREE.Vector3(midX - w * 0.11, minY + h * 0.44, 0),
    legR:  new THREE.Vector3(midX + w * 0.11, minY + h * 0.44, 0),
  };

  let srcMesh = null;
  root.traverse(o => { if (!srcMesh && o.isMesh) srcMesh = o; });
  if (!srcMesh) return null;
  const source = srcMesh.geometry;
  const srcPos = source.attributes.position;
  const srcNor = source.attributes.normal;
  const srcUv = source.attributes.uv;
  const idx = source.index;
  const count = idx ? idx.count : srcPos.count;
  const p = new Float32Array(count * 3);
  const n = srcNor ? new Float32Array(count * 3) : null;
  const u = srcUv ? new Float32Array(count * 2) : null;
  const v = new THREE.Vector3(), nv = new THREE.Vector3();
  const mi = new THREE.Matrix4().copy(srcMesh.matrixWorld);
  const nm = new THREE.Matrix3().getNormalMatrix(mi);
  const skinIdx = new Uint16Array(count * 4);
  const skinW = new Float32Array(count * 4);
  const tmpW = new Float64Array(BONE_NAMES.length);
  const order = BONE_NAMES.map((_, i) => i);
  const NB = BONE_NAMES.length;
  const near = (a, b) => Math.exp(-((a - b) * (a - b)) / 0.016);

  for (let k = 0; k < count; k++) {
    const vi = idx ? idx.getX(k) : k;
    v.fromBufferAttribute(srcPos, vi).applyMatrix4(mi);
    p[k * 3] = v.x; p[k * 3 + 1] = v.y; p[k * 3 + 2] = v.z;
    if (n) {
      nv.fromBufferAttribute(srcNor, vi).applyMatrix3(nm).normalize();
      n[k * 3] = nv.x; n[k * 3 + 1] = nv.y; n[k * 3 + 2] = nv.z;
    }
    if (u) { u[k * 2] = srcUv.getX(vi); u[k * 2 + 1] = srcUv.getY(vi); }

    const t = (v.y - minY) / h;              // 0 = 脚底，1 = 头顶
    const nx = (v.x - midX) / (w / 2 || 1);  // -1 = 左，1 = 右
    const ax = Math.abs(nx);
    const right = smoothstep(-0.06, 0.06, nx);

    const head = near(t, 0.94) * smoothstep(0.86, 0.92, t) * 0.95;
    const neck = near(t, 0.835) * smoothstep(0.78, 0.81, t) * (1 - smoothstep(0.90, 0.94, t)) * 0.75;
    const armY = near(t, 0.70) * smoothstep(0.52, 0.63, t) * (1 - smoothstep(0.86, 0.95, t));
    const armOut = smoothstep(0.44, 0.72, ax);
    const arms = armY * armOut * 0.92;
    const legY = 1 - smoothstep(0.06, 0.30, t);
    const legOut = smoothstep(0.06, 0.32, ax);
    const legs = legY * legOut * 0.92;
    const spine = near(t, 0.64) * smoothstep(0.52, 0.58, t) * (1 - smoothstep(0.74, 0.82, t)) * 0.6;
    const torso = Math.max(0.05, 1 - head - neck - arms - legs - spine);

    tmpW[0] = torso;
    tmpW[1] = spine;
    tmpW[2] = neck;
    tmpW[3] = head;
    tmpW[4] = arms * (1 - right);
    tmpW[5] = arms * right;
    tmpW[6] = legs * (1 - right);
    tmpW[7] = legs * right;

    for (let z = 0; z < NB; z++) order[z] = z;
    order.sort((a, b) => tmpW[b] - tmpW[a]);
    let sum = 0;
    for (let z = 0; z < 4; z++) sum += tmpW[order[z]];
    for (let z = 0; z < 4; z++) {
      skinIdx[k * 4 + z] = order[z];
      skinW[k * 4 + z] = sum > 0 ? tmpW[order[z]] / sum : (z === 0 ? 1 : 0);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(p, 3));
  if (n) geo.setAttribute('normal', new THREE.BufferAttribute(n, 3));
  if (u) geo.setAttribute('uv', new THREE.BufferAttribute(u, 2));
  geo.setAttribute('skinIndex', new THREE.BufferAttribute(skinIdx, 4));
  geo.setAttribute('skinWeight', new THREE.BufferAttribute(skinW, 4));
  return { geometry: geo, material: srcMesh.material.clone(), pivots };
}

function makeArticulatedInstance(art, castShadow) {
  const B = art.pivots;
  const rootBone = new THREE.Bone();
  rootBone.name = 'bone_root';
  rootBone.position.copy(B.torso);

  const mk = (name, parent, from, origin) => {
    const b = new THREE.Bone();
    b.name = 'bone_' + name;
    b.position.copy(from).sub(origin);
    parent.add(b);
    return b;
  };
  const torso = mk('torso', rootBone, B.torso, B.torso);
  const spine = mk('spine', torso, B.spine, B.torso);
  const neck = mk('neck', spine, B.neck, B.spine);
  const head = mk('head', neck, B.head, B.neck);
  const armL = mk('armL', spine, B.armL, B.spine);
  const armR = mk('armR', spine, B.armR, B.spine);
  const legL = mk('legL', torso, B.legL, B.torso);
  const legR = mk('legR', torso, B.legR, B.torso);
  const ordered = [torso, spine, neck, head, armL, armR, legL, legR];

  const mat = art.material.clone();
  mat.side = THREE.DoubleSide;
  const mesh = new THREE.SkinnedMesh(art.geometry, mat);
  mesh.castShadow = castShadow !== false; mesh.receiveShadow = true; mesh.frustumCulled = false;
  mesh.add(rootBone);
  const skeleton = new THREE.Skeleton(ordered);
  mesh.bind(skeleton);

  const group = new THREE.Group();
  group.add(mesh);
  // 注意：torso / head 必须与骨骼名一一对应，否则 applyPose 会跳过这两根骨骼
  const parts = {
    torso, spine, neck, head,
    body: torso, modelRoot: torso, headGroup: head,
    armL, armR, legL, legR, tail: null,
    animT: 0, walk: 0, baseZ: 0,
  };
  group.userData.articulated = true;
  group.userData.parts = parts;
  return { group, parts, mesh };
}

async function loadOne(name, url, done, total) {
  if (!GLTFLoaderClass) throw new Error('GLTFLoader 不可用');
  const loader = new GLTFLoaderClass();
  const href = new URL(url, import.meta.url).href;
  const gltf = await new Promise((resolve, reject) => {
    loader.load(href, resolve, ev => {
      if (ev.lengthComputable) {
        const pct = Math.round(ev.loaded / ev.total * 100);
        const tip = document.getElementById('loadTip');
        if (tip) tip.textContent = '正在载入 3D 人物模型… ' + done + '/' + total + '（' + pct + '%）';
      }
    }, reject);
  });
  const normalized = normalizeScene(gltf.scene, HEIGHTS[name]);
  models[name] = normalized;
  try {
    const art = articulate(gltf.scene, HEIGHTS[name]);
    if (art) articulated[name] = art;
  } catch (e) { console.warn('[Kanshan] 部件化失败：' + name, e); }
  return normalized;
}

export async function loadZombieModel() {
  if (loading || loaded) return;
  loading = true;
  // SkeletonUtils.clone 是多实例蒙皮克隆所必需；拿不到则敌人退回原静态模型管线
  try {
    const mod = await import('three/addons/utils/SkeletonUtils.js');
    SkeletonUtils = typeof mod.clone === 'function' ? mod : null;
  } catch (e) { SkeletonUtils = null; }

  // 主角走原管线（部件化 + 程序化动画）
  try {
    await loadOne('kanshan', MODEL_URLS.kanshan, 1, 4);
  } catch (e) {
    console.warn('[Kanshan] 模型加载失败：kanshan', e);
    models.kanshan = null;
  }

  // 敌人优先加载带骨骼动画的 CC0 模型（体积极小、动画完整）
  const enemyNames = ['juan', 'guo', 'hr'];
  if (ENEMY_MODE === 'skinned' && SkeletonUtils && GLTFLoaderClass) {
    const results = await Promise.allSettled(enemyNames.map(n => loadAnimatedEnemy(n, ANIM_MODEL_URLS[n])));
    results.forEach((r, i) => {
      if (r.status === 'fulfilled') return;
      console.warn('[Kanshan] 骨骼动画模型加载失败（将退回程序化动画）：' + enemyNames[i], r.reason);
    });
  }

  // 对没有骨骼动画模型的敌人，加载原静态模型兜底
  for (const n of enemyNames) {
    if (animated[n]) continue;
    try {
      await loadOne(n, MODEL_URLS[n], 3, 4);
    } catch (e) {
      console.warn('[Kanshan] 模型加载失败：' + n, e);
      models[n] = null;
    }
  }

  loaded = true;
  loading = false;
  const ok = ['kanshan'].concat(enemyNames).filter(n => animated[n] || models[n]).length;
  const animOk = enemyNames.filter(n => animated[n]).length;
  hideLoadTip('3D 人物模型已载入 ' + ok + '/4（骨骼动画 ' + animOk + '/3）');
  if (!ok) {
    const warn = document.getElementById('fatal');
    if (warn) { warn.textContent = '3D 人物模型加载失败，已启用程序化模型（可通过本地服务器重试）'; warn.style.display = 'flex'; setTimeout(() => warn.style.display = 'none', 4000); }
  }
}

function dummyParts() {
  const g = () => new THREE.Group();
  return {
    legL: g(), legR: g(), armL: g(), armR: g(), body: g(), headGroup: g(),
    torso: g(), head: g(), spine: g(), neck: g(), tail: null, animT: 0, walk: 0,
  };
}

// ======================================================================
//                       动画核心：姿态混合状态机
// ======================================================================

const TAU = Math.PI * 2;
const STATES = ['idle', 'walk', 'run', 'jump', 'crouch', 'greet', 'sway', 'sleep', 'lunge', 'hit'];

function newPose() {
  return {
    torso: [0, 0, 0], spine: [0, 0, 0], neck: [0, 0, 0], head: [0, 0, 0],
    armL: [0, 0, 0], armR: [0, 0, 0], legL: [0, 0, 0], legR: [0, 0, 0],
    bob: 0, sy: 1, sxz: 1, yOff: 0,
  };
}

function newAnimState() {
  const w = {}, tw = {};
  for (const s of STATES) { w[s] = s === 'idle' ? 1 : 0; tw[s] = s === 'idle' ? 1 : 0; }
  return {
    w, tw, blend: 0.22,
    phase: Math.random() * TAU,
    // 逐个体随机化步态：避免多只敌人「齐步走」
    gait: {
      freq: 0.84 + Math.random() * 0.34,
      legBias: 0.80 + Math.random() * 0.36,
      hip: 0.55 + Math.random() * 0.8,
      bob: 0.75 + Math.random() * 0.5,
      lean: 0.82 + Math.random() * 0.36,
      arm: 0.78 + Math.random() * 0.45,
      shambler: 0.55 + Math.random() * 0.45,
    },
    sec: { armL: [0, 0], armR: [0, 0], head: [0, 0], spine: [0, 0] },
    squash: [0, 0],
    prevTz: 0, prevBob: 0,
    lastStepIdx: -1, stepFlag: 0,
    dead: 0,
  };
}

function setState(a, name, blend) {
  if (a.tw[name] === 1) return;
  for (const s of STATES) a.tw[s] = (s === name) ? 1 : 0;
  if (blend !== undefined) a.blend = blend;
}

// ---------- 姿态生成器（每个状态一份） ----------
const G = {};   // 复用对象，避免每帧 GC

function poseIdle(a, o) {
  const p = G.idle || (G.idle = newPose());
  const ph = a.phase, br = Math.sin(ph * 1.25), g = a.gait;
  p.torso[0] = 0.05 + br * 0.013;
  p.torso[2] = Math.sin(ph * 0.47) * 0.022 * g.hip;
  p.spine[0] = 0.02 + br * 0.022;
  p.spine[2] = Math.sin(ph * 0.47 + 0.5) * 0.018 * g.hip;
  p.neck[0] = -0.05 - br * 0.012;
  p.head[0] = -0.06;
  p.head[1] = Math.sin(ph * 0.31) * 0.16;
  p.head[2] = Math.sin(ph * 0.41) * 0.05;
  p.armL[0] = 0.06 + br * 0.035; p.armR[0] = 0.06 + br * 0.035;
  p.armL[1] = 0.07; p.armR[1] = -0.07;
  p.armL[2] = 0.13 + br * 0.015; p.armR[2] = -0.13 - br * 0.015;
  p.legL[0] = 0.03; p.legR[0] = 0.03;
  p.legL[2] = -0.03; p.legR[2] = 0.03;
  p.bob = br * 0.013;
  p.sy = 1 + br * 0.004; p.sxz = 1 - br * 0.003;
  return p;
}

function gaitCycle(a, p, amp, armAmp, leanBase, extra) {
  const g = a.gait, ph = a.phase;
  const s = Math.sin(ph), c = Math.cos(ph);
  const sb = Math.sin(ph * 2);
  const sh = extra || 0;   // 蹒跚程度

  p.torso[0] = leanBase + sb * 0.012;
  p.torso[1] = -s * 0.10 * g.hip * amp;          // 髋部扭转
  p.torso[2] = c * 0.055 * g.hip * amp + sh * Math.sin(ph * 0.5) * 0.05;
  p.spine[0] = leanBase * 0.4 + sb * 0.014;
  p.spine[1] = s * 0.07 * g.hip * amp;
  p.spine[2] = -c * 0.03 * g.hip * amp;
  p.neck[0] = -leanBase * 0.55 + sb * 0.01;
  p.head[0] = -leanBase * 0.5;
  p.head[1] = -s * 0.07;                          // 头部反向稳定
  p.head[2] = -c * 0.045 * g.hip * amp;

  // 双腿：左右不对称 + 前后摆
  p.legL[0] = s * amp + 0.04 + sh * 0.06;
  p.legR[0] = -s * amp * g.legBias - 0.03 + sh * 0.1;
  p.legL[2] = -0.035 - Math.max(0, s) * 0.03;
  p.legR[2] = 0.035 + Math.max(0, -s) * 0.03;

  // 双臂：与腿反向摆动 + 僵尸式外张
  const armSwing = -s * armAmp * g.arm;
  p.armL[0] = armSwing + 0.05 - sh * 0.42;
  p.armR[0] = -armSwing + 0.05 - sh * 0.5;
  p.armL[1] = 0.10 + sh * 0.10;
  p.armR[1] = -0.10 - sh * 0.10;
  p.armL[2] = 0.15 + sh * 0.16 + c * 0.03;
  p.armR[2] = -0.15 - sh * 0.16 + c * 0.03;

  p.bob = (Math.abs(s) - 0.5) * 0.055 * g.bob * amp * 2.2;
  return p;
}

function poseWalk(a) {
  const p = G.walk || (G.walk = newPose());
  return gaitCycle(a, p, 0.52, 0.42, 0.075, a.gait.shambler * 0.45);
}
function poseRun(a) {
  const p = G.run || (G.run = newPose());
  gaitCycle(a, p, 0.82, 0.72, 0.20, a.gait.shambler * 0.12);
  p.head[0] = -0.12;
  p.neck[0] = -0.10;
  p.bob = (Math.abs(Math.sin(a.phase)) - 0.5) * 0.10 * a.gait.bob;
  return p;
}
function poseJump(a) {
  const p = G.jump || (G.jump = newPose());
  const s = Math.sin(a.phase * 1.6);
  p.torso[0] = 0.16; p.spine[0] = 0.06;
  p.legL[0] = 0.42 + s * 0.08; p.legR[0] = -0.16;
  p.legL[2] = -0.08; p.legR[2] = 0.08;
  p.armL[0] = -0.62 - s * 0.12; p.armR[0] = -0.5 + s * 0.12;
  p.armL[2] = 0.3; p.armR[2] = -0.3;
  p.neck[0] = -0.16;
  p.bob = 0;
  return p;
}
function poseCrouch(a) {
  const p = G.crouch || (G.crouch = newPose());
  const br = Math.sin(a.phase * 1.4);
  p.torso[0] = 0.30 + br * 0.012;
  p.spine[0] = 0.16;
  p.neck[0] = -0.26;
  p.head[0] = -0.14;
  p.head[1] = Math.sin(a.phase * 0.33) * 0.18;
  // 双腿反向补偿躯干前倾，避免双脚离地/后滑（单骨腿没有膝关节，只能这样近似）
  p.legL[0] = 0.46 + br * 0.02 - p.torso[0];
  p.legR[0] = 0.42 - br * 0.02 - p.torso[0];
  p.legL[2] = -0.14; p.legR[2] = 0.14;
  p.armL[0] = 0.5 + br * 0.03; p.armR[0] = 0.5 + br * 0.03;
  p.armL[2] = 0.24; p.armR[2] = -0.24;
  p.yOff = -0.05;
  p.sy = 1; p.sxz = 1;
  return p;
}
function poseGreet(a) {
  const p = G.greet || (G.greet = newPose());
  const ph = a.phase * 7.5;
  p.torso[0] = -0.05; p.torso[2] = Math.sin(ph) * 0.07;
  p.spine[2] = Math.sin(ph) * 0.05;
  p.head[0] = -0.22;
  p.armL[0] = -2.25 + Math.sin(ph) * 0.26;
  p.armR[0] = -2.25 + Math.sin(ph + 1.3) * 0.26;
  p.armL[2] = 0.34 + Math.sin(ph) * 0.13;
  p.armR[2] = -0.34 - Math.sin(ph + 1.3) * 0.13;
  p.legL[0] = 0.05; p.legR[0] = 0.05;
  p.bob = Math.abs(Math.sin(ph)) * 0.09;
  p.sy = 1 + Math.abs(Math.sin(ph)) * 0.03;
  return p;
}
function poseSway(a) {
  const p = G.sway || (G.sway = newPose());
  const ph = a.phase * 2.6;
  p.torso[0] = 0.22 + Math.sin(ph * 0.6) * 0.06;
  p.torso[1] = Math.sin(ph) * 0.16;
  p.torso[2] = Math.sin(ph) * 0.15;
  p.spine[2] = Math.sin(ph + 0.7) * 0.1;
  p.neck[0] = 0.12; p.head[0] = 0.18;
  p.head[1] = Math.sin(ph * 0.8) * 0.2;
  p.armL[0] = 0.42 + Math.sin(ph) * 0.16; p.armR[0] = 0.36 - Math.sin(ph) * 0.16;
  p.armL[2] = 0.34 + Math.sin(ph) * 0.14; p.armR[2] = -0.30 - Math.sin(ph) * 0.14;
  p.legL[0] = 0.14 + Math.sin(ph) * 0.09; p.legR[0] = -0.06 - Math.sin(ph) * 0.09;
  p.bob = Math.sin(ph) * 0.035;
  return p;
}
// 俯卧：整体躺倒由 rig / pivot 的变换承担，骨骼只负责「瘫软」的姿态
function poseSleep(a) {
  const p = G.sleep || (G.sleep = newPose());
  p.torso[0] = 0.06;
  p.spine[0] = 0.04;
  p.neck[0] = 0.16; p.head[0] = 0.20; p.head[1] = 0.34;
  p.armL[0] = 0.72; p.armR[0] = 0.52;
  p.armL[2] = 0.58; p.armR[2] = -0.30;
  p.legL[0] = 0.24; p.legR[0] = -0.16;
  p.legL[2] = -0.18; p.legR[2] = 0.18;
  p.bob = 0;
  p.sy = 1; p.sxz = 1;
  return p;
}
function poseLunge(a) {
  const p = G.lunge || (G.lunge = newPose());
  const ph = a.phase * 5.0;
  const k = Math.min(1, Math.max(0, a.lungeK === undefined ? 1 : a.lungeK));
  p.torso[0] = 0.34 * k;
  p.spine[0] = 0.22 * k;
  p.neck[0] = 0.10 - 0.34 * k;
  p.head[0] = 0.16 - 0.52 * k;
  p.head[1] = Math.sin(ph) * 0.10 * k;
  p.armL[0] = -1.35 * k - 0.15; p.armR[0] = -1.28 * k - 0.12;
  p.armL[1] = 0.34 * k; p.armR[1] = -0.34 * k;
  p.armL[2] = 0.30 + Math.sin(ph) * 0.10; p.armR[2] = -0.30 - Math.sin(ph + 1.0) * 0.10;
  // 前扑时双脚仍要踩住地面
  p.legL[0] = 0.30 * k - p.torso[0]; p.legR[0] = -0.26 * k - p.torso[0];
  p.legL[2] = -0.06; p.legR[2] = 0.06;
  p.bob = -0.05 * k;
  p.sy = 1 - 0.05 * k; p.sxz = 1 + 0.04 * k;
  return p;
}
function poseHit(a) {
  const p = G.hit || (G.hit = newPose());
  p.torso[0] = -0.30;
  p.spine[0] = -0.18;
  p.torso[1] = 0.20;
  p.neck[0] = 0.24; p.head[0] = 0.30; p.head[1] = -0.26;
  p.armL[0] = -0.85; p.armR[0] = -0.72;
  p.armL[2] = 0.62; p.armR[2] = -0.58;
  p.legL[0] = -0.20; p.legR[0] = 0.26;
  p.bob = -0.03;
  p.sy = 0.95; p.sxz = 1.05;
  return p;
}

const POSE_FN = {
  idle: poseIdle, walk: poseWalk, run: poseRun, jump: poseJump, crouch: poseCrouch,
  greet: poseGreet, sway: poseSway, sleep: poseSleep, lunge: poseLunge, hit: poseHit,
};

// ---------- 弹簧阻尼（二次运动 / 挤压拉伸的物理基础） ----------
function spring(st, target, k, d, dt) {
  const acc = (target - st[0]) * k - st[1] * d;
  st[1] += acc * dt;
  st[0] += st[1] * dt;
  if (st[0] > 3) st[0] = 3; else if (st[0] < -3) st[0] = -3;
  return st[0];
}

function impulse(a, v) { a.squash[1] += v; }

// ---------- 主更新：混合 → 二次运动 → 挤压拉伸 ----------
const ACC = newPose();

function stepAnimation(a, dt) {
  // 1) 权重向目标推进（线性速率 = 交叉淡入淡出时长）
  const rate = dt / Math.max(0.04, a.blend);
  let total = 0;
  for (const s of STATES) {
    const w = a.w[s], tw = a.tw[s];
    const d = tw - w;
    a.w[s] = Math.abs(d) <= rate ? tw : w + Math.sign(d) * rate;
    total += a.w[s];
  }
  if (total <= 1e-4) { a.w.idle = 1; total = 1; }

  // 2) 加权求和姿态
  const acc = ACC;
  for (const k in acc) {
    if (k === 'sy' || k === 'sxz') acc[k] = 0;
    else if (k === 'bob' || k === 'yOff') acc[k] = 0;
    else { acc[k][0] = 0; acc[k][1] = 0; acc[k][2] = 0; }
  }
  for (const s of STATES) {
    const w = a.w[s] / total;
    if (w < 0.002) continue;
    const p = POSE_FN[s](a);
    for (const bone of BONE_NAMES) {
      const src = p[bone], dst = acc[bone];
      dst[0] += src[0] * w; dst[1] += src[1] * w; dst[2] += src[2] * w;
    }
    acc.bob += p.bob * w;
    acc.sy += (p.sy || 1) * w;
    acc.sxz += (p.sxz || 1) * w;
    acc.yOff += (p.yOff || 0) * w;
  }
  acc.sy = Math.max(0.4, acc.sy);
  acc.sxz = Math.max(0.4, acc.sxz);

  // 3) 二次运动：肢体滞后于躯干，形成惯性跟随
  const inv = 1 / Math.max(dt, 1e-3);
  const dTz = (acc.torso[2] - a.prevTz) * inv;
  const dBob = (acc.bob - a.prevBob) * inv;
  a.prevTz = acc.torso[2];
  a.prevBob = acc.bob;
  const drive = Math.max(-0.55, Math.min(0.55, -dTz * 0.05 - dBob * 0.55));
  const armL = spring(a.sec.armL, drive, 130, 15, dt);
  const armR = spring(a.sec.armR, drive * 0.92, 130, 15, dt);
  acc.armL[0] += armL; acc.armR[0] += armR;
  acc.armL[2] += armL * 0.32; acc.armR[2] -= armR * 0.32;
  const headLag = spring(a.sec.head, Math.max(-0.3, Math.min(0.3, -dTz * 0.06)), 95, 13, dt);
  acc.head[2] += headLag;
  acc.neck[2] += headLag * 0.45;
  const spineLag = spring(a.sec.spine, Math.max(-0.3, Math.min(0.3, -dTz * 0.03)), 80, 12, dt);
  acc.spine[2] += spineLag;

  // 4) 挤压拉伸：冲量驱动的阻尼振荡，落地/撕咬/受击时形变后回弹
  const sq = spring(a.squash, 0, 210, 15, dt);
  acc.sy *= 1 - sq * 0.15;
  acc.sxz *= 1 + sq * 0.10;

  // 5) 落脚事件（供脚步声使用）
  const movingW = a.w.walk + a.w.run;
  if (movingW > 0.45) {
    const idx = Math.floor(a.phase / Math.PI);
    if (idx !== a.lastStepIdx) {
      a.lastStepIdx = idx;
      a.stepFlag = (idx % 2 === 0) ? 1 : 2;
    }
  } else {
    a.lastStepIdx = Math.floor(a.phase / Math.PI);
  }
  return acc;
}

// 兼容三种骨架来源：部件化蒙皮骨 / 程序化人形 / 纯模型占位
function boneOf(parts, name) {
  if (parts[name]) return parts[name];
  if (name === 'head') return parts.headGroup || null;
  if (name === 'torso') return parts.body || parts.modelRoot || null;
  return null;
}

function applyPose(parts, pose) {
  for (const bone of BONE_NAMES) {
    const b = boneOf(parts, bone);
    if (!b) continue;
    const r = pose[bone];
    b.rotation.set(r[0], r[1], r[2]);
  }
}

// ======================================================================
//                              玩家
// ======================================================================

export function buildKanshanRig() {
  const art = articulated.kanshan;
  if (art) {
    const inst = makeArticulatedInstance(art);
    inst.parts.anim = newAnimState();
    return { group: inst.group, parts: inst.parts, glb: true, articulated: true };
  }
  const entry = models.kanshan;
  if (!entry) {
    const fb = fallbackPlayerRig();
    fb.parts.anim = newAnimState();
    return fb;
  }
  const g = new THREE.Group();
  const parts = dummyParts();
  const body = new THREE.Group();
  body.add(entry.clone(true));
  g.add(body);
  parts.body = body;
  parts.modelRoot = body;
  parts.anim = newAnimState();
  return { group: g, parts, glb: true, articulated: false };
}

function fallbackPlayerRig() {
  const g = new THREE.Group();
  const fur = new THREE.MeshStandardMaterial({ color: 0xf6f8fb, roughness: 0.78 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x2b2f36, roughness: 0.6 });
  const body = new THREE.Group();
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.32, 0.42, 6, 14), fur);
  torso.position.y = 1.2; torso.castShadow = true; body.add(torso);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.36, 18, 14), fur);
  head.position.y = 1.85; head.castShadow = true; body.add(head);
  for (const sx of [-1, 1]) {
    const ear = new THREE.Mesh(new THREE.ConeGeometry(0.13, 0.34, 12), fur);
    ear.position.set(sx * 0.2, 2.15, 0); body.add(ear);
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.055, 10, 10), dark);
    eye.position.set(sx * 0.14, 1.9, 0.31); body.add(eye);
  }
  g.add(body);
  const parts = dummyParts();
  parts.body = body;
  const limb = (x, y, mat) => {
    const pivot = new THREE.Group(); pivot.position.set(x, y, 0);
    const m = new THREE.Mesh(new THREE.CapsuleGeometry(0.1, 0.42, 4, 10), mat);
    m.position.y = -0.3; pivot.add(m); g.add(pivot); return pivot;
  };
  parts.legL = limb(0.16, 0.88, fur); parts.legR = limb(-0.16, 0.88, fur);
  parts.armL = limb(0.38, 1.5, fur); parts.armR = limb(-0.38, 1.5, fur);
  parts.modelRoot = body;
  return { group: g, parts, glb: false };
}

export function setPlayerOpacity(v) {
  const rig = ctx.player && ctx.player.rig;
  if (!rig) return;
  rig.visible = v > 0.02;
  rig.traverse(o => {
    if (o.isMesh && o.material) { o.material.transparent = v < 0.999; o.material.opacity = v; }
  });
}

export function updatePlayerRig(dt) {
  const p = ctx.player;
  if (!p || !p.rigParts || !p.rig) return;
  const parts = p.rigParts, rig = p.rig;
  const bs = p.bodyScale || 1;
  const a = parts.anim || (parts.anim = newAnimState());

  rig.position.x = p.pos.x; rig.position.z = p.pos.z;
  rig.rotation.y = p.facing || 0;
  rig.scale.set(bs, (p.crouch ? 0.86 : 1) * bs, bs);

  const st = p.anim;
  const moving = !!p.moving;
  const spd = p.moveSpeed || 0;

  // 死亡：整体躺倒由 rig 变换承担（绕脚底旋转 90°，身体贴地）
  if (st === 'sleep') {
    a.blend = 0.45;
    setState(a, 'sleep');
    a.phase += dt * 0.8;
    const pose0 = stepAnimation(a, dt);
    applyPose(parts, pose0);
    if (!deathEuler) deathEuler = new THREE.Euler();
    deathEuler.set(Math.PI * 0.5, p.facing || 0, 0, 'YXZ');
    rig.quaternion.setFromEuler(deathEuler);
    rig.position.y = (p.y || 0) + 0.34;
    const r0 = parts.modelRoot || parts.body;
    if (r0) { r0.scale.set(1, 1, 1); r0.rotation.x = 0; }
    return null;
  }

  // —— 状态映射 ——
  if (st === 'greet') {
    a.blend = 0.18;
    setState(a, 'greet');
  } else if (st === 'sway') {
    a.blend = 0.25;
    setState(a, 'sway');
  } else if (!p.onGround) {
    a.blend = 0.16;
    setState(a, 'jump');
  } else if (p.crouch) {
    a.blend = 0.2;
    setState(a, moving && spd > 0.6 ? 'walk' : 'crouch');
  } else if (moving) {
    a.blend = 0.17;
    setState(a, spd > 4.2 ? 'run' : 'walk');
  } else {
    a.blend = 0.24;
    setState(a, 'idle');
  }

  // 步频随实际速度变化（步幅一致 → 不会出现「滑步」）
  const speed = Math.max(0.6, spd);
  const stride = p.crouch ? 1.5 : 2.6;
  a.phase += dt * (moving ? Math.min(19, speed * 2.0 + 3.2) : 1.5) * (stride / 2.6);
  parts.animT += dt;
  parts.walk = a.phase;

  const pose = stepAnimation(a, dt);

  // —— 攻击叠加：机械键盘横扫 / 开枪后坐（0→1→0 的挥击弧线）——
  const atk = p.atkAnim || 0;
  if (atk > 0) {
    const k = Math.sin((1 - atk) * Math.PI);
    pose.armR[0] += -1.75 * k;
    pose.armR[1] += -0.55 * k;
    pose.armR[2] += -0.5 * k;
    pose.spine[1] += 0.42 * k;
    pose.torso[1] += 0.3 * k;
    pose.head[1] += -0.2 * k;
  }
  applyPose(parts, pose);
  rig.rotation.x = 0;
  rig.position.y = (p.y || 0) + pose.bob + pose.yOff;

  const root = parts.modelRoot || parts.body;
  if (root) root.scale.set(pose.sxz, pose.sy, pose.sxz);

  // —— 翻滚叠加：绕髋部整体前滚翻 ——
  const rollTotal = (p.rollTotal || 0.55);
  const rk = p.rollT > 0 ? 1 - p.rollT / rollTotal : 0;
  if (root) {
    if (rk > 0 && rk < 1) {
      root.rotation.x = rk * TAU;
      rig.position.y = (p.y || 0) + Math.sin(rk * Math.PI) * 0.55;
    } else {
      root.rotation.x = 0;
    }
  }

  // 落脚标记必须清空，否则会被误判为「持续落地」而每帧都播放脚步声
  const step = a.stepFlag;
  a.stepFlag = 0;
  return { step, phase: a.phase };
}

// ======================================================================
//                              敌人
// ======================================================================

const MODEL_BY_LABEL = { '卷王': 'juan', '甩锅侠': 'guo', 'HR': 'hr' };

export function makeZombieVisual(cfg) {
  const name = MODEL_BY_LABEL[cfg.label] || 'juan';

  // —— 首选：自带骨骼动画的 CC0 模型（AnimationMixer 驱动） ——
  const anim = animated[name];
  if (anim && SkeletonUtils) {
    const inst = SkeletonUtils.clone(anim.template);
    const tint = ANIM_TINTS[name];
    const tintMat = (m) => {
      const c = m.clone();                    // 贴图仍由各实例共享，只复制材质参数
      const rgb = tint && (tint[c.name] || tint['*']);
      if (rgb && c.color) c.color.setRGB(rgb[0], rgb[1], rgb[2]);
      return c;
    };
    inst.traverse(o => {
      if (!o.isMesh) return;
      o.castShadow = true;
      o.receiveShadow = true;
      o.frustumCulled = false;
      if (Array.isArray(o.material)) o.material = o.material.map(tintMat);
      else if (o.material) o.material = tintMat(o.material);
    });
    const mixer = new THREE.AnimationMixer(inst);
    const actions = {};
    for (const k of Object.keys(anim.clips)) actions[k] = mixer.clipAction(anim.clips[k]);
    if (actions.idle) { actions.idle.play(); }
    const group = new THREE.Group();
    const pivot = new THREE.Group();
    pivot.add(inst);
    group.add(pivot);
    return {
      group, pivot, parts: null, mixer, actions,
      animState: 'idle', fallback: false, customAnim: false,
      modelName: name, skinned: true,
    };
  }

  // —— 兜底 1：原静态模型 + 程序化姿态动画 ——
  const entry = models[name];
  if (!entry) return { group: new THREE.Group(), mixer: null, actions: null, fallback: true };
  const group = new THREE.Group();
  const pivot = new THREE.Group();
  const art = articulated[name];
  let parts = dummyParts();
  if (art) {
    const inst = makeArticulatedInstance(art, false);
    parts = inst.parts;
    inst.mesh.material.color.multiplyScalar(0.86);
    pivot.add(inst.group);
  } else {
    const inst = entry.clone(true);
    inst.traverse(o => {
      if (o.isMesh && o.material) {
        o.material = o.material.clone();
        o.material.color.multiplyScalar(0.86);
      }
    });
    pivot.add(inst);
  }
  group.add(pivot);
  parts.anim = newAnimState();
  return {
    group, pivot, parts, mixer: null, actions: null,
    fallback: false, customAnim: true, modelName: name,
  };
}

// opts: { moving, spd, biting, hit, dead, deadT, alerted, lungeK, lookDir:{x,z}, size }
export function animateEnemyVisual(v, dt, opts) {
  if (!v || !v.pivot) return null;
  const o = opts || {};
  const a = v.parts && v.parts.anim;
  if (!a) return null;

  const spd = o.spd || 0;
  const moving = !!o.moving && spd > 0.4;

  // —— 状态映射 ——
  if (o.dead) {
    a.blend = 0.3;
    setState(a, 'sleep');
    a.phase += dt * 1.2;
  } else if (o.biting) {
    a.blend = 0.13;
    a.lungeK = o.lungeK === undefined ? 1 : o.lungeK;
    setState(a, 'lunge');
    a.phase += dt * 6;
  } else if (o.hit) {
    a.blend = 0.07;
    setState(a, 'hit');
  } else if (moving) {
    a.blend = o.alerted ? 0.16 : 0.22;
    setState(a, spd > 3.6 ? 'run' : 'walk');
    // 步频与实际速度挂钩，避免滑步
    const cyc = Math.min(15, 3.0 + spd * 2.05) * a.gait.freq;
    a.phase += dt * cyc;
  } else {
    a.blend = 0.3;
    setState(a, 'idle');
    a.phase += dt * 1.35;
  }

  const pose = stepAnimation(a, dt);

  // —— 头部朝向玩家（追捕时死死盯住） ——
  if (o.lookDir && o.alerted && !o.dead) {
    const want = Math.atan2(o.lookDir.x, o.lookDir.z) - (o.facing || 0);
    let d = want;
    while (d > Math.PI) d -= TAU;
    while (d < -Math.PI) d += TAU;
    const k = Math.min(1, dt * 5.5);
    a.lookYaw = (a.lookYaw || 0) + (Math.max(-0.7, Math.min(0.7, d)) - (a.lookYaw || 0)) * k;
    a.lookPitch = (a.lookPitch || 0) + ((o.lookPitch || 0) - (a.lookPitch || 0)) * k;
  } else {
    a.lookYaw = (a.lookYaw || 0) * (1 - Math.min(1, dt * 3));
    a.lookPitch = (a.lookPitch || 0) * (1 - Math.min(1, dt * 3));
  }
  pose.head[1] += a.lookYaw || 0;
  pose.neck[1] += (a.lookYaw || 0) * 0.4;
  pose.head[0] += a.lookPitch || 0;

  applyPose(v.parts, pose);

  if (o.dead) {
    // 向前扑倒：绕脚底旋转 90° 贴地，落地瞬间有一次挤压回弹
    const t = o.deadT || 0;
    const k = Math.min(1, t / 0.75);
    const e = k * k * (3 - 2 * k);
    v.pivot.rotation.x = e * 1.5;
    v.pivot.rotation.z = Math.sin(k * 11) * 0.09 * (1 - k);
    v.pivot.position.y = e * 0.30 + pose.bob * (1 - e);
    v.pivot.scale.set(1 + (1 - e) * 0.05, 1 - (1 - e) * 0.06, 1 + (1 - e) * 0.05);
    if (t < 0.06 && !a._landed) { a._landed = 1; impulse(a, 8); }
  } else {
    a._landed = 0;
    v.pivot.rotation.x = 0;
    v.pivot.position.y = pose.bob + pose.yOff;
    v.pivot.scale.set(pose.sxz, pose.sy, pose.sxz);
    // 撕咬时轻微侧倾，增加重量感
    const lean = o.biting ? -0.10 : (moving ? 0.03 : 0);
    v.pivot.rotation.z += (lean - v.pivot.rotation.z) * Math.min(1, dt * 9);
  }

  const step = a.stepFlag;
  a.stepFlag = 0;
  return { step };
}

// 供外部触发挤压冲量（落地 / 撕咬 / 受击）
export function punchSquash(v, amount) {
  const a = v && v.parts && v.parts.anim;
  if (a) impulse(a, amount);
}

export function resetVisualAnim(v) {
  if (v && v.parts) v.parts.anim = newAnimState();
}
