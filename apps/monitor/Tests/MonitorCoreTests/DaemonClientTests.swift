import XCTest
@testable import MonitorCore

final class StubTransport: HTTPTransport, @unchecked Sendable {
    var requests: [URLRequest] = []
    var responder: (URLRequest) throws -> (Int, Data)

    init(responder: @escaping (URLRequest) throws -> (Int, Data)) {
        self.responder = responder
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        requests.append(request)
        let (code, data) = try responder(request)
        return (data, HTTPURLResponse(url: request.url!, statusCode: code, httpVersion: nil, headerFields: nil)!)
    }
}

final class DaemonClientTests: XCTestCase {
    private let baseURL = URL(string: "http://127.0.0.1:4788")!

    func testAdminClientSendsBearerAndDecodes() async throws {
        let transport = StubTransport { req in
            XCTAssertEqual(req.value(forHTTPHeaderField: "Authorization"), "Bearer admin123")
            if req.url!.path == "/api/admin/status" {
                return (200, #"{"remoteMode":false,"opencodeConnected":true,"port":4788,"remoteURL":"https://mac.tail.ts.net"}"#.data(using: .utf8)!)
            }
            if req.url!.path == "/api/admin/remote-mode" {
                XCTAssertEqual(req.httpMethod, "POST")
                return (200, #"{"remoteMode":true}"#.data(using: .utf8)!)
            }
            return (404, Data())
        }
        let client = DaemonClient(baseURL: baseURL, adminToken: "admin123", transport: transport)
        let status = try await client.status()
        XCTAssertEqual(status.port, 4788)
        XCTAssertEqual(status.remoteURL, "https://mac.tail.ts.net")
        XCTAssertEqual(status.remoteMode, false)
        XCTAssertEqual(status.opencodeConnected, true)
        let enabled = try await client.setRemoteMode(true)
        XCTAssertEqual(enabled, true)
        XCTAssertEqual(transport.requests.count, 2)
    }

    func testSetRemoteModeSendsJSONBody() async throws {
        let transport = StubTransport { req in
            XCTAssertEqual(req.httpMethod, "POST")
            XCTAssertEqual(req.value(forHTTPHeaderField: "Content-Type"), "application/json")
            let body = try JSONSerialization.jsonObject(with: req.httpBody ?? Data()) as? [String: Bool]
            XCTAssertEqual(body?["enabled"], false)
            return (200, #"{"remoteMode":false}"#.data(using: .utf8)!)
        }
        let client = DaemonClient(baseURL: baseURL, adminToken: "admin123", transport: transport)
        let enabled = try await client.setRemoteMode(false)
        XCTAssertEqual(enabled, false)
    }

    func testSessionsDecodesDataWrapper() async throws {
        let transport = StubTransport { req in
            XCTAssertEqual(req.httpMethod, "GET")
            XCTAssertEqual(req.url!.path, "/api/sessions")
            XCTAssertEqual(req.value(forHTTPHeaderField: "Authorization"), "Bearer admin123")
            return (200, #"{"data":[{"id":"s1","title":"Fix bug","directory":"/tmp/proj","status":"running","updatedAt":1700000000,"lastActivity":"editing"},{"id":"s2","title":"Idle one","directory":"/tmp/other","status":"idle","updatedAt":1700000001}]}"#.data(using: .utf8)!)
        }
        let client = DaemonClient(baseURL: baseURL, adminToken: "admin123", transport: transport)
        let sessions = try await client.sessions()
        XCTAssertEqual(sessions.count, 2)
        XCTAssertEqual(sessions[0].id, "s1")
        XCTAssertEqual(sessions[0].title, "Fix bug")
        XCTAssertEqual(sessions[0].directory, "/tmp/proj")
        XCTAssertEqual(sessions[0].status, "running")
        XCTAssertEqual(sessions[0].updatedAt, 1700000000)
        XCTAssertEqual(sessions[0].lastActivity, "editing")
        XCTAssertEqual(sessions[1].lastActivity, nil)
    }

    func testCreatePairingCode() async throws {
        let transport = StubTransport { req in
            XCTAssertEqual(req.httpMethod, "POST")
            XCTAssertEqual(req.url!.path, "/api/admin/pairing-code")
            XCTAssertEqual(req.value(forHTTPHeaderField: "Authorization"), "Bearer admin123")
            XCTAssertEqual(req.value(forHTTPHeaderField: "Content-Type"), "application/json")
            return (200, #"{"code":"ABC-123","expiresAt":1700000600,"url":"https://mac.tail.ts.net/pair?code=ABC-123"}"#.data(using: .utf8)!)
        }
        let client = DaemonClient(baseURL: baseURL, adminToken: "admin123", transport: transport)
        let pairing = try await client.createPairingCode()
        XCTAssertEqual(pairing, PairingCodeResponse(code: "ABC-123", expiresAt: 1700000600, url: "https://mac.tail.ts.net/pair?code=ABC-123"))
    }

    func testRevokeDevicesExpects204() async throws {
        let transport = StubTransport { req in
            XCTAssertEqual(req.httpMethod, "POST")
            XCTAssertEqual(req.url!.path, "/api/admin/revoke-devices")
            XCTAssertEqual(req.value(forHTTPHeaderField: "Authorization"), "Bearer admin123")
            return (204, Data())
        }
        let client = DaemonClient(baseURL: baseURL, adminToken: "admin123", transport: transport)
        try await client.revokeDevices()
        XCTAssertEqual(transport.requests.count, 1)
    }

    func testBadHTTPStatusThrows() async throws {
        let transport = StubTransport { _ in (401, Data()) }
        let client = DaemonClient(baseURL: baseURL, adminToken: "admin123", transport: transport)
        do {
            _ = try await client.status()
            XCTFail("Expected badStatus error")
        } catch let error as DaemonClientError {
            XCTAssertEqual(error, .badStatus(401))
        }
    }

    func testRevokeDevicesWrongStatusThrows() async throws {
        let transport = StubTransport { _ in (200, Data()) }
        let client = DaemonClient(baseURL: baseURL, adminToken: "admin123", transport: transport)
        do {
            try await client.revokeDevices()
            XCTFail("Expected badStatus error")
        } catch let error as DaemonClientError {
            XCTAssertEqual(error, .badStatus(200))
        }
    }

    func testInvalidJSONThrowsDecoding() async throws {
        let transport = StubTransport { _ in (200, Data("not json".utf8)) }
        let client = DaemonClient(baseURL: baseURL, adminToken: "admin123", transport: transport)
        do {
            _ = try await client.status()
            XCTFail("Expected decoding error")
        } catch let error as DaemonClientError {
            XCTAssertEqual(error, .decoding)
        }
    }

    func testServerErrorExtractsMessageFromBody() async throws {
        let transport = StubTransport { _ in (403, #"{"error":"Remote Mode is off"}"#.data(using: .utf8)!) }
        let client = DaemonClient(baseURL: baseURL, adminToken: "admin123", transport: transport)
        do {
            _ = try await client.status()
            XCTFail("Expected serverError")
        } catch let error as DaemonClientError {
            XCTAssertEqual(error, .serverError(403, "Remote Mode is off"))
            XCTAssertEqual(error.errorDescription, "Remote Mode is off")
        }
    }

    func testServerErrorFallsBackToBadStatusWhenBodyEmpty() async throws {
        let transport = StubTransport { _ in (403, Data()) }
        let client = DaemonClient(baseURL: baseURL, adminToken: "admin123", transport: transport)
        do {
            _ = try await client.status()
            XCTFail("Expected badStatus")
        } catch let error as DaemonClientError {
            XCTAssertEqual(error, .badStatus(403))
            XCTAssertEqual(error.errorDescription, "Forbidden: turn on Remote Mode first")
        }
    }

    func testBadStatusLocalizedDescriptions() {
        XCTAssertEqual(DaemonClientError.badStatus(401).errorDescription, "Unauthorized: check the daemon admin token")
        XCTAssertEqual(DaemonClientError.badStatus(404).errorDescription, "Daemon endpoint not found")
        XCTAssertEqual(DaemonClientError.badStatus(500).errorDescription, "Daemon request failed (HTTP 500)")
        XCTAssertEqual(DaemonClientError.invalidResponse.errorDescription, "Daemon returned an invalid HTTP response")
        XCTAssertEqual(DaemonClientError.decoding.errorDescription, "Daemon returned an unexpected response format")
    }
}
