/* The hardware view's 3D picture: the platform's ship model (a glTF binary
 * under static/models) afloat on an open sea under a low sun, on a vendored
 * three.js canvas, to orbit, zoom and pan. app.js drives it through
 * window.DsmShip; being a module it runs after app.js, so it announces
 * itself with a "dsm-ship-ready" event.
 *
 * Its entrance: the camera glides down from high above to a low
 * three-quarter view of the bow, the sun low behind the ship, and stays
 * there for the user to take hold.
 *
 * The weather is a time of day and a set of conditions, each doing one
 * thing (see setWeather): "day", that low sun, or "night", a starry sky
 * with the moon where the sun was, its path on the sea and the ship's
 * lights burning; then clouds (an overcast), rain, snow, fog, wind, a
 * rough sea (the ship rolling) and lightning. setWeather keeps the set to
 * weather that can happen: rain or snow, not both, under cloud; lightning
 * only in a rainstorm; fog only in still air; a rough sea only in wind.
 *
 * The model's hardware rides inside the hull (see setHardware), seen
 * through it while the x-ray is on (setXray); a click on a node's kit picks
 * it and says so with a "dsm-ship-select" event. */
import * as THREE from "./vendor/three/three.module.min.js";
import { GLTFLoader } from "./vendor/three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "./vendor/three/addons/controls/OrbitControls.js";
import { Sky } from "./vendor/three/addons/objects/Sky.js";
import { Water } from "./vendor/three/addons/objects/Water.js";
import { mergeGeometries } from "./vendor/three/addons/utils/BufferGeometryUtils.js";

const deg = THREE.MathUtils.degToRad;

// The sea's surface in the model's units (metres): frigate.glb's red
// underwater hull tops out at y 3.0, so a thin strip of it shows.
const WATERLINE = 2.4;
// The sea and sky reach this far; the camera sees no edge before them.
const EXTENT = 10000;
// The water normals texture, beside the vendored three.js build.
const WATER_NORMALS = new URL("./vendor/three/textures/waternormals.jpg", import.meta.url).href;
// The sea's mirror is a second drawing of the whole scene, which makes it the
// picture's most expensive frame, so it is drawn every MIRROR_EVERY-th frame
// and its image kept in between: the sea then reflects up to MIRROR_EVERY - 1
// frames ago. One restores it with 1.
const MIRROR_EVERY = 3;
// The picture is drawn at this share of the stage's CSS pixels and stretched
// back up by the browser: a software rasteriser pays for every pixel of the sea
// and sky, and they fill the whole stage, so the number of pixels is what it
// costs. 0.7 draws 49% of them, and softens thin rigging to get there; set it
// to 1 for the sharp picture again, at the cost of the frames this one saves.
const RENDER_SCALE = 0.7;
// The picture is drawn no more than once per FRAME_MS: a software rasteriser
// pays for every frame, and the swell does not ask for sixty of them a second.
// The camera is not gated (see tick), so this is the drawing's rate rather than
// the picture's smoothness under the hand. Thirty rather than 1000/30 so that
// two of a 60 Hz display's callbacks clear it outright instead of landing on its
// boundary. 0 draws every frame the browser offers.
const FRAME_MS = 30;
// The orbit's pace, in OrbitControls' autoRotateSpeed: 2 is a turn every 30
// seconds, so 0.75 is one every 80.
const ORBIT_SPEED = 0.75;

// The hero view: this far round from dead ahead and this high, the ship
// filling this share of the stage.
const HERO_YAW = deg(35);
const HERO_PITCH = deg(5);
// How much of the view the ship's outline fills, the same in every view of
// the whole ship (hero, top, side, bow, stern), so it reads as near in each.
const SHIP_FILL = 0.95;
// The sun: low, behind the ship as the hero camera sees it, this far off
// the line of sight so its glitter path runs beside the hull, not through it.
const SUN_ELEVATION = deg(4);
const SUN_OFFSET = deg(25);
// The glide: from this far round, this high and this many times the hero
// distance, over this many milliseconds.
const FLY_YAW = deg(120);
const FLY_PITCH = deg(35);
const FLY_REACH = 2.5;
const FLY_MS = 2600;
// The night: the moon higher than the sun and further off the line of
// sight, the sky's colour, and the navigation lights (COLREGs colours).
// Just over the horizon and a little off the line of sight, so the moon
// is in the picture below the page's header and its path on the sea runs
// behind the hull, outlining it.
const MOON_ELEVATION = deg(3);
const MOON_OFFSET = deg(12);
// The night's front light: the sky's glow on the side the camera sees,
// from this high over the hero camera's shoulder, so the hull reads.
const FRONT_ELEVATION = deg(25);
const FRONT_OFFSET = deg(-30);
const NAV_RED = 0xff2a1a;
const NAV_GREEN = 0x19ff6a;
const NAV_WHITE = 0xfff3dc;

let host = null;
let renderer = null;
let scene = null;
let camera = null;
let controls = null;
let skyShader = null;
let water = null;
let light = null;
let fill = null;
// The night's light on the camera's side of the ship.
let front = null;
// A light from the camera's side, on whatever way the ship is turned, so the
// hull always reads; its strength set by the weather (sky.see).
let seeing = null;
let pmrem = null;
// The reflections for each weather, baked from its sky.
let dayEnv = null;
// The reflections of the skies lit from one side (see PATCHED_ENVS).
const patchedEnvs = {};
// The night's own things: stars and moon, and the ship's lights.
let night = null;
let navLights = null;
// The weather on show: the time of day and the set of conditions on.
let weather = { time: "day", conditions: new Set() };
// The look composed from it (see compose), kept for the lightning's flashes.
let current = null;
// The falling rain and snow.
let rain = null;
let snow = null;
// The reflections of each overcast or fogged sky, flat greys.
const flatEnvs = {};
// The ship hangs in three groups so the storm can roll and pitch it about
// its own axes at the waterline: rig (at the pivot, turned to the bow),
// sway (the motion), holder (turned back), then the model.
let rig = null;
let sway = null;
let holder = null;
// How much the storm moves the ship (eases in and out) and its clock.
let swayAmount = 0;
let swayClock = 0;
// The lightning: the bolt drawn in the sky, the current strike and when the
// next one comes (in seconds of storm).
let bolt = null;
let strike = null;
let nextStrike = 2;
let flash = 0;
// Where the sun and the moon stand, as unit vectors.
const sunWay = new THREE.Vector3();
const moonWay = new THREE.Vector3();
let model = null;
const clock = new THREE.Clock();
// The model's load, kept so it is fetched once whatever the number of shows.
let loading = null;
let loadedUrl = null;
let running = false;
let frame = 0;
// The frame count the sea's mirror is kept to (see MIRROR_EVERY); `frame` is
// the animation handle, not a count.
let mirrorTick = 0;
// When the picture was last drawn, in the animation clock (see FRAME_MS).
let drawnAt = 0;
// The hero view worked out for the model.
let hero = null;
// The glide under way: { start, from, to } in orbit terms, or null.
let flight = null;
// The orbit (setOrbit): the camera turning slowly round what it looks at, on
// its own, and when the loop last ran, for the turn's time step.
let orbiting = false;
let tickedAt = null;
// Whether the entrance has played; later shows keep the view as left.
let entered = false;

const reducedMotion = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : { matches: false };

function mount(node) {
  if (renderer) {
    return;
  }
  host = node;
  // No multisampling, on every machine: the ship is drawn on software
  // rasterisers here, where every pixel of the picture costs CPU the machine
  // does not have. The ratio is pinned to one so that RENDER_SCALE is the only
  // thing deciding how many of those pixels there are, whatever the display's
  // own ratio. A quality choice per machine would start with these two lines.
  renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true });
  renderer.setPixelRatio(1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.55;
  host.appendChild(renderer.domElement);

  scene = new THREE.Scene();
  pmrem = new THREE.PMREMGenerator(renderer);

  skyShader = new Sky();
  skyShader.scale.setScalar(EXTENT);
  const air = skyShader.material.uniforms;
  air.turbidity.value = 10;
  air.rayleigh.value = 2.5;
  air.mieCoefficient.value = 0.005;
  air.mieDirectionalG.value = 0.85;
  scene.add(skyShader);

  // The sun, and a soft fill from the sky so a backlit hull still reads.
  light = new THREE.DirectionalLight(0xffd9a8, 2.2);
  scene.add(light);
  fill = new THREE.HemisphereLight(0xbcd6ff, 0x0b2233, 0.8);
  scene.add(fill);
  front = new THREE.DirectionalLight(0x9fb6e6, 0);
  scene.add(front);
  seeing = new THREE.DirectionalLight(0xe6ecf4, 0);
  scene.add(seeing);
  scene.add(seeing.target);

  // The sea: a mirror of the sky and ship, rippled by a scrolling normal map.
  const normals = new THREE.TextureLoader().load(WATER_NORMALS, (texture) => {
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  });
  water = new Water(new THREE.PlaneGeometry(EXTENT, EXTENT), {
    textureWidth: 512,
    textureHeight: 512,
    waterNormals: normals,
    sunDirection: new THREE.Vector3(),
    sunColor: 0xffe2b8,
    waterColor: 0x001e2a,
    distortionScale: 3.7,
    // Compiled with fog, which only the rain turns on.
    fog: true
  });
  water.rotation.x = -Math.PI / 2;
  water.position.y = WATERLINE;
  tuneWater(water);
  scene.add(water);

  // A longer lens than the default flattens less and frames tighter.
  camera = new THREE.PerspectiveCamera(28, 1, 0.5, EXTENT * 2);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.autoRotateSpeed = ORBIT_SPEED;
  controls.autoRotate = orbiting;
  controls.screenSpacePanning = true;
  // The camera stays above the sea.
  controls.maxPolarAngle = deg(88);
  // The first touch ends the glide: the user has the ship from then on.
  controls.addEventListener("start", () => {
    flight = null;
    glide = null;
  });

  night = makeNight();
  scene.add(night.group);
  scene.add(night.dome);
  rain = makePrecip(RAIN);
  scene.add(rain.group);
  snow = makePrecip(SNOW);
  scene.add(snow.group);
  Object.keys(SKIES).forEach((name) => {
    if (typeof SKIES[name].env === "number") {
      flatEnvs[name] = flatEnvironment(SKIES[name].env);
    }
  });
  bolt = makeBolt();
  scene.add(bolt.group);

  setLights(direction(0, SUN_ELEVATION), direction(-MOON_OFFSET + SUN_OFFSET, MOON_ELEVATION));
  wirePicking();
  window.addEventListener("resize", resize);
}

/* ---------------------------------------------------------------- weather */

// The stock water shader bakes in a grey floor, a diffuse wash and a glitter
// that only lifts what the mirror sees; fine under a bright sky, but at
// night it turns the sea grey and leaves no moon path. These become
// uniforms set by the weather, with a glint of the light itself added.
// day and night are the clear seas; the rest are named for their skies,
// laid over the clear sea of their time (see compose for wind and rough sea).
const WATER_LOOKS = {
  day: { floor: 0.1, diffuse: 0.5, shiny: 100, spec: 2, glint: 0, size: 1, distortion: 3.7 },
  night: { floor: 0, diffuse: 0, shiny: 180, spec: 1, glint: 0.9, size: 2.5, distortion: 2.2 },
  // By day under cloud: a grey sea with a soft sheen toward the hidden sun,
  // fainter as the cloud thickens and gone in a storm.
  overcastDay: { floor: 0.04, diffuse: 0.25, shiny: 30, spec: 0.5, glint: 0.25, size: 1.5, distortion: 3.5 },
  rainDay: { floor: 0.03, diffuse: 0.2, shiny: 25, spec: 0.35, glint: 0.12, size: 1.8, distortion: 4 },
  snowDay: { floor: 0.05, diffuse: 0.3, shiny: 30, spec: 0.4, glint: 0.15, size: 1.5, distortion: 3 },
  fogDay: { floor: 0.06, diffuse: 0.3, shiny: 30, spec: 0.4, glint: 0.2, size: 1.5, distortion: 2.5 },
  stormDay: { floor: 0.02, diffuse: 0.15, shiny: 30, spec: 0.3, glint: 0.02, size: 1.5, distortion: 4 },
  // Under a moonlit overcast: no grey wash, a broad dim sheen toward the
  // hidden moon instead of its sharp path.
  overcastNight: { floor: 0, diffuse: 0, shiny: 45, spec: 0.5, glint: 0.45, size: 2, distortion: 3 },
  // The other nights keep the same near-black sea, the sheen fainter as the
  // moon is hidden deeper: rain breaks it up, snow and fog veil it, and a
  // storm hides it.
  rainNight: { floor: 0, diffuse: 0, shiny: 30, spec: 0.4, glint: 0.2, size: 2.2, distortion: 4 },
  snowNight: { floor: 0, diffuse: 0.04, shiny: 35, spec: 0.4, glint: 0.25, size: 2, distortion: 3 },
  fogNight: { floor: 0, diffuse: 0, shiny: 25, spec: 0.3, glint: 0.15, size: 2.5, distortion: 2.5 },
  stormNight: { floor: 0, diffuse: 0, shiny: 30, spec: 0.3, glint: 0.04, size: 2, distortion: 4 }
};

