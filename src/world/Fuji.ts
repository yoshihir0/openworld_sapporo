/**
 * Mount Fuji on the horizon: a rough shape made here, in the direction it really lies from where the player is.
 * It is far beyond the map and beyond what the camera sees to, so like the sky it goes along with the camera: drawn
 * small and near, straight after the sky and without depth, which leaves everything else in front of it.
 */
import * as THREE from '../engine';
import { clamp, lerp } from '../config';
import type { Environment } from './Environment';

const PEAKS = [
  { lat: 35.3606, lon: 138.7274, scale: 1.0 },   // Mt. Fuji
  { lat: 42.8267, lon: 140.8114, scale: 0.58 },  // Mt. Yotei (Ezo Fuji)
];
const AWAY = 2200; // metres from the camera it is drawn at: inside the sky dome
const LARGER = 2; // drawn this much larger than in life, which would be a few dozen pixels from Yokohama
const HIDDEN = 200; // km: below the horizon from further than this
const NEAR = 10; // km: maps closer than this are left to their own ground
const CLOSEST = 50; // km: drawn no larger than from here, or the foot reaches round the camera and shows as lines
const SIDES = 40;
// the outline, from the crater down: [km from the middle, km above the sea]
const SHAPE = [[0, 3.6], [0.35, 3.77], [0.7, 3.55], [1.12, 3.0], [2.4, 2.35], [4, 1.75], [6.5, 1.15], [10, 0.65], [15, 0.2], [21, -0.3]];
const SNOW = 3; // rings of the outline under snow
const MIST = 0.55; // how much of the sky's colour the summit takes on in clear weather; the foot takes all of it
const ROCK = new THREE.Color(0x46587c), WHITE = new THREE.Color(0xf4f7fc);

export class Fuji {
  private mesh: THREE.Mesh;
  private colors: Float32Array;
  private snow: boolean[] = []; // of each corner
  private heights: number[] = []; // of each corner, 0 at sea level to 1 at the summit
  private shown = new THREE.Color(-1, -1, -1); // the sky colour and the haze the mountain was last painted for
  private hazed = -1;

  constructor(scene: THREE.Scene, private origin: [number, number]) {
    // ridges and gullies, the same every time; the crater has none
    const ridge = (s: number, ring: number) => 1 + (ring < 2 ? 0.04 : 0.1) * Math.sin(s * 12.9898 + ring * 0.7) * Math.sin(s * 4.137);
    const point = (ring: number, s: number) => {
      const [r, h] = SHAPE[ring], side = s % SIDES, a = (side / SIDES) * Math.PI * 2, k = r * ridge(side, ring);
      // the snow reaches further down in some gullies than in others
      const y = ring === SNOW ? h + (side % 3 === 0 ? -0.35 : side % 2 ? 0.2 : 0) : h;
      return [Math.cos(a) * k, y, Math.sin(a) * k];
    };
    const pos: number[] = [];
    for (let ring = 0; ring + 1 < SHAPE.length; ring++)
      for (let s = 0; s < SIDES; s++) {
        const a = point(ring, s), b = point(ring, s + 1), c = point(ring + 1, s), d = point(ring + 1, s + 1);
        // counter-clockwise seen from outside, so the far side is culled
        for (const p of ring ? [a, b, c, b, d, c] : [a, d, c]) {
          pos.push(p[0], p[1], p[2]);
          this.snow.push(ring < SNOW);
          this.heights.push(clamp(p[1] / SHAPE[1][1], 0, 1));
        }
      }
    this.colors = new Float32Array(pos.length);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(pos), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(Float32Array.from(pos, (_v, i) => (i % 3 === 1 ? 1 : 0)), 3));
    g.setAttribute('color', new THREE.BufferAttribute(this.colors, 3));
    this.mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, depthWrite: false, fog: false }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -9; // after the sky (-10), before the town
    scene.add(this.mesh);
  }

  /** `at`: the player, in map metres (x east, z south). */
  update(at: THREE.Vector3, camera: THREE.Camera, env: Environment) {
    const east = 111.32 * Math.cos((this.origin[0] * Math.PI) / 180);
    let best = PEAKS[0], bestDist = Infinity, bestX = 0, bestZ = 0;
    for (const p of PEAKS) {
      const px = (p.lon - this.origin[1]) * east - at.x / 1000, pz = -(p.lat - this.origin[0]) * 110.92 - at.z / 1000;
      const d = Math.hypot(px, pz);
      if (d < bestDist) { bestDist = d; best = p; bestX = px; bestZ = pz; }
    }
    const x = bestX, z = bestZ, km = bestDist, haze = clamp(MIST + env.overcast * 0.35 + env.fogAmt, 0, 1);
    const fromMap = Math.hypot(x + at.x / 1000, z + at.z / 1000); // by the middle of the map: no coming and going on the way across
    this.mesh.visible = fromMap > NEAR && fromMap < HIDDEN && haze < 0.98;
    if (!this.mesh.visible) return;
    const s = (AWAY / Math.max(km, CLOSEST)) * LARGER * best.scale, a = Math.atan2(z, x);
    // the earth's curve takes the foot of a far mountain below the horizon
    const sunk = ((km * km) / (2 * 6371)) * s;
    this.mesh.position.set(camera.position.x + Math.cos(a) * AWAY, camera.position.y - sunk, camera.position.z + Math.sin(a) * AWAY);
    this.mesh.scale.set(s, s, s);
    this.paint(env.horizon, env.day, haze);
  }

  /** Mist fades it into the sky, the foot altogether and the summit least; night leaves a faint shape. */
  private paint(sky: THREE.Color, day: number, haze: number) {
    const now = this.shown;
    if (Math.abs(sky.r - now.r) + Math.abs(sky.g - now.g) + Math.abs(sky.b - now.b) + Math.abs(haze - this.hazed) < 0.004) return;
    now.copy(sky);
    this.hazed = haze;
    const light = lerp(0.12, 1, day);
    this.snow.forEach((snow, i) => {
      const c = snow ? WHITE : ROCK, m = lerp(1, haze, Math.sqrt(this.heights[i]));
      this.colors.set([lerp(c.r * light, sky.r, m), lerp(c.g * light, sky.g, m), lerp(c.b * light, sky.b, m)], i * 3);
    });
    this.mesh.geometry.attributes.color.needsUpdate = true;
  }
}
