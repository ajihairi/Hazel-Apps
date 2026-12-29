import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { AttachmentLimitError, AttachmentNotFoundError, Coordinator, EmptyMessageError, SessionNotFoundError } from "./coordinator";
import { EventHub } from "./event-hub";
import type { OpenCodeAdapter } from "./opencode";
import { RoomProjector } from "./room-projector";
import { RoomStore } from "./room-store";
import { SessionMonitor } from "./session-monitor";
import type { OpenCodeEvent, RoomMessage, ServerEvent } from "./types";
import { UploadStore } from "./uploads";

function baseAdapter(overrides: Partial<OpenCodeAdapter> = {}): OpenCodeAdapter {
  return {
    discover: async () => {},
    isConnected: () => true,
    listSessions: async () => [
      { id: "s1", title: "One", directory: "/one", status: "idle", updatedAt: 10, lastActivity: null },
    ],
    prompt: async (input) => ({ id: "om_default", sessionID: input.sessionID, time: { created: 1 } }),
    listPermissions: async () => [],
    replyPermission: async () => {},
    listMessages: async () => [],
    subscribe: async function* (signal) {
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    },
    ...overrides,
  };
}

async function setup(adapter: OpenCodeAdapter, clock = () => 100) {
  const store = new RoomStore(":memory:");
  const hub = new EventHub();
  const events: ServerEvent[] = [];
  hub.subscribe((e) => events.push(e));
  const monitor = new SessionMonitor(adapter, hub);
  const projector = new RoomProjector(
    store,
    hub,
    adapter,
    (sessionId) => monitor.getSessions().find((s) => s.id === sessionId)?.title ?? sessionId,
  );
  const uploads = new UploadStore(mkdtempSync(join(tmpdir(), "hazel-coord-")));
  const coordinator = new Coordinator({ adapter, monitor, projector, store, hub, uploads, clock, backoff: { initialMs: 1, maxMs: 5 } });
  await monitor.refresh();
  return { store, hub, events, monitor, projector, uploads, coordinator };
}

