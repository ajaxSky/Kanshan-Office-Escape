// 建筑表面材质：Poly Haven 的 CC0 PBR 贴图（1K JPG）。
//   wall    → beige_wall_001   （乳胶漆墙面）
//   ceiling → ceiling_interior （天花抹灰）
// 载入失败时静默跳过，游戏继续使用 js/game.js / js/rooms.js 里的程序化兜底贴图。
//
// 用法：
//   await loadSurfaceTextures(THREE);          // 资源载入阶段
//   applySurfaceTextures(THREE, scene);        // 场景搭好之后一次性替换
// 场景里任何 material.userData.surface = 'wall' | 'ceiling' 的网格都会被替换。

const BASE = 'assets/textures/';

const SETS = {
  wall: {
    diff: 'beige_wall_001_diff_1k.jpg',
    nor: 'beige_wall_001_nor_gl_1k.jpg',
    rough: 'beige_wall_001_rough_1k.jpg',
    tile: 2.6,          // 每张贴图覆盖多少米
    tint: 0xffffff,     // 不额外压暗，冷色由灯光给（压暗会让墙在暗场里直接糊成黑块）
    roughness: 0.94,
  },
  ceiling: {
    diff: 'ceiling_interior_diff_1k.jpg',
    nor: 'ceiling_interior_nor_gl_1k.jpg',
    rough: 'ceiling_interior_rough_1k.jpg',
    tile: 3.2,
    tint: 0xffffff,
    roughness: 0.96,
  },
  // 地板：Poly Haven「Dirty Carpet」CC0 —— 脏地毯比程序化地砖更像真实办公楼，
  // 也压得住暗场（原来的地砖贴图偏亮，在曝光下会整片泛白）
  floor: {
    diff: 'dirty_carpet_diff_1k.jpg',
    nor: 'dirty_carpet_nor_gl_1k.jpg',
    rough: 'dirty_carpet_rough_1k.jpg',
    tile: 2.4,
    tint: 0xffffff,
    roughness: 0.92,
  },
};

const loaded = { wall: null, ceiling: null, floor: null };

function loadOne(THREE, file, srgb) {
  return new Promise(resolve => {
    new THREE.TextureLoader().load(BASE + file, t => {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.anisotropy = 8;
      resolve(t);
    }, undefined, () => resolve(null));
  });
}

export async function loadSurfaceTextures(THREE) {
  await Promise.all(Object.entries(SETS).map(async ([key, s]) => {
    const [diff, nor, rough] = await Promise.all([
      loadOne(THREE, s.diff, true),
      loadOne(THREE, s.nor, false),
      s.rough ? loadOne(THREE, s.rough, false) : Promise.resolve(null),
    ]);
    if (!diff) return;
    loaded[key] = { diff, nor, rough, tile: s.tile, tint: s.tint, roughness: s.roughness };
  }));
  return loaded;
}

export function applySurfaceTextures(THREE, scene) {
  const box = new THREE.Box3(), size = new THREE.Vector3();
  const jobs = [];
  scene.traverse(o => {
    if (!o.isMesh || !o.material) return;
    const list = Array.isArray(o.material) ? o.material : [o.material];
    list.forEach((m, i) => {
      const key = m.userData && m.userData.surface;
      if (key && loaded[key]) jobs.push([o, i, key]);
    });
  });
  for (const [mesh, idx, key] of jobs) {
    const set = loaded[key];
    box.setFromObject(mesh); box.getSize(size);
    const dims = [size.x, size.y, size.z].sort((a, b) => b - a);
    const ru = Math.max(1, Math.round(dims[0] / set.tile));
    const rv = Math.max(1, Math.round(Math.max(dims[1], 0.5) / set.tile));
    const clone = (t) => {
      if (!t) return null;
      const c = t.clone();
      c.wrapS = c.wrapT = THREE.RepeatWrapping;
      c.repeat.set(ru, rv);
      c.needsUpdate = true;
      return c;
    };
    const mat = new THREE.MeshStandardMaterial({
      map: clone(set.diff),
      normalMap: clone(set.nor),
      roughnessMap: clone(set.rough),
      color: set.tint,
      roughness: set.roughness,
      metalness: 0.03,
    });
    if (mat.normalMap) mat.normalScale.set(0.9, 0.9);
    mat.userData.surface = key;
    if (Array.isArray(mesh.material)) mesh.material[idx] = mat; else mesh.material = mat;
  }
}