// The skies, each setting the exposure, the reflections (a baked sky, or a
// flat grey given as a colour), the key light (towards the sun, the moon or
// straight overhead), the sky fill, the light on the camera's side, the
// sea's colours, the sky dome's colours (none for the clear day: the Sky
// shader draws it) and the haze at the horizon, in the dome's horizon
// colour so sea and sky meet without a line. compose picks one from the
// time of day, clouds, fog and lightning.
const SKIES = {
  clearDay: {
    env: "day", exposure: 0.55, envIntensity: 1, front: 0, see: 0.35,
    key: { way: "sun", color: 0xffd9a8, intensity: 2.2 },
    fill: { sky: 0xbcd6ff, ground: 0x0b2233, intensity: 0.8 },
    sea: { light: 0xffe2b8, body: 0x001e2a },
    dome: null, haze: 0
  },
  clearNight: {
    env: "night", exposure: 1.1, envIntensity: 1.4, front: 1.3, see: 0.4,
    key: { way: "moon", color: 0xaabfff, intensity: 0.9 },
    fill: { sky: 0x2a3d66, ground: 0x000000, intensity: 0.6 },
    sea: { light: 0x9fb4e0, body: 0x00060c },
    dome: { zenith: 0x01040b, horizon: 0x14233d, glow: 0x2c3f63 },
    haze: 0
  },
  // An overcast by day: the low sun a bright smudge behind the cloud,
  // whose texture shows, lit on the sun's side; its light soft from there.
  overcastDay: {
    env: "cloudDay", exposure: 0.8, envIntensity: 1, front: 0.4, see: 0.6,
    key: { way: "sun", color: 0xe0dcd4, intensity: 0.8 },
    fill: { sky: 0xb4c0cc, ground: 0x283036, intensity: 1.5 },
    sea: { light: 0xa8a49c, body: 0x0a1519 },
    dome: { zenith: 0x58616a, horizon: 0x98a1a9, glow: 0x8c867a, curve: 1, disc: 0, clouds: 1 },
    haze: 0.0035
  },
  // Rain by day: a lower, darker deck, the sun barely through, the distance
  // closed in.
  rainDay: {
    env: "cloudDay", exposure: 0.8, envIntensity: 0.75, front: 0.4, see: 0.9,
    key: { way: "sun", color: 0xc8ccd0, intensity: 0.5 },
    fill: { sky: 0x98a4b0, ground: 0x1e2428, intensity: 1.3 },
    sea: { light: 0x6a6e72, body: 0x061014 },
    dome: { zenith: 0x363e46, horizon: 0x69727a, glow: 0x46443f, curve: 1.2, disc: 0, clouds: 1 },
    haze: 0.005
  },
  // Snow by day: a pale, even deck, brighter and flatter than rain.
  snowDay: {
    env: "cloudDay", exposure: 0.8, envIntensity: 1.15, front: 0.5, see: 0.6,
    key: { way: "sun", color: 0xe6ebf0, intensity: 0.6 },
    fill: { sky: 0xd0d8e0, ground: 0x3a4248, intensity: 1.8 },
    sea: { light: 0x9aa2aa, body: 0x0e1a1f },
    dome: { zenith: 0x78818a, horizon: 0xaab2b9, glow: 0x6a6a68, curve: 0.9, disc: 0, clouds: 0.5 },
    haze: 0.0042
  },
  // A moonlit overcast: the moon a bright smudge behind the cloud, which
  // shows its texture, lit on the moon's side; its light soft from there.
  overcastNight: {
    env: "cloudNight", exposure: 1.1, envIntensity: 1.2, front: 1.1, see: 0.5,
    key: { way: "moon", color: 0x9aaad0, intensity: 0.45 },
    fill: { sky: 0x2a3650, ground: 0x020406, intensity: 0.6 },
    sea: { light: 0x7f8fb4, body: 0x00050a },
    dome: { zenith: 0x030408, horizon: 0x0c121d, glow: 0x5a6c94, curve: 0.9, disc: 0, clouds: 1 },
    haze: 0.0012
  },
  // Storm clouds: the overcast darkened by a storm cell (clouds with lightning).
  stormDay: {
    env: 0x353d44, exposure: 0.75, envIntensity: 0.8, front: 0.4, see: 1.0,
    key: { way: "overhead", color: 0xb8c4d0, intensity: 0.45 },
    fill: { sky: 0x8a97a4, ground: 0x15191c, intensity: 1.2 },
    sea: { light: 0x3a4046, body: 0x040a0d },
    dome: { zenith: 0x1a2026, horizon: 0x353d44, glow: 0x101010, curve: 1.4, disc: 0, clouds: 1 },
    haze: 0.0045
  },
  // A storm by night: the moon gone, the cloud deck black but for the
  // lightning, which shows its shape.
  stormNight: {
    env: "cloudNight", exposure: 1.1, envIntensity: 0.7, front: 1.2, see: 0.7,
    key: { way: "overhead", color: 0x7d8ca6, intensity: 0.25 },
    fill: { sky: 0x1a2230, ground: 0x010203, intensity: 0.5 },
    sea: { light: 0x3a4660, body: 0x000307 },
    dome: { zenith: 0x010204, horizon: 0x070a11, glow: 0x0b111e, curve: 1.4, disc: 0, clouds: 1 },
    haze: 0.0045
  },
  // Rain by night: a heavier deck than the overcast, the moon only a dim
  // glow, the distance closed in.
  rainNight: {
    env: "cloudNight", exposure: 1.1, envIntensity: 0.9, front: 1, see: 0.65,
    key: { way: "moon", color: 0x8a9abf, intensity: 0.3 },
    fill: { sky: 0x222c40, ground: 0x020305, intensity: 0.55 },
    sea: { light: 0x5a6a8c, body: 0x00040a },
    dome: { zenith: 0x020307, horizon: 0x0a0f18, glow: 0x2a3550, curve: 1, disc: 0, clouds: 1 },
    haze: 0.004
  },
  // Snow by night: low even cloud scattering what light there is, so paler
  // and flatter than rain, the falling flakes closing the distance.
  snowNight: {
    env: "cloudNight", exposure: 1.1, envIntensity: 1.4, front: 1.7, see: 0.5,
    key: { way: "moon", color: 0xa8b6d8, intensity: 0.35 },
    fill: { sky: 0x34405a, ground: 0x0a0d14, intensity: 0.8 },
    sea: { light: 0x6a7a9c, body: 0x01060c },
    dome: { zenith: 0x080b12, horizon: 0x182030, glow: 0x3a4866, curve: 1.1, disc: 0, clouds: 0.55 },
    haze: 0.004
  },
  // Fog under an otherwise clear sky: a pale veil by day, a dark one by night.
  fogDay: {
    env: "cloudDay", exposure: 0.75, envIntensity: 1.1, front: 0.3, see: 0.8,
    key: { way: "sun", color: 0xe8e4dc, intensity: 0.6 },
    fill: { sky: 0xd7dee4, ground: 0x3b4248, intensity: 1.8 },
    sea: { light: 0x8a8882, body: 0x14232a },
    dome: { zenith: 0x8f989e, horizon: 0xb4bcc1, glow: 0x6e685c, curve: 0.8, disc: 0, clouds: 0 },
    haze: 0.0015
  },
  // Fog by night: a dark blue veil, the moon a glow above it.
  fogNight: {
    env: "cloudNight", exposure: 1.1, envIntensity: 1, front: 1.3, see: 0.65,
    key: { way: "moon", color: 0x8a9abf, intensity: 0.3 },
    fill: { sky: 0x26324a, ground: 0x03050a, intensity: 0.6 },
    sea: { light: 0x4a5878, body: 0x00040a },
    dome: { zenith: 0x0a0f18, horizon: 0x121a28, glow: 0x26324a, curve: 0.8, disc: 0, clouds: 0 },
    haze: 0.0015
  }
};
// The most of the fog or haze the ship takes, however far off: enough to sit
// it in the weather, never so much it fades away.
const SHIP_VEIL = 0.35;
// The conditions, each one effect; any mix may be on.
const CONDITIONS = ["clouds", "rain", "snow", "fog", "wind", "rough", "lightning"];
// Fog's density over any sky's haze.
const FOG_DENSITY = 0.007;
// The wind (m/s) slanting rain and snow, and the rain's fall with and without.
const WIND = [9, 0, 4];
// The ship's motion on a rough sea: roll and pitch (degrees) and heave (m),
// each with its period (s).
const SWAY = { roll: 4, rollPeriod: 9, pitch: 1.5, pitchPeriod: 6.5, heave: 0.5, heavePeriod: 7.3 };
const OVERHEAD = new THREE.Vector3(0.2, 1, 0.3).normalize();

function tuneWater(sea) {
  const material = sea.material;
  const u = material.uniforms;
  // floor() is a GLSL builtin, hence the underscore.
  u.floor_ = { value: 0.1 };
  u.diffuseK = { value: 0.5 };
  u.shiny = { value: 100 };
  u.specK = { value: 2 };
  u.glint = { value: 0 };
  u.rings = { value: 0 };
  const swap = (from, to) => {
    if (material.fragmentShader.indexOf(from) < 0) {
      throw new Error("Unexpected water shader: " + from);
    }
    material.fragmentShader = material.fragmentShader.replace(from, to);
  };
  swap("uniform vec3 waterColor;", "uniform vec3 waterColor;\nuniform float floor_;\nuniform float diffuseK;\nuniform float shiny;\nuniform float specK;\nuniform float glint;");
  // Rain rings: in a jittered grid, each drop's ring spreads and dies on its
  // own clock, tilting the surface; strongest near the camera, gone in the
  // distance where they would only shimmer. One scale, and of the grid only the
  // four cells about the corner nearest the fragment are read. A drop is born
  // anywhere inside its cell, so a ring can reach into a neighbour from either
  // side of it: at most 0.943 of a cell (0.8 of a cell grown, plus the annulus'
  // width), which the far edge of a 2x2 window does not cover. Counted over the
  // plane, that drops about 7% of the ring arcs a fragment should see and about
  // 1% of their summed tilt; the misses sit at cell corners, where one ring
  // ending while its neighbour begins reads as a ripple thinning rather than a
  // seam. Nine cells about the fragment's own cell would keep every ring, for
  // three times the hashing (27 evaluations per fragment against 12) on the very
  // machine this loop was cut down for. Widen the ring or speed its growth and
  // more goes unread. The offset in q keeps the grid off the hash's degenerate
  // origin.
  swap(
    "void main() {",
    `uniform float rings;
    float rainHash(vec2 p) {
      vec3 q = fract(vec3(p.xyx) * 0.1031);
      q += dot(q, q.yzx + 33.33);
      return fract((q.x + q.y) * q.z);
    }
    vec2 rainRings(vec2 p, float t) {
      vec2 tilt = vec2(0.0);
      vec2 q = p * 1.4 + 19.7;
      vec2 base = floor(q) - step(fract(q), vec2(0.5));
      for (int j = 0; j <= 1; j++) {
        for (int i = 0; i <= 1; i++) {
          vec2 c = base + vec2(float(i), float(j));
          float h = rainHash(c);
          vec2 centre = c + vec2(rainHash(c + 3.7), rainHash(c + 9.1));
          float age = fract(t * (0.9 + h * 0.5) + h * 5.0);
          vec2 d = q - centre;
          float r = length(d);
          float w = (r - age * 0.8) * 22.0;
          if (abs(w) < 3.14159) {
            tilt += (d / max(r, 0.001)) * sin(w) * (1.0 - age) * (1.0 - age);
          }
        }
      }
      return tilt;
    }
    void main() {`
  );
  swap(
    "vec3 surfaceNormal = normalize( noise.xzy * vec3( 1.5, 1.0, 1.5 ) );",
    `vec3 surfaceNormal = normalize( noise.xzy * vec3( 1.5, 1.0, 1.5 ) );
    if (rings > 0.0) {
      float reach = 1.0 - smoothstep(40.0, 150.0, length(eye - worldPosition.xyz));
      vec2 tilt = rainRings(worldPosition.xz, time) * rings * reach * 0.45;
      surfaceNormal = normalize(surfaceNormal + vec3(tilt.x, 0.0, tilt.y));
    }`
  );
  swap("sunLight( surfaceNormal, eyeDirection, 100.0, 2.0, 0.5, diffuseLight, specularLight );", "sunLight( surfaceNormal, eyeDirection, shiny, specK, diffuseK, diffuseLight, specularLight );");
  swap("vec3( 0.1 ) + reflectionSample * 0.9 + reflectionSample * specularLight ), reflectance);", "vec3( floor_ ) + reflectionSample * 0.9 + reflectionSample * specularLight ), reflectance) + specularLight * glint;");
  material.needsUpdate = true;
  // Some things stay out of the mirror: the stars, which at its resolution,
  // rippled, smear into flecks across the sea; the moon and the lamps'
  // halos, which would sit on it as round blobs. The glint draws the moon's
  // path, and the lamps themselves still reflect, rippled into streaks.
  const mirror = sea.onBeforeRender;
  sea.onBeforeRender = function (...args) {
    const hidden = unmirrored.filter((object) => object.visible);
    hidden.forEach((object) => {
      object.visible = false;
    });
    const restore = dimForMirror();
    mirror.apply(this, args);
    restore();
    hidden.forEach((object) => {
      object.visible = true;
    });
  };
  // The mirror is drawn every MIRROR_EVERY-th frame, and its hook is skipped
  // whole between those frames — the target is cleared whichever way the draw
  // is attempted, so the last image can only be kept by not drawing at all.
  // The vendored hook already leaves the image alone when the camera is under
  // the sea, so a stale mirror is a state the water shader has to keep.
  const mirrored = sea.onBeforeRender;
  sea.onBeforeRender = function (...args) {
    if (mirrorTick % MIRROR_EVERY !== 0) {
      return;
    }
    mirrored.apply(this, args);
  };
}

// What the sea does not reflect (see tuneWater).
const unmirrored = [];

// How strongly the x-ray hull shows in the sea's mirror, against 1 on the
// ship itself: a hint of the ship under it, not a second ship.
const MIRROR_XRAY = 0.35;

// Dims the x-ray ship for the mirror's drawing, by day and by night: the hull
// and its edge lines at MIRROR_XRAY, the hardware left out (solid, it would
// reflect at full strength). Returns what puts them back. The hull as built
// (the x-ray off) reflects as it is.
function dimForMirror() {
  const kit = hw && hw.group.visible ? hw.group : null;
  const lines = xrayEdges && xray ? xrayEdges.material : null;
  const opacity = lines ? lines.opacity : 0;
  if (kit) {
    kit.visible = false;
  }
  if (lines) {
    lines.opacity = opacity * MIRROR_XRAY;
  }
  if (xrayMaterial) {
    xrayMaterial.uniforms.fade.value = MIRROR_XRAY;
  }
  return () => {
    if (kit) {
      kit.visible = true;
    }
    if (lines) {
      lines.opacity = opacity;
    }
    if (xrayMaterial) {
      xrayMaterial.uniforms.fade.value = 1;
    }
  };
}

// A soft round glow, white on transparent, for the moon and the lamps.
function glowTexture() {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const g = canvas.getContext("2d");
  const r = size / 2;
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.2, "rgba(255,255,255,0.8)");
  grad.addColorStop(0.45, "rgba(255,255,255,0.18)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const GLOW = glowTexture();

function glowSprite(color, scale, opacity) {
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: GLOW,
      color,
      opacity,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false
    })
  );
  sprite.scale.setScalar(scale);
  return sprite;
}

