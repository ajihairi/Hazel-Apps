import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import * as webpush from "web-push";
import type { EventHub } from "./event-hub";
import type { ServerEvent } from "./types";

export interface PushSubscriptionRecord {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  expirationTime?: number | null;
}

export interface PushPayload {
  title: string;
  body: string;
  tag?: string;
  url?: string;
}

export interface PushService {
  publicKey(): string;
  subscribe(input: unknown): PushSubscriptionRecord;
  unsubscribe(endpoint: string): void;
  send(payload: PushPayload): Promise<void>;
  attach(hub: EventHub): () => void;
  count(): number;
}

interface PushFile {
  vapid: { publicKey: string; privateKey: string };
  subscriptions: PushSubscriptionRecord[];
}

type SendNotification = typeof webpush.sendNotification;

function parseSubscription(input: unknown): PushSubscriptionRecord {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("invalid push subscription");
  }
  const record = input as Record<string, unknown>;
  const endpoint = typeof record.endpoint === "string" ? record.endpoint.trim() : "";
  if (!/^https:\/\//.test(endpoint)) throw new Error("invalid push endpoint");
  const rawKeys = record.keys;
  if (!rawKeys || typeof rawKeys !== "object" || Array.isArray(rawKeys)) {
    throw new Error("invalid push keys");
  }
  const keys = rawKeys as Record<string, unknown>;
  if (typeof keys.p256dh !== "string" || !keys.p256dh || typeof keys.auth !== "string" || !keys.auth) {
    throw new Error("invalid push keys");
  }
  const expirationTime =
    typeof record.expirationTime === "number" || record.expirationTime === null
      ? record.expirationTime
      : null;
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, expirationTime };
}

function notificationText(message: Extract<ServerEvent, { type: "room.message.upserted" }>["message"]): string {
  const parts = message.parts ?? [];
  const text = parts
    .filter((part): part is Extract<(typeof parts)[number], { kind: "text" }> => part.kind === "text")
    .map((part) => part.text)
    .join("\n")
    .trim();
  const raw = text || (message.text ?? "").trim();
  if (!raw) return message.status === "failed" ? "Turn failed" : "Reply ready";
  return raw
    .replace(/[#*`>_~]/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s+/g, " ")
    .slice(0, 160);
}

export function createPushService(options: {
  file: string;
  subject?: string;
  sendImpl?: SendNotification;
}): PushService {
  const sendImpl = options.sendImpl ?? webpush.sendNotification;
  const subject = options.subject?.trim() || "mailto:hazel@localhost";
  let data: PushFile;

  if (existsSync(options.file)) {
    try {
      const parsed = JSON.parse(readFileSync(options.file, "utf8")) as Partial<PushFile>;
      if (parsed.vapid?.publicKey && parsed.vapid.privateKey) {
        data = {
          vapid: parsed.vapid,
          subscriptions: Array.isArray(parsed.subscriptions) ? parsed.subscriptions : [],
        };
      } else {
        data = { vapid: webpush.generateVAPIDKeys(), subscriptions: [] };
      }
    } catch {
      data = { vapid: webpush.generateVAPIDKeys(), subscriptions: [] };
    }
  } else {
    data = { vapid: webpush.generateVAPIDKeys(), subscriptions: [] };
  }

  const persist = () => {
    mkdirSync(dirname(options.file), { recursive: true, mode: 0o700 });
    writeFileSync(options.file, JSON.stringify(data, null, 2), { mode: 0o600 });
    chmodSync(options.file, 0o600);
  };
  persist();

  const send = async (payload: PushPayload): Promise<void> => {
    if (data.subscriptions.length === 0) return;
    const body = JSON.stringify(payload);
    const remaining: PushSubscriptionRecord[] = [];
    for (const subscription of data.subscriptions) {
      try {
        await sendImpl(subscription, body, {
          TTL: 3600,
          vapidDetails: {
            subject,
            publicKey: data.vapid.publicKey,
            privateKey: data.vapid.privateKey,
          },
        });
        remaining.push(subscription);
      } catch (err) {
        const statusCode = (err as { statusCode?: number }).statusCode;
        if (statusCode !== 404 && statusCode !== 410) remaining.push(subscription);
      }
    }
    if (remaining.length !== data.subscriptions.length) {
      data.subscriptions = remaining;
      persist();
    }
  };

  return {
    publicKey() {
      return data.vapid.publicKey;
    },
    subscribe(input) {
      const subscription = parseSubscription(input);
      const existing = data.subscriptions.findIndex((item) => item.endpoint === subscription.endpoint);
      if (existing >= 0) data.subscriptions[existing] = subscription;
      else data.subscriptions.push(subscription);
      if (data.subscriptions.length > 20) data.subscriptions = data.subscriptions.slice(-20);
      persist();
      return subscription;
    },
    unsubscribe(endpoint) {
      const next = data.subscriptions.filter((item) => item.endpoint !== endpoint);
      if (next.length !== data.subscriptions.length) {
        data.subscriptions = next;
        persist();
      }
    },
    send,
    attach(hub) {
      const permissionsSeen = new Set<string>();
      let permissionsInitialized = false;
      const completedSeen = new Set<string>();
      return hub.subscribe((event) => {
        if (event.type === "permissions.updated") {
          if (!permissionsInitialized) {
            permissionsInitialized = true;
            for (const item of event.permissions) permissionsSeen.add(item.id);
            return;
          }
          for (const item of event.permissions) {
            if (permissionsSeen.has(item.id)) continue;
            permissionsSeen.add(item.id);
            void send({
              title: "Permission needed",
              body: `${item.sessionTitle}: ${item.title}`,
              tag: `hazel:perm:${item.id}`,
              url: "/",
            }).catch(() => {});
          }
          return;
        }
        if (event.type !== "room.message.upserted") return;
        const message = event.message;
        if (message.role !== "assistant") return;
        if (message.status !== "completed" && message.status !== "failed") return;
        if (completedSeen.has(message.id)) return;
        completedSeen.add(message.id);
        if (completedSeen.size > 500) {
          const oldest = completedSeen.values().next().value;
          if (oldest) completedSeen.delete(oldest);
        }
        void send({
          title: message.sessionTitle || "HazelChat",
          body: notificationText(message),
          tag: `hazel:msg:${message.id}`,
          url: "/",
        }).catch(() => {});
      });
    },
    count() {
      return data.subscriptions.length;
    },
  };
}
