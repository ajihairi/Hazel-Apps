import { expect, test } from "bun:test";
import { EventHub } from "./event-hub";
import { RoomProjector } from "./room-projector";
import { RoomStore } from "./room-store";
import type { OpenCodeAdapter } from "./opencode";
import type { ServerEvent } from "./types";

function fakeMessages(messages: Array<Record<string, unknown>>): Pick<OpenCodeAdapter, "listMessages"> {
  return {
    listMessages: async () => messages,
  };
}

function setup(messages: Array<Record<string, unknown>> = [], title = "One") {
  const store = new RoomStore(":memory:");
  const hub = new EventHub();
  const events: ServerEvent[] = [];
  hub.subscribe((e) => events.push(e));
  const projector = new RoomProjector(store, hub, fakeMessages(messages), () => title);
  return { store, hub, events, projector };
}

test("groups multiple assistant messages and tool activity into one turn, ignores duplicates", () => {
  const { store, projector } = setup();
  const user = store.createUserMessage({ clientMessageId: "c1", sessionId: "s1", sessionTitle: "One", text: "fix bug", openCodeMessageId: "u1", createdAt: 10 });
  projector.registerPrompt({ userMessageId: user.id, sessionId: "s1", openCodeMessageId: "u1", startedAt: 10 });
  projector.handleEvent({ id: "e1", type: "session.text.delta", created: 11, data: { sessionID: "s1", assistantMessageID: "a1", ordinal: 0, delta: "Hel" } });
  projector.handleEvent({ id: "e1", type: "session.text.delta", created: 11, data: { sessionID: "s1", assistantMessageID: "a1", ordinal: 0, delta: "Hel" } });
  projector.handleEvent({ id: "e2", type: "session.tool.input.started", created: 12, data: { sessionID: "s1", assistantMessageID: "a1", id: "t1", name: "bash" } });
  projector.handleEvent({ id: "e3", type: "session.tool.success", created: 13, data: { sessionID: "s1", assistantMessageID: "a1", id: "t1", content: [], executed: true } });
  projector.handleEvent({ id: "e4", type: "session.text.delta", created: 14, data: { sessionID: "s1", assistantMessageID: "a2", ordinal: 0, delta: "Done" } });
  projector.handleEvent({ id: "e5", type: "session.execution.succeeded", created: 15, data: { sessionID: "s1" } });
  const assistant = projector.listMessages().find((m) => m.role === "assistant");
  expect(assistant?.status).toBe("completed");
  expect(assistant?.parts?.map((p) => (p.kind === "text" ? p.text : `${p.name}:${p.state}`))).toEqual(["Hel", "bash:completed", "Done"]);
  expect(store.listMessages().find((m) => m.id === user.id)?.status).toBe("completed");
  expect(projector.hasActiveTurn("s1")).toBe(false);
});

test("overlapping prompts do not swallow each other's assistant text", () => {
  const { store, projector } = setup();
  const first = store.createUserMessage({ clientMessageId: "c1", sessionId: "s1", sessionTitle: "One", text: "first", openCodeMessageId: "u1", createdAt: 10 });
  const second = store.createUserMessage({ clientMessageId: "c2", sessionId: "s1", sessionTitle: "One", text: "second", openCodeMessageId: "u2", createdAt: 20 });
  projector.registerPrompt({ userMessageId: first.id, sessionId: "s1", openCodeMessageId: "u1", startedAt: 10 });
  projector.registerPrompt({ userMessageId: second.id, sessionId: "s1", openCodeMessageId: "u2", startedAt: 20 });

  projector.handleEvent({ id: "e1", type: "session.tool.input.started", created: 11, data: { sessionID: "s1", assistantMessageID: "a1", id: "t1", name: "shell" } });
  projector.handleEvent({ id: "e2", type: "session.text.delta", created: 12, data: { sessionID: "s1", assistantMessageID: "a1", ordinal: 0, delta: "old reply" } });
  projector.handleEvent({ id: "e3", type: "session.execution.interrupted", created: 13, data: { sessionID: "s1" } });
  projector.handleEvent({ id: "e4", type: "session.text.delta", created: 21, data: { sessionID: "s1", assistantMessageID: "a2", ordinal: 0, delta: "new reply" } });
  projector.handleEvent({ id: "e5", type: "session.execution.succeeded", created: 22, data: { sessionID: "s1" } });

  const assistants = projector.listMessages().filter((m) => m.role === "assistant");
  expect(assistants).toHaveLength(2);
  expect(assistants[0]?.parts?.some((p) => p.kind === "text" && p.text === "old reply")).toBe(true);
  expect(assistants[1]?.parts?.some((p) => p.kind === "text" && p.text === "new reply")).toBe(true);
  expect(assistants[1]?.status).toBe("completed");
  expect(store.listMessages().find((m) => m.id === second.id)?.status).toBe("completed");
});

