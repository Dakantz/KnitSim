struct Parameters {
  h: f32, steps: f32, stretch: f32, colors: f32,
  compliance: f32, decay: f32, gravity: f32, friction: f32,
  origin: vec3f, clearance: f32,
  scale: f32, profile: f32, gap: f32, limitedStretch: f32,
  time: f32, tension: f32, rate: f32, amplitude: f32,
}
struct Particle {
  p: vec3f, mode: f32, // free, pinned, grabbed
  velocity: vec3f, tension: f32,
  rest: vec3f,
  goal: vec3f,
  previous: vec3f,
}
struct Spring {
  a: f32, b: f32, stiffness: f32, course: f32,
  lambda: vec3f, maximum: f32,
  onset: f32,
}
@group(0) @binding(0) var<uniform> cfg: Parameters;
@group(0) @binding(1) var<storage, read_write> particles: array<Particle>;
@group(0) @binding(2) var<storage, read_write> springs: array<Spring>;
@group(0) @binding(3) var<storage, read> ranges: array<vec2u>;
@group(0) @binding(4) var<storage, read> links: array<u32>;
@group(0) @binding(5) var<storage, read> profile: array<f32>;

fn limited(v: vec3f, bound: f32) -> vec3f {
  return v * min(1.0, bound / max(length(v), 1e-12));
}

fn bust(point: vec3f) -> vec3f {
  var p = point - cfg.origin;
  if cfg.gap > 0 { p.y = max(p.y, cfg.clearance); }
  let vertical = cfg.scale * cfg.profile + cfg.clearance - p.y;
  if p.y >= 0 && vertical > 0 {
    let f = min(cfg.profile, p.y / cfg.scale);
    let i = u32(min(cfg.profile - 1, floor(f)));
    let radius = mix(profile[i], profile[i+1], f - f32(i)) + cfg.clearance;
    let r = length(p.xz);
    if r < radius {
      if vertical < radius - r {
        p.y += vertical;
      } else {
        let slope = (profile[i+1] - profile[i]) / cfg.scale;
        let depth = (radius - r) / (1 + slope * slope);
        let axis = select(vec2f(1,0), p.xz / max(r, 1e-12), r > 0);
        p = vec3f(axis.x * (r + depth), p.y - depth * slope, axis.y * (r + depth));
      }
      return p + cfg.origin;
    }
  }
  if cfg.gap > 0 { return vec3f(point.x, max(point.y, cfg.origin.y + cfg.clearance), point.z); }
  return point;
}

// Same curved heel axis and five-value cross sections as foot.ts.
fn foot(point: vec3f) -> vec3f {
  let p = (point - cfg.origin) / cfg.scale;
  if p.y > 31 || p.z > 21 || (p.y >= 8 && p.z >= 5) { return point; }
  let bend = 7.85398163;
  var s = 8 - p.y;
  if p.y < 8 {
    if p.z >= 5 { s = bend + p.z - 5; }
    else { s = 5 * atan2(8 - p.y, 5 - p.z); }
  }
  let theta = clamp(s, 0, bend) / 5;
  let axis = vec2f(sin(theta), cos(theta));
  var j = 5u;
  while j < u32(-cfg.profile - 1) * 5 && profile[j] < s { j += 5; }
  let t = clamp((s - profile[j-5]) / (profile[j] - profile[j-5]), 0, 1);
  let a = vec4f(profile[j-4], profile[j-3], profile[j-2], profile[j-1]);
  let b = vec4f(profile[j+1], profile[j+2], profile[j+3], profile[j+4]);
  var size = mix(a, b, t);
  let fore = clamp((s - bend - 7) / 3, 0, 1);
  size.x += 0.45 * exp(-0.25 * s * s) + 0.25 * fore;
  size.z += 0.1 * fore;
  let x = p.x - size.w;
  let d = 5 + dot(p.yz - vec2f(8,5), axis) - (size.y - size.z) * 0.5;
  let extent = vec2f(size.x, (size.y + size.z) * 0.5) + cfg.clearance / cfg.scale;
  let exponent = 2 + 2 * fore;
  let power = pow(abs(vec2f(x,d) / extent), vec2f(exponent));
  let r = pow(power.x + power.y, 1 / exponent);
  if r >= 1 { return point; }
  if r == 0 { return point + vec3f(extent.x * cfg.scale,0,0); }
  return point + vec3f(x, d * axis) * ((1 / r - 1) * cfg.scale);
}

