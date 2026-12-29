import type { EventHub } from "./event-hub";
import type { OpenCodeAdapter, OpenCodeEvent } from "./opencode";
import type { PermissionItem, SessionStatus, SessionSummary } from "./types";

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function deriveStatus(pendingPermissions: number, isActive: boolean): SessionStatus {
  if (pendingPermissions > 0) return "needs_permission";
  return isActive ? "running" : "idle";
}

export class SessionMonitor {
  private sessions = new Map<string, SessionSummary>();
  private permissions = new Map<string, PermissionItem>();
  private active = new Set<string>();
  private seenEventIds = new Set<string>();

  constructor(
    private readonly adapter: Pick<OpenCodeAdapter, "listSessions" | "listPermissions">,
    private readonly hub: EventHub,
  ) {}

  async refresh(): Promise<void> {
    const [sessions, permissions] = await Promise.all([
      this.adapter.listSessions(),
      this.adapter.listPermissions(),
    ]);

    this.sessions = new Map();
    this.active = new Set();
    for (const session of sessions) {
      this.sessions.set(session.id, { ...session });
      if (session.status === "running") this.active.add(session.id);
    }

    this.permissions = new Map();
    for (const permission of permissions) {
      const title = this.sessions.get(permission.sessionId)?.title;
      this.permissions.set(permission.id, {
        ...permission,
        sessionTitle: title ?? permission.sessionTitle,
      });
    }
    this.syncPermissionStatuses();
    this.emitSessions();
    this.emitPermissions();
  }

  handleEvent(event: OpenCodeEvent): void {
    if (event.id) {
      if (this.seenEventIds.has(event.id)) return;
      this.seenEventIds.add(event.id);
      if (this.seenEventIds.size > 2000) {
        const oldest = this.seenEventIds.values().next().value;
        if (oldest !== undefined) this.seenEventIds.delete(oldest);
      }
    }

    const data = event.data ?? {};
    const sessionID = asString(data.sessionID) ?? asString(data.id);
    if (!sessionID) return;

    switch (event.type) {
      case "session.execution.started": {
        this.active.add(sessionID);
        this.updateSessionStatus(sessionID, deriveStatus(this.pendingFor(sessionID), true));
        break;
      }
      case "session.execution.succeeded":
      case "session.execution.failed":
      case "session.execution.interrupted":
      case "session.idle": {
        this.active.delete(sessionID);
        this.updateSessionStatus(sessionID, deriveStatus(this.pendingFor(sessionID), false));
        break;
      }
      case "session.status": {
        const rawStatus = data.status;
        const statusType =
          typeof rawStatus === "string"
            ? rawStatus
            : rawStatus && typeof rawStatus === "object" && "type" in rawStatus
              ? String((rawStatus as { type?: unknown }).type ?? "")
              : "";
        if (statusType === "busy" || statusType === "running" || statusType === "retry") {
          this.active.add(sessionID);
          this.updateSessionStatus(sessionID, deriveStatus(this.pendingFor(sessionID), true));
        } else if (statusType === "idle") {
          this.active.delete(sessionID);
          this.updateSessionStatus(sessionID, deriveStatus(this.pendingFor(sessionID), false));
        } else {
          this.updateSessionStatus(sessionID, "unknown");
        }
        break;
      }
      case "permission.asked": {
        const id = asString(data.id) ?? asString(data.requestID);
        if (!id) return;
        const resources = Array.isArray(data.resources)
          ? data.resources.filter((r): r is string => typeof r === "string")
          : [];
        const message = asString(data.message);
        const action = asString(data.action);
        const item: PermissionItem = {
          id,
          sessionId: sessionID,
          sessionTitle: this.sessions.get(sessionID)?.title ?? sessionID,
          title: action ?? message ?? "Permission request",
          detail: resources.length > 0 ? resources.join(", ") : message ?? null,
          createdAt: event.created || Date.now(),
        };
        this.permissions.set(id, item);
        this.updateSessionStatus(
          sessionID,
          deriveStatus(this.pendingFor(sessionID), this.active.has(sessionID)),
        );
        this.emitPermissions();
        break;
      }
      case "permission.replied": {
        const requestID = asString(data.requestID) ?? asString(data.id);
        if (requestID) this.permissions.delete(requestID);
        // Also remove by scanning in case the request id arrived under a different key.
        for (const [id, permission] of [...this.permissions]) {
          if (permission.sessionId === sessionID && permission.id === requestID) {
            this.permissions.delete(id);
          }
        }
        this.updateSessionStatus(
          sessionID,
          deriveStatus(this.pendingFor(sessionID), this.active.has(sessionID)),
        );
        this.emitPermissions();
        break;
      }
      case "session.created": {
        const existing = this.sessions.get(sessionID);
        const location = data.location;
        const locationDirectory =
          location && typeof location === "object"
            ? asString((location as Record<string, unknown>).directory)
            : undefined;
        const directory = locationDirectory || asString(data.directory) || existing?.directory || "";
        const time = data.time;
        const timeUpdated =
          time && typeof time === "object" && typeof (time as Record<string, unknown>).updated === "number"
            ? ((time as Record<string, unknown>).updated as number)
            : undefined;
        const updatedAt =
          timeUpdated ??
          (typeof data.updatedAt === "number" ? data.updatedAt : undefined) ??
          event.created ??
          existing?.updatedAt ??
          Date.now();
        const rawModel = data.model;
        const model =
          typeof rawModel === "string"
            ? rawModel
            : rawModel && typeof rawModel === "object" && typeof (rawModel as Record<string, unknown>).id === "string"
              ? String((rawModel as Record<string, unknown>).id)
              : existing?.model ?? null;
        const session: SessionSummary = {
          id: sessionID,
          title: asString(data.title) ?? existing?.title ?? "(untitled)",
          directory,
          status: existing?.status ?? deriveStatus(this.pendingFor(sessionID), this.active.has(sessionID)),
          updatedAt,
          lastActivity: existing?.lastActivity ?? null,
          agent: asString(data.agent) ?? existing?.agent ?? null,
          model,
        };
        this.sessions.set(sessionID, session);
        this.syncPermissionTitles();
        this.emitSessions();
        break;
      }
      case "session.agent.selected": {
        const existing = this.sessions.get(sessionID);
        const agent = asString(data.agent);
        if (existing && agent) {
          this.sessions.set(sessionID, {
            ...existing,
            agent,
            updatedAt: Math.max(existing.updatedAt, event.created || Date.now()),
          });
          this.emitSessions();
        }
        break;
      }
      case "session.model.selected": {
        const existing = this.sessions.get(sessionID);
        const rawModel = data.model;
        const model =
          typeof rawModel === "string"
            ? rawModel
            : rawModel && typeof rawModel === "object" && typeof (rawModel as Record<string, unknown>).id === "string"
              ? String((rawModel as Record<string, unknown>).id)
              : undefined;
        if (existing && model) {
          this.sessions.set(sessionID, {
            ...existing,
            model,
            updatedAt: Math.max(existing.updatedAt, event.created || Date.now()),
          });
          this.emitSessions();
        }
        break;
      }
      case "session.renamed": {
        const existing = this.sessions.get(sessionID);
        const title = asString(data.title) ?? existing?.title ?? "(untitled)";
        if (existing) {
          this.sessions.set(sessionID, {
            ...existing,
            title,
            updatedAt: event.created || existing.updatedAt,
          });
        } else {
          this.sessions.set(sessionID, {
            id: sessionID,
            title,
            directory: asString(data.directory) ?? "",
            status: deriveStatus(this.pendingFor(sessionID), this.active.has(sessionID)),
            updatedAt: event.created || Date.now(),
            lastActivity: null,
          });
        }
        // Attach any pending permissions that arrived before the session existed.
        for (const [id, permission] of this.permissions) {
          if (permission.sessionId === sessionID) {
            this.permissions.set(id, { ...permission, sessionTitle: title });
          }
        }
        this.emitPermissions();
        this.emitSessions();
        break;
      }
      case "session.deleted": {
        this.sessions.delete(sessionID);
        this.active.delete(sessionID);
        for (const [id, permission] of [...this.permissions]) {
          if (permission.sessionId === sessionID) this.permissions.delete(id);
        }
        this.emitSessions();
        this.emitPermissions();
        break;
      }
      default:
        break;
    }
  }

