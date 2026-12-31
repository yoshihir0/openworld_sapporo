/**
 * Procedural 3D landmarks for Sapporo:
 * - Sapporo TV Tower (さっぽろテレビ塔, 147.2 m)
 * - Sapporo Clock Tower (札幌市時計台, 19.8 m)
 */
import * as THREE from '../engine';
import type { CollisionWorld } from './Collision';

type V = [number, number, number];
const UP = new THREE.Vector3(0, 1, 0);

function bar(a: V, b: V, thick: number) {
  const dir = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const len = dir.length();
  const m = new THREE.Object3D();
  m.position.set((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
  m.quaternion.setFromUnitVectors(UP, dir.normalize());
  m.updateMatrix();
  return new THREE.BoxGeometry(thick, len, thick).applyMatrix4(m.matrix);
}

const box = (w: number, h: number, d: number, x: number, y: number, z: number) =>
  new THREE.BoxGeometry(w, h, d).translate(x, y, z);

export interface AnimatedLandmark {
  group: THREE.Group;
  update(day: number, timeSec: number): void;
}

export function buildSapporoTvTower(
  x: number,
  z: number,
  y: number,
  dir: number,
  collision: CollisionWorld,
): AnimatedLandmark {
  const group = new THREE.Group();
  group.position.set(x, y, z);
  group.rotation.y = (-dir * Math.PI) / 180;

  const redSteel = new THREE.MeshStandardMaterial({ color: 0xc9302c, roughness: 0.45, metalness: 0.35 });
  const whiteSteel = new THREE.MeshStandardMaterial({ color: 0xf0f2f5, roughness: 0.5, metalness: 0.25 });
  const baseMat = new THREE.MeshStandardMaterial({ color: 0x3b424c, roughness: 0.8 });
  const deckMat = new THREE.MeshStandardMaterial({ color: 0x262c36, roughness: 0.6, metalness: 0.3 });
  const windowMat = new THREE.MeshStandardMaterial({
    color: 0x8fb8d8,
    emissive: 0xffd27d,
    emissiveIntensity: 0,
    roughness: 0.25,
    metalness: 0.5,
  });
  const clockMat = new THREE.MeshStandardMaterial({
    color: 0x181c22,
    emissive: 0xff453a,
    emissiveIntensity: 0.6,
    roughness: 0.3,
  });
  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0xff2a2a,
    emissive: 0xff2a2a,
    emissiveIntensity: 1.5,
  });

  // Base building (1F-3F)
  const baseMesh = new THREE.Mesh(
    THREE.mergeGeometries([box(26, 13, 26, 0, 6.5, 0), box(28, 1.5, 28, 0, 13.75, 0)]),
    baseMat,
  );
  baseMesh.castShadow = true;
  baseMesh.receiveShadow = true;
  group.add(baseMesh);

  // Collision footprint for base
  const rad = (-dir * Math.PI) / 180;
  const turn = (lx: number, lz: number): [number, number] => [
    x + lx * Math.cos(rad) + lz * Math.sin(rad),
    z - lx * Math.sin(rad) + lz * Math.cos(rad),
  ];
  collision.addPoly(
    [[-13.5, -13.5], [13.5, -13.5], [13.5, 13.5], [-13.5, 13.5]].flatMap(([lx, lz]) => turn(lx, lz)),
    y + 15,
  );

  // Red steel lattice tower from y=14 to y=90
  const redParts: THREE.BufferGeometry[] = [];
  const levels = [
    { y: 14, r: 11.5 },
    { y: 30, r: 8.6 },
    { y: 48, r: 6.4 },
    { y: 68, r: 5.0 },
    { y: 88, r: 4.2 },
  ];
  const corners: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (let i = 0; i + 1 < levels.length; i++) {
    const a = levels[i], b = levels[i + 1];
    for (let c = 0; c < 4; c++) {
      const [sx0, sz0] = corners[c];
      const [sx1, sz1] = corners[(c + 1) % 4];
      const p0: V = [sx0 * a.r, a.y, sz0 * a.r];
      const p1: V = [sx0 * b.r, b.y, sz0 * b.r];
      const q0: V = [sx1 * a.r, a.y, sz1 * a.r];
      const q1: V = [sx1 * b.r, b.y, sz1 * b.r];
      redParts.push(bar(p0, p1, 0.85)); // main leg
      redParts.push(bar(p1, q1, 0.5));  // horizontal ring
      redParts.push(bar(p0, q1, 0.35)); // X-brace 1
      redParts.push(bar(q0, p1, 0.35)); // X-brace 2
    }
  }
  // Upper red mast segments (102m..147.2m)
  redParts.push(box(2.8, 16, 2.8, 0, 108, 0));
  redParts.push(box(1.6, 15, 1.6, 0, 131, 0));
  const redMesh = new THREE.Mesh(THREE.mergeGeometries(redParts), redSteel);
  redMesh.castShadow = true;
  group.add(redMesh);

  // White mast bands
  const whiteMesh = new THREE.Mesh(
    THREE.mergeGeometries([box(2.2, 10, 2.2, 0, 121, 0), box(1.0, 9, 1.0, 0, 142.5, 0)]),
    whiteSteel,
  );
  whiteMesh.castShadow = true;
  group.add(whiteMesh);

  // Observation deck at 88m..99m
  const deckMesh = new THREE.Mesh(
    THREE.mergeGeometries([
      box(17, 2.2, 17, 0, 89.1, 0),
      box(18, 2.2, 18, 0, 98.2, 0),
      box(12, 7.5, 12, 0, 93.7, 0),
    ]),
    deckMat,
  );
  deckMesh.castShadow = true;
  group.add(deckMesh);

  // Glowing observation deck windows (4 sides)
  const winMesh = new THREE.Mesh(box(16.6, 4.4, 16.6, 0, 93.7, 0), windowMat);
  group.add(winMesh);

  // Digital clock panels on 4 faces (below observation deck, ~78m..84m)
  const clockPanels: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) {
    clockPanels.push(box(7.2, 3.8, 0.5, 0, 81, s * 4.8));
    clockPanels.push(box(0.5, 3.8, 7.2, s * 4.8, 81, 0));
  }
  group.add(new THREE.Mesh(THREE.mergeGeometries(clockPanels), clockMat));

  // Top aviation beacon
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.9, 8, 8), beaconMat);
  beacon.position.set(0, 147.6, 0);
  group.add(beacon);

  return {
    group,
    update(day: number, timeSec: number) {
      const night = 1 - day;
      windowMat.emissiveIntensity = night * 1.1;
      clockMat.emissiveIntensity = 0.4 + night * 1.2;
      const blink = Math.sin(timeSec * 3.5) > 0 ? 1 : 0.15;
      beaconMat.emissiveIntensity = blink * (0.8 + night * 1.5);
    },
  };
}