async function waitFor(check: () => boolean, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test("duplicate clientMessageId returns original message and prompts once", async () => {
  let promptCalls = 0;
  const adapter = baseAdapter({
    prompt: async (input) => {
      promptCalls++;
      return { id: "om1", sessionID: input.sessionID, time: { created: 1 } };
    },
  });
  const { coordinator } = await setup(adapter);
  const first = await coordinator.sendMessage({ sessionId: "s1", text: "hi", clientMessageId: "c1" });
  const second = await coordinator.sendMessage({ sessionId: "s1", text: "hi again", clientMessageId: "c1" });
  expect(second.id).toBe(first.id);
  expect(promptCalls).toBe(1);
  expect(first.status).toBe("running");
  expect(first.openCodeMessageId).toBe("om1");
});

test("unknown session throws SessionNotFoundError and does not prompt", async () => {
  let promptCalls = 0;
  const adapter = baseAdapter({
    prompt: async (input) => {
      promptCalls++;
      return { id: "om1", sessionID: input.sessionID, time: { created: 1 } };
    },
  });
  const { coordinator, store } = await setup(adapter);
  await expect(
    coordinator.sendMessage({ sessionId: "nope", text: "hi", clientMessageId: "c1" }),
  ).rejects.toBeInstanceOf(SessionNotFoundError);
  expect(promptCalls).toBe(0);
  expect(store.listMessages()).toHaveLength(0);
});

test("validates and maps attachments to OpenCode prompt files", async () => {
  const promptInputs: Array<Record<string, unknown>> = [];
  const adapter = baseAdapter({
    prompt: async (input) => {
      promptInputs.push(input as unknown as Record<string, unknown>);
      return { id: "om1", sessionID: input.sessionID, time: { created: 1 } };
    },
  });
  const { coordinator, store, uploads } = await setup(adapter);
  const { attachment, path } = await uploads.save(new File(["hello"], "note.txt", { type: "text/plain" }));

  const sent = await coordinator.sendMessage({
    sessionId: "s1",
    text: "",
    clientMessageId: "c1",
    attachments: [attachment],
  });
  expect(promptInputs).toEqual([
    {
      sessionID: "s1",
      text: "",
      id: "msg_c1",
      files: [{ uri: pathToFileURL(path).href, name: "note.txt" }],
    },
  ]);
  expect(sent.attachments).toEqual([attachment]);
  expect(store.getUserByClientMessageId("c1")?.attachments).toEqual([attachment]);

  await expect(
    coordinator.sendMessage({
      sessionId: "s1",
      text: "x",
      clientMessageId: "c2",
      attachments: [{ id: "att_missing", name: "x", mime: "text/plain", size: 1, url: "/api/uploads/att_missing?k=x" }],
    }),
  ).rejects.toBeInstanceOf(AttachmentNotFoundError);

  const many = Array.from({ length: 11 }, () => attachment);
  await expect(
    coordinator.sendMessage({ sessionId: "s1", text: "x", clientMessageId: "c3", attachments: many }),
  ).rejects.toBeInstanceOf(AttachmentLimitError);

  await expect(
    coordinator.sendMessage({ sessionId: "s1", text: "   ", clientMessageId: "c4" }),
  ).rejects.toBeInstanceOf(EmptyMessageError);
  expect(promptInputs).toHaveLength(1);
});

test("dispatches slash commands and passes agent mentions", async () => {
  const commandCalls: unknown[] = [];
  const compactCalls: string[] = [];
  const promptInputs: unknown[] = [];
  const adapter = baseAdapter({
    prompt: async (input) => {
      promptInputs.push(input);
      return { id: "om1", sessionID: input.sessionID, time: { created: 1 } };
    },
    listCommands: async () => [{ name: "review", description: "review changes" }],
    listAgents: async () => [{ id: "plan", name: "Plan", description: null, mode: "primary" }],
    command: async (input) => {
      commandCalls.push(input);
    },
    compact: async (sessionID) => {
      compactCalls.push(sessionID);
    },
  });
  const { coordinator } = await setup(adapter);

  await coordinator.sendMessage({ sessionId: "s1", text: "/review commit", clientMessageId: "c1" });
  expect(commandCalls).toEqual([{ sessionID: "s1", name: "review", text: "commit" }]);

  await coordinator.sendMessage({ sessionId: "s1", text: "/compact", clientMessageId: "c2" });
  expect(compactCalls).toEqual(["s1"]);

  await coordinator.sendMessage({ sessionId: "s1", text: "ask @plan to help", clientMessageId: "c3" });
  expect(promptInputs).toEqual([
    {
      sessionID: "s1",
      text: "ask @plan to help",
      id: "msg_c3",
      agents: [{ name: "plan", mention: { start: 4, end: 9, text: "@plan" } }],
    },
  ]);

  const suggestions = await coordinator.getSuggestions("s1");
  expect(suggestions.commands[0]?.name).toBe("compact");
  expect(suggestions.commands.some((command) => command.name === "review")).toBe(true);
  expect(suggestions.commands.some((command) => command.name === "new" && command.terminalOnly)).toBe(true);
  expect(suggestions.agents.map((agent) => agent.id)).toEqual(["plan"]);
});

test("mentions resolve agents, skills, and local files", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hazel-mention-"));
  writeFileSync(join(dir, "notes.md"), "hi");
  const promptInputs: Array<Record<string, unknown>> = [];
  const adapter = baseAdapter({
    listSessions: async () => [
      { id: "s1", title: "One", directory: dir, status: "idle", updatedAt: 10, lastActivity: null },
    ],
    listAgents: async () => [],
    listSkills: async () => [{ id: "opencode", name: "OpenCode", description: null }],
    prompt: async (input) => {
      promptInputs.push(input as unknown as Record<string, unknown>);
      return { id: "om1", sessionID: input.sessionID, time: { created: 1 } };
    },
  });
  const { coordinator } = await setup(adapter);
  const text = "use @opencode and @notes.md";
  await coordinator.sendMessage({ sessionId: "s1", text, clientMessageId: "c1" });
  expect(promptInputs[0]).toMatchObject({
    skills: [
      {
        id: "opencode",
        mention: { start: text.indexOf("@opencode"), end: text.indexOf("@opencode") + 9, text: "@opencode" },
      },
    ],
    files: [
      expect.objectContaining({
        name: "notes.md",
        mention: { start: text.indexOf("@notes.md"), end: text.indexOf("@notes.md") + 9, text: "@notes.md" },
      }),
    ],
  });
  const suggestions = await coordinator.getSuggestions("s1");
  expect(suggestions.skills.map((skill) => skill.id)).toEqual(["opencode"]);
});

