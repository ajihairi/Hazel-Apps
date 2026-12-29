import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventHub } from "./event-hub";
import { createPushService } from "./push";

const subscription = {
  endpoint: "https://push.example.test/sub",
  keys: { p256dh: "key", auth: "auth" },
};

test("push service stores subscriptions and notifies on permission and reply", async () => {
  const sent: Array<{ body: string }> = [];
  const service = createPushService({
    file: join(mkdtempSync(join(tmpdir(), "hazel-push-")), "push.json"),
    sendImpl: (async (_subscription: unknown, payload?: string | Buffer | null) => {
      sent.push({ body: String(payload ?? "") });
      return { statusCode: 201, body: "", headers: {} };
    }) as unknown as typeof import("web-push").sendNotification,
  });
  expect(service.publicKey().length).toBeGreaterThan(20);
  expect(() => service.subscribe({})).toThrow();
  service.subscribe(subscription);
  service.subscribe(subscription);
  expect(service.count()).toBe(1);

  const hub = new EventHub();
  const detach = service.attach(hub);
  hub.publish({ type: "permissions.updated", permissions: [] });
  hub.publish({
    type: "permissions.updated",
    permissions: [
      { id: "p1", sessionId: "s1", sessionTitle: "One", title: "Run bash", createdAt: 1 },
    ],
  });
  hub.publish({
    type: "room.message.upserted",
    message: {
      id: "m1",
      sessionId: "s1",
      sessionTitle: "One",
      role: "assistant",
      parts: [{ kind: "text", id: "t1", text: "**Done** reply" }],
      status: "completed",
      createdAt: 2,
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(sent).toHaveLength(2);
  expect(sent[0]?.body).toContain("Permission needed");
  expect(sent[1]?.body).toContain("Done reply");

  service.unsubscribe(subscription.endpoint);
  expect(service.count()).toBe(0);
  detach();
});
