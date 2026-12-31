import * as THREE from './engine';
import { Input } from './core/Input';
import { CameraRig } from './core/CameraRig';
import { GameAudio } from './core/Audio';
import { City } from './world/City';
import { CELL_ID, CELL_NAME } from './world/cells';
import type { WorldData } from './world/WorldData';
import { Environment, WEATHER_LABEL, Weather } from './world/Environment';
import { Effects } from './world/Effects';
import { Fuji } from './world/Fuji';
import { FerrisWheel } from './world/FerrisWheel';
import { LANDMARKS, wheelRadius } from './world/landmarks';
import { buildSapporoClockTower, buildSapporoTvTower, type AnimatedLandmark } from './world/SapporoLandmarks';
import { Player } from './entities/Player';
import { Vehicle, GEARS, VehicleKind, collideVehicles } from './entities/Vehicle';
import { Helicopter } from './entities/Helicopter';
import { Airplane } from './entities/Airplane';
import { Train } from './entities/Train';
import { Graphics } from './core/Graphics';
import { Traffic } from './ai/Traffic';
import { Pedestrians, Ped } from './ai/Pedestrians';
import { Hud, Blip } from './ui/Hud';
import { TouchControls } from './ui/Touch';
import { GamepadControls } from './core/Gamepad';
import { BOUND, clamp } from './config';
import { askNextMap } from './ui/mapEdge';
import { savePhoto } from './ui/photo';
import { addModels } from './world/Models';

/** Anything the player can fly: both classes expose the same controls-and-state interface. */
export type Aircraft = Helicopter | Airplane;
export type GameState = 'menu' | 'playing' | 'paused';
const CAR_HINT_SECONDS = 6;
const camFwd = { x: 0, z: 0 };
const tmp = { x: 0, z: 0 };
const WEATHER_ORDER: Weather[] = ['clear', 'cloudy', 'rain', 'fog'];

// the airliner is in one map only: on the paved ground north of the seaside park, nose east over the harbour to take off
const PLANE_MAP = 'p3546287_13964143'; // Minato Mirai
const SAPPORO_MAP = 'p4305393_14134634'; // Central Sapporo (Odori Park / Susukino)
const PLANE_AT = { x: -400, z: -50, heading: 1.6 };
// where every map starts the player and parks the helicopter (local metres: x east, z south)
const SPAWN = { x: 0, z: 0 }; // the middle of the map (or the road nearest to it)
const SAPPORO_SPAWN = { x: 590, z: -674 }; // Odori Park Nishi 3-chome facing TV Tower
const HELIPADS = [{ x: -92, z: -110 }];
const SAPPORO_HELIPADS = [{ x: 640, z: -690 }]; // Odori Park Nishi 2-chome
const HELI_BY_PLANE = [{ x: -359, z: -38 }]; // in PLANE_MAP it waits on the H painted on the ground, beside the airliner

export class Game {
  readonly renderer: THREE.EngineRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(62, 1, 0.3, 3000);
  readonly rig = new CameraRig(this.camera);
  readonly input: Input;
  readonly audio = new GameAudio();
  readonly city: City;
  private spawnPoint = { x: 0, z: 0, heading: 0 };
  readonly env: Environment;
  private fuji: Fuji;
  private wheel: FerrisWheel | null = null;
  private landmarks: AnimatedLandmark[] = [];
  readonly effects: Effects;
  readonly player = new Player();
  readonly hud: Hud;
  readonly touch: TouchControls;
  private pad: GamepadControls;
  readonly vehicles: Vehicle[] = [];
  readonly peds: Pedestrians;
  readonly traffic: Traffic;

  state: GameState = 'menu';
  readonly modelsReady: Promise<void>;
  readonly trains: Train[] = [];
  readonly helis: Aircraft[] = [];
  heli: Aircraft | null = null; // the one being flown
  private nearHeli: Aircraft | null = null;
  playTime = 0;
  fps = 0;
  private last = 0;
  private fpsFrames = 0;
  private fpsTime = 0;
  private mapTick = 0;
  private eye = new THREE.Vector3();
  /** The question at the edge of the map is up (the town holds still), and whether reaching an edge may raise it. */
  private edgeAsked = false;
  private edgeArmed = true;
  private blips: Blip[] = [];
  private headlight = new THREE.SpotLight(0xfff1d0, 0, 70, 0.5, 0.6, 1.2);
  readonly gfx: Graphics;
  private lowFpsT = 0;
  private cssW = 0;
  private cssH = 0;
  /** Prompt requested for this frame as [key, text]; applied once at the end of the frame. */
  prompt: [string, string] | null = null;

