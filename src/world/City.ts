import { buildDecks, joinPaths, joinRoads } from './decks';
import { GeoBuilder, canvasTexture } from './meshes';
import { RoadIndex, RoadHit } from './RoadIndex';
import { buildRoads } from './roadMeshes';
import { CELL_NAME } from './cells';
import * as THREE from '../engine';
import { mergeGeometries } from '../engine';
import { BOUND, mulberry32 } from '../config';
import { CollisionWorld } from './Collision';
import { WorldData, Edge, terrainHeight } from './WorldData';
import { Stores } from './Stores';
import { buildTolls } from './Tolls';
import { Railway, layLines } from './Railway';
import { LANE } from './lanes';
import { waterMesh } from './Water';

/** Facade tile: 8 bays x 8 floors (3.2 m each). Returns the colour map and the night-time window map. */
function facade(style: number, rng: () => number) {
  const S = 512, C = 64;
  const lit = document.createElement('canvas');
  lit.width = lit.height = S;
  const lctx = lit.getContext('2d')!;
  lctx.fillStyle = '#000';
  lctx.fillRect(0, 0, S, S);
  const warm = ['#ffd58a', '#ffe9b8', '#cfe4ff', '#ffc070'];
  const map = canvasTexture(S, (ctx) => {
    ctx.fillStyle = ['#d8d2c6', '#cfcfca', '#c9ccd0', '#9fb4c8'][style];
    ctx.fillRect(0, 0, S, S);
    // surface grain so walls are not flat colour
    for (let k = 0; k < 5000; k++) {
      const v = Math.floor(rng() * 50);
      ctx.fillStyle = `rgba(${v},${v},${v},0.06)`;
      ctx.fillRect(rng() * S, rng() * S, 2, 2);
    }
    for (let fl = 0; fl < 8; fl++)
      for (let bay = 0; bay < 8; bay++) {
        const x = bay * C, y = fl * C;
        let wx = 10, wy = 14, ww = 44, wh = 34;
        if (style === 0) {
          // low-rise: small irregular windows, siding lines
          ctx.fillStyle = 'rgba(0,0,0,0.07)';
          for (let l = 0; l < 4; l++) ctx.fillRect(x, y + l * 16, C, 1);
          if (rng() < 0.3) continue;
          ww = 26 + Math.floor(rng() * 14); wh = 24; wx = 8 + Math.floor(rng() * 16); wy = 18;
        } else if (style === 1) {
          // apartments: balcony slab and railing, wide sliding doors
          ctx.fillStyle = '#8f8f8a';
          ctx.fillRect(x, y + 50, C, 4);
          ctx.fillStyle = 'rgba(70,74,80,0.55)';
          ctx.fillRect(x + 2, y + 36, C - 4, 14);
          ctx.fillStyle = 'rgba(0,0,0,0.25)';
          ctx.fillRect(x, y, 2, C);
          wx = 8; wy = 8; ww = 48; wh = 30;
        } else if (style === 2) {
          // offices: ribbon glazing between spandrel panels
          ctx.fillStyle = 'rgba(0,0,0,0.12)';
          ctx.fillRect(x, y + 54, C, 2);
          wx = 2; wy = 12; ww = 60; wh = 36;
        } else {
          // curtain wall: glass everywhere, thin mullions
          wx = 1; wy = 1; ww = 62; wh = 62;
        }
        const g = ctx.createLinearGradient(0, y + wy, 0, y + wy + wh);
        const b = style === 3 ? 95 + Math.floor(rng() * 50) : 38 + Math.floor(rng() * 30);
        g.addColorStop(0, `rgb(${b + 30},${b + 48},${b + 66})`);
        g.addColorStop(1, `rgb(${b - 14},${b},${b + 20})`);
        ctx.fillStyle = g;
        ctx.fillRect(x + wx, y + wy, ww, wh);
        ctx.fillStyle = style === 3 ? 'rgba(40,50,60,0.8)' : 'rgba(235,235,235,0.75)';
        ctx.fillRect(x + wx + ww / 2 - 1, y + wy, 2, wh); // mullion
        if (style !== 3 && rng() < 0.35) {
          ctx.fillStyle = 'rgba(230,225,210,0.5)'; // curtain
          ctx.fillRect(x + wx, y + wy, ww * (0.3 + rng() * 0.3), wh);
        }
        if (rng() < (style === 3 ? 0.3 : 0.42)) {
          lctx.fillStyle = warm[Math.floor(rng() * warm.length)];
          lctx.fillRect(x + wx, y + wy, ww, wh);
        }
      }
  });
  const emissive = new THREE.CanvasTexture(lit);
  emissive.wrapS = emissive.wrapT = THREE.RepeatWrapping;
  emissive.colorSpace = THREE.SRGBColorSpace;
  return { map, emissive };
}

