// 房间布局：把原本一整层开放办公区改造成 6 间带门洞的独立房间 + 中央 hub。
// 墙体同时加入碰撞数组与射线遮挡数组，因此敌人视线、子弹与移动都会被墙挡住。
//
// 本轮装修升级：
//   1. 隔墙高度从 4.2 提到 6.0，与屋顶齐平，消除"墙顶与天花板之间那条能看穿的缝"；
//   2. 门洞上方补过梁，不再能从门顶看穿/射穿；
//   3. 加入踢脚线 / 墙裙 / 腰线 / 顶角线 / 竖向壁柱，门套与半开门扇；
//   4. 墙面与天花板改用 Poly Haven 的 CC0 PBR 贴图（见 js/surfaces.js）；
//   5. 每个房间补白板 / 公告栏 / 挂钟 / 灭火器 / 绿植 / 饮水机等装修件。

const WALL_H = 6.0;      // 与屋顶（y=6）齐平
const WALL_T = 0.5;
const LIM = 24.5;
// 门洞净高。越肩机位下刘看山（约 2.55）离镜头很近，透视放大会让它显得很高，
// 而远处的门洞会被压小 —— 4.5 时站在中庭看前方通道口，门洞顶几乎与头顶齐平，观感"门很矮"。
// 提到 5.5（占墙高 92%，仅留 0.5 的过梁）后，任意常见机位下门洞都明显高于角色。
const DOOR_H = 5.5;
const BASE_H = 0.14;     // 踢脚线高度
const PANEL_H = 0.86;    // 墙裙高度（踢脚线以上）
const CHAIR_Y = BASE_H + PANEL_H;  // 腰线高度

export const ROOM_DOORS = [
  { x: -14, z: 0, w: 4, d: 0.6 },
  { x: 14, z: 0, w: 4, d: 0.6 },
  { x: -8.5, z: 0, w: 0.6, d: 9 },
  { x: 8.5, z: 0, w: 0.6, d: 9 },
  { x: 0, z: 0, w: 9, d: 0.6 },
];

function signSprite(THREE, text) {
  const c = document.createElement('canvas');
  c.width = 320; c.height = 80;
  const x = c.getContext('2d');
  x.fillStyle = 'rgba(14,18,24,0.92)'; x.fillRect(0, 0, 320, 80);
  x.strokeStyle = '#6f8fa8'; x.lineWidth = 3; x.strokeRect(3, 3, 314, 74);
  x.fillStyle = '#d8e8f5'; x.font = 'bold 34px "Microsoft YaHei",sans-serif';
  x.textAlign = 'center'; x.textBaseline = 'middle';
  x.fillText(text, 160, 42);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1.8, 0.45),
    new THREE.MeshBasicMaterial({ map: t, transparent: true, side: THREE.DoubleSide }));
  return m;
}

// —— 装修小件 ——
function addWhiteboard(THREE, scene, mats, x, y, z, ry, w = 2.6, h = 1.35) {
  const g = new THREE.Group();
  const frame = new THREE.Mesh(new THREE.BoxGeometry(w + 0.1, h + 0.1, 0.06), mats.frame);
  g.add(frame);
  const face = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.02), mats.board);
  face.position.z = 0.045; g.add(face);
  const tray = new THREE.Mesh(new THREE.BoxGeometry(w * 0.88, 0.05, 0.1), mats.frame);
  tray.position.set(0, -h / 2 - 0.05, 0.07); g.add(tray);
  for (let i = 0; i < 3; i++) {
    const pen = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.16, 8), mats.pen[i % mats.pen.length]);
    pen.rotation.z = Math.PI / 2; pen.position.set(-0.35 + i * 0.32, -h / 2 - 0.02, 0.11); g.add(pen);
  }
  g.position.set(x, y, z); g.rotation.y = ry;
  g.traverse(o => { if (o.isMesh) { o.receiveShadow = true; o.userData.noSearch = true; } });
  scene.add(g);
}

