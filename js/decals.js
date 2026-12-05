// 场景贴花层：墙面/天花板污渍、地面血泊升级、墙面血喷溅、警戒带与检疫告示。
//
// 素材（全部 CC0，见 assets/decals/LICENSES.txt）：
//   ambientCG「Leaking」系列水渍贴花（512 RGBA，自带 alpha）
//   OpenGameArt「Blood splat / Blood Splatter」血迹
// 警戒带与告示为程序化 Canvas 绘制。
//
// 所有贴图加载失败时静默降级：污渍/警戒带整体跳过，
// 血泊退回 game.js 里的程序化 Canvas 血迹，游戏不受影响。
import { ROOM_DOORS } from './rooms.js';

const BASE = 'assets/decals/';
const GRIME_FILES = ['grime_leak_01.png', 'grime_leak_02.png', 'grime_leak_03.png'];
const POOL_FILE = 'blood_pool_01.png';
const SPRAY_FILE = 'blood_spray_01.png';

const tex = { grime: [], pool: null, spray: null };
let loaded = false;

function loadOne(THREE, file) {
  return new Promise(resolve => {
    new THREE.TextureLoader().load(BASE + file, t => {
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 8;
      resolve(t);
    }, undefined, () => resolve(null));
  });
}

export async function loadDecalTextures(THREE) {
  const out = await Promise.all([
    ...GRIME_FILES.map(f => loadOne(THREE, f)),
    loadOne(THREE, POOL_FILE),
    loadOne(THREE, SPRAY_FILE),
  ]);
  tex.grime = out.slice(0, GRIME_FILES.length).filter(Boolean);
  tex.pool = out[GRIME_FILES.length];
  tex.spray = out[GRIME_FILES.length + 1];
  loaded = tex.grime.length > 0;
  return { grime: tex.grime.length, blood: tex.pool && tex.spray ? 2 : 0 };
}

export function getDecalTexture(kind) {
  return tex[kind] || null;
}

// 确定性随机（与 props.js 的做法一致，保证每次进游戏布局一致）
function makeRng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

// 可摆放的墙面：外墙内侧面 + 房间隔墙两侧 + 横墙两侧。
// 坐标与 rooms.js / game.js 的墙体一致（外墙是 y=3 的平面，隔墙是 0.5 厚的盒子）。
// 每段记录：中心点、面法线（朝房间内）、沿墙方向单位向量、可用长度。
// 门洞都在墙段端点之外（rooms.js 的墙段本身就不跨门洞），无需避让。
const WALL_FACES = [
  // 外墙（平面墙，内侧面在 z=±25 / x=±25，贴花沿法线内缩 0.02）
  { cx: 0, cz: -24.96, nx: 0, nz: 1, ux: 1, uz: 0, len: 49 },
  { cx: 0, cz: 24.96, nx: 0, nz: -1, ux: 1, uz: 0, len: 49 },
  { cx: -24.96, cz: 0, nx: 1, nz: 0, ux: 0, uz: 1, len: 49 },
  { cx: 24.96, cz: 0, nx: -1, nz: 0, ux: 0, uz: 1, len: 49 },
  // 隔墙 x=±8.5（盒子厚 0.5 → 两侧面在 x±0.27），上下两段
  ...[-8.5, 8.5].flatMap(x => [
    { px: x + 0.27, nx: 1 }, { px: x - 0.27, nx: -1 },
  ].flatMap(f => [-14.5, 14.5].map(cz => ({
    cx: f.px, cz, nx: f.nx, nz: 0, ux: 0, uz: 1, len: 19.4,
  })))),
  // 横墙 z=0（盒厚 0.5 → 两侧面 z=±0.27），左右四段
  ...[-1, 1].flatMap(side => [
    { cx: -20.25, len: 8.0 }, { cx: -8.25, len: 7.0 },
    { cx: 8.25, len: 7.0 }, { cx: 20.25, len: 8.0 },
  ].map(seg => ({ cx: seg.cx, cz: side * 0.27, nx: 0, nz: side, ux: 1, uz: 0, len: seg.len }))),
];

function decalMaterial(THREE, map, opacity, tint) {
  return new THREE.MeshStandardMaterial({
    map, transparent: true, opacity,
    color: tint || 0xffffff,
    roughness: 0.92, metalness: 0,
    depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    side: THREE.DoubleSide,
  });
}

