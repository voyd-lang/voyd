import Foundation

private struct V {
    let x, y, z: Double
    init(_ x: Double, _ y: Double, _ z: Double) { self.x = x; self.y = y; self.z = z }
    func add(_ b: V) -> V { V(x + b.x, y + b.y, z + b.z) }
    func scale(_ k: Double) -> V { V(x * k, y * k, z * k) }
    func dot(_ b: V) -> Double { x * b.x + y * b.y + z * b.z }
    func unit() -> V { scale(1 / dot(self).squareRoot()) }
}

private let left = V(-1.9, -0.1, 1.3)
private let middle = V(0.2, 0.25, 2.5)
private let right = V(1.8, -0.35, 0.6)
private let light = V(-0.48, 0.8, -0.36)
private let miss = 10000.0

private func sphere(_ origin: V, _ direction: V, _ center: V, _ radius: Double) -> Double {
    let offset = origin.add(center.scale(-1))
    let b = offset.dot(direction)
    let discriminant = b * b - offset.dot(offset) + radius * radius
    if discriminant < 0 { return miss }
    let t = -b - discriminant.squareRoot()
    return t > 0.0001 ? t : miss
}

private func nearest(_ origin: V, _ direction: V) -> Double {
    let a = sphere(origin, direction, left, 0.9)
    let b = sphere(origin, direction, middle, 1.25)
    let c = sphere(origin, direction, right, 0.65)
    return min(a, b, c)
}

private func trace(_ origin: V, _ direction: V, _ depth: Int) -> V {
    let a = sphere(origin, direction, left, 0.9)
    let b = sphere(origin, direction, middle, 1.25)
    let c = sphere(origin, direction, right, 0.65)
    let plane = direction.y < -0.0001 ? (-1 - origin.y) / direction.y : miss
    let t = min(plane, a, b, c)
    if t >= miss {
        return V(239, 226, 213).add(V(-310, -184, 40).scale(direction.y))
    }
    let p = origin.add(direction.scale(t))
    let normal: V
    let color: V
    if t == plane {
        normal = V(0, 1, 0)
        let tile = Int(floor(p.x)) + Int(floor(p.z))
        color = tile % 2 == 0 ? V(233, 222, 198) : V(48, 61, 94)
    } else {
        let center = t == a ? left : t == b ? middle : right
        normal = p.add(center.scale(-1)).unit()
        color = t == a ? V(253, 75, 57) : t == b ? V(26, 183, 186) : V(255, 171, 24)
    }
    let start = p.add(normal.scale(0.0001))
    let reflected = direction.add(normal.scale(-2 * direction.dot(normal)))
    let lit = nearest(start, light) == miss
    let diffuse = lit ? max(0, normal.dot(light)) : 0
    var shine = lit ? max(0, reflected.dot(light)) : 0
    for _ in 0..<6 { shine *= shine }
    let base = color.scale(0.21 + 0.79 * diffuse).add(V(255, 255, 255).scale(shine))
    if depth == 0 { return base }
    let weight = t == plane ? 0.18 : 0.32
    return base.scale(1 - weight).add(trace(start, reflected, depth - 1).scale(weight))
}

private func channel(_ value: Double) -> UInt8 {
    UInt8(clamping: Int(value * 0.25 + 0.5))
}

func render(width: Int, height: Int, phase: Int) -> [UInt8] {
    var pixels = [UInt8]()
    pixels.reserveCapacity(width * height * 3)
    let camera = V(Double(phase) * 0.15, 0.45, -5)
    let h = Double(height)
    for row in 0..<height {
        for col in 0..<width {
            var rgb = V(0, 0, 0)
            for sample in 0..<4 {
                let x = (Double(col) + 0.25 + Double(sample % 2) * 0.5 - Double(width) * 0.5) / h
                let y = (h * 0.5 - Double(row) - 0.25 - Double(sample / 2) * 0.5) / h - 0.045
                rgb = rgb.add(trace(camera, V(x, y, 1.25).unit(), 2))
            }
            pixels.append(channel(rgb.x))
            pixels.append(channel(rgb.y))
            pixels.append(channel(rgb.z))
        }
    }
    return pixels
}