// The night sky's furniture: stars over the upper sky and the moon, hidden
// by day.
function makeNight() {
  const group = new THREE.Group();
  const count = 2500;
  const positions = new Float32Array(count * 3);
  const colours = new Float32Array(count * 3);
  const radius = EXTENT * 0.45;
  const v = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    // Uniform over the sky above a few degrees of altitude.
    const y = 0.03 + Math.random() * 0.97;
    const a = Math.random() * Math.PI * 2;
    const r = Math.sqrt(1 - y * y);
    v.set(r * Math.cos(a), y, r * Math.sin(a)).multiplyScalar(radius);
    positions.set([v.x, v.y, v.z], i * 3);
    const b = 0.35 + Math.pow(Math.random(), 3) * 0.65;
    const tint = Math.random();
    colours.set([b * (tint > 0.85 ? 1 : 0.85), b * 0.92, b * (tint < 0.2 ? 0.8 : 1)], i * 3);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(colours, 3));
  const stars = new THREE.Points(
    geometry,
    new THREE.PointsMaterial({ size: 1.6, sizeAttenuation: false, vertexColors: true, depthWrite: false, toneMapped: false })
  );
  group.add(stars);
  unmirrored.push(stars);

  // The sky behind the stars: near black overhead, a dusky blue at the
  // horizon, brighter still round the moon, so sea and sky meet softly.
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(EXTENT * 0.48, 48, 24),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        moonWay: { value: moonWay },
        zenith: { value: new THREE.Color(0x01040b) },
        horizon: { value: new THREE.Color(0x14233d) },
        glow: { value: new THREE.Color(0x2c3f63) },
        // The moon's sharp core in the glow, 1 under a clear sky, 0 when
        // cloud spreads it out.
        disc: { value: 1 },
        // How much cloud texture the sky shows, 0 to 1, drifting on time.
        clouds: { value: 0 },
        time: { value: 0 },
        // A lightning flash lighting the clouds, 0 to 1.
        flash: { value: 0 },
        // How fast the sky darkens from horizon to zenith.
        curve: { value: 0.45 },
        // How far the sky is tone mapped: fully by night; not at all under
        // fog, whose colour three applies untouched, so the horizon's grey
        // matches the fogged sea exactly.
        mapped: { value: 1 }
      },
      vertexShader: `
        varying vec3 vWay;
        void main() {
          vWay = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        uniform vec3 moonWay;
        uniform vec3 zenith;
        uniform vec3 horizon;
        uniform vec3 glow;
        uniform float flash;
        uniform float curve;
        uniform float mapped;
        uniform float disc;
        uniform float clouds;
        uniform float time;
        varying vec3 vWay;
        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }
        float noise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
        }
        float fbm(vec2 p) {
          float sum = 0.0;
          float amp = 0.5;
          for (int i = 0; i < 5; i++) {
            sum += noise(p) * amp;
            p = p * 2.03 + vec2(17.0, 9.0);
            amp *= 0.5;
          }
          return sum;
        }
        void main() {
          vec3 way = normalize(vWay);
          float up = clamp(way.y, 0.0, 1.0);
          vec3 colour = mix(horizon, zenith, pow(up, curve));
          float near = max(dot(way, moonWay), 0.0);
          // Through cloud the moon spreads into a wide smudge.
          float smudge = pow(near, 18.0) * 0.5 + pow(near, 90.0) * 1.6;
          float sharp = pow(near, 12.0) * 0.9 + pow(near, 120.0) * 1.5;
          // The smudge thins to the horizon, where the haze hides it, so the
          // sky meets the hazed sea without a bright band.
          colour += glow * mix(smudge * smoothstep(-0.02, 0.14, up), sharp, disc);
          float thick = 0.5;
          float fade = 0.0;
          if (clouds > 0.0) {
            // A cloud deck overhead, seen in perspective: its texture
            // flattens toward the horizon, where it would only shimmer.
            vec2 deck = way.xz / max(way.y, 0.04) * 1.6 + vec2(time * 0.012, time * 0.004);
            float n = fbm(deck);
            thick = smoothstep(0.3, 0.75, n);
            fade = smoothstep(0.0, 0.25, up) * clouds;
            // Thick cloud darkens; thin cloud near the moon lets it through,
            // silvering the edges.
            colour *= mix(1.0, 0.45 + 0.75 * (1.0 - thick), fade);
            colour += glow * pow(near, 10.0) * (1.0 - thick) * fade * 1.5;
          }
          // A lightning flash lights the cloud's bulk, showing its shape.
          colour += vec3(0.55, 0.6, 0.72) * flash * (0.5 + 0.5 * up) * mix(1.0, 0.3 + 1.2 * thick, fade);
          gl_FragColor = vec4(colour, 1.0);
          #if defined( TONE_MAPPING )
          gl_FragColor.rgb = mix(colour, toneMapping(colour), mapped);
          #endif
          #include <colorspace_fragment>
        }`
    })
  );
  dome.renderOrder = -1;
  dome.visible = false;

  // The moon: a small bright disc with its seas, in a faint halo.
  const moon = new THREE.Group();
  const halo = glowSprite(0xdfe8ff, EXTENT * 0.045, 0.3);
  halo.material.fog = false;
  moon.add(halo);
  const disc = new THREE.Mesh(
    new THREE.CircleGeometry(EXTENT * 0.0035, 48),
    new THREE.MeshBasicMaterial({ map: moonTexture(), toneMapped: false, depthWrite: false, transparent: true })
  );
  moon.add(disc);
  group.add(moon);
  unmirrored.push(moon);
  group.visible = false;
  return { group, moon, disc, stars, dome };
}

// A full moon's face: a bright disc, darker at the limb, with grey seas.
function moonTexture() {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const g = canvas.getContext("2d");
  const r = size / 2;
  const face = g.createRadialGradient(r * 0.9, r * 0.9, 0, r, r, r);
  face.addColorStop(0, "#ffffff");
  face.addColorStop(0.8, "#eef1fa");
  face.addColorStop(1, "#c9cfdc");
  g.beginPath();
  g.arc(r, r, r - 1, 0, Math.PI * 2);
  g.fillStyle = face;
  g.fill();
  g.save();
  g.clip();
  // The seas, in fixed places so the moon looks the same every night.
  [
    [0.38, 0.34, 0.2, 0.22],
    [0.6, 0.3, 0.14, 0.16],
    [0.55, 0.55, 0.18, 0.2],
    [0.32, 0.62, 0.12, 0.15],
    [0.7, 0.62, 0.1, 0.12],
    [0.45, 0.78, 0.09, 0.14]
  ].forEach(([x, y, size_, alpha]) => {
    const sea = g.createRadialGradient(x * size, y * size, 0, x * size, y * size, size_ * size);
    sea.addColorStop(0, "rgba(120,130,150," + alpha + ")");
    sea.addColorStop(1, "rgba(120,130,150,0)");
    g.fillStyle = sea;
    g.fillRect(0, 0, size, size);
  });
  g.restore();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

// Reflections of an even sky with a bright patch toward the light: by
// night the moon (wide and dim under cloud), by day the sun behind cloud.
// By night brighter than the sky itself, so the paint and glass have
// something to show; the eye sees more of a night than a camera does.
const PATCHED_ENVS = {
  night: { background: 0x1a2a48, patch: 0x8090b0, radius: 6, way: moonWay },
  cloudNight: { background: 0x161e2c, patch: 0x3c4862, radius: 22, way: moonWay },
  cloudDay: { background: 0x737c84, patch: 0xc4c0b6, radius: 22, way: sunWay }
};

function patchedEnvironment({ background, patch: colour, radius, way }) {
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(background);
  const patch = new THREE.Mesh(new THREE.SphereGeometry(radius, 16, 8), new THREE.MeshBasicMaterial({ color: colour }));
  patch.position.copy(way).multiplyScalar(80);
  envScene.add(patch);
  const target = pmrem.fromScene(envScene, 0, 0.1, 200);
  patch.geometry.dispose();
  patch.material.dispose();
  return target;
}

// The patched reflections, each baked the first time its weather is on show
// rather than at every change of sun: a cube map and its blur pyramid for a
// weather nobody has chosen is paid work, and at most one of them is in use.
function patchedEnv(name) {
  if (!patchedEnvs[name]) {
    patchedEnvs[name] = patchedEnvironment(PATCHED_ENVS[name]);
  }
  return patchedEnvs[name];
}

// Puts the sun and the moon in the given directions and bakes each sky's
// reflections for the ship's paint and glass.
function setLights(sun, moon) {
  sunWay.copy(sun).normalize();
  moonWay.copy(moon).normalize();
  skyShader.material.uniforms.sunPosition.value.copy(sunWay);
  // Let go of the reflection in use before the maps around it are thrown away;
  // applyWeather at the end of this function takes up the new one.
  scene.environment = null;
  // The day's reflections are baked from the sky whatever the weather on
  // show: by night the sky is hidden, and baked hidden they would be black.
  const skyScene = new THREE.Scene();
  const shown = skyShader.visible;
  skyShader.visible = true;
  skyScene.add(skyShader);
  if (dayEnv) {
    dayEnv.dispose();
  }
  dayEnv = pmrem.fromScene(skyScene);
  scene.add(skyShader);
  skyShader.visible = shown;
  // What was baked belongs to the sun that has just moved, so it goes; the
  // weather that needs one bakes it from the new light (see patchedEnv).
  Object.keys(patchedEnvs).forEach((name) => {
    patchedEnvs[name].dispose();
    delete patchedEnvs[name];
  });
  night.moon.position.copy(moonWay).multiplyScalar(EXTENT * 0.45);
  night.moon.lookAt(0, 0, 0);
  applyWeather();
}

// The look for the weather on show: the sky from the time of day, clouds,
// fog and lightning; then the fog, the sea, the rain and snow, and the
// ship's lights, each from its own condition.
function compose() {
  const on = (name) => weather.conditions.has(name);
  const night = weather.time === "night";
  const veiled = on("clouds") || on("fog");
  const stormy = on("clouds") && on("lightning");
  // Each kind of cloud has its own sky, by day and by night.
  const kind = !veiled ? "clear" : stormy ? "storm" : on("rain") ? "rain" : on("snow") ? "snow" : on("clouds") ? "overcast" : "fog";
  const skyName = kind + (night ? "Night" : "Day");
  const sky = SKIES[skyName];
  const fogColour = sky.dome ? sky.dome.horizon : 0x000000;
  const density = on("fog") ? FOG_DENSITY : sky.haze;

  const sea = Object.assign({}, WATER_LOOKS[night ? "night" : "day"]);
  if (veiled) {
    Object.assign(sea, WATER_LOOKS[skyName]);
  }
  if (on("wind")) {
    sea.size = 3;
    sea.distortion = Math.max(sea.distortion, 6);
  }
  if (on("rough")) {
    sea.size = 1.4;
    sea.distortion = Math.max(sea.distortion, 10);
  }
  sea.rings = on("rain") ? 1 : 0;

  const windy = on("wind");
  return {
    skyName,
    sky,
    stars: night && !veiled,
    fog: density > 0 ? { color: fogColour, density } : null,
    sea,
    rain: on("rain") ? { fall: windy ? 12 : 9, wind: windy ? WIND : [0, 0, 0], opacity: windy ? 0.75 : 0.6 } : null,
    snow: on("snow") ? { wind: windy ? WIND.map((v) => v * 0.5) : [0, 0, 0] } : null,
    rough: on("rough"),
    lightning: on("lightning"),
    lights: night,
    // The lamps' halos grow in wet air, most in fog.
    halo: on("fog") ? 2.4 : on("rain") || on("snow") ? 1.5 : 1
  };
}

// Dresses the scene for the weather on show.
function applyWeather() {
  if (!scene) {
    return;
  }
  const look = (current = compose());
  const sky = look.sky;
  const uniforms = water.material.uniforms;

  // The sky: the Sky shader for the clear day, the dome for the rest; stars
  // and moon only on a clear night.
  skyShader.visible = !sky.dome;
  night.group.visible = look.stars;
  night.dome.visible = !!sky.dome;
  if (sky.dome) {
    const u = night.dome.material.uniforms;
    u.zenith.value.set(sky.dome.zenith);
    u.horizon.value.set(sky.dome.horizon);
    // The glow sits on the moon by night, the sun by day.
    u.moonWay.value = weather.time === "night" ? moonWay : sunWay;
    u.glow.value.set(sky.dome.glow);
    u.curve.value = sky.dome.curve || 0.45;
    u.disc.value = sky.dome.disc === undefined ? 1 : sky.dome.disc;
    u.clouds.value = sky.dome.clouds || 0;
    u.mapped.value = look.fog ? 0 : 1;
  }
  scene.background = sky.dome ? new THREE.Color(sky.dome.horizon) : null;
  scene.fog = look.fog ? new THREE.FogExp2(look.fog.color, look.fog.density) : null;
  scene.environment = (typeof sky.env === "number" ? flatEnvs[look.skyName] : sky.env === "day" ? dayEnv : patchedEnv(sky.env)).texture;
  scene.environmentIntensity = sky.envIntensity;
  renderer.toneMappingExposure = sky.exposure;
  xrayLook();

  // The lights.
  front.intensity = sky.front;
  seeing.intensity = sky.see;
  // Moonlight-cool by night, so the ship still reads as a night scene.
  seeing.color.set(weather.time === "night" ? 0x8fa4cc : 0xe6ecf4);
  const way = { sun: sunWay, moon: moonWay, overhead: OVERHEAD }[sky.key.way];
  light.position.copy(way).multiplyScalar(1000);
  light.color.set(sky.key.color);
  light.intensity = sky.key.intensity;
  fill.color.set(sky.fill.sky);
  fill.groundColor.set(sky.fill.ground);
  fill.intensity = sky.fill.intensity;

  // The sea.
  uniforms.sunDirection.value.copy(way);
  uniforms.sunColor.value.set(sky.sea.light);
  uniforms.waterColor.value.set(sky.sea.body);
  uniforms.floor_.value = look.sea.floor;
  uniforms.diffuseK.value = look.sea.diffuse;
  uniforms.shiny.value = look.sea.shiny;
  uniforms.specK.value = look.sea.spec;
  uniforms.glint.value = look.sea.glint;
  uniforms.size.value = look.sea.size;
  uniforms.distortionScale.value = look.sea.distortion;
  uniforms.rings.value = look.sea.rings;

  // Rain and snow.
  rain.group.visible = !!look.rain;
  if (look.rain) {
    const u = rain.material.uniforms;
    u.fall.value = look.rain.fall;
    u.wind.value.fromArray(look.rain.wind);
    u.opacity.value = look.rain.opacity;
  }
  snow.group.visible = !!look.snow;
  if (look.snow) {
    snow.material.uniforms.wind.value.fromArray(look.snow.wind);
  }

  // Lightning starts afresh; the ship's lights burn by night.
  flash = 0;
  strike = null;
  night.dome.material.uniforms.flash.value = 0;
  bolt.group.visible = false;
  if (navLights) {
    navLights.visible = look.lights;
    halos.forEach((halo) => {
      halo.scale.setScalar(HALO_SIZE * look.halo);
      halo.material.opacity = 0.9 / Math.sqrt(look.halo);
    });
  }
  // The glow is the pane's colour, so it goes through the pane's alpha: bright
  // enough to read through a 42% pane (see GLASS_PANE).
  glass.forEach((material) => {
    material.emissive.set(look.lights ? 0xffb766 : 0x000000);
    material.emissiveIntensity = look.lights ? 1.4 : 0;
  });
}

// The model's glass, which glows warm at night: lit bridge and cabins.
// Taken as the materials that transmit light, or are named glass ("kaca"
// in frigate.glb), which is what finds them before solidifyGlass turns them
// into panes: lit either way.
let glass = [];

function findGlass(root) {
  const found = new Set();
  root.traverse((node) => {
    (Array.isArray(node.material) ? node.material : node.material ? [node.material] : []).forEach((material) => {
      if (material.emissive && (material.transmission > 0 || /kaca|glass/i.test(material.name || ""))) {
        found.add(material);
      }
    });
  });
  return Array.from(found);
}

/* Transmissive glass costs a whole second drawing of the scene: three.js
 * buckets a material by transmission > 0 and, while any such material is on
 * show, draws the scene again into a transmission target for it to refract —
 * every frame the hull is solid. On a software rasteriser that is far more
 * than the effect is worth, so the glass becomes a pane that blends instead:
 * dark marine glazing, with the sky's reflection off the environment to sell
 * it. The panes keep the depth they write, so rain and snow behind one stay
 * behind it. */
const GLASS_PANE = { color: 0x0a1a22, opacity: 0.42, roughness: 0.08 };

function solidifyGlass(root) {
  root.traverse((node) => {
    (Array.isArray(node.material) ? node.material : node.material ? [node.material] : []).forEach((material) => {
      if (!(material.transmission > 0)) {
        return;
      }
      // Crossing zero recompiles the material, so this runs once, at load.
      material.transmission = 0;
      material.color.setHex(GLASS_PANE.color);
      material.opacity = GLASS_PANE.opacity;
      material.transparent = true;
      material.roughness = GLASS_PANE.roughness;
    });
  });
}

// Caps the fog on the ship's materials at SHIP_VEIL, so fog, rain and snow
// soften the hull but never hide it.
function veilLightly(root) {
  const chunk = THREE.ShaderChunk.fog_fragment.replace("fogColor, fogFactor )", "fogColor, fogFactor * " + SHIP_VEIL.toFixed(3) + " )");
  root.traverse((node) => {
    (Array.isArray(node.material) ? node.material : node.material ? [node.material] : []).forEach((material) => {
      if (material.userData.veiled) {
        return;
      }
      material.userData.veiled = true;
      const before = material.onBeforeCompile;
      material.onBeforeCompile = (shader, r) => {
        if (before) {
          before.call(material, shader, r);
        }
        shader.fragmentShader = shader.fragmentShader.replace("#include <fog_fragment>", chunk);
      };
      const key = material.customProgramCacheKey;
      material.customProgramCacheKey = () => key.call(material) + "|veiled";
      material.needsUpdate = true;
    });
  });
}

// Picks the weather: { time: "day" | "night", conditions: [...] }, the
// conditions any of CONDITIONS; anything else is dropped, a bad time is
// day. Kept until the next pick, before the scene exists too.
function setWeather(spec) {
  const time = spec && spec.time === "night" ? "night" : "day";
  const asked = spec && Array.isArray(spec.conditions) ? spec.conditions : [];
  const set = new Set(asked.filter((name) => CONDITIONS.includes(name)));
  // Only weather that can happen.
  if (set.has("rain")) {
    set.delete("snow");
  }
  if (set.has("rain") || set.has("snow")) {
    set.add("clouds");
  }
  if (!set.has("rain")) {
    set.delete("lightning");
  }
  if (set.has("rough")) {
    set.add("wind");
  }
  if (set.has("wind") || set.has("rain") || set.has("snow")) {
    set.delete("fog");
  }
  weather = { time, conditions: set };
  applyWeather();
}

// Reflections of an even grey sky, for the rain.
function flatEnvironment(color) {
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(color);
  return pmrem.fromScene(envScene);
}

// Rain and snow: each drop or flake a strip turned to face the camera and
// tapered at both ends (a motion-blurred drop; a flake when short), in a
// box that travels with the camera. Each falls and wraps back to the top
// in the vertex shader, slanted by the wind, a flake also swaying on its
// own; near the lens and far off they fade, so the fall has depth rather
// than noise. Hidden from the sea's mirror.
const RAIN = {
  count: 20000,
  // The box round the camera (m): mostly above it, reaching down to the sea.
  width: 140,
  height: 80,
  // Fall speed (m/s) and streak length (m); the wind is set by the weather.
  fall: 9,
  streak: 1.1,
  wobble: 0,
  // Width on screen (CSS px), smallest to biggest drop: thin at any
  // distance, so none balloons near the lens.
  thinnest: 0.9,
  thickest: 2.2,
  // The drops fade in from this close and out by this far (m).
  near: 7,
  far: 95,
  colour: 0xd2d9e0,
  opacity: 0.6,
  // The faintest drop's brightness; most are near it, a few catch the light.
  dimmest: 0.15,
  round: 0,
  // How much of their brightness the drops keep against the sky: rain shows
  // against the dark sea and hull, hardly against bright cloud.
  skyward: 0.3
};
const SNOW = {
  count: 22000,
  width: 120,
  height: 60,
  fall: 1.2,
  // Short enough to read as a flake, not a streak.
  streak: 0.12,
  // How far (m) a flake sways from its line as it falls.
  wobble: 0.6,
  thinnest: 3,
  thickest: 6,
  near: 3,
  far: 70,
  colour: 0xf4f7fa,
  opacity: 1,
  dimmest: 0.55,
  skyward: 0.6,
  // Drawn as a soft round flake, not a tapered streak.
  round: 1
};

function makePrecip(kind) {
  const geometry = new THREE.InstancedBufferGeometry();
  // One strip: x across (-1..1), y along (0 head .. 1 tail).
  geometry.setAttribute(
    "position",
    new THREE.BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0]), 3)
  );
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const offsets = new Float32Array(kind.count * 3);
  const traits = new Float32Array(kind.count * 3);
  for (let i = 0; i < kind.count; i++) {
    offsets.set(
      [(Math.random() - 0.5) * kind.width, Math.random() * kind.height, (Math.random() - 0.5) * kind.width],
      i * 3
    );
    // Its pace, size and brightness: bigger drops fall faster and streak
    // longer; most are faint, a few catch the light.
    const size = 0.5 + Math.random() * 0.9;
    const glow = kind.dimmest + Math.pow(Math.random(), 3) * (1 - kind.dimmest);
    traits.set([0.85 + size * 0.2, size, glow], i * 3);
  }
  geometry.setAttribute("offset", new THREE.InstancedBufferAttribute(offsets, 3));
  geometry.setAttribute("traits", new THREE.InstancedBufferAttribute(traits, 3));
  geometry.instanceCount = kind.count;

  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    // The strips are turned to the camera in the shader, which leaves their
    // winding to chance: drawn both ways, none is culled.
    side: THREE.DoubleSide,
    uniforms: {
      time: { value: 0 },
      height: { value: kind.height },
      fall: { value: kind.fall },
      streak: { value: kind.streak },
      wobble: { value: kind.wobble },
      width: { value: kind.width },
      // The world size of one CSS pixel at unit depth; set by size().
      pixel: { value: 0.001 },
      thinnest: { value: kind.thinnest },
      thickest: { value: kind.thickest },
      skyward: { value: kind.skyward },
      wind: { value: new THREE.Vector3() },
      near: { value: kind.near },
      far: { value: kind.far },
      colour: { value: new THREE.Color(kind.colour) },
      opacity: { value: kind.opacity },
      round: { value: kind.round }
    },
    vertexShader: `
      attribute vec3 offset;
      attribute vec3 traits;
      uniform float time;
      uniform float height;
      uniform float fall;
      uniform float streak;
      uniform float wobble;
      uniform float width;
      uniform float pixel;
      uniform float thinnest;
      uniform float thickest;
      uniform float skyward;
      uniform vec3 wind;
      uniform float near;
      uniform float far;
      varying vec2 vStrip;
      varying float vFade;
      varying float vGlow;
      void main() {
        float pace = traits.x;
        float size = traits.y;
        vec3 head = offset;
        head.y = mod(head.y - time * fall * pace, height) - height * 0.35;
        // A flake's sway, each on its own phase; rain has none.
        float phase = offset.x * 0.37 + offset.z * 0.53 + offset.y;
        head.x += sin(time * 0.9 + phase) * wobble;
        head.z += cos(time * 0.7 + phase * 1.3) * wobble;
        // Carried downwind, wrapping round the box like the fall.
        head.xz = mod(head.xz + wind.xz * time * pace + width * 0.5, width) - width * 0.5;
        vec3 way = normalize(vec3(wind.x, -fall * pace, wind.z));
        vec4 a = modelViewMatrix * vec4(head, 1.0);
        vec4 b = modelViewMatrix * vec4(head - way * streak * size, 1.0);
        float depth = -a.z;
        // Across the streak, square to it and to the line of sight, a set
        // number of pixels wide whatever the distance.
        vec3 along = b.xyz - a.xyz;
        float wide = mix(thinnest, thickest, (size - 0.5) / 0.9) * 0.5;
        vec3 across = normalize(cross(along, a.xyz)) * pixel * max(depth, 0.1) * wide;
        vec3 p = mix(a.xyz, b.xyz, position.y) + across * position.x;
        vStrip = position.xy;
        vFade = smoothstep(near * 0.5, near, depth) * (1.0 - smoothstep(far * 0.5, far, depth));
        // Against the sky (looking up past the horizon) a drop all but vanishes.
        vec3 world = (modelMatrix * vec4(head, 1.0)).xyz;
        float up = normalize(world - cameraPosition).y;
        vGlow = traits.z * mix(skyward, 1.0, smoothstep(0.03, -0.06, up));
        gl_Position = projectionMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 colour;
      uniform float opacity;
      uniform float round;
      varying vec2 vStrip;
      varying float vFade;
      varying float vGlow;
      void main() {
        // Soft across, tapered at both ends, brightest just behind the head.
        float across = 1.0 - abs(vStrip.x);
        float along = smoothstep(0.0, 0.15, vStrip.y) * (1.0 - smoothstep(0.35, 1.0, vStrip.y));
        // A flake: soft and round across the whole strip.
        float dot_ = 1.0 - smoothstep(0.3, 1.0, length(vec2(vStrip.x, vStrip.y * 2.0 - 1.0)));
        along = mix(along, dot_ / max(across, 0.001), round);
        float alpha = opacity * vGlow * across * along * vFade;
        if (alpha < 0.003) discard;
        gl_FragColor = vec4(colour, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`
  });
  const group = new THREE.Mesh(geometry, material);
  group.frustumCulled = false;
  group.visible = false;
  unmirrored.push(group);
  return { group, material, geometry };
}