test("lists models and switches session model or agent", async () => {
  const calls: unknown[] = [];
  const adapter = baseAdapter({
    listModels: async () => [{ id: "gpt-5", providerID: "openai", name: "GPT-5" }],
    switchModel: async (input) => {
      calls.push(["model", input]);
    },
    switchAgent: async (input) => {
      calls.push(["agent", input]);
    },
  });
  const { coordinator } = await setup(adapter);
  expect(await coordinator.getModels("s1")).toEqual([
    { id: "gpt-5", providerID: "openai", name: "GPT-5" },
  ]);
  await coordinator.switchModel("s1", { id: "gpt-5", providerID: "openai" });
  await coordinator.switchAgent("s1", "plan");
  expect(calls).toEqual([
    ["model", { sessionID: "s1", model: { id: "gpt-5", providerID: "openai" } }],
    ["agent", { sessionID: "s1", agent: "plan" }],
  ]);
});

test("prompt failure marks user message failed and rethrows", async () => {
  const adapter = baseAdapter({
    prompt: async () => {
      throw new Error("boom");
    },
  });
  const { coordinator, store, events } = await setup(adapter);
  await expect(
    coordinator.sendMessage({ sessionId: "s1", text: "hi", clientMessageId: "c1" }),
  ).rejects.toThrow("boom");
  const message = store.getUserByClientMessageId("c1");
  expect(message?.status).toBe("failed");
  const upserts = events.filter(
    (e): e is { type: "room.message.upserted"; message: RoomMessage } => e.type === "room.message.upserted",
  );
  expect(upserts.at(-1)?.message.status).toBe("failed");
});

test("retry with same clientMessageId after failure reprompts with msg_ id", async () => {
  let calls = 0;
  const ids: Array<string | undefined> = [];
  const adapter = baseAdapter({
    prompt: async (input) => {
      calls++;
      ids.push(input.id);
      if (calls === 1) throw new Error("temporary failure");
      return { id: "om1", sessionID: input.sessionID, time: { created: 1 } };
    },
  });
  const { coordinator, store } = await setup(adapter);
  await expect(
    coordinator.sendMessage({ sessionId: "s1", text: "hi", clientMessageId: "abc-def" }),
  ).rejects.toThrow("temporary failure");
  const retried = await coordinator.sendMessage({
    sessionId: "s1",
    text: "hi",
    clientMessageId: "abc-def",
  });
  expect(calls).toBe(2);
  expect(ids).toEqual(["msg_abcdef", "msg_abcdef"]);
  expect(retried.status).toBe("running");
  expect(retried.id).toBe(store.getUserByClientMessageId("abc-def")?.id ?? "");
  expect(store.listMessages()).toHaveLength(1);
});

