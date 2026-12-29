import { expect, test } from "bun:test";
import { createAdapterForTest, normalizeContextUsage, OpenCodeUnavailableError } from "./opencode";

test("normalize sessions sorts by updated and marks active as running", async () => {
  const adapter = createAdapterForTest({
    session: {
      list: async () => ({
        data: [
          { id: "b", time: { created: 1, updated: 20 }, location: { directory: "/b" } },
          { id: "a", title: "Alpha", time: { created: 1, updated: 30 }, location: { directory: "/a" } },
        ],
      }),
      active: async () => ({ b: { type: "running" } }),
    },
  });
  const sessions = await adapter.listSessions();
  expect(sessions.map((s) => [s.id, s.status, s.title])).toEqual([
    ["a", "idle", "Alpha"],
    ["b", "running", "(untitled)"],
  ]);
  expect(sessions[1]?.directory).toBe("/b");
});

test("prompt, permission reply/list, messages, and event subscription delegate correctly", async () => {
  const promptCalls: unknown[] = [];
  const replyCalls: unknown[] = [];
  const adapter = createAdapterForTest({
    session: {
      list: async () => ({ data: [] }),
      active: async () => ({}),
      prompt: async (input) => {
        promptCalls.push(input);
        return { id: "m1", sessionID: input.sessionID, time: { created: 42 } };
      },
    },
    permission: {
      request: {
        list: async () => ({
          data: [{ id: "p1", sessionID: "s1", action: "bash", resources: ["ls"] }],
        }),
      },
      reply: async (input) => {
        replyCalls.push(input);
      },
    },
    message: {
      list: async () => ({ data: [{ id: "msg1", type: "user" }] }),
    },
    event: {
      subscribe: async function* () {
        yield { id: "e1", type: "session.execution.started", created: 10, data: { sessionID: "s1" } };
      },
    },
  });

  const result = await adapter.prompt({ sessionID: "s1", text: "hello", id: "client-1" });
  expect(result).toEqual({ id: "m1", sessionID: "s1", time: { created: 42 } });
  expect(promptCalls).toEqual([{ sessionID: "s1", text: "hello", id: "client-1" }]);

  const files = [{ uri: "file:///tmp/note.txt", name: "note.txt" }];
  await adapter.prompt({ sessionID: "s1", text: "with file", id: "client-2", files });
  expect(promptCalls[1]).toEqual({ sessionID: "s1", text: "with file", id: "client-2", files });

  const permissions = await adapter.listPermissions();
  expect(permissions).toHaveLength(1);
  expect(permissions[0]).toMatchObject({
    id: "p1",
    sessionId: "s1",
    sessionTitle: "s1",
    title: "bash",
    detail: "ls",
  });

  await adapter.replyPermission({ sessionID: "s1", requestID: "p1", decision: "once" });
  expect(replyCalls).toEqual([{ sessionID: "s1", requestID: "p1", decision: "once" }]);

  expect(await adapter.listMessages("s1")).toEqual([{ id: "msg1", type: "user" }]);

  const controller = new AbortController();
  const events = [];
  for await (const event of adapter.subscribe(controller.signal)) {
    events.push(event);
  }
  expect(events).toEqual([
    { id: "e1", type: "session.execution.started", created: 10, data: { sessionID: "s1" } },
  ]);
});

test("normalizeContextUsage computes percent and compaction trigger", () => {
  const usage = normalizeContextUsage("s1", {
    estimatedTotal: 760_000,
    window: { measured: 748_000, limit: 1_000_000, compactionTrigger: 850_000 },
    compacted: false,
    compactionCount: 2,
  });
  expect(usage).toEqual({
    sessionId: "s1",
    used: 760_000,
    limit: 1_000_000,
    percent: 76,
    compactionTrigger: 850_000,
    compactionTriggerPercent: 85,
    compacted: false,
    compactionCount: 2,
  });
  expect(normalizeContextUsage("s1", { window: { limit: 0 } })).toBeNull();
});

test("live adapter throws typed unavailable error when discovery fails", async () => {
  const { Service } = await import("@opencode/client/service");
  const original = Service.discover;
  Service.discover = async () => undefined;
  try {
    const adapter = (await import("./opencode")).createLiveAdapter();
    await expect(adapter.discover()).rejects.toBeInstanceOf(OpenCodeUnavailableError);
    expect(adapter.isConnected()).toBe(false);
  } finally {
    Service.discover = original;
  }
});