// The ship's navigation lights, worked out from its hull: red to port and
// green to starboard at the bridge wings, white at the masthead and the
// stern, each a lamp, its glow and a little light on the hull around it.
// The lamps' halos, sized by the weather (see compose).
const HALO_SIZE = 4;
let halos = [];

function makeNavLights(box, ahead) {
  const fwd = new THREE.Vector3(Math.sin(ahead), 0, Math.cos(ahead));
  const starboard = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
  const centre = box.getCenter(new THREE.Vector3());
  const span = box.getSize(new THREE.Vector3());
  const half = (Math.abs(span.x * fwd.x) + Math.abs(span.z * fwd.z)) / 2;
  const beam = (Math.abs(span.x * starboard.x) + Math.abs(span.z * starboard.z)) / 2;
  // The masthead is the highest point; the stern light sits on the highest
  // point of the stern's last few percent.
  const mast = new THREE.Vector3(0, -Infinity, 0);
  const stern = new THREE.Vector3(0, -Infinity, 0);
  const rel = new THREE.Vector3();
  eachVertex((v) => {
    if (v.y > mast.y) {
      mast.copy(v);
    }
    rel.copy(v).sub(centre);
    if (rel.dot(fwd) < -half * 0.96 && v.y > stern.y) {
      stern.copy(v);
    }
  });
  const bridgeY = WATERLINE + (box.max.y - WATERLINE) * 0.4;
  const wing = (side) =>
    centre.clone().addScaledVector(fwd, half * 0.3).addScaledVector(starboard, side * beam * 0.85).setY(bridgeY);
  const lamps = [
    { at: wing(-1), color: NAV_RED },
    { at: wing(1), color: NAV_GREEN },
    { at: mast.clone().setY(mast.y - 0.6), color: NAV_WHITE },
    { at: stern.clone().setY(stern.y + 0.6), color: NAV_WHITE }
  ];
  const group = new THREE.Group();
  lamps.forEach(({ at, color }) => {
    const lamp = new THREE.Group();
    lamp.position.copy(at);
    lamp.add(
      new THREE.Mesh(new THREE.SphereGeometry(0.3, 12, 8), new THREE.MeshBasicMaterial({ color, toneMapped: false }))
    );
    // Sized for the weather on show, as applyWeather would.
    const wet = current ? current.halo : 1;
    const halo = glowSprite(color, HALO_SIZE * wet, 0.9 / Math.sqrt(wet));
    lamp.add(halo);
    unmirrored.push(halo);
    halos.push(halo);
    const glow = new THREE.PointLight(color, 12, 12, 2);
    lamp.add(glow);
    group.add(lamp);
  });
  group.visible = weather.time === "night";
  return group;
}

function load(url) {
  if (loading && loadedUrl === url) {
    return loading;
  }
  loadedUrl = url;
  loading = new GLTFLoader()
    .loadAsync(url)
    .then((gltf) => {
      if (rig) {
        scene.remove(rig);
      }
      // A new hull: its hardware, x-ray and framing are worked out afresh.
      disposeHardware();
      hullMaterials.clear();
      xrayEdges = null;
      hullFrame = null;
      model = gltf.scene;
      rig = new THREE.Group();
      sway = new THREE.Group();
      holder = new THREE.Group();
      rig.add(sway);
      sway.add(holder);
      holder.add(model);
      scene.add(rig);
      glass = findGlass(model);
      solidifyGlass(model);
      veilLightly(model);
      applyWeather();
      hero = null;
      outline = null;
      entered = false;
      return model;
    })
    .catch((error) => {
      loading = null;
      loadedUrl = null;
      throw new Error("The ship model could not be loaded" + (error && error.message ? ": " + error.message : "."));
    });
  return loading;
}

// Loads the model without showing it: the stage is not there to draw on yet, so
// this is the fetch, the parse and the texture uploads and nothing else, which
// is the part of the wait worth taking out of the open. The show that follows
// finds the load done and starts at the framing. The url is the show's own
// (see show), and a load that failed is retried by it rather than remembered.
function preload(url) {
  if (!renderer) {
    return Promise.reject(new Error("mount() first"));
  }
  return load(url);
}

function size() {
  const w = host.clientWidth || 1;
  const h = host.clientHeight || 1;
  // The drawing buffer, not the stage: the canvas keeps the stage's CSS size
  // either way, so the browser stretches the smaller picture up to it. Rounded
  // rather than floored, so a stage measured while hidden still gets a canvas
  // and not a zero-sized one. The camera's aspect stays the stage's, which
  // differs from the buffer's by under a pixel.
  renderer.setSize(Math.round(w * RENDER_SCALE), Math.round(h * RENDER_SCALE), false);
  renderer.domElement.style.width = "100%";
  renderer.domElement.style.height = "100%";
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  // The streaks are as wide as so many CSS pixels, which is what the screen
  // shows whatever the buffer's scale: the same thickness, in fewer of the
  // smaller pixels under it rather than in fatter ones.
  [rain, snow].forEach((fall) => {
    if (fall) {
      fall.material.uniforms.pixel.value = (2 * Math.tan(deg(camera.fov) / 2)) / h;
    }
  });
}

/* ---------------------------------------------------------------- framing */

/* The app's overlays cover the canvas's edges (insets, px): the panels at
 * the sides, the title and context line above, the dock below. The picture
 * stays centred on the canvas, and views are fitted to a band about its
 * middle that clears the larger of each opposite pair, so the ship sits in
 * the middle of the screen and never under any of them. */
const insets = { left: 0, right: 0, top: 0, bottom: 0 };

// The band's half width and half height as slopes off the view's axis: the
// canvas less the wider of the side panels on both sides, and less the
// taller of the header (title, context line) and the dock on both ends.
function bandSlopes() {
  const w = host ? host.clientWidth || 1 : 1;
  const h = host ? host.clientHeight || 1 : 1;
  const half = Math.tan(deg(camera.fov) / 2);
  const width = Math.max(w - 2 * Math.max(insets.left, insets.right), w * 0.3);
  const height = Math.max(h - 2 * Math.max(insets.top, insets.bottom), h * 0.3);
  return { across: (half * width) / h, up: (half * height) / h };
}

