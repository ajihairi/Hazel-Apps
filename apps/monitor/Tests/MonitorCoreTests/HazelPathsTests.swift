import XCTest
@testable import MonitorCore

final class HazelPathsTests: XCTestCase {
    private func makeTempConfigDir() throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("hazel-paths-tests-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        addTeardownBlock {
            try? FileManager.default.removeItem(at: dir)
        }
        return dir
    }

    func testPathsDeriveFromConfigDir() throws {
        let dir = try makeTempConfigDir()
        let paths = HazelPaths(configDir: dir)
        XCTAssertEqual(paths.configDir, dir)
        XCTAssertEqual(paths.runtimeFile, dir.appendingPathComponent("runtime.json"))
        XCTAssertEqual(paths.adminTokenFile, dir.appendingPathComponent("admin-token"))
    }

    func testReadRuntimeAndAdminTokenFromTempConfigDir() throws {
        let dir = try makeTempConfigDir()
        let paths = HazelPaths(configDir: dir)
        let runtimeJSON = #"{"pid":1234,"port":4788,"startedAt":1700000000}"#
        try runtimeJSON.data(using: .utf8)!.write(to: paths.runtimeFile)
        try "admin-secret\n".data(using: .utf8)!.write(to: paths.adminTokenFile)

        let runtime = try paths.readRuntime()
        XCTAssertEqual(runtime, HazelRuntime(pid: 1234, port: 4788, startedAt: 1700000000))
        XCTAssertEqual(try paths.readAdminToken(), "admin-secret")
    }

    func testMissingRuntimeFileThrows() throws {
        let dir = try makeTempConfigDir()
        let paths = HazelPaths(configDir: dir)
        XCTAssertThrowsError(try paths.readRuntime())
    }

    func testMissingAdminTokenFileThrows() throws {
        let dir = try makeTempConfigDir()
        let paths = HazelPaths(configDir: dir)
        XCTAssertThrowsError(try paths.readAdminToken())
    }

    func testIsHazelDaemonMatchesBunRunningEntryScript() {
        XCTAssertTrue(isHazelDaemon(
            executablePath: "/Users/me/.bun/bin/bun",
            arguments: ["bun", "run", "/Users/me/Hazel-Apps/apps/daemon/src/index.ts"]
        ))
    }

    func testIsHazelDaemonMatchesCompiledBinary() {
        XCTAssertTrue(isHazelDaemon(executablePath: "/usr/local/bin/hazel-daemon", arguments: ["hazel-daemon"]))
    }

    func testIsHazelDaemonRejectsRecycledBunRunningUnrelatedScript() {
        XCTAssertFalse(isHazelDaemon(
            executablePath: "/Users/me/.bun/bin/bun",
            arguments: ["bun", "run", "/tmp/other.js"]
        ))
    }

    func testIsHazelDaemonRejectsNonBunProcess() {
        XCTAssertFalse(isHazelDaemon(
            executablePath: "/usr/bin/node",
            arguments: ["node", "apps/daemon/src/index.ts"]
        ))
    }

    func testIsHazelDaemonRejectsMissingExecutablePath() {
        XCTAssertFalse(isHazelDaemon(executablePath: nil, arguments: ["bun", "run", "apps/daemon/src/index.ts"]))
    }
}