test("text ended replaces delta text, tool failure sets failed, reasoning events ignored", () => {
  const { store, projector } = setup();
  const user = store.createUserMessage({ clientMessageId: "c1", sessionId: "s1", sessionTitle: "One", text: "run", openCodeMessageId: null, createdAt: 10 });
  projector.registerPrompt({ userMessageId: user.id, sessionId: "s1", openCodeMessageId: null, startedAt: 10 });
  projector.handleEvent({ id: "r1", type: "session.reasoning.delta", created: 11, data: { sessionID: "s1", assistantMessageID: "a1", delta: "thinking" } });
  expect(projector.listMessages().filter((m) => m.role === "assistant")).toHaveLength(0);

  projector.handleEvent({ id: "e1", type: "session.text.delta", created: 12, data: { sessionID: "s1", assistantMessageID: "a1", ordinal: 0, delta: "partial" } });
  projector.handleEvent({ id: "e2", type: "session.text.ended", created: 13, data: { sessionID: "s1", assistantMessageID: "a1", ordinal: 0, text: "final" } });
  projector.handleEvent({ id: "e3", type: "session.tool.input.started", created: 14, data: { sessionID: "s1", assistantMessageID: "a1", id: "t1", name: "bash" } });
  projector.handleEvent({ id: "e4", type: "session.tool.failed", created: 15, data: { sessionID: "s1", assistantMessageID: "a1", id: "t1" } });
  projector.handleEvent({ id: "e5", type: "session.execution.failed", created: 16, data: { sessionID: "s1" } });

  const assistant = projector.listMessages().find((m) => m.role === "assistant");
  expect(assistant?.status).toBe("failed");
  expect(assistant?.parts?.map((p) => (p.kind === "text" ? p.text : `${p.name}:${p.label}:${p.state}`))).toEqual(["final", "bash:bash:failed"]);
  expect(projector.hasActiveTurn("s1")).toBe(false);
  expect(JSON.stringify(assistant?.parts)).not.toContain("thinking");
});

test("events for sessions without active turn are ignored, interrupted marks failed", () => {
  const { store, events, projector } = setup();
  const user = store.createUserMessage({ clientMessageId: "c1", sessionId: "s1", sessionTitle: "One", text: "hi", openCodeMessageId: null, createdAt: 10 });
  projector.registerPrompt({ userMessageId: user.id, sessionId: "s1", openCodeMessageId: null, startedAt: 10 });

  projector.handleEvent({ id: "x1", type: "session.text.delta", created: 11, data: { sessionID: "s2", assistantMessageID: "a1", ordinal: 0, delta: "nope" } });
  expect(projector.listMessages().filter((m) => m.role === "assistant")).toHaveLength(0);

  projector.handleEvent({ id: "x2", type: "session.execution.interrupted", created: 12, data: { sessionID: "s1" } });
  const assistant = projector.listMessages().find((m) => m.role === "assistant");
  expect(assistant?.status).toBe("failed");
  expect(projector.hasActiveTurn("s1")).toBe(false);
  expect(events.some((e) => e.type === "room.message.upserted")).toBe(true);
});

test("resync rebuilds active turn parts on SSE reconnect", async () => {
  const messages = [
    { id: "u1", role: "user", time: { created: 5 }, content: [{ type: "text", text: "old" }] },
    { id: "a0", role: "assistant", time: { created: 8 }, content: [{ type: "text", text: "old reply" }] },
    { id: "u2", role: "user", time: { created: 10 }, content: [{ type: "text", text: "fix bug" }] },
    {
      id: "a1",
      role: "assistant",
      time: { created: 12 },
      content: [
        { type: "reasoning", text: "secret thoughts" },
        { type: "text", text: "Hel" },
        { type: "tool", id: "t1", name: "bash", state: { status: "completed", output: "raw output" } },
      ],
    },
    {
      id: "a2",
      role: "assistant",
      time: { created: 14 },
      content: [
        { type: "text", text: "Done" },
        { type: "tool", id: "t2", name: "read", state: { status: "error" } },
        { type: "tool", id: "t3", name: "edit", state: { status: "streaming" } },
      ],
    },
    { id: "u3", role: "user", time: { created: 16 }, content: [{ type: "text", text: "next" }] },
    { id: "a3", role: "assistant", time: { created: 17 }, content: [{ type: "text", text: "future" }] },
  ];
  const { store, projector } = setup(messages);
  const user = store.createUserMessage({ clientMessageId: "c1", sessionId: "s1", sessionTitle: "One", text: "fix bug", openCodeMessageId: "u2", createdAt: 10 });
  projector.registerPrompt({ userMessageId: user.id, sessionId: "s1", openCodeMessageId: "u2", startedAt: 10 });

  await projector.resyncActiveTurn("s1");
  const assistant = projector.listMessages().find((m) => m.role === "assistant");
  expect(assistant?.parts?.map((p) => (p.kind === "text" ? p.text : `${p.name}:${p.state}`))).toEqual([
    "Hel",
    "bash:completed",
    "Done",
    "read:failed",
    "edit:running",
  ]);
  expect(JSON.stringify(assistant?.parts)).not.toContain("raw output");
  expect(JSON.stringify(assistant?.parts)).not.toContain("secret thoughts");
  expect(projector.hasActiveTurn("s1")).toBe(true);
  expect(projector.activeSessionIds()).toEqual(["s1"]);

  await projector.resyncActiveTurn("unknown");
  expect(store.listMessages()).toHaveLength(2);
});