function setInsets(spec) {
  insets.left = Math.max(0, (spec && spec.left) || 0);
  insets.right = Math.max(0, (spec && spec.right) || 0);
  insets.top = Math.max(0, (spec && spec.top) || 0);
  insets.bottom = Math.max(0, (spec && spec.bottom) || 0);
}

// The model's vertices in world space, for finding the bow.
function eachVertex(visit) {
  const v = new THREE.Vector3();
  model.updateMatrixWorld(true);
  model.traverse((node) => {
    const position = node.isMesh && node.geometry && node.geometry.attributes.position;
    if (!position) {
      return;
    }
    for (let i = 0; i < position.count; i++) {
      v.fromBufferAttribute(position, i).applyMatrix4(node.matrixWorld);
      visit(v);
    }
  });
}

// The bow's heading round the vertical axis (0 is +z, towards +x): of the
// two ends of the hull's long horizontal axis, the one whose last few
// percent are narrower (a stem, not a transom).
function bowHeading(box) {
  const span = box.getSize(new THREE.Vector3());
  const along = span.x >= span.z ? "x" : "z";
  const across = along === "x" ? "z" : "x";
  const lo = box.min[along];
  const hi = box.max[along];
  const cut = (hi - lo) * 0.05;
  const ends = { lo: { min: Infinity, max: -Infinity }, hi: { min: Infinity, max: -Infinity } };
  eachVertex((v) => {
    const end = v[along] <= lo + cut ? ends.lo : v[along] >= hi - cut ? ends.hi : null;
    if (end) {
      end.min = Math.min(end.min, v[across]);
      end.max = Math.max(end.max, v[across]);
    }
  });
  const width = (end) => (end.max > end.min ? end.max - end.min : 0);
  const sign = width(ends.lo) < width(ends.hi) ? -1 : 1;
  return along === "z" ? (sign > 0 ? 0 : Math.PI) : sign > 0 ? Math.PI / 2 : -Math.PI / 2;
}

function direction(yaw, pitch) {
  return new THREE.Vector3(Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw));
}

// How far back the camera must stand, looking along -way at the target, for
// every corner of the box to sit inside the given share of the view.
function fitDistance(box, target, way, fill) {
  const corners = [];
  for (let i = 0; i < 8; i++) {
    corners.push(new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z));
  }
  return fitPoints(corners, target, way, fill);
}

// The same for any points: how far back the camera must stand for all of
// them to sit inside the share of the view.
function fitPoints(points, target, way, fill) {
  const forward = way.clone().negate();
  const right = new THREE.Vector3().crossVectors(forward, camera.up).normalize();
  const up = new THREE.Vector3().crossVectors(right, forward).normalize();
  // Fitted to the band clear of the panels, the header and the dock.
  const band = bandSlopes();
  const tanV = band.up * fill;
  const tanH = band.across * fill;
  const p = new THREE.Vector3();
  let distance = 0;
  points.forEach((point) => {
    p.copy(point).sub(target);
    const depth = p.dot(way);
    distance = Math.max(distance, depth + Math.abs(p.dot(right)) / tanH, depth + Math.abs(p.dot(up)) / tanV);
  });
  return distance;
}

/* The ship's outline: its own vertices, one per cell of a coarse grid so a
 * dense model stays cheap, kept in the model's frame and carried to the
 * world as it sits now. A box round the ship, seen end on, is mostly empty
 * corners; the vertices are the ship itself, so a view fitted to them
 * shows it at one size from every side. */
const OUTLINE_CELL = 0.75;
let outline = null;

function shipOutline() {
  model.updateMatrixWorld(true);
  if (!outline) {
    outline = [];
    const seen = new Set();
    const toModel = model.matrixWorld.clone().invert();
    const local = new THREE.Matrix4();
    const v = new THREE.Vector3();
    model.traverse((node) => {
      const position = node.isMesh && node.geometry && node.geometry.attributes.position;
      if (!position) {
        return;
      }
      local.multiplyMatrices(toModel, node.matrixWorld);
      for (let i = 0; i < position.count; i++) {
        v.fromBufferAttribute(position, i).applyMatrix4(local);
        const key = Math.round(v.x / OUTLINE_CELL) + "," + Math.round(v.y / OUTLINE_CELL) + "," + Math.round(v.z / OUTLINE_CELL);
        if (!seen.has(key)) {
          seen.add(key);
          outline.push(v.clone());
        }
      }
    });
  }
  // Only what shows: the hull under the sea is out of sight, yet end on its
  // forefoot would be the nearest point and hold the camera back.
  return outline.map((point) => point.clone().applyMatrix4(model.matrixWorld)).filter((point) => point.y >= WATERLINE);
}

// The middle of the ship as it shows above the sea: where its views aim.
function shipAim(points) {
  return new THREE.Box3().setFromPoints(points).getCenter(new THREE.Vector3());
}

// The whole ship from a heading and pitch: aimed so its outline sits in the
// middle of the picture as seen (end on, the near end looms larger than the
// far, so the middle of the ship is not the middle of what is seen), then
// as near as lets the outline fill SHIP_FILL of the view.
function fitShip(points, yaw, pitch) {
  const way = direction(yaw, pitch);
  const forward = way.clone().negate();
  const right = new THREE.Vector3().crossVectors(forward, camera.up).normalize();
  const up = new THREE.Vector3().crossVectors(right, forward).normalize();
  const target = shipAim(points);
  const q = new THREE.Vector3();
  for (let pass = 0; pass < 3; pass++) {
    const distance = fitPoints(points, target, way, SHIP_FILL);
    const eye = target.clone().addScaledVector(way, distance);
    let left = Infinity;
    let rightmost = -Infinity;
    let low = Infinity;
    let high = -Infinity;
    points.forEach((point) => {
      q.copy(point).sub(eye);
      const depth = Math.max(q.dot(forward), 1e-3);
      const x = q.dot(right) / depth;
      const y = q.dot(up) / depth;
      left = Math.min(left, x);
      rightmost = Math.max(rightmost, x);
      low = Math.min(low, y);
      high = Math.max(high, y);
    });
    target.addScaledVector(right, ((left + rightmost) / 2) * distance).addScaledVector(up, ((low + high) / 2) * distance);
  }
  return { target, way, distance: fitPoints(points, target, way, SHIP_FILL) };
}

// A view of the whole ship (see fitShip), kept inside the controls' reach.
function frameShip(yaw, pitch) {
  const { target, way, distance: fitted } = fitShip(shipOutline(), yaw, pitch);
  const distance = THREE.MathUtils.clamp(fitted, controls.minDistance, controls.maxDistance);
  return { target, position: target.clone().addScaledVector(way, distance) };
}

// Works out the hero view for the model at the stage's current shape, and
// sets the sun behind the ship as it sees it.
function heroView() {
  size();
  const box = new THREE.Box3().setFromObject(model);
  const target = box.getCenter(new THREE.Vector3());
  const ahead = hero ? hero.ahead : bowHeading(box);
  const yaw = ahead + HERO_YAW;
  // Aimed and fitted as every view of the whole ship is (see fitShip).
  const { target: aim, distance } = fitShip(shipOutline(), yaw, HERO_PITCH);
  const radius = box.getBoundingSphere(new THREE.Sphere()).radius || 1;
  if (!hero) {
    setLights(direction(yaw + Math.PI - SUN_OFFSET, SUN_ELEVATION), direction(yaw + Math.PI - MOON_OFFSET, MOON_ELEVATION));
    if (navLights) {
      navLights.removeFromParent();
      const old = navLights;
      unmirrored.splice(0, unmirrored.length, ...unmirrored.filter((object) => !old.getObjectById(object.id)));
      halos = [];
    }
    // The lights, worked out from the model before it is re-pivoted (its
    // world matrix is not refreshed until the next render).
    navLights = makeNavLights(box, ahead);
    // The storm's pivot: the ship's middle at the waterline, turned to the bow.
    rig.position.set(target.x, WATERLINE, target.z);
    rig.rotation.y = ahead;
    holder.rotation.y = -ahead;
    model.position.set(-target.x, -WATERLINE, -target.z);
    // The lights ride with the ship: beside the model, offset as it is, they
    // roll and pitch with it.
    navLights.position.copy(model.position);
    holder.add(navLights);
    // The hardware is laid out in the same frame.
    hullFrame = { box: box.clone(), ahead };
    buildHardware();
    front.position.copy(direction(yaw + FRONT_OFFSET, FRONT_ELEVATION)).multiplyScalar(1000).add(target);
    front.target.position.copy(target);
    scene.add(front.target);
  }
  hero = { ahead, target: aim, yaw, distance };
  controls.minDistance = radius * 0.15;
  controls.maxDistance = distance * FLY_REACH * 1.5;
  return hero;
}

function place(orbit) {
  const t = hero.target;
  camera.position.copy(t).addScaledVector(direction(orbit.yaw, orbit.pitch), orbit.distance);
  camera.lookAt(t);
}

// Puts the camera straight on the hero view.
function fit() {
  if (!model || !camera) {
    return;
  }
  flight = null;
  const view = heroView();
  controls.target.copy(view.target);
  place({ yaw: view.yaw, pitch: HERO_PITCH, distance: view.distance });
  controls.update();
}

// The entrance: the glide down to the hero view. Without motion (the user's preference) it is the hero view alone.
function enter() {
  fit();
  entered = true;
  if (reducedMotion.matches) {
    return;
  }
  flight = {
    start: performance.now(),
    from: { yaw: hero.ahead + FLY_YAW, pitch: FLY_PITCH, distance: hero.distance * FLY_REACH },
    to: { yaw: hero.yaw, pitch: HERO_PITCH, distance: hero.distance }
  };
  place(flight.from);
}

