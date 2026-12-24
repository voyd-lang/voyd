import Foundation
import NIOCore
import NIOHTTP1
import NIOPosix

private struct Product: Encodable {
    let id, price, stock: Int
}

private struct Quote: Encodable {
    var items = 0, subtotal = 0, discount = 0, tax = 0, shipping = 0, total = 0
}

private let catalog = (0..<512).map { id in
    Product(id: id, price: 100 + (id * 137) % 4900, stock: 2 + (id * 13) % 23)
}

private func route(_ uri: String) throws -> (HTTPResponseStatus, Data) {
    guard let url = URLComponents(string: uri) else { return (.badRequest, Data()) }
    let parts = url.path.split(separator: "/")
    guard parts.count == 3, parts[0] == "api", let id = Int(parts[2]) else {
        return (.badRequest, Data())
    }
    let encoder = JSONEncoder()
    if parts[1] == "products" {
        guard catalog.indices.contains(id) else {
            return (.notFound, try encoder.encode(Product(id: id, price: 0, stock: 0)))
        }
        return (.ok, try encoder.encode(catalog[id]))
    }
    guard parts[1] == "quotes" else { return (.notFound, Data()) }
    let query = url.queryItems ?? []
    guard let zone = Int(query.first { $0.name == "zone" }?.value ?? ""),
          let member = Bool(query.first { $0.name == "member" }?.value ?? ""),
          (0...4).contains(zone), (0...99999).contains(id) else {
        return (.unprocessableEntity, try encoder.encode(Quote()))
    }
    var q = Quote()
    for line in 0..<12 {
        let product = catalog[(id * 31 + line * 47) % catalog.count]
        let qty = min(product.stock, 1 + (id + line * 3) % 8)
        q.items += qty
        q.subtotal += qty * product.price
    }
    q.discount = member ? q.subtotal / 10 : 0
    q.tax = (q.subtotal - q.discount) * (5 + zone) / 100
    q.shipping = q.subtotal >= 100000 ? 0 : 300 + zone * 100
    q.total = q.subtotal - q.discount + q.tax + q.shipping
    return (.ok, try encoder.encode(q))
}

private final class Handler: ChannelInboundHandler {
    typealias InboundIn = HTTPServerRequestPart
    typealias OutboundOut = HTTPServerResponsePart

    func channelRead(context: ChannelHandlerContext, data: NIOAny) {
        guard case .head(let request) = unwrapInboundIn(data) else { return }
        do {
            let (status, body) = try route(request.uri)
            var headers = HTTPHeaders()
            headers.add(name: "content-type", value: "application/json")
            headers.add(name: "content-length", value: String(body.count))
            let head = HTTPResponseHead(version: request.version, status: status, headers: headers)
            context.write(wrapOutboundOut(.head(head)), promise: nil)
            context.write(wrapOutboundOut(.body(.byteBuffer(ByteBuffer(bytes: body)))), promise: nil)
            context.writeAndFlush(wrapOutboundOut(.end(nil)), promise: nil)
        } catch {
            context.close(promise: nil)
        }
    }
}

func serve() throws {
    let group = MultiThreadedEventLoopGroup(numberOfThreads: 1)
    defer { try? group.syncShutdownGracefully() }
    let channel = try ServerBootstrap(group: group)
        .childChannelOption(ChannelOptions.socketOption(.tcp_nodelay), value: 1)
        .childChannelInitializer { channel in
            channel.pipeline.configureHTTPServerPipeline().flatMap {
                channel.pipeline.addHandler(Handler())
            }
        }
        .bind(host: "127.0.0.1", port: 0).wait()
    print("READY \(channel.localAddress!.port!)")
    fflush(stdout)
    try channel.closeFuture.wait()
}
