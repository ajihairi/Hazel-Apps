import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RoomStore } from "./room-store";

test("persists user and assistant messages and enforces unique clientMessageId", () => {
  const db = join(mkdtempSync(join(tmpdir(), "hazel-store-")), "nested", "room.sqlite");
  const store = new RoomStore(db);
  const user = store.createUserMessage({ clientMessageId: "c1", sessionId: "s1", sessionTitle: "One", text: "hi", openCodeMessageId: "om1", createdAt: 10 });
  expect(store.getUserByClientMessageId("c1")?.id).toBe(user.id);
  expect(store.getUserByClientMessageId("missing")).toBeNull();
  expect(() =>
    store.createUserMessage({ clientMessageId: "c1", sessionId: "s1", sessionTitle: "One", text: "again", openCodeMessageId: null, createdAt: 11 }),
  ).toThrow();
  const assistant = store.createAssistantMessage({ sessionId: "s1", sessionTitle: "One", createdAt: 12 });
  store.updateMessage(assistant.id, { status: "running", parts: [{ kind: "text", id: "p1", text: "hel" }] });
  store.close();

  const reopened = new RoomStore(db);
  expect(reopened.listMessages().map((m) => [m.role, m.status])).toEqual([
    ["user", "queued"],
    ["assistant", "running"],
  ]);
  expect(reopened.getMessage(assistant.id)?.parts?.[0]).toEqual({ kind: "text", id: "p1", text: "hel" });
  reopened.close();
});

test("persists attachments and orders messages by createdAt then insertion", () => {
  const store = new RoomStore(":memory:");
  const attachments = [
    { id: "att_1", name: "a.png", mime: "image/png", size: 3, url: "/api/uploads/att_1?k=secret" },
  ];
  const first = store.createUserMessage({
    clientMessageId: "c2",
    sessionId: "s1",
    sessionTitle: "One",
    text: "look",
    openCodeMessageId: null,
    createdAt: 20,
    attachments,
  });
  const second = store.createUserMessage({
    clientMessageId: "c1",
    sessionId: "s1",
    sessionTitle: "One",
    text: "early",
    openCodeMessageId: null,
    createdAt: 5,
  });
  const tied = store.createAssistantMessage({ sessionId: "s1", sessionTitle: "One", createdAt: 20 });

  expect(store.listMessages().map((m) => m.id)).toEqual([second.id, first.id, tied.id]);
  expect(store.getMessage(first.id)?.attachments).toEqual(attachments);
  expect(store.getMessage(second.id)?.attachments).toEqual([]);

  const updated = store.updateMessage(first.id, { status: "running", openCodeMessageId: "om", sessionTitle: "Renamed" });
  expect(updated).toMatchObject({ status: "running", openCodeMessageId: "om", sessionTitle: "Renamed" });
  expect(store.updateMessage("missing", { status: "failed" })).toBeNull();
  store.close();
});