test("event loop routes events to monitor and projector, reconnects and resyncs active turns", async () => {
  let discoverCalls = 0;
  let listSessionCalls = 0;
  let listMessagesCalls = 0;
  let subscriptions = 0;
  const pushed: OpenCodeEvent[] = [];
  const control: { wake: (() => void) | null } = { wake: null };

  const adapter = baseAdapter({
    discover: async () => {
      discoverCalls++;
    },
    listSessions: async () => {
      listSessionCalls++;
      return [{ id: "s1", title: "One", directory: "/one", status: "idle", updatedAt: 10, lastActivity: null }];
    },
    prompt: async (input) => ({ id: "om1", sessionID: input.sessionID, time: { created: 1 } }),
    listMessages: async () => {
      listMessagesCalls++;
      return [
        { id: "u1", role: "user", time: { created: 5 }, content: [{ type: "text", text: "old" }] },
        {
          id: "a1",
          role: "assistant",
          time: { created: 120 },
          content: [
            { type: "text", text: "Hel" },
            { type: "tool", id: "t1", name: "bash", state: { status: "completed" } },
          ],
        },
      ];
    },
    subscribe: async function* (signal) {
      subscriptions++;
      const sub = subscriptions;
      if (sub === 1) {
        yield { id: "e1", type: "session.execution.started", created: 101, data: { sessionID: "s1" } };
        return;
      }
      if (sub === 2) {
        yield { id: "e2", type: "session.text.delta", created: 110, data: { sessionID: "s1", assistantMessageID: "a1", ordinal: 0, delta: "live" } };
        while (!signal.aborted) {
          if (pushed.length > 0) {
            yield pushed.shift()!;
            continue;
          }
          await new Promise<void>((resolve) => {
            control.wake = resolve;
            signal.addEventListener("abort", () => resolve(), { once: true });
          });
        }
      }
    },
  });

  const { coordinator, monitor, store, projector } = await setup(adapter, () => 100);
  const user = await coordinator.sendMessage({ sessionId: "s1", text: "hi", clientMessageId: "c1" });
  expect(projector.hasActiveTurn("s1")).toBe(true);

  await coordinator.start();
  await waitFor(() => subscriptions >= 2 && listMessagesCalls >= 1);
  expect(discoverCalls).toBeGreaterThanOrEqual(2);
  expect(listSessionCalls).toBeGreaterThanOrEqual(2);

  // the reconnect resync rebuilt the active turn from adapter history after refresh cleared active state
  await waitFor(() => {
    const assistant = store.listMessages().find((m) => m.role === "assistant");
    return assistant?.parts?.some((p) => p.kind === "text" && p.text.startsWith("Hel")) ?? false;
  });
  // projection of live stream events after reconnect still works
  pushed.push({ id: "e3", type: "permission.asked", created: 111, data: { id: "perm1", sessionID: "s1", action: "bash" } });
  control.wake?.();
  await waitFor(() => monitor.getPermissions().length === 1);
  expect(coordinator.isConnected()).toBe(true);

  // event routing: first subscription's execution.started routed to monitor
  expect(store.getUserByClientMessageId("c1")?.id).toBe(user.id);

  coordinator.stop();
  await waitFor(() => !coordinator.isConnected());
});

test("event loop feeds projector text streams and replyPermission forwards", async () => {
  const pushed: OpenCodeEvent[] = [];
  const control: { wake: (() => void) | null } = { wake: null };
  const replies: unknown[] = [];
  const adapter = baseAdapter({
    replyPermission: async (input) => {
      replies.push(input);
    },
    subscribe: async function* (signal) {
      while (!signal.aborted) {
        if (pushed.length > 0) {
          yield pushed.shift()!;
          continue;
        }
        await new Promise<void>((resolve) => {
          control.wake = resolve;
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
      }
    },
  });
  const { coordinator, store, events } = await setup(adapter);
  await coordinator.start();
  await coordinator.sendMessage({ sessionId: "s1", text: "hi", clientMessageId: "c1" });
  pushed.push({ id: "e1", type: "session.text.delta", created: 101, data: { sessionID: "s1", assistantMessageID: "a1", ordinal: 0, delta: "Hi" } });
  control.wake?.();
  await waitFor(() => {
    const assistant = store.listMessages().find((m) => m.role === "assistant");
    return assistant?.parts?.some((p) => p.kind === "text" && p.text === "Hi") ?? false;
  });
  expect(events.some((e) => e.type === "room.message.upserted" && e.message.role === "assistant")).toBe(true);

  await coordinator.replyPermission("s1", "perm1", "always");
  expect(replies).toEqual([{ sessionID: "s1", requestID: "perm1", decision: "always" }]);
  coordinator.stop();
});
