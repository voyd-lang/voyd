export function render(width, height, phase) {
  const pixels = new Uint8Array(width * height * 3);
  const camera = new Vec(phase * 0.15, 0.45, -5);
  let index = 0;
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      let red = 0,
        green = 0,
        blue = 0;
      for (let sample = 0; sample < 4; sample++) {
        const x = (col + 0.25 + (sample % 2) * 0.5 - width * 0.5) / height;
        const y =
          (height * 0.5 - row - 0.25 - Math.floor(sample / 2) * 0.5) / height -
          0.045;
        const rgb = trace(camera, new Vec(x, y, 1.25).unit(), 2);
        red += rgb.x;
        green += rgb.y;
        blue += rgb.z;
      }
      pixels[index++] = channel(red);
      pixels[index++] = channel(green);
      pixels[index++] = channel(blue);
    }
  }
  return pixels;
}

function channel(value) {
  return Math.min(255, Math.max(0, Math.floor(value * 0.25 + 0.5)));
}

class Vec {
  constructor(x, y, z) {
    this.x = x;
    this.y = y;
    this.z = z;
  }

  dot(v) {
    return this.x * v.x + this.y * v.y + this.z * v.z;
  }

  addScaled(v, k) {
    return new Vec(this.x + v.x * k, this.y + v.y * k, this.z + v.z * k);
  }

  scale(k) {
    return new Vec(this.x * k, this.y * k, this.z * k);
  }

  unit() {
    return this.scale(1 / Math.sqrt(this.dot(this)));
  }
}

const left = {
  center: new Vec(-1.9, -0.1, 1.3),
  radius: 0.9,
  color: new Vec(253, 75, 57),
};
const middle = {
  center: new Vec(0.2, 0.25, 2.5),
  radius: 1.25,
  color: new Vec(26, 183, 186),
};
const right = {
  center: new Vec(1.8, -0.35, 0.6),
  radius: 0.65,
  color: new Vec(255, 171, 24),
};
const light = new Vec(-0.48, 0.8, -0.36);
const up = new Vec(0, 1, 0);
const pale = new Vec(233, 222, 198);
const dark = new Vec(48, 61, 94);
const white = new Vec(255, 255, 255);
const horizon = new Vec(239, 226, 213);
const gradient = new Vec(-310, -184, 40);
const miss = 10000;

function sphere(origin, direction, { center, radius }) {
  const offset = origin.addScaled(center, -1);
  const b = offset.dot(direction);
  const discriminant = b * b - offset.dot(offset) + radius * radius;
  if (discriminant < 0) return miss;
  const t = -b - Math.sqrt(discriminant);
  return t > 0.0001 ? t : miss;
}

function trace(origin, direction, depth) {
  const a = sphere(origin, direction, left);
  const b = sphere(origin, direction, middle);
  const c = sphere(origin, direction, right);
  const plane = direction.y < -0.0001 ? (-1 - origin.y) / direction.y : miss;
  const t = Math.min(plane, a, b, c);
  if (t >= miss) return horizon.addScaled(gradient, direction.y);

  const p = origin.addScaled(direction, t);
  let normal, color;
  if (t === plane) {
    normal = up;
    const tile = Math.floor(p.x) + Math.floor(p.z);
    color = tile % 2 === 0 ? pale : dark;
  } else {
    const hit = t === a ? left : t === b ? middle : right;
    normal = p.addScaled(hit.center, -1).unit();
    color = hit.color;
  }

  const start = p.addScaled(normal, 0.0001);
  const reflected = direction.addScaled(normal, -2 * direction.dot(normal));
  const nearest = Math.min(
    sphere(start, light, left),
    sphere(start, light, middle),
    sphere(start, light, right),
  );
  const lit = nearest === miss;
  const diffuse = lit ? Math.max(0, normal.dot(light)) : 0;
  let shine = lit ? Math.max(0, reflected.dot(light)) : 0;
  for (let i = 0; i < 6; i++) shine *= shine;
  const base = color.scale(0.21 + 0.79 * diffuse).addScaled(white, shine);
  if (depth === 0) return base;
  const weight = t === plane ? 0.18 : 0.32;
  return base
    .scale(1 - weight)
    .addScaled(trace(start, reflected, depth - 1), weight);
}