  constructor(readonly canvas: HTMLCanvasElement, uiRoot: HTMLElement, data: WorldData, renderer?: THREE.EngineRenderer) {
    this.city = new City(data);
    const sp = CELL_ID === SAPPORO_MAP ? SAPPORO_SPAWN : SPAWN;
    this.spawnPoint = this.city.sideSpot(sp.x, sp.z);
    this.renderer = renderer ?? new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.95;

    this.input = new Input(canvas);
    this.env = new Environment(this.scene);
    this.fuji = new Fuji(this.scene, data.origin);
    this.effects = new Effects(this.scene);
    this.hud = new Hud(uiRoot, this.city);
    this.hud.backend = this.renderer.backend;
    this.touch = new TouchControls(uiRoot, this.input);
    this.pad = new GamepadControls(this.input);
    this.gfx = new Graphics(this.renderer, this.scene, this.camera, this.env, this.city);
    this.hud.graphics = { level: () => this.gfx.level, set: (l) => this.gfx.apply(l) };
    this.rig.groundAt = (x, z) => this.city.groundHeight(x, z);
    this.scene.add(this.city.group, this.player.group, this.headlight, this.headlight.target);
    this.player.onStep = () => this.audio.step();
    this.player.onJump = () => this.audio.jump();

    this.modelsReady = addModels(this.scene, this.city);
    this.spawnStarterCar();
    this.resetPlayer(CELL_ID === SAPPORO_MAP ? Math.PI / 2 : Math.PI);
    this.peds = new Pedestrians(this);
    this.traffic = new Traffic(this);
    const helipads = CELL_ID === PLANE_MAP ? HELI_BY_PLANE : CELL_ID === SAPPORO_MAP ? SAPPORO_HELIPADS : HELIPADS;
    for (const at of helipads) {
      const s = this.city.clearSpot(at.x, at.z, 5.5);
      const h = new Helicopter({ x: s.x, z: s.z, heading: Math.PI }, this.city);
      this.helis.push(h);
      this.scene.add(h.group);
    }

    // the Vietjet airliner
    if (CELL_ID === PLANE_MAP) {
      const apron = this.city.clearSpot(PLANE_AT.x, PLANE_AT.z, 9);
      const plane = new Airplane({ x: apron.x, z: apron.z, heading: PLANE_AT.heading }, this.city, this.renderer.capabilities.maxTextureSize);
      this.helis.push(plane);
      this.scene.add(plane.group);
    }

    // landmarks (Ferris wheel, Sapporo TV Tower, Sapporo Clock Tower)
    const marks = data.landmarks ?? LANDMARKS[CELL_ID] ?? [];
    const wheelAt = marks.find((l) => l.kind === 'wheel');
    if (wheelAt) {
      const { x, z, dir, height } = wheelAt;
      this.wheel = new FerrisWheel(x, z, this.city.groundHeight(x, z), dir, this.city.collision, wheelRadius(height));
      this.scene.add(this.wheel.group);
    }
    for (const m of marks) {
      if (m.kind === 'tvtower') {
        const lm = buildSapporoTvTower(m.x, m.z, this.city.groundHeight(m.x, m.z), m.dir, this.city.collision);
        this.landmarks.push(lm);
        this.scene.add(lm.group);
      } else if (m.kind === 'clocktower') {
        const lm = buildSapporoClockTower(m.x, m.z, this.city.groundHeight(m.x, m.z), m.dir, this.city.collision);
        this.landmarks.push(lm);
        this.scene.add(lm.group);
      }
    }

    // one Hana Akari set on each line of the Loop Line, the second starting part-way round
    // trains on the longest lines only; sidings and stubs stay empty
    const running = this.city.railway.lines.filter((l) => l.length > 350).sort((a, b) => b.length - a.length).slice(0, 4);
    running.forEach((line, k) => {
      const train = new Train(line, line.length * (k % 2 ? 0.8 : 0.15));
      this.trains.push(train);
      this.scene.add(train.group);
    });

    window.addEventListener('resize', () => this.resize());
    this.resize();
    canvas.addEventListener('click', () => {
      if (this.state === 'playing') this.input.lock();
    });
    this.input.onLockChange = (locked) => {
      if (!locked && this.state === 'playing' && !this.edgeAsked) this.pause();
    };
    this.hud.setVisible(false);
    this.state = 'menu'; // until beginPlay (the title screen is shown before the game is made)
  }

  // ------------------------------------------------------------------ setup
  private resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.cssW = w;
    this.cssH = h;
    this.gfx.resize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  addVehicle(kind: VehicleKind, x: number, z: number, heading: number, color?: number) {
    const v = new Vehicle(kind, color);
    v.place(x, z, heading);
    v.settle(this.city);
    this.vehicles.push(v);
    this.scene.add(v.mesh);
    return v;
  }
  removeVehicle(v: Vehicle) {
    const k = this.vehicles.indexOf(v);
    if (k >= 0) this.vehicles.splice(k, 1);
    this.scene.remove(v.mesh);
  }

  /** The one car left standing: something to drive off in from the starting point. */
  private spawnStarterCar() {
    const h = this.city.roadSpot(this.spawnPoint.x, this.spawnPoint.z).hit, off = h.edge.w / 2 - 1.2;
    this.addVehicle('prius', h.x + h.dz * off, h.z - h.dx * off, Math.atan2(h.dx, h.dz), 0xd9dde2);
  }

