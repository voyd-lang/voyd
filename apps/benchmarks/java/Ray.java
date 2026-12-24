import java.nio.file.Files;
import java.nio.file.Path;

final class Ray {
    public static void main(String[] args) throws Exception {
        int width = Integer.parseInt(args[1]);
        int height = Integer.parseInt(args[2]);
        int frames = Integer.parseInt(args[3]);
        for (int frame = 0; frame < frames; frame++) {
            long start = System.nanoTime();
            byte[] pixels = render(width, height, frame % 2);
            long elapsed = System.nanoTime() - start;
            Files.write(Path.of(args[4], frame + ".rgb"), pixels);
            System.out.println(elapsed / 1e6);
        }
    }

    record V(double x, double y, double z) {
        V add(V b) { return new V(x + b.x, y + b.y, z + b.z); }
        V scale(double k) { return new V(x * k, y * k, z * k); }
        double dot(V b) { return x * b.x + y * b.y + z * b.z; }
        V unit() { return scale(1 / Math.sqrt(dot(this))); }
    }

    private static final V LEFT = new V(-1.9, -0.1, 1.3);
    private static final V MIDDLE = new V(0.2, 0.25, 2.5);
    private static final V RIGHT = new V(1.8, -0.35, 0.6);
    private static final V LIGHT = new V(-0.48, 0.8, -0.36);
    private static final double MISS = 10000;

    private static double sphere(V origin, V direction, V center, double radius) {
        V offset = origin.add(center.scale(-1));
        double b = offset.dot(direction);
        double discriminant = b * b - offset.dot(offset) + radius * radius;
        if (discriminant < 0) return MISS;
        double t = -b - Math.sqrt(discriminant);
        return t > 0.0001 ? t : MISS;
    }

    private static double nearest(V origin, V direction) {
        double a = sphere(origin, direction, LEFT, 0.9);
        double b = sphere(origin, direction, MIDDLE, 1.25);
        double c = sphere(origin, direction, RIGHT, 0.65);
        return Math.min(a, Math.min(b, c));
    }

    private static V trace(V origin, V direction, int depth) {
        double a = sphere(origin, direction, LEFT, 0.9);
        double b = sphere(origin, direction, MIDDLE, 1.25);
        double c = sphere(origin, direction, RIGHT, 0.65);
        double plane = direction.y < -0.0001 ? (-1 - origin.y) / direction.y : MISS;
        double t = Math.min(plane, Math.min(a, Math.min(b, c)));
        if (t >= MISS) {
            return new V(239, 226, 213).add(new V(-310, -184, 40).scale(direction.y));
        }
        V p = origin.add(direction.scale(t));
        V normal;
        V color;
        if (t == plane) {
            normal = new V(0, 1, 0);
            int tile = (int) Math.floor(p.x) + (int) Math.floor(p.z);
            color = tile % 2 == 0 ? new V(233, 222, 198) : new V(48, 61, 94);
        } else {
            V center = t == a ? LEFT : t == b ? MIDDLE : RIGHT;
            normal = p.add(center.scale(-1)).unit();
            color = t == a ? new V(253, 75, 57) : t == b ? new V(26, 183, 186) : new V(255, 171, 24);
        }
        V start = p.add(normal.scale(0.0001));
        V reflected = direction.add(normal.scale(-2 * direction.dot(normal)));
        boolean lit = nearest(start, LIGHT) == MISS;
        double diffuse = lit ? Math.max(0, normal.dot(LIGHT)) : 0;
        double shine = lit ? Math.max(0, reflected.dot(LIGHT)) : 0;
        for (int i = 0; i < 6; i++) shine *= shine;
        V base = color.scale(0.21 + 0.79 * diffuse).add(new V(255, 255, 255).scale(shine));
        if (depth == 0) return base;
        double weight = t == plane ? 0.18 : 0.32;
        return base.scale(1 - weight).add(trace(start, reflected, depth - 1).scale(weight));
    }

    private static byte channel(double v) {
        return (byte) Math.min(255, Math.max(0, v * 0.25 + 0.5));
    }

    static byte[] render(int width, int height, int phase) {
        byte[] pixels = new byte[width * height * 3];
        V camera = new V(phase * 0.15, 0.45, -5);
        int index = 0;
        for (int row = 0; row < height; row++) {
            for (int col = 0; col < width; col++) {
                V rgb = new V(0, 0, 0);
                for (int sample = 0; sample < 4; sample++) {
                    double x = (col + 0.25 + (sample % 2) * 0.5 - width * 0.5) / height;
                    double y = (height * 0.5 - row - 0.25 - (sample / 2) * 0.5) / height - 0.045;
                    rgb = rgb.add(trace(camera, new V(x, y, 1.25).unit(), 2));
                }
                pixels[index++] = channel(rgb.x);
                pixels[index++] = channel(rgb.y);
                pixels[index++] = channel(rgb.z);
            }
        }
        return pixels;
    }
}
