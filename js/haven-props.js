// Poly Haven 写实小件：盆栽 / 垃圾桶 / 笔记本 / 纸箱 / 文件夹 / 闹钟
//
// 素材：Poly Haven CC0（真实尺度，1K 贴图 glTF），见 assets/haven/LICENSES.txt。
// 摆放：一部分在固定位置（盆栽、垃圾桶、纸箱），一部分按桌子记录随机落在桌面上
//       （笔记本、文件夹、闹钟）——桌面已经有显示器/键盘/马克杯/文件，这里做补充。
// 加载失败时逐个跳过，不影响其它道具与游戏运行。
import { getBreakables } from './props.js';

const BASE = 'assets/haven/';

// scale 是"相对模型真实尺度的倍数"（游戏里家具整体放大到 1.85 倍，小件按需要单独调）
const MODELS = {
  plant:  { url: BASE + 'potted_plant_02/potted_plant_02.gltf', scale: 1.85 },
  bin:    { url: BASE + 'metal_trash_can/metal_trash_can.gltf', scale: 1.26, hide: /rust/i },
  laptop: { url: BASE + 'classic_laptop/classic_laptop.gltf', scale: 1.03 },
  box:    { url: BASE + 'cardboard_box_01/cardboard_box_01.gltf', scale: 1.85 },
  binder: { url: BASE + 'binder_notebook/binder_notebook.gltf', scale: 1.9 },
  clock:  { url: BASE + 'alarm_clock_01/alarm_clock_01.gltf', scale: 1.85 },
};

// 固定摆放：[key, x, z, ry]
const FLOOR_PLACEMENTS = [
  ['plant', -2.2, 4.3, 0.4],
  ['plant', 6.6, -5.4, -0.5],
  ['plant', -16.2, -6.6, 0.9],
  ['plant', 17.4, 4.6, 2.2],
  ['plant', -6.0, 14.2, -1.2],
  ['bin', 2.6, -5.6, 0.3],
  ['bin', -4.6, 6.2, -0.4],
  ['bin', -13.2, -9.4, 1.1],
  ['bin', 13.4, 8.8, -1.6],
  ['box', -17.8, 16.6, 0.5],
  ['box', -17.2, 17.4, 1.4],
  ['box', -7.6, -18.6, -0.7],
  ['box', 7.9, 17.8, 2.6],
  ['box', 17.5, -17.2, -1.9],
];

// 桌面小件：在若干张桌子上各摆一件（位置按桌子包围盒的局部坐标算）
const DESK_ITEMS = [
  { key: 'laptop', count: 4, ox: -0.30, oz: 0.28 },
  { key: 'binder', count: 3, ox: 0.26, oz: 0.06 },
  { key: 'clock', count: 2, ox: 0.10, oz: 0.30 },
];

const templates = {};
let loadedCount = 0;

function makeRng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

export async function loadHavenProps(THREE, GLTFLoaderClass) {
  if (!GLTFLoaderClass) return 0;
  const loader = new GLTFLoaderClass();
  const keys = Object.keys(MODELS);
  await Promise.all(keys.map(async k => {
    const def = MODELS[k];
    try {
      const gltf = await new Promise((res, rej) => loader.load(def.url, res, undefined, rej));
      const root = gltf.scene;
      if (def.hide) {
        const kill = [];
        root.traverse(o => { if (def.hide.test(o.name || '')) kill.push(o); });
        for (const o of kill) if (o.parent) o.parent.remove(o);
      }
      root.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(root);
      templates[k] = {
        scene: root,
        scale: def.scale,
        baseY: box.min.y,               // 落地对齐用（多数模型 baseY≈0）
        height: (box.max.y - box.min.y) * def.scale,
        width: Math.max(box.max.x - box.min.x, box.max.z - box.min.z) * def.scale,
      };
      loadedCount++;
    } catch (e) {
      console.warn('[Kanshan] Poly Haven 小件加载失败：' + k, e);
    }
  }));
  if (window.KANSHAN_DEBUG) console.log('[Kanshan] haven props loaded', loadedCount + '/' + keys.length);
  return loadedCount;
}

function instantiate(THREE, key) {
  const tpl = templates[key];
  if (!tpl) return null;
  const g = tpl.scene.clone(true);
  g.scale.setScalar(tpl.scale);
  g.traverse(o => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    o.userData.noSearch = true;
  });
  return g;
}

// 在地面/桌面上摆好所有小件；desks 是 game.js 的碰撞数组
export function buildHavenProps(THREE, scene, desks) {
  if (!loadedCount) return 0;
  const rng = makeRng(770915);
  let placed = 0;

  // 1) 固定位置（落地）
  for (const [key, x, z, ry] of FLOOR_PLACEMENTS) {
    const g = instantiate(THREE, key);
    if (!g) continue;
    const tpl = templates[key];
    g.position.set(x, -tpl.baseY * tpl.scale, z);
    g.rotation.y = ry;
    scene.add(g);
    // 占地较大的小件参与碰撞（盆栽 / 垃圾桶 / 纸箱），并标记 noSearch 避免被当成可搜刮家具
    const r = tpl.width * 0.34;
    desks.push({ x, z, w: r * 2, d: r * 2, hw: r, hd: r, mesh: g, top: tpl.height, noSearch: true });
    placed++;
  }

  // 2) 桌面小件：按桌子记录均匀挑选，落在桌面左/右侧空位
  const deskRecs = getBreakables().filter(r => r.key === 'desk' && typeof r.top === 'number');
  for (const item of DESK_ITEMS) {
    if (!templates[item.key] || !deskRecs.length) continue;
    const stride = Math.max(1, Math.floor(deskRecs.length / item.count));
    for (let i = 0, n = 0; i < deskRecs.length && n < item.count; i += stride, n++) {
      const rec = deskRecs[(i + Math.floor(rng() * stride)) % deskRecs.length];
      const g = instantiate(THREE, item.key);
      if (!g) break;
      const tpl = templates[item.key];
      const ry = rec.baseRotY || 0;
      const fx = Math.sin(ry), fz = Math.cos(ry), rx = Math.cos(ry), rz = -Math.sin(ry);
      const w = rec.radius * 2;         // 桌面近似宽度
      g.position.set(
        rec.object.position.x + rec.ox + rx * item.ox * w + fx * (item.oz - 0.3) * w,
        rec.top + 0.01,
        rec.object.position.z + rec.oz + rz * item.ox * w + fz * (item.oz - 0.3) * w
      );
      g.rotation.y = ry + (rng() - 0.5) * 0.5;
      // 桌面小件必须跟随桌子：桌子被掀飞/击碎时，独立挂在 scene 下会留下悬空的笔记本。
      // attach 保持当前世界坐标不变，同时把它变成桌子子对象；桌子移除或重开恢复都会自动联动。
      if (rec.object) rec.object.attach(g);
      else scene.add(g);
      placed++;
    }
  }

  window.__HAVEN_PLACED__ = placed;
  if (window.KANSHAN_DEBUG) console.log('[Kanshan] haven props placed:', placed);
  return placed;
}