function easeInOut(x) {
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

function fly(now) {
  const k = Math.min((now - flight.start) / FLY_MS, 1);
  const e = easeInOut(k);
  const { from, to } = flight;
  // The distance closes on a log scale, so the approach does not rush the end.
  place({
    yaw: from.yaw + (to.yaw - from.yaw) * e,
    pitch: from.pitch + (to.pitch - from.pitch) * e,
    distance: from.distance * Math.pow(to.distance / from.distance, e)
  });
  if (k === 1) {
    flight = null;
    controls.update();
  }
}

/* ------------------------------------------------------------------ storm */

// The lightning bolt: a jagged line from the cloud base to the sea, with a
// branch, redrawn somewhere new for each strike.
function makeBolt() {
  const material = new THREE.LineBasicMaterial({
    color: 0xe6eeff,
    transparent: true,
    opacity: 0,
    fog: false,
    toneMapped: false
  });
  const trunk = new THREE.Line(new THREE.BufferGeometry(), material);
  const branch = new THREE.Line(new THREE.BufferGeometry(), material);
  const group = new THREE.Group();
  group.add(trunk, branch);
  group.visible = false;
  return { group, trunk, branch, material };
}

// A jagged path from a to b by midpoint displacement.
function jagged(a, b, rough, depth) {
  if (depth === 0) {
    return [a, b];
  }
  const mid = a.clone().lerp(b, 0.5);
  const span = a.distanceTo(b) * rough;
  mid.x += (Math.random() - 0.5) * span;
  mid.z += (Math.random() - 0.5) * span;
  mid.y += (Math.random() - 0.5) * span * 0.3;
  return jagged(a, mid, rough, depth - 1).concat(jagged(mid, b, rough, depth - 1).slice(1));
}

// A new strike: a bolt somewhere in the distance ahead of the camera, and
// its flicker, two or three pulses in a third of a second.
function newStrike() {
  const look = new THREE.Vector3();
  camera.getWorldDirection(look);
  const heading = Math.atan2(look.x, look.z) + (Math.random() - 0.5) * 1.3;
  const far = 1800 + Math.random() * 1800;
  const foot = new THREE.Vector3(Math.sin(heading), 0, Math.cos(heading)).multiplyScalar(far).add(camera.position);
  foot.y = WATERLINE;
  const top = foot.clone().add(new THREE.Vector3((Math.random() - 0.5) * 300, 700 + Math.random() * 300, (Math.random() - 0.5) * 300));
  const path = jagged(top, foot, 0.35, 7);
  bolt.trunk.geometry.dispose();
  bolt.trunk.geometry = new THREE.BufferGeometry().setFromPoints(path);
  const from = path[Math.floor(path.length * (0.25 + Math.random() * 0.25))];
  const to = from.clone().add(new THREE.Vector3((Math.random() - 0.5) * 400, -(150 + Math.random() * 250), (Math.random() - 0.5) * 400));
  bolt.branch.geometry.dispose();
  bolt.branch.geometry = new THREE.BufferGeometry().setFromPoints(jagged(from, to, 0.4, 5));
  const pulses = [{ at: 0, power: 1 }, { at: 0.08 + Math.random() * 0.05, power: 0.5 + Math.random() * 0.3 }];
  if (Math.random() < 0.6) {
    pulses.push({ at: 0.2 + Math.random() * 0.1, power: 0.7 + Math.random() * 0.3 });
  }
  return { age: 0, pulses };
}

// The weather's motion each frame: the ship's roll, pitch and heave on a
// rough sea, easing in and out, and the lightning. Without motion (the
// user's preference) neither happens.
function storm(dt) {
  const still = reducedMotion.matches;
  const rough = !!current && current.rough && !still;
  if (sway) {
    swayAmount += ((rough ? 1 : 0) - swayAmount) * Math.min(dt * 0.6, 1);
    swayClock += dt;
    const wave = (period, phase) => Math.sin((swayClock * Math.PI * 2) / period + phase) * swayAmount;
    sway.rotation.z = deg(SWAY.roll) * wave(SWAY.rollPeriod, 0);
    sway.rotation.x = deg(SWAY.pitch) * wave(SWAY.pitchPeriod, 1.3);
    sway.position.y = SWAY.heave * wave(SWAY.heavePeriod, 2.1);
  }
  if (current && current.lightning && !still) {
    lightning(dt);
  }
}

// A strike every few seconds, flickering two or three times; each flash
// lights the clouds, the far sea, the ship and the bolt.
function lightning(dt) {
  nextStrike -= dt;
  if (!strike && nextStrike <= 0) {
    strike = newStrike();
    nextStrike = 4 + Math.random() * 9;
  }
  flash = 0;
  if (strike) {
    strike.age += dt;
    strike.pulses.forEach((pulse) => {
      const t = strike.age - pulse.at;
      if (t >= 0) {
        flash += pulse.power * Math.exp(-t / 0.06);
      }
    });
    if (strike.age > 0.8) {
      strike = null;
      flash = 0;
    }
  }
  flash = Math.min(flash, 1.2);
  const sky = current.sky;
  night.dome.material.uniforms.flash.value = flash;
  // The far sea, all fog, brightens with the sky at the horizon.
  if (scene.fog) {
    scene.fog.color.set(current.fog.color);
    scene.fog.color.r += 0.275 * flash;
    scene.fog.color.g += 0.3 * flash;
    scene.fog.color.b += 0.36 * flash;
  }
  light.intensity = sky.key.intensity + flash * 5;
  fill.intensity = sky.fill.intensity + flash * 2.5;
  bolt.group.visible = flash > 0.05;
  bolt.material.opacity = Math.min(flash * 1.2, 1);
}

/* --------------------------------------------------------------- hardware */

// The model's hardware inside the hull, seen through it (the x-ray): each
// node group a compartment along the ship, its racks and consoles in rows
// across the beam; each network a cable run along the deckhead in its 2D
// hue, a switch in every compartment it reaches, each node cabled up to its
// compartment's switches. The inventory has no positions, so the places are
// made up; what is where (group, network, link) is the model's.
//
// Sizes are in metres, a little over life so the kit reads from the hero
// view of a 135 m hull.
const KIT = {
  rack: { w: 1.4, h: 2.5, d: 1.1 },
  desk: { w: 1.8, h: 1.0, d: 1.1 },
  screen: { w: 1.6, h: 1.0, d: 0.08 },
  switch: { w: 1.3, h: 0.32, d: 0.9 },
  // Between racks across the beam and along the ship; between compartments.
  across: 2.0,
  along: 2.3,
  gap: 3.2,
  cable: 0.08,
  trunk: 0.13,
  // The radius the pointer finds a cable within.
  reach: 0.4
};
// The marks: the app's cyan, the selection in its mark yellow, and how dim
// what is not picked goes.
const HW_CYAN = 0x22e6f5;
const HW_MARK = 0xffd166;
const HW_DIM = 0.14;
// A click is a press that moves less than this (px); more is an orbit.
const CLICK_SLOP = 5;
// The glide to a picked node: this long (ms), ending this far off it (m).
const FOCUS_MS = 1100;
const FOCUS_DISTANCE = 34;

// The spec from app.js (see graph.js hardware()), and the frame worked out
// from the hull when it was first framed: { box, ahead } before re-pivoting.
let hardware = null;
let hullFrame = null;
// What was built: the group under holder, the racks by node id, the cables
// and switches with their network and node, and what the pointer can hit.
let hw = null;
// The x-ray: asked for, its material, the hull's own materials to restore,
// and its edge lines.
let xray = true;
let xrayMaterial = null;
// The x-ray by day (see xrayLook): the glass's tint where it faces the camera
// and its rim where it turns away, how opaque each is, and the edge lines.
const XRAY_DAY = { tint: 0x0a2a48, rim: 0x2fb4ff, face: 0.18, side: 0.65, line: 0x1a8fd6, lineOpacity: 0.5 };
const hullMaterials = new Map();
let xrayEdges = null;
// The picked node and network, the one under the pointer, the pointer's
// last place over the canvas (read once a frame), and the glide to a node.
let picked = null;
let pickedNetwork = null;
let hovered = null;
let pointer = null;
let press = null;
let glide = null;
let tip = null;
const raycaster = new THREE.Raycaster();

// Keeps the hardware to draw; built at once if the hull is framed, else
// when it is. A spec with no nodes clears it.
function setHardware(spec) {
  hardware = spec && Array.isArray(spec.nodes) && spec.nodes.length ? spec : null;
  if (picked && !(hardware && hardware.nodes.some((node) => node.id === picked))) {
    picked = null;
  }
  if (hullFrame) {
    buildHardware();
  }
}

// The hull's axes in world space before re-pivoting, as makeNavLights
// works them out.
function hullAxes(box, ahead) {
  const fwd = new THREE.Vector3(Math.sin(ahead), 0, Math.cos(ahead));
  const starboard = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
  const centre = box.getCenter(new THREE.Vector3());
  const span = box.getSize(new THREE.Vector3());
  const half = (Math.abs(span.x * fwd.x) + Math.abs(span.z * fwd.z)) / 2;
  const beam = (Math.abs(span.x * starboard.x) + Math.abs(span.z * starboard.z)) / 2;
  return { fwd, starboard, centre, half, beam };
}

function disposeHardware() {
  if (!hw) {
    return;
  }
  hw.group.removeFromParent();
  const index = unmirrored.indexOf(hw.group);
  if (index >= 0) {
    unmirrored.splice(index, 1);
  }
  hw.group.traverse((node) => {
    if (node.geometry && !node.geometry.userData.shared) {
      node.geometry.dispose();
    }
  });
  Object.values(hw.materials).forEach((material) => material.dispose());
  hw = null;
  if (labelLayer) {
    labelLayer.textContent = "";
  }
}

// Shared shapes: one box per kind of kit, and its edges.
const SHAPES = {};

function shapes() {
  if (!SHAPES.rack) {
    const box = (size) => {
      const geometry = new THREE.BoxGeometry(size.w, size.h, size.d);
      geometry.translate(0, size.h / 2, 0);
      geometry.userData.shared = true;
      const edges = new THREE.EdgesGeometry(geometry);
      edges.userData.shared = true;
      return { geometry, edges };
    };
    SHAPES.rack = box(KIT.rack);
    SHAPES.desk = box(KIT.desk);
    SHAPES.screen = box(KIT.screen);
    SHAPES.switch = box(KIT.switch);
    // A rack's lit front: a strip of lamps down its face.
    SHAPES.strip = new THREE.PlaneGeometry(0.18, KIT.rack.h * 0.7);
    SHAPES.strip.userData.shared = true;
  }
  return SHAPES;
}

// A cable along a polyline: a thin cylinder per leg with a ball at each
// bend, merged into one shape; square corners, as a run in a tray bends.
function tubeAlong(points, radius) {
  const parts = [];
  const up = new THREE.Vector3(0, 1, 0);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const leg = b.clone().sub(a);
    const piece = new THREE.CylinderGeometry(radius, radius, leg.length(), 6, 1, true);
    piece.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, leg.normalize()));
    piece.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
    parts.push(piece);
    if (i < points.length - 1) {
      parts.push(new THREE.SphereGeometry(radius, 6, 4).translate(b.x, b.y, b.z));
    }
  }
  const merged = mergeGeometries(parts.map((part) => part.toNonIndexed()));
  parts.forEach((part) => part.dispose());
  return merged;
}

// Lays the hardware out in the hull and hangs it on the ship.
function buildHardware() {
  disposeHardware();
  hovered = null;
  if (!hardware || !hullFrame || !holder) {
    applyXray();
    return;
  }
  const { box, ahead } = hullFrame;
  const { fwd, starboard, centre, half, beam } = hullAxes(box, ahead);
  const kit = shapes();
  const height = box.max.y - WATERLINE;
  // The deck the kit stands on and the deckhead the cables run under:
  // inside the hull, below the main deck.
  const floor = WATERLINE + 0.5;
  const head = WATERLINE + height * 0.16;
  // From aft to forward along the hull, short of the narrowing bow; across
  // the beam, clear of the sides.
  const aft = -half * 0.72;
  const fore = half * 0.58;
  const width = beam * 1.1;
  const columns = Math.max(2, Math.floor(width / KIT.across));
  const at = (along, across, y) => centre.clone().addScaledVector(fwd, along).addScaledVector(starboard, across).setY(y);

  // The compartments: one per group, by name, the ungrouped last; each as
  // long as its rows need, all scaled down together if they overrun.
  const groups = new Map();
  hardware.nodes.forEach((node) => {
    if (!groups.has(node.group)) {
      groups.set(node.group, []);
    }
    groups.get(node.group).push(node);
  });
  const names = Array.from(groups.keys()).sort((a, b) => (a === "") - (b === "") || (a < b ? -1 : a > b ? 1 : 0));
  const rows = names.map((name) => Math.ceil(groups.get(name).length / columns));
  // Only the compartments on show are laid out (see setFilter): a hidden one
  // takes no room, so those left spread over the hull instead of keeping its
  // gap. It is still built, unseen, where the next one starts.
  const laid = names.filter((name) => !hidden.groups.has(name));
  const shownCount = laid.length || names.length;
  const shownRows = names.reduce((sum, name, g) => sum + (laid.length && !laid.includes(name) ? 0 : rows[g]), 0);
  // The rows at their pitch, the compartments spread over the room left (up
  // to a few bulkheads' worth apart, more as fewer are shown, so a handful
  // reach along the hull); all squeezed if they overrun.
  const room = fore - aft;
  const rowLength = shownRows * KIT.along;
  const most = KIT.gap * 5 * Math.max(1, names.length / shownCount);
  const spread = shownCount > 1 ? Math.min(Math.max((room - rowLength) / (shownCount - 1), KIT.gap), most) : 0;
  const need = rowLength + spread * (shownCount - 1);
  const squeeze = Math.min(1, room / need);
  const pitch = KIT.along * squeeze;
  const gap = spread * squeeze;
  // Laid from forward aft, so the first group by name is nearest the bow.
  let cursor = fore - (room - need * squeeze) / 2;

  const materials = {
    body: new THREE.MeshStandardMaterial({ color: 0x10283a, metalness: 0.5, roughness: 0.5, emissive: 0x0a2c3c, emissiveIntensity: 1 }),
    bodyDim: new THREE.MeshStandardMaterial({ color: 0x0a1620, metalness: 0.5, roughness: 0.5, emissive: 0x020a10, transparent: true, opacity: 0.45 }),
    bodyHover: new THREE.MeshStandardMaterial({ color: 0x1a4058, metalness: 0.5, roughness: 0.5, emissive: 0x1a5a70, emissiveIntensity: 1 }),
    bodyPicked: new THREE.MeshStandardMaterial({ color: 0x3a3018, metalness: 0.5, roughness: 0.5, emissive: 0x6a4c10, emissiveIntensity: 1 }),
    // Each compartment's deck plate, which hides the sea seen through the hull.
    deck: new THREE.MeshStandardMaterial({ color: 0x05121a, metalness: 0.3, roughness: 0.8, emissive: 0x021018 }),
    deckEdge: new THREE.LineBasicMaterial({ color: HW_CYAN, transparent: true, opacity: 0.45, toneMapped: false }),
    // The cables' unseen sleeves (see cable); never drawn.
    sleeve: new THREE.MeshBasicMaterial(),
    screen: new THREE.MeshBasicMaterial({ color: 0x2fb8d8, toneMapped: false }),
    edge: new THREE.LineBasicMaterial({ color: HW_CYAN, transparent: true, opacity: 0.9, toneMapped: false }),
    edgeDim: new THREE.LineBasicMaterial({ color: HW_CYAN, transparent: true, opacity: 0.12, toneMapped: false }),
    edgeHover: new THREE.LineBasicMaterial({ color: 0xffffff, toneMapped: false }),
    edgePicked: new THREE.LineBasicMaterial({ color: HW_MARK, toneMapped: false })
  };
  // Each network's cable and lamp, at full strength and dimmed.
  const hue = {};
  hardware.networks.forEach((network) => {
    hue[network.id] = network.hue;
    materials["cable:" + network.id] = new THREE.MeshBasicMaterial({ color: network.hue, transparent: true, opacity: 0.9, toneMapped: false });
    materials["cableDim:" + network.id] = new THREE.MeshBasicMaterial({ color: network.hue, transparent: true, opacity: HW_DIM, toneMapped: false, depthWrite: false });
  });
  // The networks' runs under the deckhead, side by side across the beam.
  const lanes = {};
  hardware.networks.forEach((network, k) => {
    const n = hardware.networks.length;
    lanes[network.id] = { across: (k - (n - 1) / 2) * 0.9, y: head - 0.25 - (k % 2) * 0.3 };
  });

  const group = new THREE.Group();
  const racks = {};
  const cables = [];
  const switches = [];
  const pickables = [];
  // Every part the filter can hide, with the compartment (group name) and
  // network it belongs to; `pick` parts are only ever hit, never drawn.
  const parts = [];
  // The compartments by group name: the anchor their name floats at and
  // their deck plate, for framing.
  const compartments = [];
  // Where each network runs, fore and aft, to size its trunk.
  const reach = {};
  const part = (object, tags, pick) => {
    parts.push({ object, compartment: tags.compartment, network: tags.network, pick: !!pick });
  };

  const cable = (corners, network, node, compartment) => {
    // A run's corners may meet (a node square under its switch): a leg of
    // no length would break the tube, so it is dropped.
    const points = corners.filter((p, i) => i === 0 || p.distanceTo(corners[i - 1]) > 1e-3);
    if (points.length < 2) {
      return;
    }
    const geometry = tubeAlong(points, node ? KIT.cable : KIT.trunk);
    const mesh = new THREE.Mesh(geometry, materials["cable:" + network]);
    mesh.userData = { network, node };
    group.add(mesh);
    cables.push(mesh);
    part(mesh, { compartment, network });
    // A fatter, unseen sleeve round it for the pointer: a cable a few
    // pixels wide would be a hard thing to hover. The raycaster tests it
    // though it is never drawn.
    const sleeve = new THREE.Mesh(tubeAlong(points, KIT.reach), materials.sleeve);
    sleeve.visible = false;
    sleeve.userData = { network };
    group.add(sleeve);
    pickables.push(sleeve);
    part(sleeve, { compartment, network }, true);
  };

  names.forEach((name, g) => {
    const members = groups.get(name).slice().sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const away = laid.length > 0 && !laid.includes(name);
    const length = rows[g] * pitch;
    const middle = cursor - length / 2;
    const plate = new THREE.BoxGeometry(columns * KIT.across + 0.8, 0.16, length + 1.2);
    const deck = new THREE.Mesh(plate, materials.deck);
    deck.position.copy(at(middle, 0, floor - 0.08));
    deck.rotation.y = ahead;
    deck.add(new THREE.LineSegments(new THREE.EdgesGeometry(plate), materials.deckEdge));
    group.add(deck);
    part(deck, { compartment: name });
    // Its name floats over the middle of the compartment, above the trays.
    compartments.push({ name, deck, anchor: at(middle, 0, head + 1.2), count: members.length });
    // The compartment's switches, one per network its nodes are on.
    const here = {};
    members.forEach((node) => node.links.forEach((link) => (here[link.network] = true)));
    Object.keys(here).forEach((networkId) => {
      const lane = lanes[networkId];
      const place = at(middle, lane.across, lane.y - 0.55);
      const lamp = new THREE.Mesh(kit.switch.geometry, materials.body);
      lamp.position.copy(place);
      lamp.rotation.y = ahead;
      const rim = new THREE.LineSegments(kit.switch.edges, materials["cable:" + networkId]);
      lamp.add(rim);
      group.add(lamp);
      switches.push({ mesh: lamp, rim, network: networkId });
      lamp.userData = { network: networkId, compartment: name || "Ungrouped" };
      pickables.push(lamp);
      part(lamp, { compartment: name, network: networkId });
      // Its riser to the trunk.
      cable([place.clone().setY(place.y + KIT.switch.h), place.clone().setY(lane.y)], networkId, null, name);
      // A hidden compartment does not stretch the trunks.
      if (!away) {
        const r = reach[networkId] || (reach[networkId] = { min: Infinity, max: -Infinity });
        r.min = Math.min(r.min, middle);
        r.max = Math.max(r.max, middle);
      }
    });
    // The rows across the beam, forward to aft; the racks facing the
    // centreline, the consoles in among them as the order falls.
    members.forEach((node, i) => {
      const row = Math.floor(i / columns);
      const column = i % columns;
      const along = cursor - (row + 0.5) * pitch;
      const across = (column - (columns - 1) / 2) * KIT.across;
      const base = at(along, across, floor);
      const shape = node.console ? kit.desk : kit.rack;
      const body = new THREE.Mesh(shape.geometry, materials.body);
      body.position.copy(base);
      // Square to the hull, its face to the centreline.
      body.rotation.y = ahead + (across > 0 ? -Math.PI / 2 : Math.PI / 2);
      body.userData.nodeId = node.id;
      const rim = new THREE.LineSegments(shape.edges, materials.edge);
      body.add(rim);
      const extra = [];
      if (node.console) {
        // The screen, tipped back over the desk's far edge.
        const screen = new THREE.Mesh(kit.screen.geometry, materials.screen);
        screen.position.set(0, KIT.desk.h, -KIT.desk.d * 0.35);
        screen.rotation.x = deg(-12);
        screen.userData.nodeId = node.id;
        const screenRim = new THREE.LineSegments(kit.screen.edges, materials.edge);
        screen.add(screenRim);
        body.add(screen);
        pickables.push(screen);
        part(screen, { compartment: name }, true);
        extra.push(screenRim);
      } else {
        // Its lamps, in the hue of its first network.
        const first = node.links[0];
        const strip = new THREE.Mesh(
          kit.strip,
          first ? materials["cable:" + first.network] : materials.edge
        );
        strip.position.set(0, KIT.rack.h * 0.5, KIT.rack.d / 2 + 0.01);
        body.add(strip);
      }
      group.add(body);
      pickables.push(body);
      part(body, { compartment: name });
      racks[node.id] = { body, rims: [rim].concat(extra), node };
      // Up from its top to the deckhead, then to each switch in its
      // compartment: along the ship, then across into the lane.
      const top = base.clone().setY(floor + (node.console ? KIT.desk.h + KIT.screen.h : KIT.rack.h));
      node.links.forEach((link, k) => {
        const lane = lanes[link.network];
        if (!lane) {
          return;
        }
        const tray = lane.y - 0.55 + KIT.switch.h / 2;
        const lift = top.clone().addScaledVector(starboard, (k - (node.links.length - 1) / 2) * 0.22);
        const up = lift.clone().setY(tray);
        const end = at(middle, lane.across, tray);
        const turn = at(middle, across + (k - (node.links.length - 1) / 2) * 0.22, tray);
        cable([lift, up, turn, end], link.network, node.id, name);
      });
    });
    if (!away) {
      cursor -= length + gap;
    }
  });

  // The deck under the compartments, end to end, so the sea seen through
  // the x-ray hull stops at it.
  const run = fore - aft + KIT.gap;
  const tank = new THREE.BoxGeometry(columns * KIT.across + 1.6, 0.1, run);
  const inner = new THREE.Mesh(tank, materials.deck);
  inner.position.copy(at((fore + aft) / 2, 0, floor - 0.2));
  inner.rotation.y = ahead;
  inner.add(new THREE.LineSegments(new THREE.EdgesGeometry(tank), materials.edgeDim));
  group.add(inner);

  // Each network's trunk under the deckhead, through every compartment it
  // reaches and a little beyond.
  Object.keys(reach).forEach((networkId) => {
    const lane = lanes[networkId];
    const { min, max } = reach[networkId];
    const runOut = KIT.along * 0.8;
    cable([at(max + runOut, lane.across, lane.y), at(min - runOut, lane.across, lane.y)], networkId, null);
  });

  // Rides with the ship, offset as the model is (see heroView).
  group.position.copy(model.position);
  holder.add(group);
  unmirrored.push(group);
  const networkNames = {};
  hardware.networks.forEach((network) => (networkNames[network.id] = network.name));
  hw = { group, racks, cables, switches, pickables, materials, networkNames, parts, compartments };
  makeLabels();
  applyFilter();
  applyXray();
  paintHardware();
}

