import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Executors;

final class Server {
    record Product(int id, int price, int stock) {
        String json() {
            return "{\"id\":" + id + ",\"price\":" + price + ",\"stock\":" + stock + "}";
        }
    }

    private static final Product[] catalog = new Product[512];

    public static void main(String[] args) throws IOException {
        for (int id = 0; id < catalog.length; id++) {
            catalog[id] = new Product(id, 100 + (id * 137) % 4900, 2 + (id * 13) % 23);
        }
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 128);
        server.setExecutor(Executors.newSingleThreadExecutor());
        server.createContext("/api/products/", Server::lookup);
        server.createContext("/api/quotes/", Server::quote);
        server.start();
        System.out.println("READY " + server.getAddress().getPort());
    }

    private static int id(HttpExchange exchange) {
        String path = exchange.getRequestURI().getPath();
        return Integer.parseInt(path.substring(exchange.getHttpContext().getPath().length()));
    }

    private static void lookup(HttpExchange exchange) throws IOException {
        int id = id(exchange);
        if (id < 0 || id >= catalog.length) {
            send(exchange, 404, new Product(id, 0, 0).json());
            return;
        }
        send(exchange, 200, catalog[id].json());
    }

    private static void quote(HttpExchange exchange) throws IOException {
        int id = id(exchange);
        int zone = -1;
        boolean member = false;
        for (String field : exchange.getRequestURI().getQuery().split("&")) {
            String[] pair = field.split("=", 2);
            if (pair[0].equals("zone")) zone = Integer.parseInt(pair[1]);
            if (pair[0].equals("member")) member = Boolean.parseBoolean(pair[1]);
        }
        if (zone < 0 || zone > 4 || id < 0 || id > 99999) {
            send(exchange, 422, "{\"items\":0,\"subtotal\":0,\"discount\":0,\"tax\":0,\"shipping\":0,\"total\":0}");
            return;
        }
        int items = 0;
        int subtotal = 0;
        for (int line = 0; line < 12; line++) {
            var product = catalog[(id * 31 + line * 47) % catalog.length];
            int qty = Math.min(product.stock, 1 + (id + line * 3) % 8);
            items += qty;
            subtotal += qty * product.price;
        }
        int discount = member ? subtotal / 10 : 0;
        int tax = (subtotal - discount) * (5 + zone) / 100;
        int shipping = subtotal >= 100000 ? 0 : 300 + zone * 100;
        int total = subtotal - discount + tax + shipping;
        send(exchange, 200, "{\"items\":" + items + ",\"subtotal\":" + subtotal
            + ",\"discount\":" + discount + ",\"tax\":" + tax
            + ",\"shipping\":" + shipping + ",\"total\":" + total + "}");
    }

    private static void send(HttpExchange exchange, int status, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().set("Content-Type", "application/json");
        exchange.sendResponseHeaders(status, bytes.length);
        try (var stream = exchange.getResponseBody()) {
            stream.write(bytes);
        }
    }
}
