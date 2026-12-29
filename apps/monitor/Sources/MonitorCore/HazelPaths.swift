import Darwin
import Foundation

public func processIsAlive(pid: Int) -> Bool {
    guard pid > 0 else { return false }
    return kill(pid_t(pid), 0) == 0 || errno == EPERM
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