export type { RoadHit };

const FOREST_AREA = 20000; // m2 of one green area from which it counts as woodland
const FOREST_SPACING = 400; // m2 of woodland for each tree
const FOREST_TREES = THREE.LOW_MEM_DEVICE ? 1500 : 3500;

/** One map: terrain, aerial photo, real roads and building footprints, landmarks. */
export class City {
  readonly group = new THREE.Group();
  readonly collision = new CollisionWorld();
  private facadeMats: THREE.MeshStandardMaterial[] = [];
  stores!: Stores;
  railway!: Railway;
  /** Buildings lifted off the ground to let the railway through. */
  readonly raised = new Set<WorldData['buildings'][number]>();
  /** Height of each building's flat roof. */
  readonly roofs = new Map<WorldData['buildings'][number], number>();
  private lampGlow!: THREE.MeshBasicMaterial;
  private lampBulb!: THREE.MeshStandardMaterial;
  private glows!: THREE.InstancedMesh;
  private trunks!: THREE.InstancedMesh;
  private leaves!: THREE.InstancedMesh;
  private treeDetail = 0;
  private roads: RoadIndex;
  private lanes = new Map<number, Float32Array>();
  readonly aiEdges: Edge[];
  buildingCount = 0;

  constructor(readonly data: WorldData) {
    // right up to the edge, so that little ground is skipped on going over to the next map
    BOUND.x = data.hx - 1;
    BOUND.z = data.hz - 1;
    this.aiEdges = data.edges.filter((e) => e.ai && e.len > 12);
    const rng = mulberry32(20261110);
    const col = new THREE.Color();
    const white = new THREE.Color(1, 1, 1);
    const H = (x: number, z: number) => terrainHeight(data, x, z);
    const { hx, hz } = data;
    // the ground as surveyed, for what should not follow the expressway cuttings down
    const surveyed = { ...data, dem: data.dem.slice() };
    buildDecks(data, H);
    const water = waterMesh(data); // shapes the ground, so before anything is draped on it
    joinRoads(data, H); // after the water has had its say about the ground
    joinPaths(data, H);

    const photo = new THREE.Texture(data.ground);
    photo.colorSpace = THREE.SRGBColorSpace;
    photo.anisotropy = 16;
    photo.needsUpdate = true;
    const U = (x: number) => (x + hx) / (2 * hx), V = (z: number) => 1 - (z + hz) / (2 * hz);

    // ---------- terrain draped with the aerial photo
    // the mesh uses every survey cell: a coarser one rises through the road ribbons on slopes and in cuttings
    let cutTerrain: (x: number, z: number, max: number) => void;
    let terrainGeo: THREE.BufferGeometry;
    {
      const cell = data.cell, nx = data.nx, nz = data.nz;
      const pos = new Float32Array(nx * nz * 3), uv = new Float32Array(nx * nz * 2), uv1 = new Float32Array(nx * nz * 2);
      for (let j = 0; j < nz; j++)
        for (let i = 0; i < nx; i++) {
          const o = j * nx + i;
          const [x, z] = water?.moved.get(o) ?? [-hx + i * cell, -hz + j * cell]; // shore points sit on the water's outline
          pos[o * 3] = x; pos[o * 3 + 1] = data.dem[o] * 0.01; pos[o * 3 + 2] = z;
          uv[o * 2] = U(x); uv[o * 2 + 1] = V(z);
          uv1[o * 2] = x / 5; uv1[o * 2 + 1] = z / 5;
        }
      const idx = new Uint32Array((nx - 1) * (nz - 1) * 6);
      let k = 0;
      for (let j = 0; j < nz - 1; j++)
        for (let i = 0; i < nx - 1; i++) {
          const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
          idx[k++] = a; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = d;
        }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      g.setAttribute('uv1', new THREE.BufferAttribute(uv1, 2));
      g.setIndex(new THREE.BufferAttribute(idx, 1));
      terrainGeo = g;
      // lower the triangle under (x, z) until the drawn ground there is no higher than `max`
      cutTerrain = (x, z, max) => {
        const u = (x + hx) / cell, v = (z + hz) / cell;
        const i = Math.min(Math.max(Math.floor(u), 0), nx - 2), j = Math.min(Math.max(Math.floor(v), 0), nz - 2);
        const fu = u - i, fv = v - j, a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
        const y = (o: number) => pos[o * 3 + 1];
        const upper = fu + fv <= 1;
        const h = upper ? y(a) + (y(b) - y(a)) * fu + (y(c) - y(a)) * fv : y(d) + (y(c) - y(d)) * (1 - fu) + (y(b) - y(d)) * (1 - fv);
        if (h <= max) return;
        for (const o of [upper ? a : d, b, c]) pos[o * 3 + 1] -= h - max;
      };
      // fine tiling grain: the aerial photo is ~0.5 m per pixel, so close-up ground needs its own detail
      const grain = canvasTexture(256, (ctx, s) => {
        ctx.fillStyle = '#808080';
        ctx.fillRect(0, 0, s, s);
        for (let k = 0; k < 9000; k++) {
          const v = 70 + Math.floor(rng() * 110);
          ctx.fillStyle = `rgba(${v},${v},${v},0.5)`;
          ctx.fillRect(rng() * s, rng() * s, 1 + rng() * 2, 1 + rng() * 2);
        }
      }, false);
      grain.channel = 1;
      const terrain = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: photo, roughness: 1, bumpMap: grain, bumpScale: 1.6, aoMap: grain, aoMapIntensity: 0.55 }));
      terrain.receiveShadow = true;
      this.group.add(terrain);

      // surroundings: a coarse skirt that continues the edge heights, textured with a wide aerial photo
      const far = new THREE.Texture(data.far);
      far.colorSpace = THREE.SRGBColorSpace;
      far.needsUpdate = true;
      const fs = data.farScale, n = 72;
      const fg = new THREE.PlaneGeometry(2 * hx * fs, 2 * hz * fs, n, n);
      fg.rotateX(-Math.PI / 2);
      const fp = fg.attributes.position;
      for (let q = 0; q < fp.count; q++) {
        const x = fp.getX(q), z = fp.getZ(q);
        const insideMap = Math.abs(x) < hx - 1 && Math.abs(z) < hz - 1;
        // inside the map the coarse (64 m) skirt would rise through roads and valleys, so sink it out of sight; its grid
        // lines fall on the map border, which leaves the outside triangles to start right there
        fp.setY(q, insideMap ? -300 : H(x, z) - 0.4);
      }
      fg.computeVertexNormals();
      this.group.add(new THREE.Mesh(fg, new THREE.MeshStandardMaterial({ map: far, roughness: 1 })));
    }

    // ---------- roads
    this.roads = new RoadIndex(data);
    buildRoads({ data, index: this.roads, collision: this.collision, group: this.group, rng, cutTerrain: cutTerrain! });
    terrainGeo!.computeVertexNormals(); // after the road cuttings

    // ---------- buildings: extruded real footprints
    const styles = [0, 1, 2, 3].map((s) => facade(s, rng));
    const wallB = styles.map(() => new GeoBuilder());
    const roofB = new GeoBuilder();
    const TINT = [
      [0xe8e2d6, 0xd9cdb8, 0xcfc6ba, 0xe6d8c8, 0xbfb8ae, 0xd4d9dc, 0xc8b79f, 0xf0ece4],
      [0xe9e6df, 0xd8d2c8, 0xcdd3d6, 0xe4d9cc, 0xc4bdb2, 0xf2efe8],
      [0xdfe2e4, 0xcfd3d6, 0xe8e4dc, 0xbfc6cc, 0xd6cfc4],
      [0xbfd4e6, 0xa9c3d8, 0xcfe0ea, 0x9fb6c8, 0xd8e6ee],
    ];
    const extrude = (pts: ArrayLike<number>, base: number, top: number, style: number, tint: number, roof = true) => {
      const n = pts.length / 2, b = wallB[style];
      col.setHex(tint);
      let run = Math.floor(rng() * 8) * 3.2;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const ax = pts[i * 2], az = pts[i * 2 + 1], bx = pts[j * 2], bz = pts[j * 2 + 1];
        const len = Math.hypot(bx - ax, bz - az);
        if (len < 0.05) continue;
        const nxn = (bz - az) / len, nzn = -(bx - ax) / len; // outward for CCW footprints
        const bays = Math.max(1, Math.round(len / 3.2)), floors = Math.max(1, Math.round((top - base) / 3.2));
        const u0 = run / 25.6, u1 = u0 + bays / 8, v1 = floors / 8;
        run += bays * 3.2;
        const v0i = b.vert(ax, base, az, nxn, 0, nzn, u1, 0, col);
        const v1i = b.vert(bx, base, bz, nxn, 0, nzn, u0, 0, col);
        const v2i = b.vert(bx, top, bz, nxn, 0, nzn, u0, v1, col);
        const v3i = b.vert(ax, top, az, nxn, 0, nzn, u1, v1, col);
        b.quad(v1i, v0i, v3i, v2i);
      }
      if (!roof) return;
      const contour: THREE.Vector2[] = [];
      for (let i = 0; i < n; i++) contour.push(new THREE.Vector2(pts[i * 2], pts[i * 2 + 1]));
      const start = roofB.pos.length / 3;
      for (let i = 0; i < n; i++) roofB.vert(pts[i * 2], top, pts[i * 2 + 1], 0, 1, 0, U(pts[i * 2]), V(pts[i * 2 + 1]), white);
      for (const f of THREE.ShapeUtils.triangulateShape(contour, [])) roofB.idx.push(start + f[0], start + f[2], start + f[1]);
    };
    const scaled = (pts: Float32Array, s: number) => {
      let cx = 0, cz = 0;
      for (let i = 0; i < pts.length; i += 2) { cx += pts[i]; cz += pts[i + 1]; }
      cx /= pts.length / 2; cz /= pts.length / 2;
      return Float32Array.from(pts, (v, i) => (i % 2 ? cz + (v - cz) * s : cx + (v - cx) * s));
    };
    // ---- buildings the railway passes through stand clear of it, so trains run underneath
    const lines = layLines(data, (x, z) => terrainHeight(surveyed, x, z));
    const track = new Map<string, { x: number; y: number; z: number }[]>(); // points across the track, in 20 m squares
    for (const l of lines) {
      const at = new THREE.Vector3(), to = new THREE.Vector3();
      for (let s = 0; s < l.length; s += 1) {
        l.at(s, at);
        l.at(s + 1, to);
        const d = Math.hypot(to.x - at.x, to.z - at.z) || 1;
        for (const off of [-1.8, 0, 1.8]) {
          const x = at.x + ((to.z - at.z) / d) * off, z = at.z - ((to.x - at.x) / d) * off;
          const k = `${Math.floor(x / 20)},${Math.floor(z / 20)}`;
          if (!track.has(k)) track.set(k, []);
          track.get(k)!.push({ x, y: at.y, z });
        }
      }
    }
    const trackIn = (x0: number, z0: number, x1: number, z1: number) => {
      const out: { x: number; y: number; z: number }[] = [];
      for (let i = Math.floor(x0 / 20); i <= Math.floor(x1 / 20); i++)
        for (let j = Math.floor(z0 / 20); j <= Math.floor(z1 / 20); j++) for (const q of track.get(`${i},${j}`) ?? []) out.push(q);
      return out;
    };
    const CLEAR = 5.5; // rail head to the underside: a train is about 4 m tall
    const under = new GeoBuilder(), posts: THREE.BufferGeometry[] = [];
    /** Height of the underside if the track runs through this footprint, else null. */
    const clearance = (p: Float32Array) => {
      let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (let i = 0; i < p.length; i += 2) {
        x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]);
        z0 = Math.min(z0, p[i + 1]); z1 = Math.max(z1, p[i + 1]);
      }
      let high = -Infinity, hits = 0;
      for (const q of trackIn(x0, z0, x1, z1)) {
        let c = false;
        for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2)
          if (p[i + 1] > q.z !== p[j + 1] > q.z && q.x < ((p[j] - p[i]) * (q.z - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) c = !c;
        if (!c) continue;
        hits++;
        high = Math.max(high, q.y);
      }
      return hits >= 3 ? high + CLEAR : null;
    };
    /** The ceiling over the track, and columns round the edge wherever they miss both rails and roads. */
    const openUnder = (p: Float32Array, y: number) => {
      const n = p.length / 2;
      const contour: THREE.Vector2[] = [];
      for (let i = 0; i < n; i++) contour.push(new THREE.Vector2(p[i * 2], p[i * 2 + 1]));
      const start = under.pos.length / 3;
      for (let i = 0; i < n; i++) under.vert(p[i * 2], y, p[i * 2 + 1], 0, -1, 0, 0, 0, white);
      for (const f of THREE.ShapeUtils.triangulateShape(contour, [])) under.idx.push(start + f[0], start + f[1], start + f[2]);
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n, ax = p[i * 2], az = p[i * 2 + 1], ex = p[j * 2] - ax, ez = p[j * 2 + 1] - az;
        const len = Math.hypot(ex, ez);
        if (len < 0.05) continue;
        for (let k = 0, steps = Math.ceil(len / 9); k < steps; k++) {
          // just inside the wall line
          const x = ax + (ex * k) / steps - (ez / len) * 0.35, z = az + (ez * k) / steps + (ex / len) * 0.35;
          if (trackIn(x - 2, z - 2, x + 2, z + 2).some((q) => (q.x - x) ** 2 + (q.z - z) ** 2 < 1.6 * 1.6)) continue;
          const road = this.nearestRoad(x, z, (e) => e.car, 24);
          if (road && road.dist < road.edge.w / 2 + 0.6) continue;
          const g = H(x, z) - 0.3;
          if (y - g < 0.5) continue;
          const post = new THREE.BoxGeometry(0.6, y - g, 0.6).toNonIndexed();
          post.translate(x, (g + y) / 2, z);
          posts.push(post);
          this.collision.add({ x0: x - 0.3, z0: z - 0.3, x1: x + 0.3, z1: z + 0.3, top: y });
        }
      }
    };

    const customMarks = (data.landmarks ?? []).filter((l) => l.kind === 'tvtower' || l.kind === 'clocktower');
    for (const bd of data.buildings) {
      const p = bd.pts;
      let lo = Infinity, hi = -Infinity, cx = 0, cz = 0;
      for (let i = 0; i < p.length; i += 2) {
        const h = H(p[i], p[i + 1]);
        lo = Math.min(lo, h); hi = Math.max(hi, h);
        cx += p[i]; cz += p[i + 1];
      }
      cx /= p.length / 2; cz /= p.length / 2;
      if (customMarks.some((l) => Math.hypot(cx - l.x, cz - l.z) < 24)) continue;
      this.buildingCount++;
      const base = lo - 0.6;
      if (bd.h > 200) {
        // Abeno Harukas: three stepped glass volumes on the real footprint
        const tiers: [number, number][] = [[1, 82], [0.74, 158], [0.54, bd.h]];
        let from = base;
        for (const [s, top] of tiers) {
          const q = s === 1 ? p : scaled(p, s);
          extrude(q, from, hi + top, 3, 0xc4d8e8);
          this.collision.addPoly(q, hi + top);
          from = hi + top;
        }
        continue;
      }
      const lift = clearance(p);
      const top = lift === null ? hi + bd.h : Math.max(hi + bd.h, lift + 3.2);
      const style = bd.h < 9.5 ? 0 : bd.h < 26 ? (rng() < 0.6 ? 1 : 2) : bd.h < 70 ? (rng() < 0.5 ? 2 : 3) : 3;
      const tints = TINT[style];
      extrude(p, lift ?? base, top, style, tints[Math.floor(rng() * tints.length)]);
      this.collision.addPoly(p, top, lift ?? -Infinity);
      this.roofs.set(bd, top);
      if (lift !== null) {
        this.raised.add(bd);
        openUnder(p, lift);
      }
    }
    if (this.raised.size) {
      const concrete = new THREE.MeshStandardMaterial({ color: 0x8f8b84, roughness: 0.95, side: THREE.DoubleSide });
      const ceiling = new THREE.Mesh(under.build(), concrete);
      ceiling.receiveShadow = true;
      this.group.add(ceiling);
      if (posts.length) {
        const mesh = new THREE.Mesh(mergeGeometries(posts), concrete);
        mesh.castShadow = mesh.receiveShadow = true;
        this.group.add(mesh);
      }
    }
    styles.forEach((s, k) => {
      const m = new THREE.MeshStandardMaterial({
        map: s.map, vertexColors: true, emissive: 0xffffff, emissiveMap: s.emissive, emissiveIntensity: 0,
        roughness: k === 3 ? 0.28 : 0.82, metalness: k === 3 ? 0.35 : 0,
      });
      this.facadeMats.push(m);
      const mesh = new THREE.Mesh(wallB[k].build(), m);
      mesh.castShadow = mesh.receiveShadow = true;
      this.group.add(mesh);
    });
    const roofMesh = new THREE.Mesh(roofB.build(), new THREE.MeshStandardMaterial({ map: photo, roughness: 0.95 }));
    roofMesh.receiveShadow = true;
    this.group.add(roofMesh);

    this.stores = new Stores(data, this);
    this.group.add(this.stores.group);
    this.group.add(buildTolls(data, this));
    this.railway = new Railway(lines, this);
    this.group.add(this.railway.group);

    if (water) this.group.add(water.mesh);

    // ---------- trees: mapped ones plus a scatter inside parks and temple grounds
    const treeSpots: { x: number; z: number; s: number }[] = [];
    for (let i = 0; i < data.trees.length; i += 2) treeSpots.push({ x: data.trees[i], z: data.trees[i + 1], s: 0.9 + rng() * 0.6 });
    // a green area over FOREST_AREA is woodland: thick with bigger trees, up to FOREST_TREES on the whole map; smaller
    // ones are parks and grounds, left open
    const greens = data.green.map((g) => {
      let area = 0;
      for (let i = 0, j = g.length - 2; i < g.length; j = i, i += 2) area += g[j] * g[i + 1] - g[i] * g[j + 1];
      return { g, area: Math.abs(area) / 2 };
    });
    const woodland = greens.reduce((sum, { area }) => sum + (area > FOREST_AREA ? area / FOREST_SPACING : 0), 0);
    const thin = Math.min(1, FOREST_TREES / (woodland || 1));
    for (const { g, area } of greens) {
      let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (let i = 0; i < g.length; i += 2) {
        x0 = Math.min(x0, g[i]); x1 = Math.max(x1, g[i]); z0 = Math.min(z0, g[i + 1]); z1 = Math.max(z1, g[i + 1]);
      }
      const forest = area > FOREST_AREA;
      const want = forest ? Math.floor((area / FOREST_SPACING) * thin) : Math.min(70, Math.floor(area / 260));
      // in a forest the crowns are wide, so the trunks keep further off walls and roads
      const clear = forest ? 4 : 1.5;
      for (let k = 0, tries = 0; k < want && tries < want * 6; tries++) {
        const x = x0 + rng() * (x1 - x0), z = z0 + rng() * (z1 - z0);
        if (Math.abs(x) > hx - 6 || Math.abs(z) > hz - 6 || !this.inRing(g, x, z)) continue;
        if (water?.wet(x, z)) continue; // no trees standing in water
        if (this.collision.pointBlocked(x, 0, z, clear)) continue;
        const near = this.nearestRoad(x, z, () => true, 12);
        if (near && near.dist < near.edge.w / 2 + clear) continue;
        treeSpots.push({ x, z, s: forest ? 1.3 + rng() * 0.9 : 1 + rng() * 0.9 });
        k++;
      }
    }
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1);
    const trunkGeo = new THREE.CylinderGeometry(0.16, 0.24, 1, 6);
    trunkGeo.translate(0, 0.5, 0);
    const trunks = new THREE.InstancedMesh(trunkGeo, new THREE.MeshStandardMaterial({ color: 0x5f4630, roughness: 1 }), treeSpots.length);
    const leaves = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshStandardMaterial({ roughness: 0.9, flatShading: true }), treeSpots.length);
    treeSpots.forEach((t, k) => {
      const y = H(t.x, t.z), th = 3.2 * t.s;
      trunks.setMatrixAt(k, m4.compose(new THREE.Vector3(t.x, y, t.z), q.identity(), new THREE.Vector3(1.4, th, 1.4)));
      leaves.setMatrixAt(k, m4.compose(new THREE.Vector3(t.x, y + th + 1.1 * t.s, t.z), q.identity(), new THREE.Vector3(2.3 * t.s, 2.5 * t.s, 2.3 * t.s)));
      leaves.setColorAt(k, col.setHSL(0.27 + rng() * 0.08, 0.5, 0.2 + rng() * 0.1));
      this.collision.add({ x0: t.x - 0.3, z0: t.z - 0.3, x1: t.x + 0.3, z1: t.z + 0.3, top: y + 3 });
    });
    trunks.castShadow = leaves.castShadow = true;
    this.trunks = trunks;
    this.leaves = leaves;

    // ---------- street lamps along the main roads
    const lampSpots: { x: number; z: number; gx: number; gz: number; rot: number }[] = [];
    for (const e of this.aiEdges) {
      if (e.bridge) continue; // no lamp posts hanging under the decks
      const p = e.pts;
      let carry = 14 + rng() * 10, side = rng() < 0.5 ? 1 : -1;
      for (let i = 0; i < p.length - 2; i += 2) {
        const sx = p[i + 2] - p[i], sz = p[i + 3] - p[i + 1], len = Math.hypot(sx, sz);
        if (len < 0.1) continue;
        const dx = sx / len, dz = sz / len;
        while (carry < len) {
          const x = p[i] + dx * carry + dz * side * (e.w / 2 + 0.7), z = p[i + 1] + dz * carry - dx * side * (e.w / 2 + 0.7);
          if (!this.collision.pointBlocked(x, 0, z, 0.4))
            lampSpots.push({ x, z, gx: x - dz * side * 2.6, gz: z + dx * side * 2.6, rot: Math.atan2(-dz * side, dx * side) });
          carry += 38;
          side = -side;
        }
        carry -= len;
      }
    }
    const poleGeo = new THREE.CylinderGeometry(0.07, 0.11, 7, 5);
    poleGeo.translate(0, 3.5, 0);
    const poles = new THREE.InstancedMesh(poleGeo, new THREE.MeshStandardMaterial({ color: 0x6f747a, roughness: 0.5 }), lampSpots.length);
    const bulbGeo = new THREE.BoxGeometry(0.5, 0.14, 1.6);
    bulbGeo.translate(0, 7, 0.7);
    this.lampBulb = new THREE.MeshStandardMaterial({ color: 0x55585c, emissive: 0xffe2a8, emissiveIntensity: 0 });
    const bulbs = new THREE.InstancedMesh(bulbGeo, this.lampBulb, lampSpots.length);
    const glowTex = canvasTexture(64, (ctx, s) => {
      const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      g.addColorStop(0, 'rgba(255,225,160,0.55)');
      g.addColorStop(1, 'rgba(255,225,160,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, s, s);
    });
    const glowGeo = new THREE.PlaneGeometry(15, 15);
    glowGeo.rotateX(-Math.PI / 2);
    this.lampGlow = new THREE.MeshBasicMaterial({ map: glowTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0, polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -8 });
    this.glows = new THREE.InstancedMesh(glowGeo, this.lampGlow, lampSpots.length);
    lampSpots.forEach((l, k) => {
      q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, l.rot);
      m4.compose(new THREE.Vector3(l.x, H(l.x, l.z), l.z), q, one);
      poles.setMatrixAt(k, m4);
      bulbs.setMatrixAt(k, m4);
      this.glows.setMatrixAt(k, m4.compose(new THREE.Vector3(l.gx, H(l.gx, l.gz) + 0.25, l.gz), q.identity(), one));
    });
    this.glows.visible = false;
    this.glows.renderOrder = 2;
    this.group.add(trunks, leaves, poles, bulbs, this.glows);
    for (const m of [trunks, leaves, poles, bulbs, this.glows]) m.frustumCulled = false;
  }

  // ------------------------------------------------------------------ queries
  private inRing(g: Float32Array, x: number, z: number) {
    let c = false;
    for (let i = 0, j = g.length - 2; i < g.length; j = i, i += 2)
      if (g[i + 1] > z !== g[j + 1] > z && x < ((g[j] - g[i]) * (z - g[i + 1])) / (g[j + 1] - g[i + 1]) + g[i]) c = !c;
    return c;
  }

  /** Scenery detail: 0 keeps the faceted low-poly trees, higher levels use smooth, lumpy crowns and round trunks. */
  setDetail(d: number) {
    d = Math.min(d, 1);
    if (d === this.treeDetail) return;
    this.treeDetail = d;
    this.trunks.geometry.dispose();
    this.leaves.geometry.dispose();
    const trunk = new THREE.CylinderGeometry(0.16, 0.24, 1, d ? 14 : 6);
    trunk.translate(0, 0.5, 0);
    this.trunks.geometry = trunk;
    let crown: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, d ? 4 : 1);
    if (d) {
      // push the sphere in and out along its normals so the crown reads as clumps of foliage
      const p = crown.attributes.position;
      const v = new THREE.Vector3();
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i);
        const n = Math.sin(v.x * 5.1 + 1.3) * Math.sin(v.y * 4.3 + 0.4) * Math.sin(v.z * 5.7 + 2.1);
        const m = Math.sin(v.x * 11 + v.y * 9) * Math.sin(v.z * 10 - v.y * 7);
        v.multiplyScalar(1 + n * 0.22 + m * 0.07);
        if (v.y < 0) v.y *= 0.75; // flatter underside
        p.setXYZ(i, v.x, v.y, v.z);
        // the sphere's own normal is close enough and keeps the shading smooth across faces
        v.normalize();
        crown.attributes.normal.setXYZ(i, v.x, v.y, v.z);
      }
    }
    this.leaves.geometry = crown;
    const mat = this.leaves.material as THREE.MeshStandardMaterial;
    mat.flatShading = !d;
    mat.needsUpdate = true;
  }

  /** 0 (day) .. 1 (night): drives window and street-lamp emissives. */
  setNight(n: number) {
    for (const m of this.facadeMats) m.emissiveIntensity = n * 0.9;
    this.stores.setNight(n);
    this.lampBulb.emissiveIntensity = n * 2.5;
    this.lampGlow.opacity = n * 0.8;
    this.glows.visible = n > 0.02;
  }

  groundHeight(x: number, z: number) {
    return terrainHeight(this.data, x, z);
  }
  /** Height of what a wheel rolls on (see RoadIndex.height). */
  roadHeight(x: number, z: number, from = -Infinity) {
    return this.roads.height(x, z, from);
  }

  /** Shown under the minimap: the address the map is named after. */
  districtName() {
    return CELL_NAME;
  }

  /** Closest point on a road that passes `accept`, searching up to `maxDist` metres. */
  nearestRoad(x: number, z: number, accept: (e: Edge) => boolean, maxDist = 400): RoadHit | null {
    return this.roads.nearest(x, z, accept, maxDist);
  }

  /** A point on the carriageway near (x,z): used for mission targets and parked vehicles. */
  roadSpot(x: number, z: number) {
    const h = this.nearestRoad(x, z, (e) => e.car && !e.motorway && e.k <= 4) ?? this.nearestRoad(x, z, (e) => e.car && !e.motorway, 2000)!;
    return { x: h.x, z: h.z, heading: Math.atan2(h.dx, h.dz), hit: h };
  }

  /** A walkable spot beside a road near (x,z), clear of buildings: used for markers, pickups and spawns. */
  sideSpot(x: number, z: number, extra = 1.6) {
    const h = this.roadSpot(x, z).hit;
    for (const side of [1, -1])
      for (const off of [h.edge.w / 2 + extra, h.edge.w / 2 + 0.3, h.edge.w / 2 - 1]) {
        const px = h.x + h.dz * side * off, pz = h.z - h.dx * side * off;
        if (!this.collision.pointBlocked(px, 0, pz, 0.7)) return { x: px, z: pz, heading: Math.atan2(h.dx, h.dz) };
      }
    return { x: h.x, z: h.z, heading: Math.atan2(h.dx, h.dz) };
  }

  /** Nearest open ground to (x,z) with `margin` metres of clearance (for helicopters and packages). */
  clearSpot(x: number, z: number, margin: number) {
    for (let r = 0; r < 120; r += 4)
      for (let a = 0; a < 6.28; a += r ? 0.5 : 7) {
        const px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
        if (Math.abs(px) < BOUND.x - 10 && Math.abs(pz) < BOUND.z - 10 && !this.collision.pointBlocked(px, 0, pz, margin)) return { x: px, z: pz };
      }
    return { x, z };
  }

  /**
   * Driving line for an edge in one direction (1: a -> b, -1: b -> a): the centre line
   * shifted to the left of travel on two-way roads (Japan drives on the left).
   */
  lane(e: Edge, dir: 1 | -1) {
    const key = e.id * 2 + (dir > 0 ? 0 : 1);
    let out = this.lanes.get(key);
    if (out) return out;
    const p = e.pts, n = p.length / 2;
    // with lanes set, traffic keeps to the kerb-side lane
    const off = e.lanes ? (e.oneway ? (e.lanes - 1) / 2 : e.lanes - 0.5) * LANE : e.oneway && (e.k >= 3 || e.w < 6) ? 0 : e.w / 4; // a wide one-way has two lanes: the left one
    out = new Float32Array(p.length);
    for (let k = 0; k < n; k++) {
      const i = dir > 0 ? k : n - 1 - k;
      const i0 = Math.max(0, i - 1), i1 = Math.min(n - 1, i + 1);
      let dx = (p[i1 * 2] - p[i0 * 2]) * dir, dz = (p[i1 * 2 + 1] - p[i0 * 2 + 1]) * dir;
      const l = Math.hypot(dx, dz) || 1;
      dx /= l; dz /= l;
      out[k * 2] = p[i * 2] + dz * off; // left of travel = (dz, -dx)
      out[k * 2 + 1] = p[i * 2 + 1] - dx * off;
    }
    this.lanes.set(key, out);
    return out;
  }
}