export function buildSapporoClockTower(
  x: number,
  z: number,
  y: number,
  dir: number,
  collision: CollisionWorld,
): AnimatedLandmark {
  const group = new THREE.Group();
  group.position.set(x, y, z);
  group.rotation.y = (-dir * Math.PI) / 180;

  const whiteWood = new THREE.MeshStandardMaterial({ color: 0xf4f3ee, roughness: 0.8 });
  const redRoof = new THREE.MeshStandardMaterial({ color: 0x8c2727, roughness: 0.7 });
  const winMat = new THREE.MeshStandardMaterial({
    color: 0x3b4d5e,
    emissive: 0xffe0a3,
    emissiveIntensity: 0,
    roughness: 0.3,
  });
  const faceMat = new THREE.MeshStandardMaterial({
    color: 0xfefcf5,
    emissive: 0xfff0c2,
    emissiveIntensity: 0.2,
    roughness: 0.4,
  });

  // Main hall (14m wide x 9m high x 22m deep) + tower shaft
  const bodyParts = [
    box(14, 9, 22, 0, 4.5, 0),
    box(5.2, 2.2, 3.6, 0, 1.1, 12.2), // front portico
    box(4.6, 8.2, 4.6, 0, 13.0, 6.2), // clock tower shaft
  ];
  const bodyMesh = new THREE.Mesh(THREE.mergeGeometries(bodyParts), whiteWood);
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = true;
  group.add(bodyMesh);

  // Pitched roof (approximated with stepped/angled prism) + pyramidal spire
  const roof = new THREE.Mesh(new THREE.ConeGeometry(10.5, 4.2, 4), redRoof);
  roof.rotation.y = Math.PI / 4;
  roof.scale.set(1.05, 1, 1.55);
  roof.position.set(0, 11.1, 0);
  roof.castShadow = true;
  group.add(roof);

  const spire = new THREE.Mesh(new THREE.ConeGeometry(3.6, 4.2, 4), redRoof);
  spire.rotation.y = Math.PI / 4;
  spire.position.set(0, 19.1, 6.2);
  spire.castShadow = true;
  group.add(spire);

  // Windows along sides
  const winParts: THREE.BufferGeometry[] = [];
  for (let i = -3; i <= 3; i++) {
    winParts.push(box(0.2, 2.2, 1.3, -7.05, 5.2, i * 2.7));
    winParts.push(box(0.2, 2.2, 1.3, 7.05, 5.2, i * 2.7));
  }
  group.add(new THREE.Mesh(THREE.mergeGeometries(winParts), winMat));

  // 4 Clock faces
  const faceParts: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) {
    faceParts.push(new THREE.CylinderGeometry(1.15, 1.15, 0.25, 16).rotateX(Math.PI / 2).translate(0, 15.2, 6.2 + s * 2.35));
    faceParts.push(new THREE.CylinderGeometry(1.15, 1.15, 0.25, 16).rotateZ(Math.PI / 2).translate(s * 2.35, 15.2, 6.2));
  }
  group.add(new THREE.Mesh(THREE.mergeGeometries(faceParts), faceMat));

  // Collision footprint
  const rad = (-dir * Math.PI) / 180;
  const turn = (lx: number, lz: number): [number, number] => [
    x + lx * Math.cos(rad) + lz * Math.sin(rad),
    z - lx * Math.sin(rad) + lz * Math.cos(rad),
  ];
  collision.addPoly(
    [[-7.5, -11.5], [7.5, -11.5], [7.5, 13.5], [-7.5, 13.5]].flatMap(([lx, lz]) => turn(lx, lz)),
    y + 12,
  );

  return {
    group,
    update(day: number) {
      const night = 1 - day;
      winMat.emissiveIntensity = night * 0.9;
      faceMat.emissiveIntensity = 0.25 + night * 0.95;
    },
  };
}
