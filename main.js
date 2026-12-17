// 鯨背農場・雲海散步 技術原型（竹北試點）
// 真實街道（OpenStreetMap，事先轉成 map.json）→ 柔光體素＋雲海風格
import * as THREE from './vendor/three.module.min.js';

const $ = s => document.querySelector(s);
const Q = new URLSearchParams(location.search);
const MAP = await (await fetch('map.json')).json();
const HALF = MAP.half;
const KY = 111320, KX = 111320 * Math.cos(MAP.center[0] * Math.PI / 180);
const ll2m = (lat, lon) => [(lon - MAP.center[1]) * KX, (lat - MAP.center[0]) * KY];
const rand = (() => { let s = 12345; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();

// ---------------- 規格數值（企劃 4.4 / 4.7） ----------------
const ZOOM_MIN = 120, ZOOM_MAX = 400, ZOOM_DEF = 200;   // 畫面寬（m）
const PICK_R = 25, STOP_SEC = 2, LIGHTS = 10, MIN_GAP = 40;
const DROPS = [['木材', .35, 2], ['石材', .25, 1], ['瓶裝雨雲', .15, 1], ['蘿蔔種子', .15, 3], ['雲棉', .07, 1], ['旅人花種子', .03, 1]];

// ---------------- 三維場景 ----------------
const canvas = $('#gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const scene = new THREE.Scene();
const FOG = new THREE.Color('#d9c3f0');
scene.fog = new THREE.Fog(FOG, 500, 1500);
renderer.setClearColor(FOG);
const camera = new THREE.PerspectiveCamera(38, 1, 2, 5000);

scene.add(new THREE.HemisphereLight('#fff1fb', '#b9a2da', 1.55));
const sun = new THREE.DirectionalLight('#ffe9cf', 2.1);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.4;
scene.add(sun, sun.target);

const uTime = { value: 0 };
const GLSL_NOISE = `
float h21(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float vn(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(h21(i),h21(i+vec2(1,0)),f.x), mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x), f.y); }
float fbm(vec2 p){ float s=0., a=.5; for(int i=0;i<4;i++){ s+=a*vn(p); p=p*2.03+vec2(17.1,9.2); a*=.5; } return s; }
`;
// 在 Lambert 材質上掛自訂效果（保留光影與陰影）
function lambert(opts, frag, { ribbon = false } = {}) {
  const m = new THREE.MeshLambertMaterial(opts);
  m.onBeforeCompile = sh => {
    sh.uniforms.uTime = uTime;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vW; varying float vUp;${ribbon ? '\nattribute vec2 rib; varying vec2 vRib;' : ''}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvW=(modelMatrix*vec4(transformed,1.)).xyz; vUp=normal.y;${ribbon ? ' vRib=rib;' : ''}`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform float uTime; varying vec3 vW; varying float vUp;${ribbon ? ' varying vec2 vRib;' : ''}\n${GLSL_NOISE}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${frag}`);
  };
  return m;
}

// 雲海（地圖外與水面）：不受光，自己流動
function seaMaterial(river) {
  return new THREE.ShaderMaterial({
    uniforms: { uTime, uFog: { value: FOG.clone().convertLinearToSRGB() }, uFogR: { value: new THREE.Vector2(500, 1500) } },
    vertexShader: `attribute vec2 rib; varying vec2 vRib; varying vec2 vW; varying float vD;
      void main(){ vec4 wp=modelMatrix*vec4(position,1.); vW=wp.xz; vRib=rib; vec4 mv=viewMatrix*wp; vD=-mv.z; gl_Position=projectionMatrix*mv; }`,
    fragmentShader: `uniform float uTime; uniform vec3 uFog; uniform vec2 uFogR; varying vec2 vRib; varying vec2 vW; varying float vD;
      ${GLSL_NOISE}
      void main(){
        float t=uTime;
        ${river ? 'float e=abs(vRib.x); if(e>0.86+0.22*vn(vW*.4)) discard; vec2 p=vec2(vRib.x*1.5, vRib.y*.05 - t*.35);' : 'vec2 p=vW*.011 + vec2(t*.012, t*.007);'}
        float n=fbm(p); float n2=fbm(p*2.2+n*1.3-vec2(t*.02,0.));
        vec3 deep=vec3(.66,.56,.88), mid=vec3(.86,.74,.94), hi=vec3(1.,.95,.97);
        vec3 c=mix(deep,mid,smoothstep(.28,.66,n2));
        c=mix(c,hi,smoothstep(.6,.84,n2));
        ${river ? 'c=mix(c,hi,.18)+vec3(.05)*(1.-e);' : ''}
        c=mix(c,uFog,smoothstep(uFogR.x,uFogR.y,vD));
        gl_FragColor=vec4(c,1.);
      }`,
  });
}
const seaMats = [];
const sea = new THREE.Mesh(new THREE.PlaneGeometry(12000, 12000).rotateX(-Math.PI / 2), seaMats[seaMats.push(seaMaterial(false)) - 1]);
sea.position.y = -4;
scene.add(sea);

// ---------------- 幾何工具 ----------------
class Geo {
  constructor(ribbon = false) { this.p = []; this.n = []; this.c = []; this.r = ribbon ? [] : null; this.i = []; }
  vert(x, y, z, nx, ny, nz, col, ru, rv) {
    this.p.push(x, y, z); this.n.push(nx, ny, nz);
    if (col) this.c.push(col.r, col.g, col.b);
    if (this.r) this.r.push(ru, rv);
    return this.p.length / 3 - 1;
  }
  // 四邊形；依法線自動決定繞行方向
  quad(a, b, c, d, nrm, col) {
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const cr = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
    if (cr[0] * nrm[0] + cr[1] * nrm[1] + cr[2] * nrm[2] < 0) [b, d] = [d, b];
    const i0 = this.vert(...a, ...nrm, col), i1 = this.vert(...b, ...nrm, col), i2 = this.vert(...c, ...nrm, col), i3 = this.vert(...d, ...nrm, col);
    this.i.push(i0, i1, i2, i0, i2, i3);
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    if (this.c.length) g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    if (this.r) g.setAttribute('rib', new THREE.Float32BufferAttribute(this.r, 2));
    g.setIndex(this.i);
    g.computeBoundingSphere();
    return g;
  }
}
const T = (x, y) => [x, -y];  // 地圖座標（東、北）→ three（x, z）

// 道路帶：沿折線長出固定寬度的帶子，rib=(橫向 -1..1, 沿線長度 m)
function ribbon(geo, pts, w, y, ext = 0.5) {
  const n = pts.length / 2; if (n < 2) return;
  const P = []; for (let k = 0; k < n; k++) P.push(T(pts[2 * k], pts[2 * k + 1]));
  // 端點往外延伸，讓路口接得起來
  const ex = (a, b) => { const dx = a[0] - b[0], dz = a[1] - b[1], L = Math.hypot(dx, dz) || 1; return [a[0] + dx / L * w * ext, a[1] + dz / L * w * ext]; };
  P[0] = ex(P[0], P[1]); P[n - 1] = ex(P[n - 1], P[n - 2]);
  let L = 0; const base = geo.p.length / 3;
  for (let k = 0; k < n; k++) {
    if (k > 0) L += Math.hypot(P[k][0] - P[k - 1][0], P[k][1] - P[k - 1][1]);
    const a = P[Math.max(0, k - 1)], b = P[Math.min(n - 1, k + 1)];
    let tx = b[0] - a[0], tz = b[1] - a[1]; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
    let s = 1;
    if (k > 0 && k < n - 1) {
      const sx = P[k + 1][0] - P[k][0], sz = P[k + 1][1] - P[k][1], sl = Math.hypot(sx, sz) || 1;
      s = Math.min(2, 1 / Math.max(0.3, Math.abs((-tz) * (-sz / sl) + tx * (sx / sl))));
    }
    const nx = -tz * w / 2 * s, nz = tx * w / 2 * s;
    geo.vert(P[k][0] + nx, y, P[k][1] + nz, 0, 1, 0, null, -1, L);
    geo.vert(P[k][0] - nx, y, P[k][1] - nz, 0, 1, 0, null, 1, L);
    if (k > 0) { const i = base + 2 * k; geo.i.push(i - 2, i, i - 1, i - 1, i, i + 1); }  // 三角形朝上
  }
}

// 多邊形 → 2 m 體素格（掃描線），回傳 Map(列 j → Set(欄 i))
const C = 2;
function voxelize(poly) {
  let minY = 1e9, maxY = -1e9;
  for (let k = 1; k < poly.length; k += 2) { minY = Math.min(minY, poly[k]); maxY = Math.max(maxY, poly[k]); }
  const rows = new Map(), n = poly.length / 2;
  for (let j = Math.floor(minY / C); j <= Math.floor(maxY / C); j++) {
    const yc = (j + 0.5) * C, xs = [];
    for (let a = 0, b = n - 1; a < n; b = a++) {
      const ya = poly[2 * a + 1], yb = poly[2 * b + 1];
      if ((ya > yc) !== (yb > yc)) xs.push(poly[2 * a] + (yc - ya) / (yb - ya) * (poly[2 * b] - poly[2 * a]));
    }
    xs.sort((p, q) => p - q);
    const set = new Set();
    for (let k = 0; k + 1 < xs.length; k += 2)
      for (let i = Math.ceil(xs[k] / C - 0.5); i <= Math.floor(xs[k + 1] / C - 0.5); i++) set.add(i);
    if (set.size) rows.set(j, set);
  }
  return rows;
}
// 體素格 → 只留外露面的網格（頂面依列合併）
function voxelMesh(geo, rows, h, top, side, band, bandH) {
  const has = (i, j) => rows.has(j) && rows.get(j).has(i);
  const wall = (x0, z0, x1, z1, nrm) => {
    if (band) {
      geo.quad([x0, 0, z0], [x1, 0, z1], [x1, h - bandH, z1], [x0, h - bandH, z0], nrm, side);
      geo.quad([x0, h - bandH, z0], [x1, h - bandH, z1], [x1, h, z1], [x0, h, z0], nrm, band);
    } else geo.quad([x0, 0, z0], [x1, 0, z1], [x1, h, z1], [x0, h, z0], nrm, side);
  };
  for (const [j, set] of rows) {
    const cols = [...set].sort((a, b) => a - b);
    const z0 = -(j + 1) * C, z1 = -j * C;
    for (let k = 0; k < cols.length;) {          // 頂面：連續格合成一條
      let e = k; while (e + 1 < cols.length && cols[e + 1] === cols[e] + 1) e++;
      const x0 = cols[k] * C, x1 = (cols[e] + 1) * C;
      geo.quad([x0, h, z0], [x0, h, z1], [x1, h, z1], [x1, h, z0], [0, 1, 0], top);
      k = e + 1;
    }
    for (const i of cols) {
      const x0 = i * C, x1 = x0 + C;
      if (!has(i, j + 1)) wall(x0, z0, x1, z0, [0, 0, -1]);
      if (!has(i, j - 1)) wall(x0, z1, x1, z1, [0, 0, 1]);
      if (!has(i - 1, j)) wall(x0, z0, x0, z1, [-1, 0, 0]);
      if (!has(i + 1, j)) wall(x1, z0, x1, z1, [1, 0, 0]);
    }
  }
}
const col = h => new THREE.Color(h);

// ---------------- 地面：試點區是一座浮在雲海上的雲棉高原 ----------------
{
  const g = new THREE.BoxGeometry(HALF * 2, 6, HALF * 2); g.translate(0, -3, 0);
  const m = lambert({ color: '#e3d2e3' }, `
    float k=fbm(vW.xz*.035); diffuseColor.rgb*= .93+.1*k;
    if(vUp<.5){ diffuseColor.rgb=mix(vec3(.80,.70,.90),vec3(.95,.86,.93),smoothstep(-6.,0.,vW.y)); }`);
  const land = new THREE.Mesh(g, m); land.receiveShadow = true; scene.add(land);
  // 邊緣一圈雲朵
  const puff = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial({ color: '#fffafd', emissive: '#f3e6ff', emissiveIntensity: .35 }), 1400);
  const M = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), s = new THREE.Vector3();
  let k = 0;
  for (let side = 0; side < 4; side++) for (let t = -HALF; t < HALF && k < 1400; t += 7) {
    const o = HALF + (rand() - .3) * 8, sz = 6 + rand() * 10;
    const [x, z] = [[t, -o], [o, t], [-t, o], [-o, -t]][side];
    v.set(x, -2 + rand() * 3, z); s.set(sz, sz * .7, sz); M.compose(v, q, s); puff.setMatrixAt(k++, M);
  }
  puff.count = k; scene.add(puff);
}

