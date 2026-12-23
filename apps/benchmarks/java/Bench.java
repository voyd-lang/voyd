import java.nio.file.Files;
import java.nio.file.Path;

public class Bench {
    public static void main(String[] args) throws Exception {
        if (args[0].equals("server")) {
            Server.serve();
            return;
        }
        int width = Integer.parseInt(args[1]);
        int height = Integer.parseInt(args[2]);
        int frames = Integer.parseInt(args[3]);
        for (int frame = 0; frame < frames; frame++) {
            long start = System.nanoTime();
            byte[] pixels = Ray.render(width, height, frame % 2);
            long elapsed = System.nanoTime() - start;
            Files.write(Path.of(args[4], frame + ".rgb"), pixels);
            System.out.println(elapsed / 1e6);
        }
    }
}