function addNoticeBoard(THREE, scene, mats, x, y, z, ry, w = 1.9, h = 1.15) {
  const g = new THREE.Group();
  const frame = new THREE.Mesh(new THREE.BoxGeometry(w + 0.09, h + 0.09, 0.05), mats.frame);
  g.add(frame);
  const cork = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.02), mats.cork);
  cork.position.z = 0.035; g.add(cork);
  const rng = (() => { let s = 7717; return () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff; })();
  for (let i = 0; i < 7; i++) {
    const pw = 0.16 + rng() * 0.14, ph = 0.2 + rng() * 0.14;
    const paper = new THREE.Mesh(new THREE.PlaneGeometry(pw, ph), mats.paper[i % mats.paper.length]);
    paper.position.set((rng() - 0.5) * (w - pw - 0.2), (rng() - 0.5) * (h - ph - 0.16), 0.05);
    paper.rotation.z = (rng() - 0.5) * 0.16;
    g.add(paper);
  }
  g.position.set(x, y, z); g.rotation.y = ry;
  g.traverse(o => { if (o.isMesh) { o.receiveShadow = true; o.userData.noSearch = true; } });
  scene.add(g);
}

function addWallClock(THREE, scene, mats, x, y, z, ry) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.07, 24), mats.frame);
  body.rotation.x = Math.PI / 2; g.add(body);
  const face = new THREE.Mesh(new THREE.CircleGeometry(0.19, 24), mats.clockFace);
  face.position.z = 0.04; g.add(face);
  const hourHand = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.09, 0.008), mats.hand);
  hourHand.position.set(0, 0.04, 0.05); hourHand.rotation.z = -0.6; g.add(hourHand);
  const minHand = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.14, 0.008), mats.hand);
  minHand.position.set(0.03, 0.05, 0.05); minHand.rotation.z = 1.2; g.add(minHand);
  const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.012, 8), mats.hand);
  pin.rotation.x = Math.PI / 2; pin.position.z = 0.055; g.add(pin);
  g.position.set(x, y, z); g.rotation.y = ry;
  g.traverse(o => { if (o.isMesh) o.userData.noSearch = true; });
  scene.add(g);
}

function addExtinguisher(THREE, scene, mats, x, z, ry) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.5, 14), mats.red);
  body.position.y = 0.28; g.add(body);
  const top = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.06, 0.1, 12), mats.metal);
  top.position.y = 0.58; g.add(top);
  const handle = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.03, 0.03), mats.metal);
  handle.position.set(0.02, 0.65, 0); g.add(handle);
  const bracket = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.06, 0.06), mats.metal);
  bracket.position.y = 0.46; g.add(bracket);
  g.position.set(x, 0, z); g.rotation.y = ry;
  g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.userData.noSearch = true; } });
  scene.add(g);
}