// ---------------- 地圖圖層 ----------------
const layers = { detail: new THREE.Group() };
scene.add(layers.detail);
const R = { foot: new Geo(true), wind: new Geo(true), wall: new Geo(true), cross: new Geo(true), river: new Geo(true), rail: new Geo(true) };
const WIDTH = { 0: 3, 1: 5, 2: 7, 10: 10, 11: 13, 12: 16, 20: 20, 30: 3, 40: 10, 41: 4, 50: 4 };
const windSegs = [];   // 給「不跨大馬路」判斷
for (const l of MAP.lines) {
  const k = l[0], pts = l.slice(1), w = WIDTH[k];
  if (k <= 2) ribbon(R.foot, pts, w, 0.62);
  else if (k <= 12) ribbon(R.wind, pts, w, 0.58);
  else if (k === 20) ribbon(R.wall, pts, w, 0.66);
  else if (k === 30) ribbon(R.rail, pts, w, 0.64);
  else if (k <= 41) ribbon(R.river, pts, w, 0.3);
  else if (k === 50) ribbon(R.cross, pts, w, 0.7, 0.2);
  if (k >= 10 && k <= 20) for (let i = 0; i + 3 < pts.length; i += 2) windSegs.push([pts[i], pts[i + 1], pts[i + 2], pts[i + 3]]);
}
const footMat = lambert({ color: '#fff4dd', emissive: '#fff0d4', emissiveIntensity: .5 }, `
  float e=abs(vRib.x); float n=vn(vW.xz*.45)*.6+vn(vW.xz*1.4)*.4;
  if(e>.74+.34*n) discard;
  diffuseColor.rgb*=mix(1.03,.88,smoothstep(.3,1.,e));`, { ribbon: true });
const windMat = lambert({ color: '#9aa5d2' }, `
  float e=abs(vRib.x); if(e>.9+.14*vn(vW.xz*.3)) discard;
  float lane=floor((vRib.x+1.)*1.5);
  float s=fract(vRib.y/16.-uTime*.45+lane*.37+h21(vec2(lane,floor(vRib.y/16.)))*.5);
  float st=smoothstep(0.,.05,s)*(1.-smoothstep(.18,.34,s))*(1.-smoothstep(.6,.95,e));
  diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.92,.95,1.),st*.6);
  diffuseColor.rgb*=mix(1.,.9,smoothstep(.6,1.,e));`, { ribbon: true });
const wallMat = lambert({ color: '#6c6498' }, `
  float e=abs(vRib.x); if(e>.92+.1*vn(vW.xz*.25)) discard; diffuseColor.rgb*=.9+.15*fbm(vW.xz*.08+uTime*.05);`, { ribbon: true });
const crossMat = lambert({ color: '#fff4c4', emissive: '#ffe6a0', emissiveIntensity: .9 }, `
  float e=abs(vRib.x); if(e>.8) discard;
  float s=.5+.5*sin(vRib.y*2.4-uTime*3.);
  diffuseColor.rgb*=.85+.25*s;`, { ribbon: true });
const railMat = lambert({ color: '#ffffff', emissive: '#ffffff', emissiveIntensity: .6 }, `
  vec3 rb=.6+.4*cos(6.28*(vRib.x*.5+vec3(0.,.33,.67))); diffuseColor.rgb=rb;`, { ribbon: true });
