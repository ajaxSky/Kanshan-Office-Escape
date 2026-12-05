// CC0 高精度道具替换模块：用 3DAssets.dev 的写实办公道具替换程序化桌椅、灯具、柜子。
// 所有道具已下载到 assets/props/，许可证 CC0 1.0，可商用无需署名。
// 本模块同时负责登记「可破坏家具」：桌椅柜等带血量，被近战/子弹打够伤害即碎裂成碎块。
let THREE = null;
let loaded = false;
let loading = false;
const templates = {};

const FILES = {
  desk:        'f38795_Desk_Writing.glb',
  chair:       'f38786_Desk_Task_Chair.glb',
  table6:      'f38791_Dining_Table_6_Seat.glb',
  tableRound:  'f38792_Dining_Table_Round_4seat.glb',
  deskLamp:    'f38798_Desk_Lamp_Task.glb',
  wardrobe:    'f38805_Wardrobe_2_Door.glb',
  drawers:     'f38806_Chest_Of_Drawers_6.glb',
  bookcase:    'f38810_Bookcase_5_Shelf.glb',
  reception:   'p26133_Curved_reception_desk.glb',
  sofa:        'p26142_Visitor_sofa_two_seat.glb',
  armchair:    'p26144_Lobby_armchair.glb',
  wallPanel:   'p26165_Corridor_wall_module_1_2_m.glb',
  railing:     'p26166_Stair_balustrade_module_1_2_m.glb',
  door:        'p26167_Corridor_door_module_with_leaf.glb',
  ceilLight:   'p26170_Corridor_ceiling_module_with_lighting.glb',
  basin:       'p26181_Single_basin_vanity_unit.glb',
  kitchenette: 'p26212_Staff_kitchenette_run.glb',
  cupboard:    'p26213_Kitchenette_wall_cupboard_600_mm.glb',
  teaIsland:   'p26214_Tea_point_island.glb',
  water:       'p26218_Bottled_water_dispenser.glb',
  canteenTbl:  'p26222_Canteen_table_six_seat.glb',
  bench:       'p26229_Canteen_bench.glb',
  stackChair:  'p26231_Canteen_stacking_chair.glb',
  highTable:   'p26242_Breakout_high_table.glb',
  coffee:      'p26244_Bean_to_cup_coffee_point.glb',
  lockers:     'p26251_Staff_locker_bank_six_door.glb',
  wasteBin:    'p26275_Confidential_waste_console.glb',
  printer:     'p26288_Large_format_printer.glb',
  clock:       'p26312_Wall_clock.glb',
  raft:        'p26313_Acoustic_ceiling_raft.glb',
  exitLight:   'p26325_Suspended_exit_light_box.glb',
};

// 全局道具放大系数（与镜头拉近配合，让家具/人物在画面里更有存在感）
const PROP_SCALE = 1.85;
const BASE_SCALE = 1.75;
const S = PROP_SCALE / BASE_SCALE;   // 桌椅贴靠间距随之放大，避免穿插

// 可破坏道具的材质属性：血量 / 碎片主色 / 粉尘色 / 中文名
export const BREAK_MAT = {
  wood:  { hp: 55, color: 0x8a6a45, dust: 0xb08c5a, label: '木质家具' },
  metal: { hp: 85, color: 0x9aa4ad, dust: 0xc8d2da, label: '金属家具' },
  soft:  { hp: 45, color: 0x50505a, dust: 0x8a8a94, label: '软包家具' },
  glass: { hp: 25, color: 0xbfe6ff, dust: 0xdff2ff, label: '玻璃家具' },
};

// 哪些道具可被打碎，以及它算什么材质
const BREAK_KIND = {
  desk: 'wood', chair: 'metal', table6: 'wood', tableRound: 'wood', deskLamp: 'metal',
  drawers: 'wood', bookcase: 'wood', cupboard: 'wood', stackChair: 'metal',
  highTable: 'wood', bench: 'wood', armchair: 'soft', sofa: 'soft', wasteBin: 'metal',
  lockers: 'metal', water: 'metal', coffee: 'metal', printer: 'metal',
  kitchenette: 'wood', wardrobe: 'wood', canteenTbl: 'wood', reception: 'wood',
  basin: 'glass', railing: 'metal',
};

