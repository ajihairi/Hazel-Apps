import Foundation

public struct DaemonStatus: Codable, Equatable, Sendable {
    public var remoteMode: Bool
    public var opencodeConnected: Bool
    public var port: Int
    public var remoteURL: String?
    public var pwaURL: String?

    public init(
        remoteMode: Bool,
        opencodeConnected: Bool,
        port: Int,
        remoteURL: String?,
        pwaURL: String? = nil
    ) {
        self.remoteMode = remoteMode
        self.opencodeConnected = opencodeConnected
        self.port = port
        self.remoteURL = remoteURL
        self.pwaURL = pwaURL
    }
}

public enum EpochTime {
    /// Daemon timestamps (`SessionSummary.updatedAt`, `PairingCodeResponse.expiresAt`) are epoch milliseconds.
    public static func date(milliseconds: Int) -> Date {
        Date(timeIntervalSince1970: Double(milliseconds) / 1000)
    }
}

public struct SessionSummary: Codable, Equatable, Identifiable, Sendable {
    public var id: String
    public var title: String
    public var directory: String
    public var status: String // "running" | "idle" | "needs_permission" | "unknown"
    public var updatedAt: Int
    public var lastActivity: String?

    public var updatedDate: Date {
        EpochTime.date(milliseconds: updatedAt)
    }

    public init(id: String, title: String, directory: String, status: String, updatedAt: Int, lastActivity: String?) {
        self.id = id
        self.title = title
        self.directory = directory
        self.status = status
        self.updatedAt = updatedAt
        self.lastActivity = lastActivity
    }
}

public struct PairingCodeResponse: Codable, Equatable, Sendable {
    public var code: String
    public var expiresAt: Int
    public var url: String

    public init(code: String, expiresAt: Int, url: String) {
        self.code = code
        self.expiresAt = expiresAt
        self.url = url
    }
}

public enum DaemonClientError: Error, Equatable, Sendable, LocalizedError {
    case badStatus(Int)
    case serverError(Int, String)
    case invalidResponse
    case decoding

    public var errorDescription: String? {
        switch self {
        case .badStatus(let code):
            return Self.message(forStatus: code)
        case .serverError(_, let message):
            return message
        case .invalidResponse:
            return "Daemon returned an invalid HTTP response"
        case .decoding:
            return "Daemon returned an unexpected response format"
        }
    }

    public static func message(forStatus code: Int) -> String {
        switch code {
        case 401: return "Unauthorized: check the daemon admin token"
        case 403: return "Forbidden: turn on Remote Mode first"
        case 404: return "Daemon endpoint not found"
        default: return "Daemon request failed (HTTP \(code))"
        }
    }
}

public protocol HTTPTransport: Sendable {
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

public struct URLSessionTransport: HTTPTransport {
    public init() {}

    public func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw DaemonClientError.invalidResponse
        }
        return (data, http)
    }
}

public protocol DaemonClientProtocol: Sendable {
    func status() async throws -> DaemonStatus
    func sessions() async throws -> [SessionSummary]
    func setRemoteMode(_ enabled: Bool) async throws -> Bool
    func createPairingCode() async throws -> PairingCodeResponse
    func revokeDevices() async throws -> Void
}

public struct DaemonClient: DaemonClientProtocol, Sendable {
    private let baseURL: URL
    private let adminToken: String
    private let transport: HTTPTransport

    public init(baseURL: URL, adminToken: String, transport: HTTPTransport = URLSessionTransport()) {
        self.baseURL = baseURL
        self.adminToken = adminToken
        self.transport = transport
    }

    public func status() async throws -> DaemonStatus {
        let data = try await send(request(method: "GET", path: "api/admin/status"), expecting: 200)
        return try decode(DaemonStatus.self, from: data)
    }

    public func sessions() async throws -> [SessionSummary] {
        let data = try await send(request(method: "GET", path: "api/sessions"), expecting: 200)
        return try decode(SessionsResponse.self, from: data).data
    }

    public func setRemoteMode(_ enabled: Bool) async throws -> Bool {
        let body = try JSONEncoder().encode(RemoteModeRequest(enabled: enabled))
        let data = try await send(request(method: "POST", path: "api/admin/remote-mode", body: body), expecting: 200)
        return try decode(RemoteModeResponse.self, from: data).remoteMode
    }

    public func createPairingCode() async throws -> PairingCodeResponse {
        let data = try await send(request(method: "POST", path: "api/admin/pairing-code"), expecting: 200)
        return try decode(PairingCodeResponse.self, from: data)
    }

    public func revokeDevices() async throws {
        _ = try await send(request(method: "POST", path: "api/admin/revoke-devices"), expecting: 204)
    }

    private func request(method: String, path: String, body: Data? = nil) -> URLRequest {
        var request = URLRequest(url: baseURL.appendingPathComponent(path))
        request.httpMethod = method
        request.setValue("Bearer \(adminToken)", forHTTPHeaderField: "Authorization")
        if method == "POST" {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = body
        }
        return request
    }

    private func send(_ request: URLRequest, expecting expectedStatus: Int) async throws -> Data {
        let (data, response) = try await transport.send(request)
        guard response.statusCode == expectedStatus else {
            throw Self.error(forStatus: response.statusCode, data: data)
        }
        return data
    }

    private static func error(forStatus code: Int, data: Data) -> DaemonClientError {
        if let message = serverErrorMessage(from: data) {
            return .serverError(code, message)
        }
        return .badStatus(code)
    }

    private static func serverErrorMessage(from data: Data) -> String? {
        struct ServerErrorBody: Decodable {
            let error: String?
        }
        guard let body = try? JSONDecoder().decode(ServerErrorBody.self, from: data),
              let message = body.error, !message.isEmpty else {
            return nil
        }
        return message
    }

    private func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        do {
            return try JSONDecoder().decode(type, from: data)
        } catch {
            throw DaemonClientError.decoding
        }
    }
}

private struct SessionsResponse: Decodable {
    let data: [SessionSummary]
}

private struct RemoteModeRequest: Encodable {
    let enabled: Bool
}

private struct RemoteModeResponse: Decodable {
    let remoteMode: Bool
}