const riverMat = seaMaterial(true); riverMat.side = THREE.DoubleSide; seaMats.push(riverMat);
function addMesh(geo, mat, group, recv = true) {
  if (!geo.i.length) return null;
  const m = new THREE.Mesh(geo.build(), mat); m.receiveShadow = recv; (group || scene).add(m); return m;
}
addMesh(R.river, riverMat, scene, false);
addMesh(R.wind, windMat); addMesh(R.wall, windMat === wallMat ? windMat : wallMat); addMesh(R.rail, railMat);
addMesh(R.foot, footMat); addMesh(R.cross, crossMat);

// 水面（池塘）＝雲海
{
  const geo = new THREE.BufferGeometry(), pos = [], rb = [];
  for (const f of MAP.water) {
    const pts = []; for (let k = 0; k < f.length; k += 2) pts.push(new THREE.Vector2(f[k], f[k + 1]));
    const tri = THREE.ShapeUtils.triangulateShape(pts, []);
    for (const t of tri) for (const v of t) { pos.push(pts[v].x, 0.32, -pts[v].y); rb.push(0, pts[v].y); }
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('rib', new THREE.Float32BufferAttribute(rb, 2));
  const pm = seaMaterial(false); pm.side = THREE.DoubleSide; seaMats.push(pm);
  scene.add(new THREE.Mesh(geo, pm));
}
// 停車場、工地、學校、私人區：平坦淡灰雲層
{
  const geo = new THREE.BufferGeometry(), pos = [];
  for (const f of MAP.nogo) {
    const pts = []; for (let k = 0; k < f.length; k += 2) pts.push(new THREE.Vector2(f[k], f[k + 1]));
    for (const t of THREE.ShapeUtils.triangulateShape(pts, [])) {
      const [a, b, c] = t.map(v => pts[v]);
      const up = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) > 0;  // 地圖座標逆時針 → three 中朝上
      for (const v of up ? [a, b, c] : [a, c, b]) pos.push(v.x, 0.2, -v.y);
    }
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((_, i) => i % 3 === 1 ? 1 : 0), 3));
  const m = new THREE.Mesh(geo, lambert({ color: '#d9cfe2' }, `diffuseColor.rgb*=.96+.05*vn(vW.xz*.2);`));
  m.receiveShadow = true; scene.add(m);
}
// 草地島（浮起、體素邊）＋邊緣的體素樹
const treeSpots = [];
{
  const geo = new Geo(), top = col('#a9cf6b'), side = col('#8a6b52'), grassBand = col('#8fbd57');
  for (const f of MAP.green) {
    const rows = voxelize(f);
    voxelMesh(geo, rows, 0.55, top, side, grassBand, 0.25);
    for (const [j, set] of rows) for (const i of set) {
      const edge = !(rows.get(j + 1)?.has(i) && rows.get(j - 1)?.has(i) && set.has(i - 1) && set.has(i + 1));
      if (edge && rand() < .22) treeSpots.push([(i + .5) * C, (j + .5) * C]);
    }
  }
  const m = addMesh(geo, lambert({ vertexColors: true }, `
    if(vUp>.5){ float ck=mod(floor(vW.x/2.)+floor(vW.z/2.),2.); diffuseColor.rgb*=.95+.07*ck+.06*vn(vW.xz*.15); }`), layers.detail);
  m.castShadow = true;
  // 樹：樹幹＋兩層方塊樹冠
  const n = Math.min(treeSpots.length, 2500);
  const trunk = new THREE.InstancedMesh(new THREE.BoxGeometry(.9, 2.4, .9).translate(0, 1.2 + .55, 0), new THREE.MeshLambertMaterial({ color: '#9a7356' }), n);
  const crown = new THREE.InstancedMesh(new THREE.BoxGeometry(3.4, 2.6, 3.4).translate(0, 3.6 + .55, 0), new THREE.MeshLambertMaterial({ color: '#ffffff' }), n);
  const cap = new THREE.InstancedMesh(new THREE.BoxGeometry(2.1, 1.3, 2.1).translate(0, 5.5 + .55, 0), new THREE.MeshLambertMaterial({ color: '#ffffff' }), n);
  const M = new THREE.Matrix4(), greens = ['#8fbf5a', '#7fb35a', '#a5cc68', '#b6d47a'].map(col);
  for (let k = 0; k < n; k++) {
    const [x, y] = treeSpots[k], s = .75 + rand() * .5;
    M.makeRotationY(Math.floor(rand() * 4) * Math.PI / 8).scale(new THREE.Vector3(s, s, s)).setPosition(x, 0, -y);
    trunk.setMatrixAt(k, M); crown.setMatrixAt(k, M); cap.setMatrixAt(k, M);
    const g = greens[k % 4]; crown.setColorAt(k, g); cap.setColorAt(k, g.clone().offsetHSL(0, 0, .06));
  }
  for (const t of [trunk, crown, cap]) { t.castShadow = true; t.receiveShadow = true; layers.detail.add(t); }
}
// 建築：低矮體素方塊（2 / 3 / 4 m 三種高度），奶油牆＋屋頂色帶
{
  const geo = new Geo();
  const roofs = ['#e9a273', '#f0c08c', '#c9b3e6', '#f4d8ac', '#e48f6a', '#d9c2ee'].map(col);
  const wall = col('#f4e6cc'), wall2 = col('#efdcc0');
  let k = 0;
  for (const b of MAP.buildings) {
    const lvl = b[0], poly = b.slice(1);
    const rows = voxelize(poly);
    const roof = roofs[(k++ * 7 + lvl) % roofs.length];
    voxelMesh(geo, rows, [0, 2, 3, 4][lvl], roof, k % 2 ? wall : wall2, roof, 0.45);
  }
  const m = addMesh(geo, lambert({ vertexColors: true }, `
    if(vUp>.5){ float ck=mod(floor(vW.x/2.)+floor(vW.z/2.),2.); diffuseColor.rgb*=.94+.07*ck; }
    else { // 側面：小窗格
      float u=fract((vW.x+vW.z)/2.); float hv=vW.y;
      float win=step(.3,u)*step(u,.7)*step(.9,hv)*step(hv,1.55);
      diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.66,.62,.86),win*.85);
      diffuseColor.rgb*=mix(.86,1.,smoothstep(0.,1.2,hv));
    }`), layers.detail);
  m.castShadow = true; m.receiveShadow = true;
}