fn project(p: vec3f) -> vec3f {
  if cfg.profile > 0 { return bust(p); }
  if cfg.profile < 0 { return foot(p); }
  return p;
}

fn solve(i: u32, load: f32, first: bool) {
  let c = springs[i];
  let a = u32(c.a);
  let b = u32(c.b);
  let wa = select(0.0, 1.0, particles[a].mode == 0);
  let wb = select(0.0, 1.0, particles[b].mode == 0);
  if c.stiffness <= 0 || wa + wb == 0 { return; }
  let delta = particles[a].p - particles[b].p;
  let strain = clamp((length(delta) - c.onset) / max(c.maximum - c.onset, 1e-8), 0, 1);
  let stiffening = select(0.0, strain * strain, c.maximum > 0);
  let alpha = cfg.compliance * (1 - stiffening) / c.stiffness;
  let edge = particles[a].rest - particles[b].rest;
  let extension = 1 + load * c.course * (1 - stiffening) / c.stiffness;
  let lambda = select(c.lambda, vec3f(0), first);
  var change: vec3f;
  if cfg.stretch > 0 {
    change = (edge * extension - delta - alpha * lambda) / (wa + wb + alpha);
    springs[i].lambda = lambda + change;
  } else {
    let len = length(delta);
    let dir = select(edge / max(length(edge), 1e-10), delta / max(len, 1e-10), len > 1e-10);
    let dl = (length(edge) * extension - len - alpha * lambda.x) / (wa + wb + alpha);
    springs[i].lambda.x = lambda.x + dl;
    change = dir * dl;
  }
  particles[a].p += wa * change;
  particles[b].p -= wb * change;
}

// Unlike a pin, the hand must yield when a structural edge becomes taut.
fn limitStretch(i: u32) {
  let c = springs[i];
  if c.maximum <= 0 { return; }
  let a = u32(c.a);
  let b = u32(c.b);
  let delta = particles[a].p - particles[b].p;
  let len = length(delta);
  let bound = mix(c.maximum, c.onset, 0.05);
  if len <= bound { return; }
  let wa = select(1.0, 0.0, particles[a].mode == 1);
  let wb = select(1.0, 0.0, particles[b].mode == 1);
  let change = delta * ((len - bound) / (len * max(wa + wb, 1.0)));
  particles[a].p -= wa * change;
  particles[b].p += wb * change;
  particles[a].velocity -= wa * change / cfg.h;
  particles[b].velocity += wb * change / cfg.h;
}

var<workgroup> fraction: atomic<u32>;

// Contact or a neighboring correction can re-stretch a previously solved
// edge. Backtrack the step along its actual motion, not the pointer ray.
fn safeFraction(i: u32) {
  let c = springs[i];
  if c.maximum <= 0 { return; }
  let a = particles[u32(c.a)];
  let b = particles[u32(c.b)];
  let len = length(a.p - b.p);
  if len <= c.maximum { return; }
  let old = length(a.previous - b.previous);
  let t = clamp((c.maximum - old) / max(len - old, 1e-8), 0, 1);
  atomicMin(&fraction, bitcast<u32>(t));
}

// Gather corrections from a common snapshot, excluding adjacent scarf particles.
fn separate(i: u32) -> vec3f {
  let p = particles[i];
  var correction = vec3f(0);
  for (var j = 0u; j < arrayLength(&particles); j++) {
    if i == j { continue; }
    let diff = p.p - particles[j].p;
    if dot(diff,diff) >= cfg.gap * cfg.gap { continue; }
    var adjacent = false;
    for (var k = links[i]; k < links[i+1]; k++) {
      if links[k] == j { adjacent = true; break; }
    }
    if adjacent { continue; }
    let depth = cfg.gap - length(diff);
    let old = p.previous - particles[j].previous;
    var n = diff;
    if length(n) == 0 { n = old; }
    if length(n) == 0 { n.z = select(-1.0, 1.0, i > j); }
    n = normalize(n);
    let slip = limited(old - n * dot(old,n), cfg.friction * depth);
    correction += (depth * n + slip) * select(1.0, 0.5, particles[j].mode == 0);
  }
  return correction;
}