// 叶片贴图：带 alpha 的锥形叶，中间一道浅色叶脉（原来直接用 ConeGeometry，看着像"绿锥子"）
function leafTexture(THREE) {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 128;
  const x = c.getContext('2d');
  x.clearRect(0, 0, 64, 128);
  const grad = x.createLinearGradient(0, 128, 0, 0);
  grad.addColorStop(0, '#1f4a26');
  grad.addColorStop(0.45, '#2f7a3c');
  grad.addColorStop(1, '#4aa055');
  x.fillStyle = grad;
  x.beginPath();
  x.moveTo(32, 0);
  x.bezierCurveTo(58, 30, 60, 86, 32, 128);
  x.bezierCurveTo(4, 86, 6, 30, 32, 0);
  x.closePath();
  x.fill();
  x.strokeStyle = 'rgba(190,230,170,0.55)';
  x.lineWidth = 2.5;
  x.beginPath(); x.moveTo(32, 8); x.lineTo(32, 120); x.stroke();
  x.strokeStyle = 'rgba(20,60,25,0.35)';
  x.lineWidth = 1.2;
  for (let i = 1; i < 7; i++) {
    const y = 18 + i * 15;
    x.beginPath(); x.moveTo(32, y); x.lineTo(32 - (16 - i), y + 12); x.stroke();
    x.beginPath(); x.moveTo(32, y); x.lineTo(32 + (16 - i), y + 12); x.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function addPlant(THREE, scene, mats, x, z, s = 1) {
  const g = new THREE.Group();
  const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.14, 0.3, 14), mats.pot);
  pot.position.y = 0.15; g.add(pot);
  const soil = new THREE.Mesh(new THREE.CylinderGeometry(0.175, 0.175, 0.03, 14), mats.soil);
  soil.position.y = 0.3; g.add(soil);
  const rng = (() => { let s2 = 3391; return () => (s2 = (s2 * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff; })();
  const bladeGeo = new THREE.PlaneGeometry(0.17, 0.66);
  bladeGeo.translate(0, 0.33, 0);   // 原点移到叶柄，便于绕根部倾斜
  const bladeMat = mats.leafBlade || (mats.leafBlade = new THREE.MeshStandardMaterial({
    map: leafTexture(THREE), transparent: true, alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.78,
  }));
  const N = 15;
  // 15 片叶面按各自的 pivot 变换烘焙进同一份几何体：外观与逐个摆放完全一致，
  // 但每株的绘制调用从 15 次降到 1 次（阴影 pass 同样受益）。
  {
    const pos = [], nor = [], uv = [], idx = [];
    const pivot = new THREE.Object3D();
    pivot.rotation.order = 'YXZ';
    const v = new THREE.Vector3(), nrm = new THREE.Vector3(), m4 = new THREE.Matrix4();
    const pg = bladeGeo.attributes.position, pu = bladeGeo.attributes.uv, pi = bladeGeo.index.array;
    let vOff = 0;
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2 + rng() * 0.45;
      const tilt = 0.22 + rng() * 0.62;
      pivot.position.set(Math.cos(a) * 0.055, 0.29, Math.sin(a) * 0.055);
      pivot.rotation.y = -a;
      pivot.rotation.x = tilt;
      pivot.updateMatrix();
      const s = 0.72 + rng() * 0.5;
      m4.makeScale(s, s, s).premultiply(pivot.matrix);
      for (let k = 0; k < pg.count; k++) {
        v.fromBufferAttribute(pg, k).applyMatrix4(m4);
        pos.push(v.x, v.y, v.z);
        nrm.set(0, 0, 1).transformDirection(m4);
        nor.push(nrm.x, nrm.y, nrm.z);
        uv.push(pu.getX(k), pu.getY(k));
      }
      for (let k = 0; k < pi.length; k++) idx.push(vOff + pi[k]);
      vOff += pg.count;
    }
    const merged = new THREE.BufferGeometry();
    merged.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    merged.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    merged.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    merged.setIndex(idx);
    const blades = new THREE.Mesh(merged, bladeMat);
    blades.castShadow = true;
    g.add(blades);
  }
  g.position.set(x, 0, z); g.scale.setScalar(s);
  g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.userData.noSearch = true; } });
  scene.add(g);
}

function addWaterCooler(THREE, scene, mats, x, z, ry) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.95, 0.36), mats.cooler);
  body.position.y = 0.48; g.add(body);
  const bottle = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.5, 16), mats.water);
  bottle.position.y = 1.2; g.add(bottle);
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.13, 0.14, 12), mats.water);
  neck.position.y = 0.94; g.add(neck);
  const panel = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.12, 0.02), mats.metal);
  panel.position.set(0, 0.62, 0.19); g.add(panel);
  g.position.set(x, 0, z); g.rotation.y = ry;
  g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.userData.noSearch = true; } });
  scene.add(g);
}