// ---------------- 玩家小雲 ----------------
const player = new THREE.Group(); scene.add(player);
const cloudBody = new THREE.Group(); player.add(cloudBody); cloudBody.scale.setScalar(3.2);
{
  const mat = new THREE.MeshLambertMaterial({ color: '#ffffff', emissive: '#fff4fb', emissiveIntensity: .45 });
  const cubes = [[0, 0, 0, 3.6], [2.6, -.3, .3, 2.6], [-2.5, -.2, -.2, 2.8], [.9, 1.7, -.2, 2.6], [-1.1, 1.4, .4, 2.3], [0, -.2, 2, 2.4], [.4, -.1, -2, 2.4]];
  for (const [x, y, z, s] of cubes) { const m = new THREE.Mesh(new THREE.BoxGeometry(s, s, s), mat); m.position.set(x, y, z); m.castShadow = true; cloudBody.add(m); }
  const eye = new THREE.MeshBasicMaterial({ color: '#5b4a86' });
  for (const x of [-.8, .8]) { const e = new THREE.Mesh(new THREE.BoxGeometry(.45, .7, .2), eye); e.position.set(x, .4, -1.85); cloudBody.add(e); }
  const blush = new THREE.MeshBasicMaterial({ color: '#ffb3c8' });
  for (const x of [-1.5, 1.5]) { const e = new THREE.Mesh(new THREE.BoxGeometry(.6, .3, .2), blush); e.position.set(x, -.2, -1.85); cloudBody.add(e); }
}
// 朝向光扇（60°）
const fan = new THREE.Mesh(new THREE.CircleGeometry(34, 32, Math.PI / 2 - Math.PI / 6, Math.PI / 3).rotateX(-Math.PI / 2),
  new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uTime },
    vertexShader: `varying vec2 vP; void main(){ vP=position.xz; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `uniform float uTime; varying vec2 vP; void main(){ float r=length(vP)/34.; float a=(1.-smoothstep(.05,1.,r))*.55*(.85+.15*sin(uTime*2.));
      gl_FragColor=vec4(vec3(1.,.92,.7)*a,a); }`,
  }));
fan.position.y = 0.9; player.add(fan);
// 定位精度光暈
const halo = new THREE.Mesh(new THREE.RingGeometry(.92, 1, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#fff7e6', transparent: true, opacity: .45, depthWrite: false }));
halo.position.y = 0.85; halo.visible = false; player.add(halo);
// 腳下影子圈
const foot = new THREE.Mesh(new THREE.CircleGeometry(9, 24).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#6a4fa8', transparent: true, opacity: .38, depthWrite: false }));
foot.position.y = 0.8; player.add(foot);

// ---------------- 光點 ----------------
function glowTex(stops) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const x = c.getContext('2d'), g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (const [o, s] of stops) g.addColorStop(o, s);
  x.fillStyle = g; x.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const TEX_HALO = glowTex([[0, 'rgba(255,214,110,.95)'], [.3, 'rgba(255,190,90,.6)'], [.6, 'rgba(255,140,190,.22)'], [1, 'rgba(255,140,190,0)']]);
const gemGeo = new THREE.OctahedronGeometry(4.5, 0);
const gemMat = new THREE.MeshLambertMaterial({ color: '#ffd36b', emissive: '#ffb347', emissiveIntensity: .75, flatShading: true });
const TEX_CORE = glowTex([[0, 'rgba(255,255,255,1)'], [.4, 'rgba(255,248,210,.95)'], [1, 'rgba(255,230,160,0)']]);
const pillarMat = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, uniforms: { uTime },
  vertexShader: `varying float vY; void main(){ vY=position.y; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
  fragmentShader: `uniform float uTime; varying float vY; void main(){ float a=(1.-smoothstep(0.,26.,vY))*.35*(.8+.2*sin(uTime*3.+vY*.3)); gl_FragColor=vec4(vec3(1.,.9,.65)*a,a); }`,
});
const pillarGeo = new THREE.CylinderGeometry(1.4, 1.4, 26, 12, 1, true).translate(0, 13, 0);
const lights = [];
function makeLight(x, y) {
  const g = new THREE.Group(); g.position.set(x, 0, -y);
  const h = new THREE.Sprite(new THREE.SpriteMaterial({ map: TEX_HALO, depthWrite: false, transparent: true }));
  const c = new THREE.Sprite(new THREE.SpriteMaterial({ map: TEX_CORE, depthWrite: false, transparent: true }));
  h.scale.setScalar(26); c.scale.setScalar(8);
  const p = new THREE.Mesh(pillarGeo, pillarMat);
  const gem = new THREE.Mesh(gemGeo, gemMat); gem.position.y = 7; gem.castShadow = true; c.position.y = 7; h.position.y = 6;
  g.add(p, h, c, gem); g.userData.gem = gem; scene.add(g);
  return { g, h, c, x, y, ph: rand() * 6.28, state: 'idle', t: 0 };
}
const SP = MAP.spawn;
function segCross(ax, ay, bx, by, cx, cy, dx, dy) {
  const d = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx); if (!d) return false;
  const u = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / d, v = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / d;
  return u > 0 && u < 1 && v > 0 && v < 1;
}
const crossesWind = (ax, ay, bx, by) => windSegs.some(s => segCross(ax, ay, bx, by, s[0], s[1], s[2], s[3]));
function spawnLights(px, py) {
  for (const l of lights) scene.remove(l.g);
  lights.length = 0;
  const cand = [];
  for (let k = 0; k < SP.length; k += 2) {
    const d = Math.hypot(SP[k] - px, SP[k + 1] - py);
    if (d > 30 && d < 260) cand.push([SP[k], SP[k + 1]]);
  }
  for (let k = cand.length - 1; k > 0; k--) { const j = Math.floor(Math.random() * (k + 1)); [cand[k], cand[j]] = [cand[j], cand[k]]; }
  const picked = [];
  // 先選同一側街區（不跨風帶），不夠再放寬
  for (const strict of [true, false]) for (const c of cand) {
    if (picked.length >= LIGHTS) break;
    if (picked.some(p => Math.hypot(p[0] - c[0], p[1] - c[1]) < MIN_GAP)) continue;
    if (strict && crossesWind(px, py, c[0], c[1])) continue;
    picked.push(c);
  }
  for (const [x, y] of picked) lights.push(makeLight(x, y));
  bag.total = lights.length; $('#bagT').textContent = bag.total; bag.n = 0; $('#bagN').textContent = 0;
}

// ---------------- 狀態 ----------------
const start = ll2m(24.8263, 121.0126);           // 模擬起點：縣政府前廣場
const st = {
  cx: start[0], cy: start[1], x: start[0], y: start[1], tx: start[0], ty: start[1],
  heading: 0, headingT: 0, camYaw: 0, faceUp: true, hasCompass: false,
  width: ZOOM_DEF, widthT: ZOOM_DEF, mode: 'title', gps: false, acc: 0, lastMove: performance.now(), speed: 0, simplified: false,
};
const bag = { n: 0, total: 0, items: {}, memories: JSON.parse(localStorage.getItem('memories') || '[]'), picks: 0 };

