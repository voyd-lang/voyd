use std::{env, fs, path::Path, time::Instant};

fn main() {
    let args: Vec<_> = env::args().collect();
    let width: usize = args[2].parse().unwrap();
    let height = args[3].parse().unwrap();
    let frames: usize = args[4].parse().unwrap();
    let out = Path::new(&args[5]);
    for i in 0..frames {
        let start = Instant::now();
        let pixels = render(width, height, i % 2);
        let elapsed = start.elapsed().as_secs_f64() * 1000.0;
        fs::write(out.join(format!("{i}.rgb")), pixels).unwrap();
        println!("{elapsed}");
    }
}

#[derive(Clone, Copy)]
struct V(f64, f64, f64);

impl V {
    fn add(self, b: V) -> V {
        V(self.0 + b.0, self.1 + b.1, self.2 + b.2)
    }
    fn scale(self, k: f64) -> V {
        V(self.0 * k, self.1 * k, self.2 * k)
    }
    fn dot(self, b: V) -> f64 {
        self.0 * b.0 + self.1 * b.1 + self.2 * b.2
    }
    fn unit(self) -> V {
        self.scale(1.0 / self.dot(self).sqrt())
    }
}

const LEFT: V = V(-1.9, -0.1, 1.3);
const MIDDLE: V = V(0.2, 0.25, 2.5);
const RIGHT: V = V(1.8, -0.35, 0.6);
const LIGHT: V = V(-0.48, 0.8, -0.36);
const MISS: f64 = 10000.0;

fn sphere(origin: V, direction: V, center: V, radius: f64) -> f64 {
    let offset = origin.add(center.scale(-1.0));
    let b = offset.dot(direction);
    let discriminant = b * b - offset.dot(offset) + radius * radius;
    if discriminant < 0.0 {
        return MISS;
    }
    let t = -b - discriminant.sqrt();
    if t > 0.0001 {
        t
    } else {
        MISS
    }
}

fn nearest(origin: V, direction: V) -> f64 {
    let a = sphere(origin, direction, LEFT, 0.9);
    let b = sphere(origin, direction, MIDDLE, 1.25);
    let c = sphere(origin, direction, RIGHT, 0.65);
    a.min(b.min(c))
}

fn trace(origin: V, direction: V, depth: i32) -> V {
    let a = sphere(origin, direction, LEFT, 0.9);
    let b = sphere(origin, direction, MIDDLE, 1.25);
    let c = sphere(origin, direction, RIGHT, 0.65);
    let plane = if direction.1 < -0.0001 {
        (-1.0 - origin.1) / direction.1
    } else {
        MISS
    };
    let t = plane.min(a.min(b.min(c)));
    if t >= MISS {
        return V(239.0, 226.0, 213.0).add(V(-310.0, -184.0, 40.0).scale(direction.1));
    }
    let p = origin.add(direction.scale(t));
    let (normal, color) = if t == plane {
        let tile = p.0.floor() as i32 + p.2.floor() as i32;
        (
            V(0.0, 1.0, 0.0),
            if tile % 2 == 0 {
                V(233.0, 222.0, 198.0)
            } else {
                V(48.0, 61.0, 94.0)
            },
        )
    } else {
        let (center, pigment) = if t == a {
            (LEFT, V(253.0, 75.0, 57.0))
        } else if t == b {
            (MIDDLE, V(26.0, 183.0, 186.0))
        } else {
            (RIGHT, V(255.0, 171.0, 24.0))
        };
        (p.add(center.scale(-1.0)).unit(), pigment)
    };
    let start = p.add(normal.scale(0.0001));
    let reflected = direction.add(normal.scale(-2.0 * direction.dot(normal)));
    let lit = nearest(start, LIGHT) == MISS;
    let diffuse = if lit { normal.dot(LIGHT).max(0.0) } else { 0.0 };
    let mut shine = if lit {
        reflected.dot(LIGHT).max(0.0)
    } else {
        0.0
    };
    for _ in 0..6 {
        shine *= shine;
    }
    let base = color
        .scale(0.21 + 0.79 * diffuse)
        .add(V(255.0, 255.0, 255.0).scale(shine));
    if depth == 0 {
        return base;
    }
    let weight = if t == plane { 0.18 } else { 0.32 };
    base.scale(1.0 - weight)
        .add(trace(start, reflected, depth - 1).scale(weight))
}

fn channel(v: f64) -> u8 {
    (v * 0.25 + 0.5).clamp(0.0, 255.0) as u8
}

fn render(width: usize, height: usize, phase: usize) -> Vec<u8> {
    let mut pixels = Vec::with_capacity(width * height * 3);
    let camera = V(phase as f64 * 0.15, 0.45, -5.0);
    let h = height as f64;
    for row in 0..height {
        for col in 0..width {
            let mut rgb = V(0.0, 0.0, 0.0);
            for sample in 0..4 {
                let x = (col as f64 + 0.25 + (sample % 2) as f64 * 0.5 - width as f64 * 0.5) / h;
                let y = (h * 0.5 - row as f64 - 0.25 - (sample / 2) as f64 * 0.5) / h - 0.045;
                rgb = rgb.add(trace(camera, V(x, y, 1.25).unit(), 2));
            }
            pixels.extend_from_slice(&[channel(rgb.0), channel(rgb.1), channel(rgb.2)]);
        }
    }
    pixels
}
