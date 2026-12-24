package main

import "math"

type vec struct{ x, y, z float64 }

func (a vec) add(b vec) vec       { return vec{a.x + b.x, a.y + b.y, a.z + b.z} }
func (a vec) scale(k float64) vec { return vec{a.x * k, a.y * k, a.z * k} }
func (a vec) dot(b vec) float64   { return a.x*b.x + a.y*b.y + a.z*b.z }
func (a vec) unit() vec           { return a.scale(1 / math.Sqrt(a.dot(a))) }

var (
	left   = vec{-1.9, -0.1, 1.3}
	middle = vec{0.2, 0.25, 2.5}
	right  = vec{1.8, -0.35, 0.6}
	light  = vec{-0.48, 0.8, -0.36}
)

const miss = 10000.0

func sphere(origin, direction, center vec, radius float64) float64 {
	offset := origin.add(center.scale(-1))
	b := offset.dot(direction)
	discriminant := b*b - offset.dot(offset) + radius*radius
	if discriminant < 0 {
		return miss
	}
	t := -b - math.Sqrt(discriminant)
	if t > 0.0001 {
		return t
	}
	return miss
}

func nearest(origin, direction vec) float64 {
	a := sphere(origin, direction, left, 0.9)
	b := sphere(origin, direction, middle, 1.25)
	c := sphere(origin, direction, right, 0.65)
	return min(a, b, c)
}

func trace(origin, direction vec, depth int) vec {
	a := sphere(origin, direction, left, 0.9)
	b := sphere(origin, direction, middle, 1.25)
	c := sphere(origin, direction, right, 0.65)
	plane := miss
	if direction.y < -0.0001 {
		plane = (-1 - origin.y) / direction.y
	}
	t := min(plane, a, b, c)
	if t >= miss {
		return vec{239, 226, 213}.add(vec{-310, -184, 40}.scale(direction.y))
	}
	p := origin.add(direction.scale(t))
	var normal, color vec
	if t == plane {
		normal = vec{0, 1, 0}
		tile := int(math.Floor(p.x)) + int(math.Floor(p.z))
		color = vec{48, 61, 94}
		if tile%2 == 0 {
			color = vec{233, 222, 198}
		}
	} else {
		var center vec
		switch t {
		case a:
			center, color = left, vec{253, 75, 57}
		case b:
			center, color = middle, vec{26, 183, 186}
		default:
			center, color = right, vec{255, 171, 24}
		}
		normal = p.add(center.scale(-1)).unit()
	}
	start := p.add(normal.scale(0.0001))
	reflected := direction.add(normal.scale(-2 * direction.dot(normal)))
	var diffuse, shine float64
	if nearest(start, light) == miss {
		diffuse = max(0, normal.dot(light))
		shine = max(0, reflected.dot(light))
	}
	for i := 0; i < 6; i++ {
		shine *= shine
	}
	base := color.scale(0.21 + 0.79*diffuse).add(vec{255, 255, 255}.scale(shine))
	if depth == 0 {
		return base
	}
	weight := 0.32
	if t == plane {
		weight = 0.18
	}
	return base.scale(1 - weight).add(trace(start, reflected, depth-1).scale(weight))
}

func channel(v float64) byte { return byte(min(255, max(0, v*0.25+0.5))) }

func render(width, height, phase int) []byte {
	pixels := make([]byte, 0, width*height*3)
	camera := vec{float64(phase) * 0.15, 0.45, -5}
	h := float64(height)
	for row := 0; row < height; row++ {
		for col := 0; col < width; col++ {
			rgb := vec{}
			for sample := 0; sample < 4; sample++ {
				x := (float64(col) + 0.25 + float64(sample%2)*0.5 - float64(width)*0.5) / h
				y := (h*0.5-float64(row)-0.25-float64(sample/2)*0.5)/h - 0.045
				rgb = rgb.add(trace(camera, vec{x, y, 1.25}.unit(), 2))
			}
			pixels = append(pixels, channel(rgb.x), channel(rgb.y), channel(rgb.z))
		}
	}
	return pixels
}
