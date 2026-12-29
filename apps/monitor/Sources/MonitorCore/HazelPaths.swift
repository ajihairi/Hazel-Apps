import Darwin
import Foundation

public func processIsAlive(pid: Int) -> Bool {
    guard pid > 0 else { return false }
    return kill(pid_t(pid), 0) == 0 || errno == EPERM
}

public func processExecutablePath(pid: Int) -> String? {
    guard pid > 0 else { return nil }
    var buffer = [CChar](repeating: 0, count: 4096)
    let length = proc_pidpath(Int32(pid), &buffer, UInt32(buffer.count))
    guard length > 0 else { return nil }
    let bytes = buffer.prefix(Int(length)).map { UInt8(bitPattern: $0) }
    return String(decoding: bytes, as: UTF8.self)
}

public func processArguments(pid: Int) -> [String] {
    guard pid > 0 else { return [] }
    var mib = [CTL_KERN, KERN_PROCARGS2, Int32(pid)]
    var size = 0
    guard sysctl(&mib, u_int(mib.count), nil, &size, nil, 0) == 0, size > 0 else { return [] }
    var buffer = [CChar](repeating: 0, count: size)
    let ok = buffer.withUnsafeMutableBufferPointer { buf -> Bool in
        var len = size
        return sysctl(&mib, u_int(mib.count), buf.baseAddress, &len, nil, 0) == 0
    }
    guard ok else { return [] }

    var argc: Int32 = 0
    buffer.withUnsafeBufferPointer { buf in
        _ = memcpy(&argc, buf.baseAddress, MemoryLayout<Int32>.size)
    }
    let count = Int(argc)
    guard count > 0 else { return [] }

    var result: [String] = []
    var i = MemoryLayout<Int32>.size
    // Skip the executable path up to its NUL terminator.
    while i < buffer.count, buffer[i] != 0 { i += 1 }
    // Skip interleaved NUL padding before the first argument.
    while i < buffer.count, buffer[i] == 0 { i += 1 }
    for _ in 0..<count {
        let start = i
        while i < buffer.count, buffer[i] != 0 { i += 1 }
        result.append(String(decoding: buffer[start..<i].map { UInt8(bitPattern: $0) }, as: UTF8.self))
        i += 1 // skip NUL
    }
    return result
}

/// Pure matcher (testable without spawning processes): does a process, identified
/// by its executable path and argv, belong to the Hazel daemon? Recognizes a
/// compiled `hazel-daemon` binary, or Bun running the daemon entry script.
public func isHazelDaemon(executablePath: String?, arguments: [String]) -> Bool {
    guard let executablePath else { return false }
    let basename = URL(fileURLWithPath: executablePath).lastPathComponent.lowercased()
    if basename == "hazel-daemon" { return true }
    guard basename == "bun" else { return false }
    let argv = arguments.joined(separator: " ")
    return argv.contains("apps/daemon/src/index.ts") || argv.contains("daemon/src/index.ts")
}

/// True when `pid` belongs to the Hazel daemon. Unlike `kill(pid, 0)`, rejects
/// stale/recycled PIDs in `runtime.json` (e.g. an unrelated Bun process).
public func processIsHazelDaemon(pid: Int) -> Bool {
    guard let path = processExecutablePath(pid: pid) else { return false }
    return isHazelDaemon(executablePath: path, arguments: processArguments(pid: pid))
}

public struct HazelRuntime: Codable, Equatable, Sendable {
    public var pid: Int
    public var port: Int
    public var startedAt: Int

    public init(pid: Int, port: Int, startedAt: Int) {
        self.pid = pid
        self.port = port
        self.startedAt = startedAt
    }
}

public struct HazelPaths: Sendable {
    public var configDir: URL

    public init(configDir: URL = URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent(".config/hazel")) {
        self.configDir = configDir
    }

    public var runtimeFile: URL { configDir.appendingPathComponent("runtime.json") }
    public var adminTokenFile: URL { configDir.appendingPathComponent("admin-token") }

    public func readRuntime() throws -> HazelRuntime {
        let data = try Data(contentsOf: runtimeFile)
        return try JSONDecoder().decode(HazelRuntime.self, from: data)
    }

    public func readAdminToken() throws -> String {
        let data = try Data(contentsOf: adminTokenFile)
        return String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