export function buildOfficeRooms(THREE, scene, desks, deskMeshes) {
  // 墙体贴图由 js/surfaces.js 在资源载入后统一替换（userData.surface 作为标记）
  const wallMat = new THREE.MeshStandardMaterial({
    map: makeWallFallback(THREE), roughness: 0.94, metalness: 0.02,
  });
  wallMat.userData.surface = 'wall';

  const mats = {
    trim: new THREE.MeshStandardMaterial({ color: 0x272b33, roughness: 0.45, metalness: 0.5 }),
    panel: new THREE.MeshStandardMaterial({ color: 0x4a5563, roughness: 0.95, metalness: 0.03 }),
    frame: new THREE.MeshStandardMaterial({ color: 0x1c2128, roughness: 0.55, metalness: 0.4 }),
    leaf: new THREE.MeshStandardMaterial({ color: 0x2c3640, roughness: 0.6, metalness: 0.15 }),
    glass: new THREE.MeshStandardMaterial({ color: 0x9fc4dd, roughness: 0.08, metalness: 0.1, transparent: true, opacity: 0.2, side: THREE.DoubleSide }),
    board: new THREE.MeshStandardMaterial({ color: 0xe8eef2, roughness: 0.28, metalness: 0.05 }),
    cork: new THREE.MeshStandardMaterial({ color: 0x9a7248, roughness: 0.92 }),
    paper: [
      new THREE.MeshStandardMaterial({ color: 0xf2f0e8, roughness: 0.9 }),
      new THREE.MeshStandardMaterial({ color: 0xd8e4f0, roughness: 0.9 }),
      new THREE.MeshStandardMaterial({ color: 0xf0dfe0, roughness: 0.9 }),
    ],
    pen: [
      new THREE.MeshStandardMaterial({ color: 0xd93b3b, roughness: 0.5 }),
      new THREE.MeshStandardMaterial({ color: 0x2f6fd0, roughness: 0.5 }),
      new THREE.MeshStandardMaterial({ color: 0x2f2f33, roughness: 0.5 }),
    ],
    clockFace: new THREE.MeshStandardMaterial({ color: 0xf4f6f8, roughness: 0.4 }),
    hand: new THREE.MeshStandardMaterial({ color: 0x14171c, roughness: 0.5 }),
    red: new THREE.MeshStandardMaterial({ color: 0xb02a22, roughness: 0.45, metalness: 0.3 }),
    metal: new THREE.MeshStandardMaterial({ color: 0x8d949c, roughness: 0.35, metalness: 0.75 }),
    pot: new THREE.MeshStandardMaterial({ color: 0x5a4a3c, roughness: 0.85 }),
    soil: new THREE.MeshStandardMaterial({ color: 0x2e2620, roughness: 1.0 }),
    leaf: new THREE.MeshStandardMaterial({ color: 0x2f6b3a, roughness: 0.75, side: THREE.DoubleSide }),
    cooler: new THREE.MeshStandardMaterial({ color: 0xc8ced6, roughness: 0.5, metalness: 0.25 }),
    water: new THREE.MeshStandardMaterial({ color: 0x9fd0e8, roughness: 0.15, metalness: 0.05, transparent: true, opacity: 0.55 }),
  };

  const along = (w, d) => w >= d;
  const band = (x, z, len, thick, isAlong, h, y, mat, grow) => {
    const bw = isAlong ? len + grow * 2 : thick + grow * 2;
    const bd = isAlong ? thick + grow * 2 : len + grow * 2;
    const m = new THREE.Mesh(new THREE.BoxGeometry(bw, h, bd), mat);
    m.position.set(x, y, z);
    m.receiveShadow = true; m.userData.noSearch = true;
    scene.add(m);
    return m;
  };

  const addWall = (x, z, w, d, name) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, WALL_H, d), wallMat);
    mesh.position.set(x, WALL_H / 2, z);
    mesh.castShadow = true; mesh.receiveShadow = true;
    mesh.userData.noSearch = true;
    scene.add(mesh);

    const isAlong = along(w, d);
    const len = isAlong ? w : d, thick = isAlong ? d : w;

    // 踢脚线 / 墙裙 / 腰线 / 顶角线
    band(x, z, len, thick, isAlong, BASE_H, BASE_H / 2, mats.trim, 0.05);
    band(x, z, len, thick, isAlong, PANEL_H, BASE_H + PANEL_H / 2, mats.panel, 0.03);
    band(x, z, len, thick, isAlong, 0.07, CHAIR_Y + 0.035, mats.trim, 0.055);
    band(x, z, len, thick, isAlong, 0.18, WALL_H - 0.09, mats.trim, 0.06);

    // 竖向壁柱
    if (len > 7) {
      const n = Math.max(1, Math.round(len / 4.8));
      for (let i = 1; i < n; i++) {
        const t = -len / 2 + (len / n) * i;
        const pw = isAlong ? 0.22 : thick + 0.07;
        const pd = isAlong ? thick + 0.07 : 0.22;
        const p = new THREE.Mesh(new THREE.BoxGeometry(pw, WALL_H - 0.36, pd), mats.trim);
        p.position.set(isAlong ? x + t : x, WALL_H / 2, isAlong ? z : z + t);
        p.receiveShadow = true; p.userData.noSearch = true;
        scene.add(p);
      }
    }

    desks.push({ x, z, w, d, hw: w / 2, hd: d / 2, mesh });
    deskMeshes.push(mesh);
    if (name) {
      const sign = signSprite(THREE, name);
      sign.position.set(x, 3.15, z + (d > w ? 0 : d / 2 + 0.34));
      sign.rotation.y = d > w ? Math.PI / 2 : 0;
      scene.add(sign);
    }
  };

  // 门洞上方的过梁：把 DOOR_H 到屋顶补满，避免从门顶看穿 / 射穿
  const addLintel = (x, z, horizontal, span) => {
    const h = WALL_H - DOOR_H;
    const lw = horizontal ? span : WALL_T;
    const ld = horizontal ? WALL_T : span;
    const m = new THREE.Mesh(new THREE.BoxGeometry(lw, h, ld), wallMat);
    m.position.set(x, DOOR_H + h / 2, z);
    m.receiveShadow = true; m.userData.noSearch = true;
    scene.add(m);
    // 过梁下方的横向压边
    band(x, z, horizontal ? span : WALL_T, horizontal ? WALL_T : span, horizontal, 0.14, DOOR_H - 0.07, mats.trim, 0.05);
  };

  // 单开门：门套 + 半开门扇（带玻璃）
  const addDoor = (x, z, horizontal, span) => {
    addLintel(x, z, horizontal, span);
    const fT = WALL_T + 0.1;
    const post = (px, py, pz, pw, pd) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(pw, DOOR_H, pd), mats.frame);
      m.position.set(px, py, pz); m.receiveShadow = true; m.userData.noSearch = true; scene.add(m);
    };
    if (horizontal) {
      for (const s of [-1, 1]) post(x + s * (span / 2 - 0.09), DOOR_H / 2, z, 0.18, fT);
    } else {
      for (const s of [-1, 1]) post(x, DOOR_H / 2, z + s * (span / 2 - 0.09), fT, 0.18);
    }

    const leafW = span - 0.5, leafH = DOOR_H - 0.28;
    const pivot = new THREE.Group();
    const slab = new THREE.Mesh(new THREE.BoxGeometry(leafW, leafH, 0.06), mats.leaf);
    slab.position.set(leafW / 2, 0, 0); slab.castShadow = true; pivot.add(slab);
    const glass = new THREE.Mesh(new THREE.BoxGeometry(leafW - 0.34, leafH - 0.66, 0.025), mats.glass);
    glass.position.set(leafW / 2, 0.26, 0); pivot.add(glass);
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.34, 0.1), mats.metal);
    bar.position.set(leafW - 0.18, -0.02, 0.06); pivot.add(bar);
    pivot.traverse(o => { o.userData.noSearch = true; });
    if (horizontal) { pivot.position.set(x - span / 2 + 0.22, DOOR_H / 2, z); pivot.rotation.y = -1.08; }
    else { pivot.position.set(x, DOOR_H / 2, z - span / 2 + 0.22); pivot.rotation.y = -Math.PI / 2 + 1.08; }
    scene.add(pivot);

    // 门扇必须是实体：此前只有门洞两侧的墙参与碰撞，半开的门板可以直接穿过去。
    // 用旋转矩形（OBB）记录门板，移动碰撞在局部坐标里判定；hw/hd 保留世界轴对齐包围盒，
    // 供刷怪避让等只做粗略判断的逻辑使用。
    const th = pivot.rotation.y, c = Math.cos(th), s = Math.sin(th);
    const lx = leafW / 2, lz = 0.03;
    const cx = pivot.position.x + c * lx, cz = pivot.position.z - s * lx;
    desks.push({
      x: cx, z: cz,
      w: 2 * (Math.abs(c) * lx + Math.abs(s) * lz),
      d: 2 * (Math.abs(s) * lx + Math.abs(c) * lz),
      hw: Math.abs(c) * lx + Math.abs(s) * lz,
      hd: Math.abs(s) * lx + Math.abs(c) * lz,
      lw: lx, ld: lz, rot: th,
      mesh: slab,
    });
    deskMeshes.push(slab);
  };

  // 宽通道口：只做过梁 + 门套 + 上部玻璃横楣，不加门扇
  const addPortal = (x, z, horizontal, span) => {
    addLintel(x, z, horizontal, span);
    const fT = WALL_T + 0.1;
    const post = (px, pz, pw, pd) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(pw, DOOR_H, pd), mats.frame);
      m.position.set(px, DOOR_H / 2, pz); m.receiveShadow = true; m.userData.noSearch = true; scene.add(m);
    };
    if (horizontal) {
      for (const s of [-1, 1]) post(x + s * (span / 2 - 0.1), z, 0.2, fT);
      const g = new THREE.Mesh(new THREE.BoxGeometry(span - 0.4, 0.5, 0.05), mats.glass);
      g.position.set(x, DOOR_H - 0.34, z); g.userData.noSearch = true; scene.add(g);
    } else {
      for (const s of [-1, 1]) post(x, z + s * (span / 2 - 0.1), fT, 0.2);
      const g = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.5, span - 0.4), mats.glass);
      g.position.set(x, DOOR_H - 0.34, z); g.userData.noSearch = true; scene.add(g);
    }
  };

  // 两条纵向隔墙（x=±8.5），中央留 9 米宽通道口
  for (const x of [-8.5, 8.5]) {
    addWall(x, (-LIM - 4.5) / 2, WALL_T, LIM - 4.5);
    addWall(x, (LIM + 4.5) / 2, WALL_T, LIM - 4.5);
    addPortal(x, 0, false, 9);
  }

  // 横向隔墙（z=0）：左右各一个 4 米单开门，中央 9 米通道口
  const hSegments = [
    [-LIM, -16], [-12, -4.5], [4.5, 12], [16, LIM],
  ];
  for (const [a, b] of hSegments) addWall((a + b) / 2, 0, b - a, WALL_T);
  addDoor(-14, 0, true, 4);
  addDoor(14, 0, true, 4);
  addPortal(0, 0, true, 9);

  const signs = [
    { t: '会议室 A', x: -20.25, z: -0.34, ry: Math.PI },
    { t: '档案室', x: -20.25, z: 0.34, ry: 0 },
    { t: '工位区', x: -8.25, z: -0.34, ry: Math.PI },
    { t: '茶水间', x: -8.25, z: 0.34, ry: 0 },
    { t: 'HR 办公室', x: 8.25, z: -0.34, ry: Math.PI },
    { t: '老板办公室', x: 8.25, z: 0.34, ry: 0 },
  ];
  for (const s of signs) {
    const sign = signSprite(THREE, s.t);
    sign.position.set(s.x, 4.85, s.z);
    sign.rotation.y = s.ry;
    scene.add(sign);
  }

  // —— 房间装修件 ——
  const HP = Math.PI / 2;
  // 会议室 A（x<-8.5, z<0）
  addWhiteboard(THREE, scene, mats, -8.84, 2.15, -12, -HP);
  addWallClock(THREE, scene, mats, -20.25, 2.85, -0.36, Math.PI);
  addPlant(THREE, scene, mats, -23.2, -20);
  addExtinguisher(THREE, scene, mats, -24.1, -6, HP);
  // 档案室（x<-8.5, z>0）
  addNoticeBoard(THREE, scene, mats, -8.84, 2.05, 12, -HP);
  addPlant(THREE, scene, mats, -23.2, 20);
  addExtinguisher(THREE, scene, mats, -24.1, 6, HP);
  // 工位区（-8.5<x<8.5, z<0）
  addWallClock(THREE, scene, mats, -8.16, 2.85, -17, HP);
  addWaterCooler(THREE, scene, mats, 6.9, -21, -HP);
  addPlant(THREE, scene, mats, 7.5, -3.6);
  // 茶水间（-8.5<x<8.5, z>0）
  addWaterCooler(THREE, scene, mats, -6.9, 21, HP);
  addNoticeBoard(THREE, scene, mats, -8.16, 2.05, 15, HP);
  addPlant(THREE, scene, mats, -7.5, 3.6);
  // HR 办公室（x>8.5, z<0）
  addWhiteboard(THREE, scene, mats, 8.84, 2.15, -12, HP);
  addExtinguisher(THREE, scene, mats, 24.1, -6, -HP);
  addPlant(THREE, scene, mats, 23.2, -20);
  // 老板办公室（x>8.5, z>0）
  addWallClock(THREE, scene, mats, 8.84, 2.85, 12, HP);
  addNoticeBoard(THREE, scene, mats, 20.25, 2.05, 0.36, 0);
  addPlant(THREE, scene, mats, 23.2, 20);

  // 碰撞：饮水机与绿植占位（标记 noSearch，避免被当成可搜刮家具）
  const blockers = [
    [6.9, -21, 0.4, 0.38], [-6.9, 21, 0.4, 0.38],
    [7.5, -3.6, 0.34, 0.34], [-7.5, 3.6, 0.34, 0.34],
    [-23.2, -20, 0.34, 0.34], [-23.2, 20, 0.34, 0.34],
    [23.2, -20, 0.34, 0.34], [23.2, 20, 0.34, 0.34],
  ];
  for (const [bx, bz, bw, bd] of blockers) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.01, 0.01, 0.01), mats.metal);
    m.position.set(bx, -5, bz);
    m.userData.noSearch = true;
    desks.push({ x: bx, z: bz, w: bw, d: bd, hw: bw / 2, hd: bd / 2, mesh: m });
  }

  const lampColors = [0xffd8a8, 0xbfd8ff, 0xe8e0cf, 0xffcf9a, 0xffb0a0, 0xc8e0ff];
  let i = 0;
  for (const z of [-13, 13]) for (const x of [-17, 0, 17]) {
    const idx = i++;
    if (idx % 2 === 1 && x !== 0) continue;
    const pl = new THREE.PointLight(lampColors[idx % lampColors.length], 1.05, 30, 2);
    pl.position.set(x, 4.6, z);
    scene.add(pl);
  }
}

// 贴图载入前的兜底：一层带噪点的中性漆面
function makeWallFallback(THREE) {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0, '#9a958c'); g.addColorStop(1, '#6f6b64');
  x.fillStyle = g; x.fillRect(0, 0, 256, 256);
  const img = x.getImageData(0, 0, 256, 256), d = img.data;
  for (let k = 0; k < d.length; k += 4) {
    const n = (Math.random() - 0.5) * 16;
    d[k] += n; d[k + 1] += n; d[k + 2] += n;
  }
  x.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(4, 2);
  t.anisotropy = 8;
  return t;
}