// ---------------- 介面 ----------------
// 世界內飄字：從地圖上的某一點浮起再淡出（取代彈出提示框）
const floats = [];
function floatText(html, wx, wy, h = 12, life = 2.4, small = false) {
  const el = document.createElement('div'); el.className = 'ftxt' + (small ? ' s' : ''); el.innerHTML = html; $('#fx').appendChild(el);
  floats.push({ el, wx, wy, h, t: 0, life });
}
let hintT;
function hint(txt, ms = 5000) { const h = $('#hint'); h.textContent = txt; h.style.opacity = 1; clearTimeout(hintT); if (ms) hintT = setTimeout(() => h.style.opacity = 0, ms); }
let speechT;
function speech(txt, ms = 5500) { $('#speechTxt').textContent = txt; const s = $('#speech'); s.style.opacity = 1; clearTimeout(speechT); speechT = setTimeout(() => s.style.opacity = 0, ms); }
function renderChips() {
  $('#chips').innerHTML = Object.entries(bag.items).map(([k, v]) => `<div class="chip">${k} ×${v}</div>`).join('')
    + (bag.memories.length ? `<div class="chip">記憶泡泡 ×${bag.memories.length}</div>` : '');
}
$('#osm').addEventListener('pointerup', e => { e.stopPropagation(); window.open('https://www.openstreetmap.org/copyright', '_blank'); });
$('#compass').addEventListener('pointerup', e => {
  e.stopPropagation();
  st.faceUp = !st.faceUp; $('#cmode').textContent = st.faceUp ? '面朝上' : '北方朝上';
  hint(st.faceUp ? '地圖跟著手機朝向轉' : '地圖固定北方朝上', 2000);
});
const DIR8 = ['北', '東北', '東', '東南', '南', '西南', '西', '西北'];
const dirName = (dx, dy) => DIR8[Math.round(((Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360) / 45) % 8];

// 音效（叮）
let actx;
function ding(f = 1320, d = .35, v = .12) {
  try {
    actx ||= new (window.AudioContext || window.webkitAudioContext)();
    const o = actx.createOscillator(), g = actx.createGain(); o.type = 'sine'; o.frequency.value = f;
    g.gain.setValueAtTime(v, actx.currentTime); g.gain.exponentialRampToValueAtTime(.001, actx.currentTime + d);
    o.connect(g).connect(actx.destination); o.start(); o.stop(actx.currentTime + d);
  } catch { }
}

// ---------------- 開始：定位與方向權限（iPhone 需在點擊當下要求） ----------------
async function begin() {
  if (st.mode !== 'title') return;
  st.mode = 'play';
  $('#title').style.opacity = 0; setTimeout(() => $('#title').remove(), 900);
  ding(880, .25, .08);
  speech('走路時看前面，聽到叮聲再停下來看手機。');
  if (navigator.geolocation) {
    navigator.geolocation.watchPosition(onPos, onPosErr, { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
  } else onPosErr();
  try {
    if (typeof DeviceOrientationEvent !== 'undefined' && DeviceOrientationEvent.requestPermission) {
      const r = await DeviceOrientationEvent.requestPermission();
      if (r === 'granted') addEventListener('deviceorientation', onOrient);
    } else {
      addEventListener('deviceorientationabsolute', onOrient);
      addEventListener('deviceorientation', onOrient);
    }
  } catch { }
  try { await navigator.wakeLock?.request('screen'); } catch { }
  spawnLights(st.x, st.y);
  setTimeout(() => { if (!st.gps) simMode('定位中…先拖曳小雲散步看看'); }, 6000);
}
$('#title').addEventListener('pointerup', begin);
let simShown = false;
function simMode(msg) {
  if (simShown) return; simShown = true;
  hint(msg || '拖曳小雲，在雲海上散步', 6000);
}
let lastFix = null;
function onPos(p) {
  const [x, y] = ll2m(p.coords.latitude, p.coords.longitude);
  if (Math.abs(x) > HALF - 20 || Math.abs(y) > HALF - 20) {
    if (!st.gps) simMode('你不在竹北試點區，先拖曳小雲散步看看');
    return;
  }
  st.acc = p.coords.accuracy || 0;
  if (st.acc > 30 && st.gps) return;                     // 企劃 4.3：精度 > 30 m 的點丟掉
  const now = performance.now();
  if (lastFix) {
    const d = Math.hypot(x - lastFix.x, y - lastFix.y), dt = (now - lastFix.t) / 1000;
    st.speed = dt > 0 ? d / dt * 3.6 : 0;                 // km/h
    if (d > 1.5) { st.lastMove = now; if (!st.hasCompass) st.headingT = Math.atan2(x - lastFix.x, y - lastFix.y) * 180 / Math.PI; }
  }
  lastFix = { x, y, t: now };
  if (!st.gps) { st.gps = true; st.x = st.cx = x; st.y = st.cy = y; hint('已連上定位，跟著你的腳步走', 3500); spawnLights(x, y); }
  st.tx = x; st.ty = y;
}
function onPosErr() { if (!st.gps) simMode('沒有定位也沒關係，拖曳小雲散步看看'); }
function onOrient(e) {
  let h = null;
  if (e.webkitCompassHeading != null) h = e.webkitCompassHeading;
  else if (e.absolute && e.alpha != null) h = 360 - e.alpha;
  if (h == null || isNaN(h)) return;
  h += (screen.orientation?.angle || window.orientation || 0);
  st.hasCompass = true; st.headingT = h;
}

// ---------------- 觸控：拖曳小雲、兩指縮放、點光點 ----------------
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.6), hit = new THREE.Vector3();
const pointers = new Map(); let drag = null, pinch = null, downAt = null, memDrag = null;
function groundAt(cx, cy) {
  ndc.set(cx / innerWidth * 2 - 1, -(cy / innerHeight) * 2 + 1); ray.setFromCamera(ndc, camera);
  return ray.ray.intersectPlane(ground, hit) ? [hit.x, -hit.z] : null;
}
function screenOf(x, y, h = 0) { const v = new THREE.Vector3(x, h, -y).project(camera); return [(v.x + 1) / 2 * innerWidth, (1 - v.y) / 2 * innerHeight, v.z]; }
canvas.addEventListener('pointerdown', e => {
  if (st.mode !== 'play') return;
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, [e.clientX, e.clientY]);
  if (pointers.size === 2) {
    drag = null; const [a, b] = [...pointers.values()];
    pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), w: st.widthT };
  } else if (pointers.size === 1) {
    downAt = [e.clientX, e.clientY, performance.now()];
    const ms = memScreen();
    if (ms && mem.mode !== 'absorb' && mem.mode !== 'rise' && Math.hypot(ms[0] - e.clientX, ms[1] - e.clientY) < ms[2] + 16) {
      memDrag = { x: e.clientX, y: e.clientY, moved: false, wasNaming: mem.mode === 'name' }; mem.idle = 0; return;
    }
    if (mem && mem.mode === 'name') stopNaming();
    const [sx, sy] = screenOf(st.x, st.y, 4);
    if (!st.gps && Math.hypot(sx - e.clientX, sy - e.clientY) < 70) drag = { ok: true };
  }
});
canvas.addEventListener('pointermove', e => {
  if (!pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId, [e.clientX, e.clientY]);
  if (memDrag && mem) {
    mem.idle = 0;
    if (!memDrag.moved && Math.hypot(e.clientX - memDrag.x, e.clientY - memDrag.y) > 10) { memDrag.moved = true; if (mem.mode === 'name') nameEl.blur(); mem.mode = 'drag'; }
    if (memDrag.moved) { mem.fx = e.clientX; mem.fy = e.clientY; }
    return;
  }
  if (pinch && pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    st.widthT = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, pinch.w * pinch.d / Math.max(10, Math.hypot(a[0] - b[0], a[1] - b[1]))));
  } else if (drag) {
    const g = groundAt(e.clientX, e.clientY + 40);   // 小雲在手指上方一點，不被手指擋住
    if (g) {
      const lim = HALF - 30, nx = Math.max(-lim, Math.min(lim, g[0])), ny = Math.max(-lim, Math.min(lim, g[1]));
      const dx = nx - st.tx, dy = ny - st.ty;
      if (Math.hypot(dx, dy) > .5 && !st.hasCompass) st.headingT = Math.atan2(dx, dy) * 180 / Math.PI;
      st.tx = nx; st.ty = ny; st.lastMove = performance.now();
    }
  }
});
function up(e) {
  if (!pointers.has(e.pointerId)) return;
  pointers.delete(e.pointerId);
  if (pointers.size < 2) pinch = null;
  if (memDrag) {
    const md = memDrag; memDrag = null;
    if (mem) {
      mem.idle = 0;
      if (!md.moved) { if (!md.wasNaming) startNaming(); }
      else {
        const [px, py] = screenOf(st.x, st.y, 9);
        const toPlayer = Math.hypot(e.clientX - px, e.clientY - py) < 95, swipeDown = e.clientY - md.y > 110;
        if (toPlayer || swipeDown) absorbMemory(); else { mem.mode = 'idle'; }
      }
    }
    if (pointers.size === 0) { drag = null; downAt = null; }
    return;
  }
  if (pointers.size === 0) {
    if (!drag && downAt && Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) < 12 && performance.now() - downAt[2] < 400) tapAt(e.clientX, e.clientY);
    drag = null; downAt = null;
  }
}
canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
canvas.addEventListener('wheel', e => { e.preventDefault(); st.widthT = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, st.widthT * Math.exp(e.deltaY * .001))); }, { passive: false });
addEventListener('gesturestart', e => e.preventDefault());
addEventListener('contextmenu', e => e.preventDefault());
function tapAt(cx, cy) {
  let best = null, bd = 60;
  for (const l of lights) {
    if (l.state !== 'idle') continue;
    const [sx, sy] = screenOf(l.x, l.y, 4); const d = Math.hypot(sx - cx, sy - cy);
    if (d < bd) { bd = d; best = l; }
  }
  if (!best) return;
  const d = Math.hypot(best.x - st.x, best.y - st.y);
  if (d <= PICK_R) collect(best);
  else { floatText(`還差 <b>${Math.round(d - PICK_R)} m</b>`, best.x, best.y, 14, 1.6, true); ding(660, .15, .05); }
}