// One workgroup owns the mesh: storage barriers synchronize every color,
// including when the mesh is larger than the lane count.
@compute @workgroup_size(128)
fn simulate(@builtin(local_invocation_index) lane: u32) {
  let count = arrayLength(&particles);
  let colors = u32(cfg.colors);
  var tension = cfg.tension;
  for (var step = 0u; step < u32(cfg.steps); step++) {
    // Kelvin-Voigt course response, with a smaller load on fitted garments.
    let time = cfg.time + f32(step) * cfg.h;
    let applied = select(0.0, cfg.amplitude * (0.5 - 0.5 * cos(3.14159265 * time)), time < 2);
    tension += (applied - tension) * cfg.rate;
    let load = tension * select(0.25, 1.0, cfg.stretch > 0);
    for (var i = lane; i < count; i += 128) {
      let p = particles[i];
      particles[i].previous = p.p;
      if p.mode == 0 {
        var v = p.velocity * cfg.decay;
        if cfg.stretch == 0 { v.y -= cfg.h * cfg.gravity; }
        particles[i].p += v * cfg.h;
      } else {
        particles[i].velocity = vec3f(0);
        let goal = select(p.goal, p.p + limited(p.goal - p.p, 90 * cfg.h), p.mode == 2);
        particles[i].p = project(goal);
      }
    }
    storageBarrier();
    for (var sweep = 0u; sweep < 2 * colors; sweep++) {
      let first = sweep < colors;
      let batch = ranges[select(2 * colors - 1 - sweep, sweep, first)];
      for (var k = batch.x + lane; k < batch.y; k += 128) {
        solve(k, load, first);
      }
      storageBarrier();
    }
    if cfg.gap > 0 {
      for (var i = lane; i < count; i += 128) {
        if particles[i].mode == 0 { particles[i].goal = separate(i); }
      }
      storageBarrier();
    }
    for (var i = lane; i < count; i += 128) {
      if particles[i].mode != 0 { continue; }
      var p = particles[i].p;
      if cfg.gap > 0 { p += particles[i].goal; }
      let old = particles[i].previous;
      var q = project(p);
      let depth = length(q - p);
      var displacement = q - old;
      if depth > 0 {
        let n = (q - p) / depth;
        let slip = displacement - n * dot(displacement, n);
        if cfg.friction > 0 && length(slip) > 0 {
          q = project(q - limited(slip, cfg.friction * depth));
        }
        displacement = q - old;
        displacement -= n * dot(displacement,n);
      }
      particles[i].p = q;
      particles[i].velocity = displacement / cfg.h;
    }
    storageBarrier();
    if colors > 0 && cfg.limitedStretch > 0 {
      for (var sweep = 0u; sweep < 2 * colors; sweep++) {
        let batch = ranges[select(2 * colors - 1 - sweep, sweep, sweep < colors)];
        for (var k = batch.x + lane; k < batch.y; k += 128) {
          limitStretch(k);
        }
        storageBarrier();
      }
      if lane == 0 { atomicStore(&fraction, bitcast<u32>(1.0)); }
      workgroupBarrier();
      for (var i = lane; i < count; i += 128) {
        particles[i].p = project(particles[i].p);
      }
      storageBarrier();
      for (var k = lane; k < arrayLength(&springs); k += 128) { safeFraction(k); }
      workgroupBarrier();
      let t = bitcast<f32>(atomicLoad(&fraction));
      storageBarrier();
      for (var i = lane; i < count; i += 128) {
        let p = particles[i];
        particles[i].p = mix(p.previous, p.p, t);
        particles[i].velocity *= select(0.0, t, p.mode == 0);
      }
      storageBarrier();
    }
  }
  if lane == 0 { particles[0].tension = tension; }
}