// —— 墙面与天花板污渍：贴花平面贴着墙面，带确定性随机布局 ——
// 全部贴花按各自使用的贴图烘焙成 3 个合并网格（每张贴花的透明度/色调存进顶点色 RGBA），
// 视觉与逐张摆放一致，但绘制调用从 40+ 降到 3。
export function buildWallGrime(THREE, scene) {
  if (!loaded || !tex.grime.length) return 0;
  const rng = makeRng(20261125);
  const geo = new THREE.PlaneGeometry(1, 1);
  let placed = 0;

  const buckets = tex.grime.map(() => ({ pos: [], nor: [], uv: [], col: [], idx: [], vOff: 0 }));
  const tmp = new THREE.Object3D();
  const v = new THREE.Vector3(), nrm = new THREE.Vector3(), tint = new THREE.Color();
  const pg = geo.attributes.position, pn = geo.attributes.normal, pu = geo.attributes.uv, pi = geo.index.array;
  const bake = (texIdx, alpha, rgb) => {
    const b = buckets[texIdx];
    tint.set(rgb === undefined ? 0xffffff : rgb);
    for (let k = 0; k < pg.count; k++) {
      v.fromBufferAttribute(pg, k).applyMatrix4(tmp.matrix);
      b.pos.push(v.x, v.y, v.z);
      nrm.fromBufferAttribute(pn, k).transformDirection(tmp.matrix);
      b.nor.push(nrm.x, nrm.y, nrm.z);
      b.uv.push(pu.getX(k), pu.getY(k));
      b.col.push(tint.r, tint.g, tint.b, alpha);
    }
    for (let k = 0; k < pi.length; k++) b.idx.push(b.vOff + pi[k]);
    b.vOff += pg.count;
  };
  const put = (face, u, y, size, opacity) => {
    const texIdx = Math.floor(rng() * tex.grime.length);
    tmp.position.set(face.cx + face.ux * u + face.nx * 0.02, y, face.cz + face.uz * u + face.nz * 0.02);
    tmp.scale.set(size, size, 1);
    tmp.rotation.set(0, Math.atan2(face.nx, face.nz), 0);
    tmp.rotateZ((rng() - 0.5) * 0.36);   // 只做小幅旋转，保持水渍"向下淌"的方向感
    tmp.updateMatrix();
    bake(texIdx, opacity);
    placed++;
  };

  // 墙面：每段 2 张，集中在 0.35~2.8 米高度带（渗漏痕迹沿墙向下淌）
  for (const face of WALL_FACES) {
    const half = face.len / 2 - 1.0;
    for (let i = 0; i < 2; i++) {
      const u = (rng() - 0.5) * 2 * half;
      const y = 0.35 + rng() * 2.4;
      const size = 1.3 + rng() * 1.9;
      put(face, u, y, size, 0.38 + rng() * 0.3);
    }
  }

  // 天花板渗漏：四处，正对下方
  const ceilTexIdx = Math.floor(rng() * tex.grime.length);
  for (const [x, z, s] of [[-6.5, -8.5, 3.4], [7, 9, 2.6], [-15, 6, 2.8], [16, -7, 3.0]]) {
    tmp.position.set(x, 5.985, z);
    tmp.scale.set(s, s, 1);
    tmp.rotation.set(Math.PI / 2, 0, rng() * 6.2832);
    tmp.updateMatrix();
    bake(ceilTexIdx, 0.55, 0xd8d2c4);
    placed++;
  }

  for (let i = 0; i < buckets.length; i++) {
    const b = buckets[i];
    if (!b.vOff) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(b.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(b.col, 4));   // itemSize=4 → 顶点 alpha
    g.setIndex(b.idx);
    const mat = new THREE.MeshStandardMaterial({
      map: tex.grime[i], transparent: true, vertexColors: true,
      roughness: 0.92, metalness: 0, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      side: THREE.DoubleSide,
    });
    const m = new THREE.Mesh(g, mat);
    m.renderOrder = 1;
    scene.add(m);
  }
  return placed;
}