// ---------------- 撿光點 ----------------
function rollDrop() { let r = Math.random(); for (const [n, p, q] of DROPS) { if ((r -= p) <= 0) return [n, q]; } return ['木材', 2]; }
function collect(l) {
  if (l.state !== 'idle') return;
  l.state = 'fly'; l.t = 0; l.sx = l.x; l.sy = l.y;
  ding(1320, .3, .1); setTimeout(() => ding(1760, .4, .08), 90);
}
function landed(l) {
  scene.remove(l.g); l.state = 'gone';
  const [name, q] = rollDrop();
  bag.items[name] = (bag.items[name] || 0) + q; bag.n++; bag.picks++;
  $('#bagN').textContent = bag.n; renderChips();
  burst(st.x, st.y);
  floatText(`✦ 撿到 <b>${name} ×${q}</b>`, l.sx, l.sy, 14);
  // 路邊記憶（企劃 4.8）：10%，每日最多 3 顆；原型第一次撿必出，方便看效果
  const today = new Date().toISOString().slice(0, 10);
  const todayN = bag.memories.filter(m => m.date === today).length;
  if (!mem && todayN < 3 && (bag.picks === 1 || Math.random() < .1)) setTimeout(() => spawnMemory(l.sx, l.sy), 500);
  if (lights.every(x => x.state === 'gone')) setTimeout(() => { spawnLights(st.x, st.y); floatText('雲海又飄來了新的光點', st.x, st.y, 16, 2.6); }, 1800);
}
// ---------------- 路邊記憶泡泡（企劃 4.8）：場景裡的物件，不跳卡片 ----------------
// 流程：光點旁浮起 → 飄到小雲身邊 → 點泡泡寫名字（手寫紙條）／點環繞光粒選圖示 → 往小雲拖或往下滑收進背包；5 秒沒操作自動收起
const SHAPES = [['☁', '#8FCBEF', '#4f86b8'], ['✿', '#FFAFC6', '#c4577a'], ['★', '#FAD28A', '#b8822a'], ['♥', '#FF9AA8', '#c2465b'], ['☾', '#B9A6F0', '#6a55b0'], ['❀', '#A5E5D9', '#3f9c8a']];
const MEM_IDLE = 5;
const bubCanvas = document.createElement('canvas'); bubCanvas.width = bubCanvas.height = 256;
const bubTex = new THREE.CanvasTexture(bubCanvas); bubTex.colorSpace = THREE.SRGBColorSpace;
function drawBubble(shape) {
  const x = bubCanvas.getContext('2d'), c = shape < 0 ? '#E4BAFF' : SHAPES[shape][1];
  x.clearRect(0, 0, 256, 256);
  let g = x.createRadialGradient(128, 128, 70, 128, 128, 128); g.addColorStop(0, c + 'aa'); g.addColorStop(1, c + '00');
  x.fillStyle = g; x.fillRect(0, 0, 256, 256);
  g = x.createRadialGradient(100, 92, 6, 128, 128, 92);
  g.addColorStop(0, '#ffffff'); g.addColorStop(.35, '#fff3fb'); g.addColorStop(.8, c); g.addColorStop(1, c);
  x.globalAlpha = .9; x.fillStyle = g; x.beginPath(); x.arc(128, 128, 88, 0, 7); x.fill(); x.globalAlpha = 1;
  x.strokeStyle = 'rgba(255,255,255,.8)'; x.lineWidth = 3; x.stroke();
  x.strokeStyle = 'rgba(255,255,255,.95)'; x.lineWidth = 9; x.lineCap = 'round'; x.beginPath(); x.arc(128, 128, 70, Math.PI * 1.08, Math.PI * 1.42); x.stroke();
  x.lineWidth = 5; x.beginPath(); x.arc(128, 128, 70, Math.PI * 1.52, Math.PI * 1.6); x.stroke();
  x.save(); x.translate(128, 136); x.shadowColor = '#fff'; x.shadowBlur = 16;
  if (shape < 0) {   // 預設：四芒星
    x.fillStyle = '#fffbe9'; x.beginPath();
    for (let k = 0; k < 8; k++) { const r = k % 2 ? 9 : 34, a = k * Math.PI / 4 - Math.PI / 2; x.lineTo(Math.cos(a) * r, Math.sin(a) * r); }
    x.closePath(); x.fill();
  } else {
    x.font = '900 72px "Segoe UI Symbol","Apple Symbols","Noto Sans Symbols 2",sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.lineWidth = 8; x.strokeStyle = SHAPES[shape][2]; x.strokeText(SHAPES[shape][0], 0, 0); x.fillStyle = '#fff'; x.fillText(SHAPES[shape][0], 0, 0);
  }
  x.restore(); bubTex.needsUpdate = true;
}
const bubble = new THREE.Sprite(new THREE.SpriteMaterial({ map: bubTex, transparent: true, depthTest: false, depthWrite: false }));
bubble.renderOrder = 50; bubble.visible = false; scene.add(bubble);
let mem = null;   // { mode:'rise'|'idle'|'name'|'drag'|'absorb', p:Vector3, idle, shape, t }
const moteEls = SHAPES.map(([g, c, d], i) => {
  const e = document.createElement('div'); e.className = 'mote'; e.textContent = g;
  e.style.setProperty('--c', c); e.style.setProperty('--d', d); e.style.setProperty('--dl', (i * .27) + 's');
  e.addEventListener('pointerdown', ev => { ev.stopPropagation(); ev.preventDefault(); pickShape(i); });
  $('#motes').appendChild(e); return e;
});
const nameEl = $('#memName'), slipEl = $('#slip');
function spawnMemory(x, y) {
  if (mem) return;
  mem = { mode: 'rise', p: new THREE.Vector3(x, 10, -y), from: new THREE.Vector3(x, 10, -y), t: 0, idle: 0, shape: -1, scale: .2 };
  nameEl.value = ''; $('#slipN').textContent = ''; drawBubble(-1); bubble.visible = true;
  ding(1046, .5, .07); setTimeout(() => ding(1568, .6, .06), 160);
  speech('點泡泡寫名字，拖到我身上就收好囉', 5200);
}
function pickShape(i) {
  if (!mem || mem.mode === 'absorb') return;
  mem.shape = i; mem.idle = 0; drawBubble(i); mem.pop = 1;
  moteEls.forEach((e, j) => e.classList.toggle('sel', i === j));
  ding([1046, 1175, 1319, 1397, 1568, 1760][i], .3, .07);
  sparkle(mem.p, SHAPES[i][1]);
}
function startNaming() {
  if (!mem || mem.mode === 'absorb') return;
  mem.mode = 'name'; mem.idle = 0;
  slipEl.style.display = 'block'; slipEl.style.pointerEvents = 'auto'; nameEl.focus({ preventScroll: true });
  ding(1319, .2, .05);
}
function stopNaming() { if (mem && mem.mode === 'name') { mem.mode = 'idle'; mem.idle = 0; } slipEl.style.pointerEvents = 'none'; nameEl.blur(); }
nameEl.addEventListener('input', () => { if (mem) mem.idle = 0; $('#slipN').textContent = nameEl.value.length ? `${[...nameEl.value].length}/12` : ''; });
nameEl.addEventListener('compositionupdate', () => { if (mem) mem.idle = 0; });
nameEl.addEventListener('keydown', e => { if (mem) mem.idle = 0; if (e.key === 'Enter') { e.preventDefault(); stopNaming(); } });
nameEl.addEventListener('blur', () => { if (mem && mem.mode === 'name') { mem.mode = 'idle'; mem.idle = 0; } slipEl.style.pointerEvents = 'none'; });
function absorbMemory() {
  if (!mem || mem.mode === 'absorb') return;
  nameEl.blur(); slipEl.style.pointerEvents = 'none';
  mem.mode = 'absorb'; mem.t = 0; mem.from = mem.p.clone();
  // 吸入音（佔位）：上滑音
  try {
    actx ||= new (window.AudioContext || window.webkitAudioContext)();
    const o = actx.createOscillator(), g = actx.createGain(), t = actx.currentTime; o.type = 'triangle';
    o.frequency.setValueAtTime(420, t); o.frequency.exponentialRampToValueAtTime(1700, t + .38);
    g.gain.setValueAtTime(.001, t); g.gain.exponentialRampToValueAtTime(.09, t + .08); g.gain.exponentialRampToValueAtTime(.001, t + .42);
    o.connect(g).connect(actx.destination); o.start(); o.stop(t + .45);
  } catch { }
}
function finishMemory() {
  const name = [...nameEl.value.trim()].slice(0, 12).join('');
  // 只記名字、圖示和日期，不記座標或地點（企劃 4.8）
  bag.memories.push({ name, shape: Math.max(0, mem.shape), date: new Date().toISOString().slice(0, 10) });
  localStorage.setItem('memories', JSON.stringify(bag.memories));
  burst(st.x, st.y); sparkle(new THREE.Vector3(st.x, 9, -st.y), mem.shape < 0 ? '#E4BAFF' : SHAPES[mem.shape][1], 26);
  ding(1568, .35, .09); setTimeout(() => ding(2093, .5, .07), 110);
  floatText(name ? `記憶「${name}」收進背包` : '記憶泡泡收進背包・回島再取名', st.x, st.y, 18, 2.6);
  bubble.visible = false; slipEl.style.display = 'none'; moteEls.forEach(e => { e.style.display = 'none'; e.classList.remove('sel'); });
  mem = null; renderChips();
}
const _v = new THREE.Vector3(), _plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
function worldAtScreen(cx, cy, h) {
  ndc.set(cx / innerWidth * 2 - 1, -(cy / innerHeight) * 2 + 1); ray.setFromCamera(ndc, camera);
  _plane.constant = -h; return ray.ray.intersectPlane(_plane, _v) ? _v.clone() : null;
}
function pxToWorld(p) { return p.distanceTo(camera.position) * 2 * Math.tan(camera.fov * Math.PI / 360) / innerHeight; }
function memScreen() {
  if (!mem) return null;
  const v = mem.p.clone().project(camera);
  return [(v.x + 1) / 2 * innerWidth, (1 - v.y) / 2 * innerHeight, mem.rpx || 48];
}
function updateMemory(dt, now) {
  if (!mem) return;
  const t = now / 1000;
  mem.t += dt;
  let target = null, px = 100;
  const H = 16;
  if (mem.mode === 'rise') {
    const e = Math.min(1, mem.t / .9), ee = 1 - (1 - e) ** 3;
    mem.p.set(mem.from.x, 10 + ee * 14, mem.from.z); mem.scale = .2 + .8 * ee;
    if (e >= 1) { mem.mode = 'idle'; mem.idle = 0; }
  } else if (mem.mode === 'idle') {
    // 飄在小雲右上方，跟著鏡頭的右方向
    const ps = screenOf(st.x, st.y, 9); target = worldAtScreen(ps[0] + 84, ps[1] - 92, H);
  } else if (mem.mode === 'name') {
    target = worldAtScreen(innerWidth / 2, innerHeight * .24, H); px = 128;   // 升到畫面上方，避開手機鍵盤
  } else if (mem.mode === 'drag') {
    target = worldAtScreen(mem.fx, mem.fy - 10, H);
  } else if (mem.mode === 'absorb') {
    const e = Math.min(1, mem.t / .45), ee = e * e;
    const to = new THREE.Vector3(st.x, 9, -st.y);
    mem.p.lerpVectors(mem.from, to, ee); mem.p.y += Math.sin(e * Math.PI) * 6; mem.scale = 1 - ee * .9;
    if (Math.random() < .7) sparkle(mem.p, mem.shape < 0 ? '#E4BAFF' : SHAPES[mem.shape][1], 1);
    if (e >= 1) { finishMemory(); return; }
  }
  if (target) {
    const k = mem.mode === 'drag' ? 1 - Math.exp(-dt * 30) : 1 - Math.exp(-dt * 5);
    mem.p.lerp(target, k); mem.scale += (1 - mem.scale) * (1 - Math.exp(-dt * 6));
  }
  // 自動收起：5 秒沒有操作（打字、點、拖都算操作）
  if (mem.mode === 'idle' || mem.mode === 'name') { mem.idle += dt; if (mem.idle > MEM_IDLE) { absorbMemory(); } }
  // 大小固定在螢幕上約 100 px，呼吸＋輕輕上下浮
  mem.pxT = mem.pxT ? mem.pxT + (px - mem.pxT) * (1 - Math.exp(-dt * 6)) : px;
  mem.pop = Math.max(0, (mem.pop || 0) - dt * 3);
  const breath = 1 + Math.sin(t * 2.4) * .05 + mem.pop * .18;
  const wpp = pxToWorld(mem.p);
  bubble.position.copy(mem.p); bubble.position.y += Math.sin(t * 1.7) * .25 * wpp * 10;
  bubble.scale.setScalar(mem.pxT * 1.45 * wpp * mem.scale * breath);
  bubble.material.rotation = Math.sin(t * .9) * .06;
  const [sx, sy] = screenOf(bubble.position.x, -bubble.position.z, bubble.position.y);
  mem.rpx = mem.pxT * .5 * mem.scale;
  // 環繞光粒（6 個圖示）
  const show = mem.mode !== 'rise' && mem.mode !== 'absorb' && mem.mode !== 'drag';
  moteEls.forEach((e, i) => {
    if (!show) { e.style.display = 'none'; return; }
    const a = t * .45 + i / 6 * Math.PI * 2, r = mem.rpx + 30;
    e.style.display = 'flex';
    e.style.transform = `translate(${sx + Math.cos(a) * r}px,${sy + Math.sin(a) * r * .9}px) scale(${.9 + .08 * Math.sin(t * 3 + i)})`;
  });
  // 手寫紙條：取名中可打字；有名字時一直掛在泡泡下面
  const slipOn = mem.mode === 'name' || (nameEl.value && mem.mode !== 'absorb');
  slipEl.style.display = slipOn ? 'block' : 'none';
  if (slipOn) { const sc = mem.mode === 'name' ? 1 : .8; slipEl.style.transform = `translate(${sx}px,${sy + mem.rpx + 38}px) translate(-50%,0) scale(${sc})`; }
}
function sparkle(p, color, n = 12) {
  for (let k = 0; k < n; k++) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: TEX_CORE, color, blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false, transparent: true }));
    s.renderOrder = 51; s.position.copy(p); s.scale.setScalar(1.6 + Math.random() * 1.6); scene.add(s);
    const a = Math.random() * 6.28, v = 4 + Math.random() * 8;
    sparks.push({ s, vx: Math.cos(a) * v, vy: 2 + Math.random() * 8, vz: Math.sin(a) * v, life: .8 });
  }
}