  /** Stand the player on the starting point. */
  private resetPlayer(heading = Math.PI) {
    const c = this.spawnPoint;
    const p = this.player;
    p.pos.set(c.x, 0, c.z);
    p.pos.y = this.city.groundHeight(p.pos.x, p.pos.z);
    p.vel.set(0, 0, 0);
    p.heading = heading;
    p.syncMesh();
    this.rig.snap(p.pos, heading + Math.PI);
  }

  // ------------------------------------------------------------------ menus
  beginPlay() {
    this.audio.init();
    this.hud.hideOverlay();
    this.hud.setVisible(true);
    this.state = 'playing';
    this.enterFullscreen();
    this.hud.notify(`ようこそ、${CELL_NAME}へ。<b>E</b> で車に乗れます。`);
  }
  private toggleMap() {
    const open = !this.hud.mapOpen, p = this.player, riding = this.heli ?? p.vehicle;
    if (open) this.hud.showMap(p.pos.x, p.pos.z, riding ? riding.heading : p.heading);
    else this.hud.hideMap();
    this.audio.setPaused(open);
  }
  private checkEdge() {
    const p = this.player, pos = this.heli?.pos ?? p.vehicle?.pos ?? p.pos;
    const past = (v: number, bound: number) => (v >= bound - 0.5 ? 1 : v <= 0.5 - bound ? -1 : 0);
    const dx = past(pos.x, BOUND.x), dz = past(pos.z, BOUND.z);
    if (!dx && !dz) {
      // only after coming back in a little does the edge ask again
      if (Math.abs(pos.x) < BOUND.x - 15 && Math.abs(pos.z) < BOUND.z - 15) this.edgeArmed = true;
      return;
    }
    if (!this.edgeArmed) return;
    this.edgeArmed = false;
    this.edgeAsked = true;
    this.input.unlock();
    this.audio.setPaused(true);
    const car = p.vehicle;
    askNextMap(
      {
        x: pos.x, z: pos.z, dx, dz,
        heading: this.heli?.heading ?? car?.heading ?? p.heading,
        mode: this.heli ? 'air' : car ? 'car' : 'foot',
        kind: car?.kind ?? '',
        time: this.env.time,
        weather: this.env.weather,
      },
      () => {
        this.edgeAsked = false;
        this.audio.setPaused(false);
        this.input.lock();
        // a car or a walker is stopped by the edge; an aircraft would sail on, so it is turned round
        if (this.heli) this.turnBack(this.heli, dx, dz);
      },
    );
  }

  /** Mirrors an aircraft's flight back into the map, far enough inside for the edge to ask again next time. */
  private turnBack(a: Aircraft, dx: number, dz: number) {
    if (dx) {
      a.pos.x = dx * (BOUND.x - 16);
      if (Math.sin(a.heading) * dx > 0) a.heading = -a.heading;
      a.vel.x = -dx * Math.abs(a.vel.x);
    }
    if (dz) {
      a.pos.z = dz * (BOUND.z - 16);
      if (Math.cos(a.heading) * dz > 0) a.heading = Math.PI - a.heading;
      a.vel.z = -dz * Math.abs(a.vel.z);
    }
    a.sync();
    this.hud.notify('このマップの中に引き返します。');
  }

  /** Arriving from the map next door (see ui/mapEdge.ts): carry on from the same spot, the same way. */
  enterAt(x: number, z: number, heading: number, mode: string, kind: string) {
    // the same spot on the ground, only just inside: not moved onto a road or a pavement, only out of a building
    x = clamp(x, 3 - BOUND.x, BOUND.x - 3);
    z = clamp(z, 3 - BOUND.z, BOUND.z - 3);
    if (this.city.collision.pointBlocked(x, 0, z, mode === 'car' ? 1.6 : 0.5)) ({ x, z } = this.city.clearSpot(x, z, mode === 'car' ? 3 : 1));
    const p = this.player;
    if (mode === 'car') {
      const v = this.addVehicle((kind || 'prius') as VehicleKind, x, z, heading);
      p.pos.copy(v.pos);
      this.takeSeat(v);
    } else p.pos.set(x, this.city.groundHeight(x, z), z);
    p.heading = heading;
    p.syncMesh();
    if (mode === 'air') {
      // whatever flew in, it arrives as a helicopter already up
      const h = this.helis.find((a) => !(a instanceof Airplane))!;
      h.pos.set(x, this.city.groundHeight(x, z) + 70, z);
      h.heading = heading;
      h.spin = 1;
      p.pos.copy(h.pos);
      this.enterHeli(h);
    }
    this.rig.snap(p.pos, heading + Math.PI);
    // the page was not opened by a click, so sound waits for the first one
    for (const type of ['pointerdown', 'keydown']) window.addEventListener(type, () => this.audio.init(), { once: true });
  }

  pause() {
    if (this.state !== 'playing') return;
    this.state = 'paused';
    this.input.unlock();
    this.audio.setPaused(true);
    const mins = Math.floor(this.playTime / 60);
    this.hud.showPause(
      () => this.resume(),
      () => location.reload(),
      `プレイ時間 ${mins} 分`,
    );
  }
  resume() {
    if (this.state !== 'paused') return;
    this.hud.hideOverlay();
    this.state = 'playing';
    this.audio.setPaused(false);
    this.enterFullscreen();
  }