/* The compartments' names: HTML laid over the canvas, so they stay crisp
 * at any zoom, placed once a frame where their anchors project. A name
 * nearer the camera wins over one it would overlap. A click on one flies
 * to its compartment. */

let labelLayer = null;

function makeLabels() {
  if (!labelLayer) {
    labelLayer = document.createElement("div");
    labelLayer.className = "ship__labels";
    labelLayer.addEventListener("click", (event) => {
      const label = event.target.closest ? event.target.closest(".ship__label") : null;
      if (label) {
        focusGroup(label.getAttribute("data-group"));
      }
    });
    host.appendChild(labelLayer);
  }
  labelLayer.textContent = "";
  hw.compartments.forEach((room) => {
    const label = document.createElement("button");
    label.type = "button";
    label.className = "ship__label";
    label.setAttribute("data-group", room.name);
    // Just the name on the picture; the count is in its tooltip.
    label.title = "Fly to " + (room.name || "Ungrouped") + " (" + room.count + (room.count === 1 ? " node)" : " nodes)");
    label.textContent = room.name || "Ungrouped";
    labelLayer.appendChild(label);
    room.label = label;
    room.size = null;
  });
}

const labelPoint = new THREE.Vector3();
// The clear space kept between two names, in CSS pixels: the bare names sit
// close enough to touch, and touching ones would read as one run of words
// and blink as the camera moves them in and out of contact.
const LABEL_GAP = { x: 14, y: 4 };

function labelStep() {
  if (!labelLayer) {
    return;
  }
  const on = !!hw && hw.group.visible;
  labelLayer.hidden = !on;
  if (!on) {
    return;
  }
  const w = host.clientWidth;
  const h = host.clientHeight;
  const placed = [];
  hw.compartments
    .map((room) => {
      labelPoint.copy(room.anchor);
      hw.group.localToWorld(labelPoint);
      const depth = labelPoint.distanceTo(camera.position);
      labelPoint.project(camera);
      return { room, depth, x: (labelPoint.x + 1) * 0.5 * w, y: (1 - labelPoint.y) * 0.5 * h, ahead: labelPoint.z < 1 };
    })
    .sort((a, b) => a.depth - b.depth)
    .forEach(({ room, x, y, ahead }) => {
      const label = room.label;
      if (room.off || !ahead || x < 0 || x > w || y < 0 || y > h) {
        label.hidden = true;
        return;
      }
      label.hidden = false;
      if (!room.size || !room.size.w) {
        room.size = { w: label.offsetWidth, h: label.offsetHeight };
      }
      const box = { l: x - room.size.w / 2, r: x + room.size.w / 2, t: y - room.size.h, b: y };
      const clash = placed.some(
        (other) => box.l < other.r + LABEL_GAP.x && box.r > other.l - LABEL_GAP.x && box.t < other.b + LABEL_GAP.y && box.b > other.t - LABEL_GAP.y
      );
      label.hidden = clash;
      if (!clash) {
        placed.push(box);
        label.style.transform = "translate(" + Math.round(box.l) + "px," + Math.round(box.t) + "px)";
      }
    });
}

/* The filter: networks and compartments taken off the picture (and out of
 * the pointer's reach) without moving anything that stays. A trunk goes
 * with its network; a compartment's switches, risers and node cables go
 * with it. */

let hidden = { networks: new Set(), groups: new Set() };

function setFilter(spec) {
  const before = hidden.groups;
  hidden = {
    networks: new Set((spec && spec.networks) || []),
    groups: new Set((spec && spec.groups) || [])
  };
  // The compartments on show decide the layout, so a change to them lays the
  // hardware out afresh (which applies the filter too).
  const regroup = before.size !== hidden.groups.size || Array.from(before).some((name) => !hidden.groups.has(name));
  if (hovered) {
    setHover(null);
  }
  if (regroup && hw) {
    buildHardware();
  } else {
    applyFilter();
  }
}

function applyFilter() {
  if (!hw) {
    return;
  }
  hw.parts.forEach(({ object, compartment, network, pick }) => {
    const off = (compartment !== undefined && hidden.groups.has(compartment)) || (!!network && hidden.networks.has(network));
    object.userData.off = off;
    if (!pick) {
      object.visible = !off;
    }
  });
  hw.compartments.forEach((room) => (room.off = hidden.groups.has(room.name)));
}

// The marks: a picked network lights its cables, switches and nodes; else
// a picked node lights itself, its own cables and its networks' trunks and
// switches; the rest dims. Nothing picked, all lit. The picked node keeps
// its mark either way, the one under the pointer its lift.
function paintHardware() {
  if (!hw) {
    return;
  }
  const m = hw.materials;
  const node = picked && hw.racks[picked] ? hw.racks[picked].node : null;
  const nets = new Set(pickedNetwork ? [pickedNetwork] : node ? node.links.map((link) => link.network) : []);
  const anything = !!pickedNetwork || !!node;
  const litRooms = new Set();
  Object.keys(hw.racks).forEach((id) => {
    const rack = hw.racks[id];
    const lit = !anything || id === picked || (!!pickedNetwork && rack.node.links.some((link) => nets.has(link.network)));
    const state = id === picked ? "Picked" : id === hovered ? "Hover" : lit ? "" : "Dim";
    rack.rims.forEach((rim) => (rim.material = m["edge" + state]));
    rack.body.material = m["body" + state];
    if (anything && lit) {
      litRooms.add(rack.node.group);
    }
  });
  // A compartment's name follows its kit: marked where the pick is, dimmed
  // where nothing is lit.
  hw.compartments.forEach((room) => {
    if (room.label) {
      room.label.classList.toggle("ship__label--lit", litRooms.has(room.name));
      room.label.classList.toggle("ship__label--dim", anything && !litRooms.has(room.name));
    }
  });
  hw.cables.forEach((mesh) => {
    const { network, node: owner } = mesh.userData;
    const lit = !anything || (nets.has(network) && (pickedNetwork || !owner || owner === picked));
    mesh.material = m[(lit ? "cable:" : "cableDim:") + network];
  });
  hw.switches.forEach(({ rim, network }) => {
    rim.material = m[(!anything || nets.has(network) ? "cable:" : "cableDim:") + network];
  });
}

// Picks a node (or none), dropping any picked network.
function select(id) {
  picked = id && hw && hw.racks[id] ? id : null;
  pickedNetwork = null;
  paintHardware();
}

// Picks a network (or none) over the picked node.
function highlightNetwork(id) {
  pickedNetwork = id || null;
  paintHardware();
}

// Glides the camera's aim to a node and closes in on it.
function focus(id) {
  if (!hw || !hw.racks[id]) {
    return;
  }
  const body = hw.racks[id].body;
  approach(body.localToWorld(new THREE.Vector3(0, KIT.rack.h / 2, 0)), () => FOCUS_DISTANCE);
}

// Glides in on a point from the side the camera is already on, kept off the
// deck and off straight down, ending `reach(way)` metres off it. A node
// and a compartment are both closed in on this way.
function approach(goal, reach) {
  flight = null;
  const back = camera.position.clone().sub(controls.target).normalize();
  // Not from below the deck, nor straight down on it.
  back.y = Math.min(Math.max(back.y, 0.25), 0.8);
  back.normalize();
  const distance = THREE.MathUtils.clamp(reach(back), controls.minDistance, controls.maxDistance);
  glideTo({ target: goal, position: goal.clone().addScaledVector(back, distance) });
}

// Moves the camera to a view: { target, position }. The aim slides across
// while the camera swings round it (angles the short way, distance on a log
// scale), so a turn from one side to the top never cuts through the hull.
function glideTo(to, ms) {
  flight = null;
  settle();
  if (reducedMotion.matches) {
    controls.target.copy(to.target);
    camera.position.copy(to.position);
    controls.update();
    return;
  }
  const from = { target: controls.target.clone(), position: camera.position.clone() };
  const a = new THREE.Spherical().setFromVector3(from.position.clone().sub(from.target));
  const b = new THREE.Spherical().setFromVector3(to.position.clone().sub(to.target));
  let turn = b.theta - a.theta;
  turn = Math.atan2(Math.sin(turn), Math.cos(turn));
  glide = { start: performance.now(), ms: ms || FOCUS_MS, from, to, a, b, turn };
}

const glideOrbit = new THREE.Spherical();

// Drops what the controls would still carry the camera by: a drag's inertia
// and the orbit's turn, both damped over many frames after they stop. Left
// in, they pull against a glide and nudge the camera on once it lands.
function settle() {
  if (controls._sphericalDelta) {
    controls._sphericalDelta.set(0, 0, 0);
  }
  if (controls._panOffset) {
    controls._panOffset.set(0, 0, 0);
  }
  if (typeof controls._scale === "number") {
    controls._scale = 1;
  }
}

function glideStep(now) {
  const k = Math.min((now - glide.start) / glide.ms, 1);
  const e = easeInOut(k);
  const { a, b } = glide;
  controls.target.lerpVectors(glide.from.target, glide.to.target, e);
  glideOrbit.set(a.radius * Math.pow(b.radius / a.radius, e), a.phi + (b.phi - a.phi) * e, a.theta + glide.turn * e);
  camera.position.setFromSpherical(glideOrbit).add(controls.target);
  // Aimed here, the controls being idle while the glide has the camera.
  camera.lookAt(controls.target);
  if (k === 1) {
    glide = null;
  }
}

// A box framed from a heading and pitch, filling the given share of the
// view, no nearer than `near` (m) and inside the controls' reach.
function frameBox(box, yaw, pitch, fill, near) {
  const target = box.getCenter(new THREE.Vector3());
  const way = direction(yaw, pitch);
  const fitted = Math.max(fitDistance(box, target, way, fill), near || 0);
  const distance = THREE.MathUtils.clamp(fitted, controls.minDistance, controls.maxDistance);
  return { target, position: target.clone().addScaledVector(way, distance) };
}

// The preset views: "hero" (the opening three-quarter view), "top" (a plan,
// bow to the right), "side" (the starboard profile, bow to the right),
// "stern" (from astern along the centreline), "bow" (from ahead along it) and
// "hardware" (the kit inside, from above the quarter). Without hardware on
// show, "hardware" is the hero view.
const VIEW_MS = 1400;

function view(name) {
  if (!model || !hero || !camera) {
    return;
  }
  // Square on to the starboard side: the bow on the right of the picture.
  const beam = hero.ahead - Math.PI / 2;
  if (name === "top") {
    glideTo(frameShip(beam, deg(89.5)), VIEW_MS);
  } else if (name === "side") {
    glideTo(frameShip(beam, deg(3)), VIEW_MS);
  } else if (name === "stern") {
    // From astern, a little above the flight deck, looking along the ship.
    glideTo(frameShip(hero.ahead + Math.PI, deg(6)), VIEW_MS);
  } else if (name === "bow") {
    // From ahead, a little above the forecastle, looking aft along the ship.
    glideTo(frameShip(hero.ahead, deg(6)), VIEW_MS);
  } else if (name === "hardware" && hw && hw.group.visible && hw.compartments.some((room) => !room.off)) {
    // The compartments on show, not the deck that runs the hull's length.
    const kit = new THREE.Box3();
    hw.compartments.forEach((room) => room.off || kit.union(roomBox(room)));
    glideTo(frameBox(kit, hero.yaw, deg(60), 0.8, FOCUS_DISTANCE * 1.5), VIEW_MS);
  } else {
    const best = heroView();
    glideTo({ target: best.target.clone(), position: best.target.clone().addScaledVector(direction(best.yaw, HERO_PITCH), best.distance) }, VIEW_MS);
  }
}