const breakables = [];
let sceneRef = null;
let desksRef = null;
let deskMeshesRef = null;

export function getBreakables() { return breakables; }

// 重开一局：把所有被打碎的家具放回原位
export function restoreBreakables() {
  for (const rec of breakables) {
    if (!rec.broken) continue;
    rec.broken = false;
    rec.hp = rec.maxHp;
    rec.hitFlash = 0;
    rec.object.visible = true;
    rec.object.position.copy(rec.basePos);
    rec.object.rotation.set(0, rec.baseRotY, 0);
    rec.object.scale.copy(rec.baseScale);
    if (rec.clutter) rec.clutter.visible = true;
    if (!rec.object.parent && sceneRef) sceneRef.add(rec.object);
    if (rec.entry) {
      rec.entry.x = rec.entryBase.x; rec.entry.z = rec.entryBase.z;
      rec.entry.dead = false;
      if (desksRef && desksRef.indexOf(rec.entry) < 0) desksRef.push(rec.entry);
    }
    if (deskMeshesRef) {
      for (const m of rec.meshes) if (deskMeshesRef.indexOf(m) < 0) deskMeshesRef.push(m);
    }
  }
}

export async function loadDetailedProps(three, GLTFLoaderClass) {
  if (loading || loaded) return;
  loading = true;
  THREE = three;
  if (!GLTFLoaderClass) { loading = false; return; }
  const loader = new GLTFLoaderClass();
  const keys = Object.keys(FILES);
  await Promise.all(keys.map(async k => {
    try {
      const url = new URL('../assets/props/' + FILES[k], import.meta.url).href;
      const gltf = await new Promise((res, rej) => loader.load(url, res, undefined, rej));
      const root = gltf.scene;
      root.updateMatrixWorld(true);
      templates[k] = root;
    } catch (e) {
      console.warn('[Kanshan] 道具加载失败：' + FILES[k], e);
    }
  }));
  loaded = true;
  loading = false;
  const ok = Object.keys(templates).length;
  window.__PROPS_LOADED__ = ok;
  if (window.KANSHAN_DEBUG) console.log('[Kanshan] CC0 props loaded', ok + '/' + keys.length);
}

function sampleColor(rec) {
  for (const m of rec.meshes) {
    const mat = Array.isArray(m.material) ? m.material[0] : m.material;
    if (mat && mat.color) return mat.color.getHex();
  }
  return BREAK_MAT[rec.kind].color;
}

function addProp(key, scene, desks, deskMeshes, opt) {
  const tpl = templates[key];
  if (!tpl) return null;
  const o = tpl.clone(true);
  const s = (opt.scale || 1) * PROP_SCALE;
  o.scale.setScalar(s);
  o.position.set(opt.x, opt.y || 0, opt.z);
  o.rotation.y = opt.ry || 0;

  const kind = BREAK_KIND[key];
  const rec = kind ? {
    key, kind, hp: BREAK_MAT[kind].hp, maxHp: BREAK_MAT[kind].hp,
    object: o, meshes: [], entry: null, entryBase: null, broken: false, hitFlash: 0,
    basePos: o.position.clone(), baseScale: o.scale.clone(), baseRotY: opt.ry || 0,
    ox: 0, oz: 0, radius: 1, top: 1, height: 1,
  } : null;

  o.traverse(m => {
    if (!m.isMesh) return;
    // 投影：家具落地才有"重量"。保持默认视锥剔除：50×50 的场景 + 越肩机位下
    // 大半家具根本不在画面里，此前 frustumCulled=false 强制每帧全部提交，
    // 老机器上帧耗时的大头正是这上千次绘制调用的 CPU 提交开销。
    m.castShadow = true; m.receiveShadow = true;
    if (m.material) { m.material = m.material.clone(); m.material.side = THREE.DoubleSide; }
    if (deskMeshes) deskMeshes.push(m);
    if (rec) { m.userData.breakable = rec; rec.meshes.push(m); }
  });
  scene.add(o);
  if (rec) o.userData.breakableRec = rec;   // 桌面陈设要挂到这条记录上，家具碎裂时一并收起

  if (rec) {
    const bb = new THREE.Box3().setFromObject(o);
    const c = bb.getCenter(new THREE.Vector3());
    const sz = bb.getSize(new THREE.Vector3());
    rec.ox = c.x - o.position.x;
    rec.oz = c.z - o.position.z;
    rec.radius = Math.max(0.25, Math.max(sz.x, sz.z) * 0.5);
    rec.top = bb.max.y;
    rec.height = Math.max(0.2, sz.y);
    rec.color = sampleColor(rec);
    breakables.push(rec);
  }

  if (opt.collide && desks) {
    const bb = new THREE.Box3().setFromObject(o);
    const sz = bb.getSize(new THREE.Vector3());
    const c = bb.getCenter(new THREE.Vector3());
    const w = Math.max(0.2, sz.x), d = Math.max(0.2, sz.z);
    const col = { x: c.x, z: c.z, w, d, hw: w / 2, hd: d / 2, top: bb.max.y, ry: opt.ry || 0, mesh: o, object: o,
      pushable: !!opt.pushable };
    if (rec) {
      rec.entry = col; col.breakable = rec;
      rec.entryBase = { x: c.x, z: c.z };
    }
    desks.push(col);
  }
  return o;
}