  /**
   * Fill the screen, hold phones in landscape, then capture the mouse. Must run inside a user gesture
   * (the start and resume buttons). Each step is optional: iPhone Safari has no page fullscreen, and
   * orientation lock exists only on mobile browsers, so failures are ignored and play goes on in the tab.
   */
  private enterFullscreen() {
    const root = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
    const request = root.requestFullscreen ?? root.webkitRequestFullscreen;
    const lockMouse = () => {
      if (this.state === 'playing') this.input.lock();
    };
    if (!request || document.fullscreenElement) return lockMouse();
    let entered: Promise<void> | void;
    try {
      entered = request.call(root, { navigationUI: 'hide' });
    } catch {
      return lockMouse();
    }
    // the mouse is captured only once the switch has settled, so the switch cannot knock the lock off and pause the game
    // (a browser that never answers the request must not leave the mouse free either)
    const settled = new Promise<void>((done) => setTimeout(done, 1200));
    Promise.race([Promise.resolve(entered), settled])
      .catch(() => {})
      .then(() => {
        lockMouse();
        const turn = (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> } | undefined)?.lock?.('landscape');
        turn?.catch(() => {}); // desktops and iOS refuse; that is fine
      });
  }

  // ------------------------------------------------------------------ still picture, for the map editor
  /**
   * Pictures of the city looking down at 45 degrees on (x, z) from the south, west, north and east, in that order,
   * each taking in about `span` metres. Nothing is played; the game loop is not started.
   */
  snapshot(x: number, z: number, span: number) {
    const y = this.city.groundHeight(x, z), d = Math.max(40, span * 0.45); // as far out as up
    const sides: [number, number][] = [[0, 1], [-1, 0], [0, -1], [1, 0]]; // where the camera stands
    let side = 0;
    this.player.pos.set(x, y, z);
    this.player.char.group.visible = false;
    this.rig.update = () => {
      this.camera.position.set(x + sides[side][0] * d, y + d, z + sides[side][1] * d);
      this.camera.lookAt(x, y, z);
    };
    return new Promise<string[]>((done) => {
      const images: string[] = [];
      let frames = 0;
      const next = () => {
        this.frame(1 / 30);
        // the canvas has to be read in the same task as the frame that drew it; the first view also waits for loading
        if (++frames >= (side ? 8 : 20)) {
          images.push(this.canvas.toDataURL('image/jpeg', 0.9));
          side++;
          frames = 0;
        }
        if (side < sides.length) requestAnimationFrame(next);
        else done(images);
      };
      requestAnimationFrame(next);
    });
  }

  // ------------------------------------------------------------------ loop
  start() {
    this.last = performance.now();
    const loop = (now: number) => {
      requestAnimationFrame(loop);
      // rAF timestamps are frame-begin times and can predate the performance.now() taken after a long
      // synchronous init (slow phones), giving a negative dt that makes exponential damping diverge.
      const real = Math.max(0, (now - this.last) / 1000);
      this.last = now;
      this.frame(Math.min(0.05, real));
      this.measure(real);
    };
    requestAnimationFrame(loop);
  }

  private measure(real: number) {
    this.fpsFrames++;
    this.fpsTime += real;
    if (this.fpsTime < 0.5) return;
    this.fps = Math.round(this.fpsFrames / this.fpsTime);
    this.fpsFrames = 0;
    this.fpsTime = 0;
    // adaptive resolution: step down when the GPU cannot hold 30 fps
    if (this.state !== 'playing' || document.hidden || !document.hasFocus()) return; // unfocused tabs are throttled by the browser
    if (this.fps < 27) this.lowFpsT += 0.5; // below a 30 Hz cap, so capped displays do not trigger it
    else this.lowFpsT = Math.max(0, this.lowFpsT - 0.25);
    if (this.lowFpsT >= 3) {
      this.lowFpsT = 0;
      this.gfx.stepDown();
    }
  }

  /** One full frame: input → simulation → camera → render. Also used by tests via debugStep. */
  frame(dt: number) {
    if (window.innerWidth !== this.cssW || window.innerHeight !== this.cssH) this.resize();
    const mode = this.heli ? 'air' : this.player.vehicle ? 'car' : 'foot';
    if (this.pad.update(dt, mode, this.state === 'playing', Math.abs(this.player.vehicle?.speed ?? 0) * 3.6)) {
      if (this.state === 'menu') this.beginPlay();
      else this.resume();
    }
    // M: the whole map with where we are; the town holds still while it is up, and Esc / P only close it
    const esc = this.input.wasPressed('Escape') || this.input.wasPressed('KeyP'), m = this.input.wasPressed('KeyM');
    if (this.state === 'playing' && (m || (esc && this.hud.mapOpen))) this.toggleMap();
    else if (esc) {
      if (this.state === 'playing') this.pause();
      else if (this.state === 'paused') this.resume();
    }
    this.touch.update(mode, this.state === 'playing');
    if (this.state === 'playing') {
      if (!this.hud.mapOpen && !this.edgeAsked) {
        this.step(dt);
        this.checkEdge();
      }
    }
    else if (this.state === 'menu') {
      this.rig.yaw += dt * 0.05;
      this.env.update(dt * 0.2, this.player.pos, this.camera);
      this.city.setNight(this.env.night);
      this.traffic.update(dt);
      this.updateTrains(dt);
      this.wheel?.update(dt, this.env.night);
      for (const v of this.vehicles) v.update(dt, this.city, 1);
      this.peds.update(dt);
      this.rig.update(dt, this.input, this.player.pos, null, 0, this.city.collision);
    }
    this.fuji.update(this.player.pos, this.camera, this.env);
    for (const lm of this.landmarks) lm.update(this.env.day, this.playTime);
    this.gfx.render(dt);
    // straight after drawing, while the picture is still there to be read
    if (this.state === 'playing' && !this.hud.mapOpen && this.input.wasPressed('KeyV')) this.takePhoto();
    this.input.endFrame();
  }

  private takePhoto() {
    const [lat, lon] = this.city.data.origin, p = this.player.pos, look = this.camera.matrixWorld.elements;
    savePhoto(this.canvas, {
      address: CELL_NAME, // the one under the minimap: of the map, not of the spot
      lat: lat - p.z / 110920,
      lon: lon + p.x / (111320 * Math.cos((lat * Math.PI) / 180)),
      // the camera looks along the negative z axis of its matrix; north is -z on the map
      bearing: (Math.atan2(-look[8], look[10]) * 180) / Math.PI,
      clock: this.env.clock,
      weather: WEATHER_LABEL[this.env.weather],
    });
    this.hud.notify('写真を保存しました（ダウンロードフォルダ）');
  }

  private step(dt: number) {
    const p = this.player, input = this.input;
    this.playTime += dt;
    // --- interaction
    const near = p.vehicle || this.heli ? null : this.nearestVehicle(p.pos.x, p.pos.z, 4.2);
    this.nearHeli = null;
    if (!p.vehicle && !this.heli)
      for (const h of this.helis) if (h.canBoard(p.pos)) this.nearHeli = h;
    if (input.wasPressed('KeyE') && !this.boarding) {
      if (this.wheel?.riding) this.leaveWheel();
      else if (this.heli) this.exitHeli();
      else if (p.vehicle) this.exitVehicle();
      else if (this.nearHeli) this.enterHeli(this.nearHeli);
      else if (near) this.enterVehicle(near);
      else if (this.wheel?.canBoard(p.pos) && !p.vehicle) this.boardWheel();
    }
    if (input.wasPressed('KeyT')) this.env.time = (this.env.time + 1) % 24;
    if (input.wasPressed('KeyY')) {
      this.env.setWeather(WEATHER_ORDER[(WEATHER_ORDER.indexOf(this.env.weather) + 1) % WEATHER_ORDER.length]);
      this.hud.notify(`天候: ${WEATHER_LABEL[this.env.weather]}`);
    }

    // --- vehicles
    this.rig.forward(camFwd);
    const bd = this.boarding;
    if (bd && (bd.t -= dt) <= 0) {
      // the door is open: get in, unless the player walked off or the car is gone
      this.boarding = null;
      const v = bd.v;
      if (!p.vehicle && !this.heli && v.driver === 'none' && (v.pos.x - p.pos.x) ** 2 + (v.pos.z - p.pos.z) ** 2 < 36) this.takeSeat(v);
      v.setDoors('driver', true, 0.25);
    }
    const car = p.vehicle;
    if (car) {
      this.carHint -= dt;
      car.throttle = input.axis('KeyS', 'KeyW');
      car.steer = input.axis('KeyD', 'KeyA');
      car.handbrake = input.isDown('Space');
      if (input.wasPressed('KeyR')) car.gear = Math.min(GEARS, car.gear + 1);
      if (input.wasPressed('KeyF')) car.gear = Math.max(1, car.gear - 1);
      if (input.padBrake > 0.05) {
        // push against whichever way the car is rolling, then hold it still
        const rolling = Math.abs(car.speed) > 0.5;
        car.throttle = rolling ? -Math.sign(car.speed) * input.padBrake : 0;
        if (!rolling) car.handbrake = true;
      }
    }
    this.traffic.update(dt);
    const grip = this.env.grip;
    for (const v of this.vehicles) v.update(dt, this.city, grip);
    collideVehicles(this.vehicles, this.onVehicleHit);
    for (const v of this.vehicles) {
      const dx = Math.abs(v.pos.x - p.pos.x), dz = Math.abs(v.pos.z - p.pos.z);
      v.mesh.visible = dx < 340 && dz < 340;
      if (v.mesh.visible) v.animate(dt);
      // crashes are heard and seen; nothing breaks
      if (v.impact > 3 && dx < 90 && dz < 90) {
        this.audio.crash(v.impact, Math.hypot(dx, dz));
        this.effects.sparks(v.pos.x + Math.sin(v.heading) * 2, v.pos.y + 0.7, v.pos.z + Math.cos(v.heading) * 2, Math.min(14, Math.round(v.impact)));
      }
      if (v === car && v.impact > 0) this.rig.shake = Math.min(0.8, v.impact * 0.04);
    }

    // --- characters
    this.updateHelis(dt);
    this.updateTrains(dt);
    // round it goes; a rider is carried instead of walking, and gets off after one turn (Shift hurries it)
    const aboard = !!this.wheel?.riding;
    if (this.wheel?.update(dt, this.env.night, input.isDown('ShiftLeft') || input.isDown('ShiftRight'))) this.leaveWheel();
    const riding = !!this.wheel?.riding;
    if (riding) {
      this.wheel!.floor(p.pos);
      p.vel.set(0, 0, 0);
    } else if (!aboard) p.update(dt, input, camFwd, this.city);
    p.syncMesh();
    if (this.heli) {
      p.pos.copy(this.heli.pos);
      p.heading = this.heli.heading;
    }
    if (!p.vehicle && !this.heli && !riding) this.pushPlayerFromVehicles();
    this.peds.update(dt);
    if (car && Math.abs(car.speed) > 14 && car.handbrake && Math.random() < 0.5) this.effects.dust(car.pos.x, car.pos.z, car.pos.y);

    // --- world, camera, audio
    this.env.update(dt, p.pos, this.camera);
    this.city.setNight(this.env.night);
    this.effects.update(dt);
    const ride = this.heli;
    this.rig.extraDist = ride ? ride.camDist : 0;
    this.rig.lift = ride ? ride.camLift : 0;
    if (input.wasPressed('KeyC')) {
      this.rig.toggle();
      this.hud.notify(this.rig.first ? '1人称視点' : '3人称視点');
    }
    const first = this.rig.first, heading = car ? car.heading : ride ? ride.heading : null;
    const speed = car ? car.speed : ride ? ride.airspeed : p.speed;
    for (const v of this.vehicles) v.seenFromInside = first && v === car;
    car?.animate(0);
    // an aircraft has no cabin to look out of, so it is left out of its own view
    for (const h of this.helis) h.group.visible = !(first && h === ride);
    p.group.visible = !first && !car && !ride && !riding;
    if (riding) {
      // look about from inside the gondola, whichever view is chosen
      this.rig.updateFirst(dt, input, this.wheel!.eye(this.eye), null, 0);
    } else if (first) {
      if (car) car.eye(this.eye);
      else this.eye.copy(p.pos).y += ride ? ride.camLift + 2 : 1.62;
      this.rig.updateFirst(dt, input, this.eye, heading, speed);
    } else this.rig.update(dt, input, p.pos, heading, speed, this.city.collision);
    this.updateHeadlight(car);
    this.audio.update(!!car || !!ride, car ? car.speed : ride ? ride.spin * (16 + ride.airspeed * 0.4) : 0, car ? car.throttle : ride ? ride.spin : 0, this.env.rain);

    this.updateHud(near, car);
  }

  private updateHeadlight(car: Vehicle | null) {
    const h = this.headlight;
    h.intensity = car ? this.env.night * 220 : 0;
    if (!car || h.intensity < 1) return;
    const fx = Math.sin(car.heading), fz = Math.cos(car.heading);
    h.position.set(car.pos.x + fx * 1.8, car.pos.y + 1.1, car.pos.z + fz * 1.8);
    h.target.position.set(car.pos.x + fx * 24, car.pos.y, car.pos.z + fz * 24);
  }

  private updateHud(near: Vehicle | null, car: Vehicle | null) {
    const p = this.player;
    this.prompt = null; // only what applies this frame is shown
    {
      if (this.heli) {
        if (this.heli.pos.y - this.city.groundHeight(this.heli.pos.x, this.heli.pos.z) < 0.6 && this.heli.airspeed < 3) this.prompt = ['E', `${this.heli.title}から降りる`];
      } else if (this.wheel?.riding) this.prompt = ['E', '観覧車から降りる（Shift で早送り）'];
      else if (this.nearHeli) this.prompt = ['E', `${this.nearHeli.title}に乗る`];
      else if (!car && near) this.prompt = ['E', `${near.spec.name}に乗る${near.driver === 'ai' ? '（強奪）' : ''}`];
      else if (!car && this.wheel?.canBoard(p.pos)) this.prompt = ['E', '観覧車に乗る'];
      else if (car && this.carHint > 0) this.prompt = ['E', `${car.spec.name}から降りる<br><b>R / F</b>シフトアップ / ダウン（パッド: Y / X）`];
    }
    this.hud.setPrompt(this.prompt ? this.prompt[0] : null, this.prompt ? this.prompt[1] : '');
    this.hud.update({
      clock: this.env.clock,
      weather: WEATHER_LABEL[this.env.weather],
      district: this.city.districtName(),
      speedKmh: car ? Math.round(Math.abs(car.speed) * 3.6) : this.heli ? Math.round(this.heli.airspeed * 3.6) : null,
      carName: car ? car.spec.name : this.heli ? this.heli.title + '  高度 ' + Math.round(this.heli.pos.y) + 'm' : '',
      gear: car ? (car.speed < -0.5 ? 'R' : car.gear + '速') : '',
      fps: this.fps,
    });
    if (++this.mapTick % 2 === 0) {
      this.blips.length = 0;
      this.collectBlips(this.blips);
      this.hud.drawMinimap(p.pos.x, p.pos.z, p.heading, this.rig.yaw, this.blips, this.heli ? 0.3 : car ? 0.42 : 0.6);
    }
  }

  private collectBlips(out: Blip[]) {
    const p = this.player;
    if (this.wheel) out.push({ x: this.wheel.x, z: this.wheel.z, color: '#ff7ac8', shape: 'diamond', size: 4, clampEdge: true });
    for (const v of this.vehicles) {
      if (v === p.vehicle) continue;
      if (Math.abs(v.pos.x - p.pos.x) < 160 && Math.abs(v.pos.z - p.pos.z) < 160)
        out.push({ x: v.pos.x, z: v.pos.z, color: v.driver === 'none' ? '#cfd6e0' : '#8fa0b5', shape: 'square', size: 2 });
    }
    for (const h of this.helis) if (h !== this.heli) out.push({ x: h.pos.x, z: h.pos.z, color: h.airliner ? '#ff4a3a' : '#ffffff', shape: 'diamond', size: h.airliner ? 5 : 4, clampEdge: true });
  }

  // ------------------------------------------------------------------ the big wheel
  boardWheel() {
    this.wheel!.board();
    this.wheel!.floor(this.player.pos);
    // level, looking out to the north-west
    this.rig.yaw = this.wheel!.outlook;
    this.rig.pitch = 0.05;
    this.audio.door();
    this.hud.notify('観覧車に乗りました。マウスで見回せます');
  }

  private leaveWheel() {
    const p = this.player;
    this.wheel!.leave(p.pos);
    p.vel.set(0, 0, 0);
    p.onGround = true;
    p.syncMesh();
    this.rig.snap(p.pos, this.rig.yaw);
    this.rig.pitch = 0.28;
    this.camera.near = 0.3; // as CameraRig keeps it outside
    this.camera.updateProjectionMatrix();
    this.audio.door();
  }

  // ------------------------------------------------------------------ vehicles
  nearestVehicle(x: number, z: number, maxDist: number) {
    let best: Vehicle | null = null, bd = maxDist * maxDist;
    for (const v of this.vehicles) {
      const d = (v.pos.x - x) ** 2 + (v.pos.z - z) ** 2;
      if (d < bd) { bd = d; best = v; }
    }
    return best;
  }

  /** A car whose door is opening for the player, and the time until they are in the seat. */
  private boarding: { v: Vehicle; t: number } | null = null;
  /** Seconds the keys for getting out and changing gear are still shown for, after getting into a car. */
  private carHint = 0;

  /** Get into a car. `instant` skips the door (scripts and tests). */
  enterVehicle(v: Vehicle, instant = false) {
    const door = v.driverDoor;
    if (v.driver === 'ai') {
      // carjacking: the driver is thrown out of their door and runs
      const lx = Math.cos(v.heading) * door.side, lz = -Math.sin(v.heading) * door.side;
      this.peds.eject(v.pos.x + lx * 1.8 + Math.sin(v.heading) * door.z, v.pos.z + lz * 1.8 + Math.cos(v.heading) * door.z);
      this.peds.scareAround(v.pos.x, v.pos.z, 12);
      v.driver = 'none';
      v.throttle = 0;
    }
    this.audio.door();
    if (instant) return this.takeSeat(v);
    // the door swings open first; the player gets in a moment later (see step)
    v.setDoors('driver', true);
    this.boarding = { v, t: 0.4 };
  }

  private takeSeat(v: Vehicle) {
    const p = this.player;
    v.driver = 'player';
    v.gear = 1;
    this.carHint = CAR_HINT_SECONDS;
    p.vehicle = v;
    p.vel.set(0, 0, 0);
    p.syncMesh();
  }

  exitVehicle() {
    const p = this.player, v = p.vehicle;
    if (!v || Math.abs(v.speed) > 6) return;
    v.driver = 'none';
    v.throttle = 0;
    v.steer = 0;
    v.handbrake = false;
    p.vehicle = null;
    // step out of the driver's door (on the right in Japan); fall back to the other side if a wall is there
    const door = v.driverDoor;
    const lx = Math.cos(v.heading), lz = -Math.sin(v.heading), fx = Math.sin(v.heading) * door.z, fz = Math.cos(v.heading) * door.z;
    const off = v.spec.wid / 2 + 0.75;
    for (const s of [door.side, -door.side]) {
      const x = v.pos.x + lx * off * s + fx, z = v.pos.z + lz * off * s + fz;
      if (!this.city.collision.pointBlocked(x, v.pos.y + 0.5, z, 0.4) || s === -door.side) {
        p.pos.set(x, this.city.roadHeight(x, z, v.pos.y), z);
        if (s === door.side) v.setDoors('driver', true, 0.7);
        break;
      }
    }
    p.vel.set(0, 0, 0);
    p.heading = v.heading;
    p.onGround = true;
    p.syncMesh();
    this.audio.door();
  }

  private onVehicleHit = (a: Vehicle, b: Vehicle, impact: number) => {
    const mine = this.player.vehicle;
    if (!mine || (a !== mine && b !== mine)) return;
    const other = a === mine ? b : a;
    if (other.driver === 'ai' && impact > 4) this.traffic.panic(other);
  };

  /** On foot: cars are solid; fast ones throw you. */
  private pushPlayerFromVehicles() {
    const p = this.player;
    for (const v of this.vehicles) {
      const dx = p.pos.x - v.pos.x, dz = p.pos.z - v.pos.z;
      if (dx * dx + dz * dz > 16 || p.pos.y - v.pos.y > 1.6) continue;
      for (let i = 0; i < 2; i++) {
        v.circle(i, tmp);
        let nx = p.pos.x - tmp.x, nz = p.pos.z - tmp.z;
        const r = v.radius + 0.36;
        const d2 = nx * nx + nz * nz;
        if (d2 >= r * r || d2 < 1e-6) continue;
        const d = Math.sqrt(d2);
        nx /= d;
        nz /= d;
        p.pos.x += nx * (r - d);
        p.pos.z += nz * (r - d);
        const closing = v.vx * nx + v.vz * nz;
        if (closing > 4) {
          p.vel.x += nx * closing * 0.9;
          p.vel.z += nz * closing * 0.9;
          p.vel.y = 3.5;
          p.onGround = false;
          this.rig.shake = 0.5;
          this.audio.crash(closing, 0);
        }
      }
    }
  }

  // ------------------------------------------------------------------ trains
  private updateTrains(dt: number) {
    const p = this.player;
    for (const t of this.trains) {
      t.update(dt);
      t.model.setNight(this.env.night);
      // a train shoves whoever stands in its way
      if (this.state !== 'playing' || p.vehicle || p.inHeli || !t.hits(p.pos)) continue;
      p.vel.y = 4;
      p.onGround = false;
      p.vel.x += (Math.random() - 0.5) * 6 + t.speed * 0.3;
      p.vel.z += (Math.random() - 0.5) * 6;
    }
  }

  // ------------------------------------------------------------------ helicopters
  private updateHelis(dt: number) {
    const p = this.player;
    for (const h of this.helis) {
      if (h instanceof Airplane) h.night = this.env.night;
      h.update(dt, h === this.heli ? this.input : null, this.city);
      if (h.impact > 4) {
        this.audio.crash(h.impact, h.pos.distanceTo(p.pos));
        if (h === this.heli) this.rig.shake = 0.5;
      }
    }
  }

  enterHeli(h: Aircraft) {
    const p = this.player;
    this.heli = h;
    h.piloted = true;
    p.inHeli = true;
    p.vel.set(0, 0, 0);
    p.syncMesh();
    this.audio.door();
    this.hud.notify(h.help);
  }

  /** Normal exit: only when landed at street level. */
  exitHeli() {
    const h = this.heli;
    if (!h) return;
    if (h.pos.y - this.city.groundHeight(h.pos.x, h.pos.z) > 0.6) return this.hud.notify(h.altitude(this.city) < 0.3 ? '屋上では降りられない。地上に着陸しよう' : '着陸してから降りよう', 'warn');
    if (h.airspeed > 3) return this.hud.notify('止まってから降りよう', 'warn');
    if (Math.abs(h.pos.x) > BOUND.x - 2 || Math.abs(h.pos.z) > BOUND.z - 2) return this.hud.notify('マップの外では降りられない', 'warn');
    this.leaveHeli();
    this.audio.door();
  }

  /** Put the player back on their feet beside the helicopter. */
  private leaveHeli() {
    const h = this.heli, p = this.player;
    if (!h) return;
    h.piloted = false;
    this.heli = null;
    p.inHeli = false;
    const lx = Math.cos(h.heading), lz = -Math.sin(h.heading);
    const bx = h.pos.x + Math.sin(h.heading) * h.exitFwd, bz = h.pos.z + Math.cos(h.heading) * h.exitFwd;
    for (const s of [1, -1]) {
      const x = clamp(bx + lx * h.exitSide * s, -BOUND.x, BOUND.x), z = clamp(bz + lz * h.exitSide * s, -BOUND.z, BOUND.z);
      if (!this.city.collision.pointBlocked(x, h.pos.y + 0.5, z, 0.4) || s === -1) {
        p.pos.set(x, Math.max(h.pos.y, this.city.groundHeight(x, z)), z);
        break;
      }
    }
    p.vel.set(0, 0, 0);
    p.heading = h.heading;
    p.syncMesh();
  }

  onPedRunOver(_ped: Ped, v: Vehicle, closing: number) {
    const p = this.player;
    this.audio.crash(closing * 0.8, Math.hypot(v.pos.x - p.pos.x, v.pos.z - p.pos.z));
    if (v.driver === 'player') this.peds.scareAround(v.pos.x, v.pos.z, 18);
  }

  // ------------------------------------------------------------------ test hooks
  /** Advance the simulation deterministically (used by automated browser checks). */
  debugStep(frames: number, dt = 1 / 60) {
    for (let i = 0; i < frames; i++) this.frame(dt);
  }
}