  getSessions(): SessionSummary[] {
    return [...this.sessions.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  getPermissions(): PermissionItem[] {
    return [...this.permissions.values()].sort((a, b) => a.createdAt - b.createdAt);
  }

  setPermissionList(items: PermissionItem[]): void {
    this.permissions = new Map();
    for (const item of items) {
      const title = this.sessions.get(item.sessionId)?.title;
      this.permissions.set(item.id, { ...item, sessionTitle: title ?? item.sessionTitle });
    }
    for (const session of this.sessions.values()) {
      const status = deriveStatus(this.pendingFor(session.id), this.active.has(session.id));
      if (status !== session.status) {
        this.sessions.set(session.id, { ...session, status });
      }
    }
    this.emitPermissions();
    this.emitSessions();
  }

  private pendingFor(sessionId: string): number {
    let count = 0;
    for (const permission of this.permissions.values()) {
      if (permission.sessionId === sessionId) count++;
    }
    return count;
  }

  private syncPermissionStatuses(): void {
    for (const session of this.sessions.values()) {
      const isActive = this.active.has(session.id);
      const status = deriveStatus(this.pendingFor(session.id), isActive);
      if (status !== session.status) {
        this.sessions.set(session.id, { ...session, status });
      }
    }
  }

  private syncPermissionTitles(): void {
    for (const [id, permission] of this.permissions) {
      const title = this.sessions.get(permission.sessionId)?.title;
      if (title && title !== permission.sessionTitle) {
        this.permissions.set(id, { ...permission, sessionTitle: title });
      }
    }
  }

  private updateSessionStatus(sessionId: string, status: SessionStatus): void {
    const existing = this.sessions.get(sessionId);
    if (!existing) {
      this.emitSessions();
      return;
    }
    const updatedAt = Math.max(existing.updatedAt, Date.now());
    if (existing.status !== status || existing.updatedAt !== updatedAt) {
      this.sessions.set(sessionId, { ...existing, status, updatedAt });
    }
    this.emitSessions();
  }

  private emitSessions(): void {
    this.hub.publish({ type: "sessions.updated", sessions: this.getSessions() });
  }

  private emitPermissions(): void {
    this.hub.publish({ type: "permissions.updated", permissions: this.getPermissions() });
  }
}
