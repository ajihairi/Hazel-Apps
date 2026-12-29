import { expect, test } from "bun:test";
import { EventHub } from "./event-hub";
import type { OpenCodeAdapter } from "./opencode";
import { SessionMonitor } from "./session-monitor";
import type { PermissionItem, ServerEvent, SessionSummary } from "./types";

function fakeAdapter(sessions: SessionSummary[], permissions: PermissionItem[]): Pick<OpenCodeAdapter, "listSessions" | "listPermissions"> {
  return {
    listSessions: async () => sessions,
    listPermissions: async () => permissions,
  };
}

test("permission events add and clear per-session permission and update status", async () => {
  const hub = new EventHub();
  const seen: ServerEvent[] = [];
  hub.subscribe((e) => seen.push(e));
  const monitor = new SessionMonitor(
    fakeAdapter(
      [{ id: "s1", title: "One", directory: "/one", status: "idle", updatedAt: 10, lastActivity: null }],
      [],
    ),
    hub,
  );
  await monitor.refresh();
  monitor.handleEvent({
    id: "e1",
    type: "permission.asked",
    created: 1,
    data: { id: "perm1", sessionID: "s1", action: "bash", resources: ["rm -rf /tmp/x"], message: "Allow command?" },
  });
  expect(monitor.getPermissions()).toHaveLength(1);
  expect(monitor.getPermissions()[0]?.detail).toBe("rm -rf /tmp/x");
  expect(monitor.getSessions()[0]?.status).toBe("needs_permission");
  monitor.handleEvent({
    id: "e2",
    type: "permission.replied",
    created: 2,
    data: { sessionID: "s1", requestID: "perm1", reply: "once" },
  });
  expect(monitor.getPermissions()).toHaveLength(0);
  expect(monitor.getSessions()[0]?.status).toBe("idle");
  expect(seen.some((e) => e.type === "permissions.updated")).toBe(true);
  expect(seen.some((e) => e.type === "sessions.updated")).toBe(true);
});

test("execution events set running and idle, permission reply rederives running if active", async () => {
  const hub = new EventHub();
  const monitor = new SessionMonitor(
    fakeAdapter(
      [{ id: "s1", title: "One", directory: "/one", status: "idle", updatedAt: 10, lastActivity: null }],
      [],
    ),
    hub,
  );
  await monitor.refresh();
  monitor.handleEvent({ id: "e1", type: "session.execution.started", created: 1, data: { sessionID: "s1" } });
  expect(monitor.getSessions()[0]?.status).toBe("running");
  monitor.handleEvent({
    id: "e2",
    type: "permission.asked",
    created: 2,
    data: { id: "perm1", sessionID: "s1", action: "bash", resources: ["ls"] },
  });
  expect(monitor.getSessions()[0]?.status).toBe("needs_permission");
  monitor.handleEvent({
    id: "e3",
    type: "permission.replied",
    created: 3,
    data: { sessionID: "s1", requestID: "perm1", reply: "always" },
  });
  expect(monitor.getSessions()[0]?.status).toBe("running");
  monitor.handleEvent({ id: "e4", type: "session.execution.succeeded", created: 4, data: { sessionID: "s1" } });
  expect(monitor.getSessions()[0]?.status).toBe("idle");
});

test("refresh loads sessions and permissions and emits both events", async () => {
  const hub = new EventHub();
  const seen: ServerEvent[] = [];
  hub.subscribe((e) => seen.push(e));
  const monitor = new SessionMonitor(
    fakeAdapter(
      [{ id: "s1", title: "One", directory: "/one", status: "idle", updatedAt: 10, lastActivity: null }],
      [{ id: "perm1", sessionId: "s1", sessionTitle: "s1", title: "bash", detail: "ls", createdAt: 1 }],
    ),
    hub,
  );
  await monitor.refresh();
  expect(monitor.getSessions()[0]?.status).toBe("needs_permission");
  expect(monitor.getPermissions()[0]?.sessionTitle).toBe("One");
  expect(seen.map((e) => e.type)).toEqual(["sessions.updated", "permissions.updated"]);
});

test("session agent and model selection events update session metadata", async () => {
  const hub = new EventHub();
  const monitor = new SessionMonitor(
    fakeAdapter(
      [{ id: "s1", title: "One", directory: "/one", status: "idle", updatedAt: 10, lastActivity: null, agent: "build", model: "deepseek-v4.1-flash" }],
      [],
    ),
    hub,
  );
  await monitor.refresh();
  expect(monitor.getSessions()[0]?.agent).toBe("build");
  monitor.handleEvent({ id: "a1", type: "session.agent.selected", created: 20, data: { sessionID: "s1", agent: "plan" } });
  expect(monitor.getSessions()[0]?.agent).toBe("plan");
  monitor.handleEvent({ id: "m1", type: "session.model.selected", created: 21, data: { sessionID: "s1", model: { id: "gpt-5", providerID: "openai" } } });
  expect(monitor.getSessions()[0]?.model).toBe("gpt-5");
});

test("session renamed/created/deleted and duplicate event ids are handled", async () => {
  const hub = new EventHub();
  const monitor = new SessionMonitor(
    fakeAdapter(
      [
        { id: "s1", title: "One", directory: "/one", status: "idle", updatedAt: 10, lastActivity: null },
        { id: "s2", title: "Two", directory: "/two", status: "idle", updatedAt: 20, lastActivity: null },
      ],
      [],
    ),
    hub,
  );
  await monitor.refresh();
  expect(monitor.getSessions().map((s) => s.id)).toEqual(["s2", "s1"]);

  monitor.handleEvent({ id: "r1", type: "session.renamed", created: 30, data: { sessionID: "s1", title: "Renamed" } });
  expect(monitor.getSessions().find((s) => s.id === "s1")?.title).toBe("Renamed");

  monitor.handleEvent({ id: "r1", type: "session.renamed", created: 31, data: { sessionID: "s1", title: "Again" } });
  expect(monitor.getSessions().find((s) => s.id === "s1")?.title).toBe("Renamed");

  monitor.handleEvent({ id: "c1", type: "session.created", created: 40, data: { sessionID: "s3", title: "Three", location: { directory: "/three" } } });
  expect(monitor.getSessions().find((s) => s.id === "s3")?.directory).toBe("/three");

  monitor.handleEvent({ id: "d1", type: "session.deleted", created: 50, data: { sessionID: "s2" } });
  expect(monitor.getSessions().some((s) => s.id === "s2")).toBe(false);
});