// 撿到時的光粒
const sparks = [];
function burst(x, y) {
  for (let k = 0; k < 18; k++) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: TEX_CORE, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    s.position.set(x, 5, -y); s.scale.setScalar(2.4); scene.add(s);
    const a = Math.random() * 6.28, v = 8 + Math.random() * 10;
    sparks.push({ s, vx: Math.cos(a) * v, vy: 6 + Math.random() * 10, vz: Math.sin(a) * v, life: 1 });
  }
}

// ---------------- 每一格 ----------------
const tagEls = [];
function tagEl(i) { if (!tagEls[i]) { const e = document.createElement('div'); e.className = 'tag glowtxt'; $('#tags').appendChild(e); tagEls[i] = e; } return tagEls[i]; }
const angLerp = (a, b, k) => a + (((b - a + 540) % 360) - 180) * k;
let last = performance.now(), fpsAcc = 0, fpsN = 0, fpsT = 0, nearDinged = new Set();
const showFps = Q.has('fps');
if (showFps) $('#fps').style.display = 'block';
window.__stats = { fps: 0 };

function resize() {
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
}
addEventListener('resize', resize); resize();

function frame(now) {
  const dt = Math.min(.05, (now - last) / 1000); last = now; uTime.value = now / 1000;
  fpsAcc += dt; fpsN++;
  if (now - fpsT > 1000) { window.__stats.fps = Math.round(fpsN / fpsAcc); if (showFps) $('#fps').textContent = window.__stats.fps + ' fps'; fpsAcc = 0; fpsN = 0; fpsT = now; }

  // 位置平滑
  const k = 1 - Math.exp(-dt * (st.gps ? 2.5 : 12));
  st.x += (st.tx - st.x) * k; st.y += (st.ty - st.y) * k;
  st.heading = angLerp(st.heading, st.headingT, 1 - Math.exp(-dt / 0.3));
  // 安全：移動中（> 2 km/h）自動拉近、變淡、只留箭頭（企劃 4.7.5；只在真實定位時）
  const moving = st.gps && st.speed > 2 && now - st.lastMove < 3000;
  if (moving !== st.simplified) {
    st.simplified = moving; $('#dim').style.opacity = moving ? 1 : 0; layers.detail.visible = !moving;
  }
  const wTarget = st.simplified ? ZOOM_MIN : st.widthT;
  st.width += (wTarget - st.width) * (1 - Math.exp(-dt * 6));

  // 鏡頭：斜俯視 45°，玩家在畫面由下往上約 35%
  const yawT = st.mode === 'title' ? now / 1000 * 4 : (st.faceUp && st.hasCompass ? st.heading : 0);
  st.camYaw = st.mode === 'title' ? yawT : angLerp(st.camYaw, yawT, 1 - Math.exp(-dt / 0.3));
  const yaw = st.camYaw * Math.PI / 180, fx = Math.sin(yaw), fz = -Math.cos(yaw);
  const tanH = Math.tan(camera.fov * Math.PI / 360) * camera.aspect;
  const D = st.width / (2 * tanH);
  const tilt = Math.PI / 4, ahead = st.width * .3 / camera.aspect * .5;
  // 拖曳小雲時鏡頭先停住（否則地面會跟著手指跑），放開後再慢慢跟上
  if (!drag) { const kc = 1 - Math.exp(-dt * 3); st.cx += (st.x - st.cx) * kc; st.cy += (st.y - st.cy) * kc; }
  const tx = st.cx + fx * ahead, tz = -st.cy + fz * ahead;
  camera.position.set(tx - fx * D * Math.cos(tilt), D * Math.sin(tilt), tz - fz * D * Math.cos(tilt));
  camera.lookAt(tx, 0, tz);
  camera.far = D * 4; camera.updateProjectionMatrix();
  scene.fog.near = D * 1.05; scene.fog.far = D * 2.6;
  for (const m of seaMats) m.uniforms.uFogR.value.set(D * 1.05, D * 2.6);
  // 太陽固定在畫面左上
  const sx = -Math.cos(yaw) - fx * .6, sz = -Math.sin(yaw) - fz * .6;
  sun.position.set(tx + sx * 300, 420, tz + sz * 300); sun.target.position.set(tx, 0, tz);
  const sc = sun.shadow.camera, ext = st.width * 1.1;
  if (sc.right !== ext) { sc.left = -ext; sc.right = ext; sc.top = ext; sc.bottom = -ext; sc.near = 10; sc.far = 1200; sc.updateProjectionMatrix(); }

  // 玩家
  player.position.set(st.x, 0, -st.y);
  cloudBody.position.y = 9 + Math.sin(now / 1000 * 2.2) * .55;
  cloudBody.rotation.z = Math.sin(now / 1000 * 1.3) * .05;
  const hRad = -st.heading * Math.PI / 180;
  cloudBody.rotation.y = hRad; fan.rotation.y = hRad;
  halo.visible = st.gps && st.acc > 15; if (halo.visible) halo.scale.setScalar(st.acc);
  foot.scale.setScalar(1 - Math.sin(now / 1000 * 2.2) * .08);

  // 光點：呼吸、飄浮、撿取
  const stopped = now - st.lastMove > STOP_SEC * 1000 && !drag;
  let nearest = null, nd = 1e9;
  lights.forEach((l, i) => {
    if (l.state === 'gone') return;
    const t = now / 1000 + l.ph, b = 1 + Math.sin(t * 2.2) * .18;
    if (l.state === 'fly') {
      l.t += dt / .6; const e = Math.min(1, l.t), ee = e * e * (3 - 2 * e);
      l.x = l.sx + (st.x - l.sx) * ee; l.y = l.sy + (st.y - l.sy) * ee;
      l.g.position.set(l.x, Math.sin(e * Math.PI) * 14, -l.y); l.g.scale.setScalar(1 - e * .6);
      if (e >= 1) landed(l);
      return;
    }
    const bob = 10 + Math.sin(t * 1.6) * 1.2; l.c.position.y = bob; l.h.position.y = bob - 1;
    const gem = l.g.userData.gem; gem.position.y = bob; gem.rotation.y = t * 1.2; gem.scale.setScalar(.9 + .12 * b);
    l.h.scale.setScalar(42 * b); l.c.scale.setScalar(12 * (2 - b) * .9);
    l.h.material.opacity = .75 + .25 * Math.sin(t * 2.2);
    l.g.visible = !st.simplified;
    const d = Math.hypot(l.x - st.x, l.y - st.y);
    if (d < nd) { nd = d; nearest = l; }
    if (d <= PICK_R) {
      if (!nearDinged.has(l)) { nearDinged.add(l); ding(1567, .3, .09); }
      if (stopped && st.mode === 'play') collect(l);
    }
  });

  // 介面：每個看得到的光點頭上一個距離字；最近的光點在畫面外時，邊緣出現方向雲標
  let ti = 0;
  if (!st.simplified) for (const l of lights) {
    if (l.state !== 'idle') continue;
    const [sx, sy, sz] = screenOf(l.x, l.y, 11);
    if (sz < 1 && sx > 0 && sx < innerWidth && sy > 70 && sy < innerHeight - 30) {
      const el = tagEl(ti++); el.style.display = 'block'; el.style.left = sx + 'px'; el.style.top = sy + 'px';
      const d = Math.round(Math.hypot(l.x - st.x, l.y - st.y)); el.textContent = d <= PICK_R ? (stopped ? '✦' : '停下來撿') : d + ' m';
    }
  }
  for (let i = ti; i < tagEls.length; i++) tagEls[i].style.display = 'none';
  const ar = $('#arrow');
  if (nearest && st.mode !== 'title') {
    const [sx, sy, sz] = screenOf(nearest.x, nearest.y, 4);
    const on = sz < 1 && sx > 20 && sx < innerWidth - 20 && sy > 90 && sy < innerHeight - 40;
    if (!on || st.simplified) {
      const cx = innerWidth / 2, cy = innerHeight * .62;
      let ang = Math.atan2(sy - cy, sx - cx); if (sz >= 1) ang += Math.PI;
      const rx = innerWidth / 2 - 70, ry = innerHeight * .3;
      const px = cx + Math.cos(ang) * rx, py = Math.max(110, Math.min(innerHeight - 60, cy + Math.sin(ang) * ry));
      ar.style.display = 'block'; ar.style.transform = `translate(${px}px,${py}px)`;
      ar.querySelector('i').style.transform = `rotate(${ang}rad) translate(46px,-9px)`;
      $('#arrowTxt').textContent = `${dirName(nearest.x - st.x, nearest.y - st.y)}方 ${Math.round(nd)} m`;
    } else ar.style.display = 'none';
  } else ar.style.display = 'none';
  $('#needle').style.transform = `rotate(${-st.camYaw}deg)`;

  updateMemory(dt, now);
  { // 雲鯨寶寶的對話泡泡掛在小雲下方；取名時先收起來（避開鍵盤）
    const [px, py] = screenOf(st.x, st.y, 0), sp = $('#speech');
    sp.style.transform = `translate(${px}px,${py + 30}px) translate(-50%,0)`;
    if (mem && mem.mode === 'name') sp.style.opacity = 0;
  }
  for (let i = floats.length - 1; i >= 0; i--) {
    const f = floats[i]; f.t += dt; const e = f.t / f.life;
    const [x, y] = screenOf(f.wx, f.wy, f.h);
    const rise = 110 * (1 - (1 - Math.min(1, e)) ** 2), sc = e < .15 ? .6 + e / .15 * .4 : 1;
    f.el.style.transform = `translate(${x}px,${y - rise}px) translate(-50%,-100%) scale(${sc})`;
    f.el.style.opacity = e < .12 ? e / .12 : e > .7 ? Math.max(0, (1 - e) / .3) : 1;
    if (e >= 1) { f.el.remove(); floats.splice(i, 1); }
  }
  for (let i = sparks.length - 1; i >= 0; i--) {
    const p = sparks[i]; p.life -= dt * 1.4; p.vy -= 20 * dt;
    p.s.position.x += p.vx * dt; p.s.position.y += p.vy * dt; p.s.position.z += p.vz * dt; p.s.material.opacity = Math.max(0, p.life);
    if (p.life <= 0) { scene.remove(p.s); sparks.splice(i, 1); }
  }
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
$('#loading').style.opacity = 0; setTimeout(() => $('#loading').remove(), 700);
window.__game = { st, lights, collect, begin, spawnLights, MAP, spawnMemory, get mem() { return mem; }, bag, memScreen };
window.__proj = (x, y, h) => screenOf(x, y, h).slice(0, 2);
