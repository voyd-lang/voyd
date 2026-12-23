import Foundation

let args = CommandLine.arguments
if args[1] == "server" {
    try serve()
} else {
    let width = Int(args[2])!
    let height = Int(args[3])!
    let frames = Int(args[4])!
    for i in 0..<frames {
        let start = DispatchTime.now().uptimeNanoseconds
        let pixels = render(width: width, height: height, phase: i % 2)
        let elapsed = DispatchTime.now().uptimeNanoseconds - start
        try Data(pixels).write(to: URL(fileURLWithPath: "\(args[5])/\(i).rgb"))
        print(Double(elapsed) / 1e6)
    }
}