// —— 警戒带与检疫告示：隔离区氛围 ——
function tapeTexture(THREE) {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 96;
  const x = c.getContext('2d');
  // 黄黑斜纹
  x.fillStyle = '#d8a712';
  x.fillRect(0, 0, 512, 96);
  x.save();
  x.translate(0, 0);
  for (let i = -2; i < 16; i++) {
    x.fillStyle = '#141414';
    x.beginPath();
    x.moveTo(i * 64, 0);
    x.lineTo(i * 64 + 34, 0);
    x.lineTo(i * 64 + 34 - 96, 96);
    x.lineTo(i * 64 - 96, 96);
    x.closePath();
    x.fill();
  }
  x.restore();
  // 磨损：划痕与污渍
  for (let i = 0; i < 46; i++) {
    x.fillStyle = 'rgba(40,32,10,' + (0.08 + Math.random() * 0.2).toFixed(2) + ')';
    const gx = Math.random() * 512, gy = Math.random() * 96;
    x.fillRect(gx, gy, 2 + Math.random() * 26, 1 + Math.random() * 3);
  }
  for (let i = 0; i < 12; i++) {
    x.fillStyle = 'rgba(210,190,120,' + (0.1 + Math.random() * 0.18).toFixed(2) + ')';
    const gx = Math.random() * 512, gy = Math.random() * 96;
    x.beginPath(); x.arc(gx, gy, 3 + Math.random() * 9, 0, 6.2832); x.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  return t;
}

function posterTexture(THREE) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 340;
  const x = c.getContext('2d');
  // 泛黄纸张
  const g = x.createLinearGradient(0, 0, 0, 340);
  g.addColorStop(0, '#d9d2bc'); g.addColorStop(1, '#b7ad92');
  x.fillStyle = g; x.fillRect(0, 0, 256, 340);
  for (let i = 0; i < 260; i++) {
    x.fillStyle = 'rgba(90,76,50,' + (Math.random() * 0.1).toFixed(2) + ')';
    x.fillRect(Math.random() * 256, Math.random() * 340, 2, 1 + Math.random() * 2);
  }
  // 顶部红色警示条
  x.fillStyle = '#a02a22'; x.fillRect(0, 0, 256, 56);
  x.fillStyle = '#f2e8d8';
  x.font = 'bold 30px "Microsoft YaHei", sans-serif';
  x.textAlign = 'center';
  x.fillText('检 疫 通 报', 128, 40);
  // 三角警示
  x.fillStyle = '#a02a22';
  x.beginPath();
  x.moveTo(128, 78); x.lineTo(166, 148); x.lineTo(90, 148); x.closePath(); x.fill();
  x.fillStyle = '#f2e8d8'; x.font = 'bold 44px sans-serif';
  x.fillText('!', 128, 142);
  // 正文横线（模拟文字，远看是布告）
  x.fillStyle = 'rgba(50,44,34,0.78)';
  const lines = [178, 196, 214, 232, 250];
  for (let i = 0; i < lines.length; i++) {
    const w = 150 + Math.sin(i * 2.3) * 34;
    x.fillRect(128 - w / 2, lines[i], w, 7);
  }
  x.font = 'bold 17px "Microsoft YaHei", sans-serif';
  x.fillText('本层已封锁 · 禁止通行', 128, 288);
  // 底部条码
  x.fillStyle = '#2a2620';
  for (let bx = 40; bx < 216;) {
    const bw = 1 + Math.random() * 4;
    x.fillRect(bx, 306, bw, 22);
    bx += bw + 1 + Math.random() * 3;
  }
  // 四角胶带
  x.fillStyle = 'rgba(216,190,120,0.85)';
  for (const [cx, cy, rot] of [[20, 20, 0.7], [236, 20, -0.7], [20, 320, -0.7], [236, 320, 0.7]]) {
    x.save(); x.translate(cx, cy); x.rotate(rot);
    x.fillRect(-26, -9, 52, 18);
    x.restore();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function buildHazardTape(THREE, scene) {
  const rng = makeRng(97531);
  let placed = 0;
  // 警戒带：贴在门洞上（ROOM_DOORS 里 w=4 的是单开门，w=9 的是中央通道）
  const tapeMat = new THREE.MeshStandardMaterial({
    map: tapeTexture(THREE), transparent: true, opacity: 0.94,
    roughness: 0.85, side: THREE.DoubleSide, depthWrite: false,
  });
  const belts = [];
  for (const d of ROOM_DOORS) {
    const isDoor = Math.max(d.w, d.d) === 4;
    const isCentral = Math.max(d.w, d.d) === 9 && Math.abs(d.x) < 0.5;
    if (!isDoor && !isCentral) continue;
    const horizontal = d.w >= d.d;              // 门洞沿 x 方向
    const span = Math.max(d.w, d.d) - 0.35;
    const defs = isDoor
      ? [{ y: 1.18, tilt: 0.16 }, { y: 0.94, tilt: -0.2 }]     // 单开门：交叉两条
      : [{ y: 1.12, tilt: 0.05 }];                              // 中央通道：一条长带
    for (const def of defs) {
      const g = new THREE.PlaneGeometry(span, 0.26, 12, 1);
      // 中段下垂
      const pos = g.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const t = Math.abs(pos.getX(i) / (span / 2));
        pos.setY(i, pos.getY(i) - Math.sin(t * Math.PI) * (isCentral ? 0.34 : 0.1) - rng() * 0.012);
      }
      g.computeVertexNormals();
      const m = new THREE.Mesh(g, tapeMat);
      if (horizontal) {
        m.position.set(d.x, def.y, d.z);
        m.rotation.y = 0;
        m.rotation.z = def.tilt;
      } else {
        m.position.set(d.x, def.y, d.z);
        m.rotation.y = Math.PI / 2;
        m.rotation.z = def.tilt;
      }
      m.renderOrder = 2;
      scene.add(m);
      belts.push(m);
      placed++;
    }
  }

  // 检疫告示：三张，贴在门洞附近的墙上
  const posterMat = new THREE.MeshStandardMaterial({
    map: posterTexture(THREE), roughness: 0.94,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  const posters = [
    { x: -8.22, y: 1.72, z: -6.4, ry: Math.PI / 2 },
    { x: 8.22, y: 1.66, z: 7.2, ry: -Math.PI / 2 },
    { x: -3.2, y: 1.78, z: 0.28, ry: 0 },
  ];
  const pgeo = new THREE.PlaneGeometry(0.64, 0.85);
  for (const p of posters) {
    const m = new THREE.Mesh(pgeo, posterMat);
    m.position.set(p.x, p.y, p.z);
    m.rotation.y = p.ry;
    m.rotation.z = (rng() - 0.5) * 0.06;
    m.renderOrder = 2;
    scene.add(m);
    placed++;
  }
  return placed;
}

// —— 墙面血喷溅：击杀时沿飞溅方向找最近的墙面喷上去（对象池，循环复用） ——
export function createWallBlood(THREE, scene, raycast) {
  if (!tex.spray) return null;
  const MAX = 10;
  const pool = [];
  const geo = new THREE.PlaneGeometry(1, 1);
  const rng = makeRng(5150);

  function place(point, normal, size) {
    let m;
    if (pool.length >= MAX) m = pool.shift();
    else {
      m = new THREE.Mesh(geo, decalMaterial(THREE, tex.spray, 0.88, 0xffffff));
      m.renderOrder = 3;
      scene.add(m);
    }
    m.material.opacity = 0.72 + rng() * 0.2;
    const s = size || (1.3 + rng() * 1.0);
    m.scale.set(s, s, 1);
    m.position.set(point.x + normal.x * 0.014, point.y + normal.y * 0.014, point.z + normal.z * 0.014);
    m.lookAt(point.x + normal.x, point.y + normal.y, point.z + normal.z);
    m.rotateZ(rng() * 6.2832);
    m.visible = true;
    pool.push(m);
  }

  return {
    // 从击杀点沿飞溅方向（可带扰动）找 3.4 米内的墙面
    spray(x, y, z, dirX, dirZ, power) {
      const base = Math.atan2(dirX || 0.001, dirZ || 1);
      const tries = [0, 0.5, -0.5, 1.1, -1.1, 2.2];
      let hits = 0;
      for (const off of tries) {
        if (hits >= 2) break;
        const a = base + off + (rng() - 0.5) * 0.2;
        const hit = raycast(x, y, z, Math.sin(a), (rng() - 0.5) * 0.25, Math.cos(a), 3.4);
        if (hit && Math.abs(hit.normal.y) < 0.55) {   // 只喷竖直墙面
          place(hit.point, hit.normal, (1.2 + rng() * 0.9) * (power || 1));
          hits++;
        }
      }
    },
    clear() {
      for (const m of pool) m.visible = false;
      pool.length = 0;
    },
  };
}