// ================= 桌面陈设 =================
// CC0 桌子本身是空桌面（程序化的 generateDesks 已不再被调用），整排空桌让办公室像样板间。
// 这里按桌子自身的包围盒补上显示器 / 键盘 / 鼠标 / 马克杯 / 文件，朝向桌子正面（椅子那侧）。
let _clutter = null;

// 屏幕贴图：三种"正在办公"的画面（表格 / 代码 / 图表），带自发光，暗场里像真亮着的显示器
function screenTexture(variant) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 160;
  const x = c.getContext('2d');
  x.fillStyle = '#0d1016'; x.fillRect(0, 0, 256, 160);
  if (variant === 0) {
    x.fillStyle = '#151a22'; x.fillRect(0, 0, 256, 14);
    x.strokeStyle = 'rgba(120,160,200,0.25)'; x.lineWidth = 1;
    for (let i = 0; i <= 10; i++) { x.beginPath(); x.moveTo(16 + i * 22, 22); x.lineTo(16 + i * 22, 150); x.stroke(); }
    for (let j = 0; j <= 8; j++) { x.beginPath(); x.moveTo(16, 22 + j * 16); x.lineTo(236, 22 + j * 16); x.stroke(); }
    for (let k = 0; k < 34; k++) {
      const col = Math.floor(Math.random() * 10), row = Math.floor(Math.random() * 8);
      x.fillStyle = ['#8fd3ff', '#ffd98f', '#9be89b', '#ff9c9c'][Math.floor(Math.random() * 4)];
      x.globalAlpha = 0.5 + Math.random() * 0.4;
      x.fillRect(18 + col * 22, 24 + row * 16, 6 + Math.random() * 14, 6);
    }
    x.globalAlpha = 1;
  } else if (variant === 1) {
    const cols = ['#7fd4ff', '#ffd479', '#9df0a8', '#ff8f8f', '#c9a6ff'];
    for (let i = 0; i < 22; i++) {
      x.fillStyle = cols[Math.floor(Math.random() * cols.length)];
      x.globalAlpha = 0.45 + Math.random() * 0.45;
      x.fillRect(12 + Math.floor(Math.random() * 3) * 14, 10 + i * 6.6, 30 + Math.random() * 150, 3);
    }
    x.globalAlpha = 1;
  } else {
    x.fillStyle = '#151a22'; x.fillRect(0, 0, 256, 16);
    x.fillStyle = '#9fd8ff'; x.font = 'bold 10px monospace'; x.fillText('Q3 复盘', 8, 11);
    for (let i = 0; i < 9; i++) {
      const h = 20 + Math.random() * 95;
      x.fillStyle = i % 2 ? '#5aa9e6' : '#e6b45a';
      x.globalAlpha = 0.85;
      x.fillRect(20 + i * 25, 145 - h, 16, h);
    }
    x.globalAlpha = 1;
    x.strokeStyle = 'rgba(255,255,255,0.18)'; x.beginPath(); x.moveTo(12, 145); x.lineTo(248, 145); x.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function clutterAssets() {
  if (_clutter) return _clutter;
  const bezel = new THREE.MeshStandardMaterial({ color: 0x15171c, roughness: 0.5, metalness: 0.35 });
  const keys = new THREE.MeshStandardMaterial({ color: 0x1c1e24, roughness: 0.78, metalness: 0.1 });
  const shell = new THREE.MeshStandardMaterial({ color: 0x2a2d33, roughness: 0.62, metalness: 0.2 });
  const paper = new THREE.MeshStandardMaterial({ color: 0xf1efe6, roughness: 0.92, side: THREE.DoubleSide });
  const screens = [0, 1, 2].map(v => {
    const t = screenTexture(v);
    return new THREE.MeshStandardMaterial({
      map: t, emissive: 0xffffff, emissiveMap: t, emissiveIntensity: 0.4,
      roughness: 0.26, metalness: 0.05, side: THREE.DoubleSide,
    });
  });
  _clutter = {
    bezel, keys, shell, paper, screens,
    standGeo: new THREE.BoxGeometry(0.28, 0.025, 0.17),
    neckGeo: new THREE.BoxGeometry(0.05, 0.2, 0.05),
    shellGeo: new THREE.BoxGeometry(0.72, 0.44, 0.035),
    screenGeo: new THREE.PlaneGeometry(0.68, 0.4),
    kbDeckGeo: new THREE.BoxGeometry(0.52, 0.022, 0.17),
    kbKeyGeo: new THREE.BoxGeometry(0.48, 0.014, 0.13),
    mouseGeo: new THREE.BoxGeometry(0.075, 0.028, 0.11),
    mugGeo: new THREE.CylinderGeometry(0.045, 0.04, 0.115, 12),
    paperGeo: new THREE.PlaneGeometry(0.21, 0.29),
  };
  return _clutter;
}

function addDeskClutter(scene, deskMeshes, deskObj, ry, rng, rec) {
  const A = clutterAssets();
  const bb = new THREE.Box3().setFromObject(deskObj);
  const c = bb.getCenter(new THREE.Vector3());
  const sz = bb.getSize(new THREE.Vector3());
  const fx = Math.sin(ry), fz = Math.cos(ry);     // 桌子正面（椅子那侧）
  const rx = Math.cos(ry), rz = -Math.sin(ry);    // 桌子右侧
  const depth = Math.abs(fx) * sz.x + Math.abs(fz) * sz.z;
  const width = Math.abs(fz) * sz.x + Math.abs(fx) * sz.z;
  const top = bb.max.y;

  const group = new THREE.Group();
  const put = (mesh, ox, oy, oz, rotY) => {
    mesh.position.set(c.x + rx * ox + fx * oz, top + oy, c.z + rz * ox + fz * oz);
    if (rotY !== undefined) mesh.rotation.y = rotY;
    group.add(mesh);
    deskMeshes.push(mesh);
    return mesh;
  };
  const mk = (geo, mat) => new THREE.Mesh(geo, mat);

  // 显示器：屏面朝椅子，放在桌面远端
  const back = -depth * 0.30;
  put(mk(A.standGeo, A.bezel), 0, 0.014, back, ry);
  put(mk(A.neckGeo, A.bezel), 0, 0.12, back, ry);
  const shell = put(mk(A.shellGeo, A.shell), 0, 0.44, back, ry);
  const screen = put(mk(A.screenGeo, A.screens[Math.floor(rng() * A.screens.length)]), 0, 0.44, back + 0.02, ry);
  shell.castShadow = true; screen.castShadow = false;

  // 键盘 / 鼠标：显示器与椅子之间
  const kbZ = back + depth * 0.34;
  put(mk(A.kbDeckGeo, A.shell), 0, 0.011, kbZ, ry);
  put(mk(A.kbKeyGeo, A.keys), 0, 0.026, kbZ, ry);
  put(mk(A.mouseGeo, A.keys), width * 0.20, 0.014, kbZ - 0.02, ry + (rng() - 0.5) * 0.4);

  // 马克杯 / 文件
  if (rng() < 0.75) put(mk(A.mugGeo, A.shell), -width * 0.28, 0.058, back + depth * 0.12, 0);
  const sheets = 1 + Math.floor(rng() * 2);
  for (let i = 0; i < sheets; i++) {
    const p = put(mk(A.paperGeo, A.paper), (rng() - 0.5) * width * 0.5, 0.004 + i * 0.004, back + depth * 0.42, ry);
    p.rotation.z = (rng() - 0.5) * 0.7;
    p.rotation.x = -Math.PI / 2;
    p.castShadow = false;
  }

  group.traverse(o => { if (o.isMesh) { o.receiveShadow = true; o.userData.noSearch = true; } });
  scene.add(group);
  // 挂到桌子的可破坏记录上：桌子被打碎时陈设要一起消失，重开局再一起复原
  if (rec) {
    rec.clutter = group;
    for (const m of group.children) if (m.isMesh) rec.meshes.push(m);
  }
  return group;
}

function deskCluster(x, z, ry, scene, desks, deskMeshes, rng) {
  const deskObj = addProp('desk', scene, desks, deskMeshes, { x, z, ry, scale: 1.15, collide: true });
  if (deskObj) addDeskClutter(scene, deskMeshes, deskObj, ry, rng, deskObj.userData.breakableRec);
  const chairX = x + Math.sin(ry) * 0.85 * S;
  const chairZ = z + Math.cos(ry) * 0.85 * S;
  addProp('chair', scene, desks, deskMeshes, { x: chairX, z: chairZ, ry: ry + Math.PI, scale: 1.15, collide: true, pushable: true });
  if (rng() < 0.7) {
    addProp('deskLamp', scene, desks, deskMeshes, {
      x: x + Math.sin(ry) * -0.45 + Math.cos(ry) * 0.5,
      z: z + Math.cos(ry) * -0.45 - Math.sin(ry) * 0.5,
      ry, scale: 1.05,
    });
  }
}

export function buildDetailedProps(scene, desks, deskMeshes) {
  if (!loaded) return;
  sceneRef = scene; desksRef = desks; deskMeshesRef = deskMeshes;
  let seed = 20261120;
  const rng = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

  // 六个房间：每个房间 2 组工位 + 储物家具
  const rooms = [
    { x: -16.5, z: -12, kind: 'meeting' },
    { x: -16.5, z: 12, kind: 'archive' },
    { x: 0, z: -12, kind: 'work' },
    { x: 0, z: 12, kind: 'tea' },
    { x: 16.5, z: -12, kind: 'hr' },
    { x: 16.5, z: 12, kind: 'boss' },
  ];
  const dx = 3.2 * S;
  for (const r of rooms) {
    deskCluster(r.x - dx, r.z - 2.2 * S, 0, scene, desks, deskMeshes, rng);
    deskCluster(r.x + dx, r.z - 2.2 * S, 0, scene, desks, deskMeshes, rng);
    if (r.kind === 'meeting') {
      addProp('table6', scene, desks, deskMeshes, { x: r.x, z: r.z + 3.2 * S, ry: 0, scale: 1.1, collide: true });
      addProp('stackChair', scene, desks, deskMeshes, { x: r.x - 1.6 * S, z: r.z + 3.2 * S, ry: 0.2, scale: 1.1 });
      addProp('stackChair', scene, desks, deskMeshes, { x: r.x + 1.6 * S, z: r.z + 3.2 * S, ry: -0.2, scale: 1.1 });
    } else if (r.kind === 'archive') {
      addProp('bookcase', scene, desks, deskMeshes, { x: r.x - 4, z: r.z + 3, ry: 0, scale: 1.2, collide: true });
      addProp('bookcase', scene, desks, deskMeshes, { x: r.x + 4, z: r.z + 3, ry: 0, scale: 1.2, collide: true });
      addProp('drawers', scene, desks, deskMeshes, { x: r.x, z: r.z + 4, ry: Math.PI, scale: 1.15, collide: true });
    } else if (r.kind === 'tea') {
      addProp('kitchenette', scene, desks, deskMeshes, { x: r.x - 4.5, z: r.z + 4, ry: 0, scale: 1.1, collide: true });
      addProp('cupboard', scene, desks, deskMeshes, { x: r.x + 4.5, z: r.z + 4, ry: 0, scale: 1.1, collide: true });
      addProp('coffee', scene, desks, deskMeshes, { x: r.x + 3.5, z: r.z + 4, ry: Math.PI, scale: 1.1, collide: true });
      addProp('water', scene, desks, deskMeshes, { x: r.x - 2.5, z: r.z + 4.2, ry: Math.PI, scale: 1.15, collide: true });
      addProp('highTable', scene, desks, deskMeshes, { x: r.x, z: r.z + 3.5, ry: 0, scale: 1.1, collide: true });
    } else if (r.kind === 'hr' || r.kind === 'boss') {
      addProp('wardrobe', scene, desks, deskMeshes, { x: r.x - 5, z: r.z + 3, ry: 0, scale: 1.1, collide: true });
      addProp('wasteBin', scene, desks, deskMeshes, { x: r.x + 5, z: r.z + 3, ry: 0, scale: 1.1, collide: true, pushable: true });
      addProp('armchair', scene, desks, deskMeshes, { x: r.x, z: r.z + 3.4, ry: Math.PI, scale: 1.15 });
    } else {
      addProp('drawers', scene, desks, deskMeshes, { x: r.x, z: r.z + 4, ry: Math.PI, scale: 1.15, collide: true });
    }
  }

  // 中央 hub：接待台、沙发、打印机、柜子、饮水机
  addProp('reception', scene, desks, deskMeshes, { x: 0, z: -6, ry: Math.PI, scale: 1.1, collide: true });
  addProp('sofa', scene, desks, deskMeshes, { x: -6.3, z: 5, ry: Math.PI * 0.5, scale: 1.05, collide: true });
  addProp('tableRound', scene, desks, deskMeshes, { x: -3.3, z: 5, ry: 0, scale: 1.05, collide: true, pushable: true });
  addProp('printer', scene, desks, deskMeshes, { x: 5.6, z: -4, ry: Math.PI, scale: 1.1, collide: true });
  addProp('lockers', scene, desks, deskMeshes, { x: 5.8, z: 5, ry: 0, scale: 1.05, collide: true });
  addProp('water', scene, desks, deskMeshes, { x: 7.6, z: 6, ry: Math.PI * 0.5, scale: 1.05, collide: true });

  // 天花板：用 CC0 灯具模块替换程序化荧光灯（比例补偿，避免穿透吊顶）
  const lightPos = [[-17,-13],[-17,13],[0,-13],[0,13],[17,-13],[17,13],[-9,0],[9,0],[0,0]];
  for (const [x, z] of lightPos) {
    const lamp = addProp('ceilLight', scene, null, null, { x, y: 5.6, z, ry: 0, scale: 0.95 / S });
    if (lamp) lamp.traverse(m => {
      if (m.isMesh && m.material && m.material.emissive) {
        m.material.emissive.setHex(0xfff0cc);
        m.material.emissiveIntensity = 0.85;
      }
    });
  }
  for (const [x, z] of [[-17,0],[17,0],[0,-7],[0,7]]) {
    addProp('raft', scene, null, null, { x, y: 5.6, z, ry: 0, scale: 0.7 / S });
  }
  addProp('exitLight', scene, null, null, { x: 0, y: 3.7, z: -24, ry: 0, scale: 1.2 / S });
  addProp('clock', scene, null, null, { x: 0, y: 3.6, z: 24, ry: Math.PI, scale: 1.2 / S });

  window.__PROPS_BUILT__ = true;
  window.__BREAKABLES__ = breakables.length;
  if (window.KANSHAN_DEBUG) console.log('[Kanshan] detailed props placed, obstacles:', desks.length, 'breakable:', breakables.length);
}