// A compartment closed in on as a node is (see focus): from the side the
// camera is on, at a node's distance, or as far back as it takes for a long
// compartment to fit the gap.
const ROOM_FILL = 0.85;

function focusGroup(name) {
  const room = hw && hw.compartments.find((one) => one.name === name);
  if (!room || !hw.group.visible || room.off) {
    return;
  }
  const box = roomBox(room);
  const goal = box.getCenter(new THREE.Vector3());
  approach(goal, (way) => Math.max(FOCUS_DISTANCE, fitDistance(box, goal, way, ROOM_FILL)));
}

// A compartment's deck plate and the kit standing on it, in world space.
function roomBox(room) {
  const box = new THREE.Box3().setFromObject(room.deck);
  box.max.y += KIT.rack.h + KIT.screen.h;
  return box;
}

/* The x-ray: the hull drawn as glass lit at its rims, with its edges
 * traced, so the kit inside shows. */
function makeXrayMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    uniforms: {
      rim: { value: new THREE.Color(0x2a9cff) },
      body: { value: new THREE.Color(0x010810) },
      glass: { value: 0 },
      // 1 on the ship, MIRROR_XRAY while the sea's mirror is drawn.
      fade: { value: 1 },
      tint: { value: new THREE.Color(XRAY_DAY.tint) },
      edge: { value: new THREE.Color(XRAY_DAY.rim) }
    },
    vertexShader: `
      varying vec3 vNormal;
      varying vec3 vView;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vNormal = normalize(normalMatrix * normal);
        vView = -mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      uniform vec3 rim;
      uniform vec3 body;
      uniform float glass;
      uniform float fade;
      uniform vec3 tint;
      uniform vec3 edge;
      varying vec3 vNormal;
      varying vec3 vView;
      void main() {
        float facing = abs(dot(normalize(vNormal), normalize(vView)));
        float grazing = pow(1.0 - facing, 2.2);
        if (glass > 0.5) {
          // By day: tinted glass, laid over what is behind rather than added
          // to it, so overlapping layers deepen towards the tint instead of
          // piling up to white against a bright sky.
          gl_FragColor = vec4(mix(tint, edge, grazing), fade * mix(${XRAY_DAY.face.toFixed(3)}, ${XRAY_DAY.side.toFixed(3)}, grazing));
        } else {
          // By night the hull's light is added, so fading it is dimming it.
          gl_FragColor = vec4((body + rim * grazing * 0.16) * fade, 1.0);
        }
        #include <colorspace_fragment>
      }`
  });
}

// The hull's edges, traced over the x-ray: hung on each of its meshes, so
// they ride and scale with it; shown and hidden together.
function makeXrayEdges() {
  const material = new THREE.LineBasicMaterial({
    color: 0x3fc8ff,
    transparent: true,
    opacity: 0.1,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false
  });
  const lines = [];
  const meshes = [];
  model.traverse((node) => {
    if (node.isMesh && node.geometry) {
      meshes.push(node);
    }
  });
  meshes.forEach((node) => {
    const edge = new THREE.LineSegments(new THREE.EdgesGeometry(node.geometry, 28), material);
    edge.userData.xrayEdge = true;
    node.add(edge);
    lines.push(edge);
  });
  return {
    material,
    visible: (on) => lines.forEach((edge) => (edge.visible = on))
  };
}

// The x-ray's blend for the time of day: added light by night, where it
// glows on the dark; tinted glass by day, where added light only whitens.
function xrayLook() {
  const glass = weather.time !== "night";
  if (xrayMaterial) {
    xrayMaterial.uniforms.glass.value = glass ? 1 : 0;
    xrayMaterial.blending = glass ? THREE.NormalBlending : THREE.AdditiveBlending;
    xrayMaterial.needsUpdate = true;
  }
  if (xrayEdges) {
    const lines = xrayEdges.material;
    lines.color.set(glass ? XRAY_DAY.line : 0x3fc8ff);
    lines.opacity = glass ? XRAY_DAY.lineOpacity : 0.1;
    lines.blending = glass ? THREE.NormalBlending : THREE.AdditiveBlending;
    lines.needsUpdate = true;
  }
}

// Turns the camera slowly round what it looks at (on), or holds it (off). A
// drag or a flight pauses the turn; it takes up again from where they leave
// the camera.
function setOrbit(on) {
  orbiting = !!on;
  if (controls) {
    controls.autoRotate = orbiting;
  }
}

// Asks for the x-ray (on) or the ship as it is (off).
function setXray(on) {
  xray = !!on;
  applyXray();
}

// The x-ray shows while asked for and there is hardware to see; the kit
// is hidden with the hull solid.
function applyXray() {
  if (!model) {
    return;
  }
  const on = xray && !!hw;
  if (on && !xrayMaterial) {
    xrayMaterial = makeXrayMaterial();
  }
  if (on && !xrayEdges) {
    xrayEdges = makeXrayEdges();
  }
  model.traverse((node) => {
    if (!node.isMesh || node.userData.xrayEdge) {
      return;
    }
    if (!hullMaterials.has(node)) {
      hullMaterials.set(node, node.material);
    }
    node.material = on ? xrayMaterial : hullMaterials.get(node);
  });
  if (xrayEdges) {
    xrayEdges.visible(on);
  }
  xrayLook();
  if (hw) {
    hw.group.visible = on;
  }
  if (!on) {
    setHover(null);
  }
}

/* Picking: a click (a press that hardly moves, so not an orbit) on a
 * node's kit picks the node; on a cable or a switch, its network; on
 * anything else, none. A double click on a node flies to it. Hovering lifts
 * a node's rim and names whatever is under the pointer. */

// What is under the pointer: { node } or { network, compartment } (the
// compartment for a switch), or null. A node wins over a cable in front of
// it, the cables' sleeves being wider than they look.
function hit(event) {
  if (!hw || !hw.group.visible) {
    return null;
  }
  const rect = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const hits = raycaster.intersectObjects(hw.pickables, false).filter((one) => !one.object.userData.off);
  const node = hits.find((one) => one.object.userData.nodeId);
  if (node) {
    return { node: node.object.userData.nodeId };
  }
  if (!hits.length) {
    return null;
  }
  const { network, compartment } = hits[0].object.userData;
  return { network, compartment: compartment || null };
}

function announce(detail) {
  window.dispatchEvent(new CustomEvent("dsm-ship-select", { detail }));
}

// Marks what is under the pointer (a hit, or null) and names it.
function setHover(found) {
  const id = found && found.node ? found.node : null;
  if (renderer) {
    renderer.domElement.style.cursor = found ? "pointer" : "";
  }
  if (tip) {
    const key = !found ? "" : found.node ? "node:" + found.node : "net:" + found.network + ":" + (found.compartment || "");
    if (key !== tip.dataset.key) {
      tip.dataset.key = key;
      tip.textContent = "";
      if (found) {
        tip.appendChild(hoverCard(found));
      }
    }
    tip.hidden = !found;
  }
  if (id !== hovered) {
    hovered = id;
    paintHardware();
  }
}

/* The hover card, as the 2D picture's (graph.js tipCard): the name with its
 * kind in a pill, then attribute rows. A node lists what its 2D card does;
 * a switch, its compartment and the nodes it serves there; a cable, its
 * network's nodes. textContent throughout: nothing from the file is parsed
 * as markup. */
function hoverCard(found) {
  const box = document.createElement("div");
  box.className = "tip";
  const title = document.createElement("p");
  title.className = "tip__title";
  const kind = document.createElement("span");
  kind.className = "tip__kind";
  const rows = document.createElement("dl");
  rows.className = "tip__rows";
  const row = (key, value) => {
    const dt = document.createElement("dt");
    dt.textContent = key;
    const dd = document.createElement("dd");
    dd.textContent = value === undefined || value === null || value === "" ? "\u2014" : String(value);
    rows.appendChild(dt);
    rows.appendChild(dd);
  };
  if (found.node) {
    const node = hw.racks[found.node].node;
    title.textContent = node.name;
    kind.textContent = node.console ? "Console" : "Rack";
    row("Group", node.attrs.group);
    row("Hardware", node.attrs.hw);
    row("OS", node.attrs.os);
    row("Middleware", node.attrs.mw);
    row("GPU", node.attrs.gpu);
    row("Display", node.attrs.display);
    // A tap in words, as the 2D card has it: the network, the device in
    // brackets when known.
    row("Networks", node.links.map((link) => link.name + (link.device && link.device !== "\u2014" ? " (" + link.device + ")" : "")).join(", "));
    row("CSUs", node.units);
    row("Id", node.id);
  } else {
    const on = hardware.nodes.filter((node) => node.links.some((link) => link.network === found.network));
    title.textContent = hw.networkNames[found.network] || found.network;
    if (found.compartment) {
      kind.textContent = "Switch";
      row("Compartment", found.compartment);
      row("Nodes", on.filter((node) => (node.group || "Ungrouped") === found.compartment).length);
    } else {
      // What the network's card had: its nodes, a switch in each
      // compartment it reaches, and those compartments.
      const rooms = Array.from(new Set(on.map((node) => node.group || "Ungrouped"))).sort();
      kind.textContent = "Network";
      row("Nodes", on.length);
      row("Switches", rooms.length);
      row("Compartments", rooms.join(", "));
    }
    row("Id", found.network);
  }
  title.appendChild(kind);
  box.appendChild(title);
  box.appendChild(rows);
  return box;
}

function wirePicking() {
  const canvas = renderer.domElement;
  // The 2D picture's hover card (.tooltip), filled by hoverCard.
  tip = document.createElement("div");
  tip.className = "tooltip tooltip--row";
  tip.hidden = true;
  host.appendChild(tip);
  canvas.addEventListener("pointerdown", (event) => {
    press = { x: event.clientX, y: event.clientY };
    glide = null;
  });
  canvas.addEventListener("pointerup", (event) => {
    if (!press || Math.hypot(event.clientX - press.x, event.clientY - press.y) > CLICK_SLOP) {
      press = null;
      return;
    }
    press = null;
    const found = hit(event);
    if (found && found.network) {
      picked = null;
      highlightNetwork(found.network);
      announce({ id: null, network: found.network });
      return;
    }
    select(found ? found.node : null);
    announce({ id: picked, network: null });
  });
  canvas.addEventListener("dblclick", (event) => {
    const found = hit(event);
    if (found && found.node) {
      focus(found.node);
    }
  });
  canvas.addEventListener("pointermove", (event) => {
    pointer = event;
  });
  canvas.addEventListener("pointerleave", () => {
    pointer = null;
    setHover(null);
  });
}

// Once a frame: what is under the pointer, and the name beside it.
function hoverStep() {
  if (!pointer || press) {
    return;
  }
  const event = pointer;
  pointer = null;
  setHover(hit(event));
  if (tip && !tip.hidden) {
    // Beside the pointer, flipped to its other side where it would run off
    // the picture.
    const rect = host.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    const left = x + 16 + w > rect.width - 8 ? x - 16 - w : x + 16;
    const top = y + 16 + h > rect.height - 8 ? Math.max(8, y - 16 - h) : y + 16;
    tip.style.left = Math.max(8, left) + "px";
    tip.style.top = top + "px";
  }
}

/* ------------------------------------------------------------------- loop */

function tick(now) {
  if (!running) {
    return;
  }
  frame = requestAnimationFrame(tick);
  // The camera answers the pointer on every callback: its inertia is decayed
  // per call rather than per second, so gating it with the drawing would
  // stretch a released drag to twice its length. While a flight or a glide is
  // under way the camera is theirs, not the controls' (a glide starts by
  // clearing the controls' momentum, see settle). The orbit's turn goes on
  // real seconds (a long gap counts as a short one), so it keeps its pace
  // whatever the display's rate.
  const step = tickedAt === null ? 0 : Math.min((now - tickedAt) / 1000, 0.1);
  tickedAt = now;
  if (!flight && !glide) {
    controls.update(step);
  }
  if (now - drawnAt < FRAME_MS) {
    return;
  }
  drawnAt = now;
  // The swell moves on real time, a long pause off screen aside: dt is the wall
  // time since the frame that last drew, which is what keeps the cap from
  // turning the picture into a slow one.
  const dt = Math.min(clock.getDelta(), 0.1);
  water.material.uniforms.time.value += dt;
  // The mirror's hook is what usually sets the eye, and it only runs every
  // MIRROR_EVERY-th frame: the glitter and the fresnel are the sea's shading
  // rather than its reflection, so they are kept up to the frame here.
  water.material.uniforms.eye.value.copy(camera.position);
  if (night.dome.visible) {
    const u = night.dome.material.uniforms;
    u.time.value = (u.time.value + dt) % 10000;
  }
  storm(dt);
  [rain, snow].forEach((fall) => {
    if (fall.group.visible) {
      const u = fall.material.uniforms;
      u.time.value = (u.time.value + dt) % 1000;
      fall.group.position.copy(camera.position);
    }
  });
  if (flight) {
    fly(now);
  } else if (glide) {
    glideStep(now);
  }
  hoverStep();
  // The seeing light shines from a little above the camera onto what it looks at.
  seeing.target.position.copy(controls.target);
  seeing.position.copy(camera.position).sub(controls.target);
  seeing.position.y += seeing.position.length() * 0.3;
  seeing.position.add(controls.target);
  renderer.render(scene, camera);
  // The names after the drawing: it brings the camera's and the ship's
  // matrices up to this frame, so the names sit on the picture just drawn
  // rather than on the frame before it (a lag a pan or a glide shows).
  labelStep();
  // Counted after the drawing, so the frame that opens a show is the frame
  // that draws the mirror (see show).
  mirrorTick++;
}

// Shows the model at the url, loading it on the first call; resolves once
// it is on screen. The first show plays the entrance.
function show(url) {
  if (!renderer) {
    return Promise.reject(new Error("mount() first"));
  }
  return load(url).then(() => {
    size();
    // The sea, the sky and every hull material are built here, while the
    // picture is still behind its boot screen: a software rasteriser compiles a
    // shader the first time it draws with it, and left to the first frame that
    // work lands in the middle of the entrance. Before `enter()` rather than
    // after it, because the entrance counts from the moment it is set off — a
    // compile in front of that would eat the seconds it flies. What is hidden
    // now is compiled with the rest, so a later change of weather is not a stop.
    renderer.compile(scene, camera);
    if (!entered) {
      enter();
    }
    if (!running) {
      running = true;
      clock.getDelta();
      // The first frame draws the mirror: the view, and maybe the ship, are new.
      mirrorTick = 0;
      frame = requestAnimationFrame(tick);
    }
  });
}

// Stops drawing while the picture is off screen; a glide under way lands.
function hide() {
  running = false;
  tickedAt = null;
  cancelAnimationFrame(frame);
  if (flight) {
    flight.start = -Infinity;
    fly(0);
  }
  if (glide) {
    glide.start = -Infinity;
    glideStep(0);
  }
  setHover(null);
}

function resize() {
  if (renderer && host && host.clientWidth) {
    size();
  }
}

window.DsmShip = { mount, preload, show, hide, resize, fit, setWeather, setHardware, setXray, setOrbit, setFilter, setInsets, select, highlightNetwork, focus, focusGroup, view };
window.dispatchEvent(new Event("dsm-ship-ready"));

