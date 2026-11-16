import { randomUUID } from "node:crypto";
import {
  newLink,
  active,
  ensure,
  limited,
  upload,
  audit,
  HttpError,
  type Link,
  type Audit,
} from "./shared.ts";
export type ItemKind = "text" | "url" | "file";
export type ItemStatus = "pending" | "submitted" | "approved" | "rejected";
export type Submission = {
  at: string;
  value?: string;
  name?: string;
  byteLength?: number;
  content?: string;
};
export type IntakeItem = {
  id: string;
  label: string;
  type: ItemKind;
  status: ItemStatus;
  rejection: string;
  submissions: Submission[];
};
export type IntakeRequest = Link & {
  id: string;
  title: string;
  client: string;
  createdAt: string;
  items: IntakeItem[];
};
export type Reminder = {
  id: string;
  day: string;
  requestId: string;
  count: number;
  delivery: "mock-queued";
};
export class GatherlaneStore {
  requests: IntakeRequest[] = [];
  reminders: Reminder[] = [];
  events: Audit[] = [];
  create(input: Record<string, unknown>): IntakeRequest {
    const title = limited(input.title, 110),
      client = limited(input.client, 100);
    ensure(title.length >= 3 && client.length >= 2, "Title and client required");
    ensure(
      Array.isArray(input.items) && input.items.length >= 1 && input.items.length <= 12,
      "1-12 items required",
    );
    const items: IntakeItem[] = input.items.map((x: unknown) => {
      ensure(x && typeof x === "object" && !Array.isArray(x), "Item must be object");
      const it = x as Record<string, unknown>,
        label = limited(it.label, 120);
      ensure(label, "Label required");
      ensure(["text", "url", "file"].includes(String(it.type)), "Unsupported item type");
      return {
        id: randomUUID(),
        label,
        type: it.type as ItemKind,
        status: "pending",
        rejection: "",
        submissions: [],
      };
    });
    const r: IntakeRequest = {
      id: randomUUID(),
      ...newLink(),
      title,
      client,
      createdAt: new Date().toISOString(),
      items,
    };
    this.requests.unshift(r);
    audit(this.events, "request.created", r.id);
    return r;
  }
  find(id: string) {
    const r = this.requests.find((x) => x.id === id);
    ensure(r, "Request not found", 404);
    return r;
  }
  lookup(token: string) {
    return active(this.requests.find((r) => r.token === token));
  }
  public(token: string) {
    const r = this.lookup(token);
    return {
      title: r.title,
      client: r.client,
      expiresAt: r.expiresAt,
      items: r.items.map(({ id, label, type, status, rejection }) => ({
        id,
        label,
        type,
        status,
        rejection,
      })),
    };
  }
  submit(token: string, itemId: string, input: Record<string, unknown>) {
    const r = this.lookup(token),
      it = r.items.find((x) => x.id === itemId);
    ensure(it, "Item not found", 404);
    ensure(
      it.status === "pending" || it.status === "rejected",
      "Item is awaiting review or approved",
      409,
    );
    let value: Omit<Submission, "at">;
    if (it.type === "file") value = upload(input.name, input.base64);
    else {
      let raw = limited(input.value, 2000);
      ensure(raw.length >= 2, "Answer required");
      if (it.type === "url") {
        let u: URL;
        try {
          u = new URL(raw);
        } catch {
          throw new HttpError(400, "Invalid URL");
        }
        ensure(["https:", "http:"].includes(u.protocol), "Web URL required");
        raw = u.toString();
      }
      value = { value: raw };
    }
    it.submissions.push({ ...value, at: new Date().toISOString() });
    it.status = "submitted";
    it.rejection = "";
    audit(this.events, "item.submitted", it.id);
    return { id: it.id, status: it.status, revision: it.submissions.length };
  }
  review(requestId: string, itemId: string, status: unknown, note: unknown) {
    const it = this.find(requestId).items.find((x) => x.id === itemId);
    ensure(it, "Item not found", 404);
    ensure(status === "approved" || status === "rejected", "Review status required");
    ensure(it.status === "submitted", "Review requires submission", 409);
    it.status = status;
    it.rejection = status === "rejected" ? limited(note, 300) || "Please resubmit" : "";
    audit(this.events, "item." + status, it.id);
    return { id: it.id, status: it.status, rejection: it.rejection };
  }
  remind(id: string) {
    const r = active(this.find(id)),
      pending = r.items.filter((i) => i.status !== "approved");
    ensure(pending.length, "All items approved", 409);
    const day = new Date().toISOString().slice(0, 10);
    ensure(
      !this.reminders.some((x) => x.requestId === id && x.day === day),
      "Already queued today",
      409,
    );
    const reminder: Reminder = {
      id: randomUUID(),
      day,
      requestId: id,
      count: pending.length,
      delivery: "mock-queued",
    };
    this.reminders.push(reminder);
    audit(this.events, "reminder.mock-queued", id);
    return reminder;
  }
  revoke(id: string) {
    const r = this.find(id);
    ensure(!r.revokedAt, "Already revoked", 409);
    r.revokedAt = new Date().toISOString();
    audit(this.events, "request.revoked", id);
    return { id, revokedAt: r.revokedAt };
  }
  dashboard() {
    return {
      requests: this.requests.map(({ token, ...r }) => ({
        ...r,
        token,
        items: r.items.map(({ submissions, ...i }) => ({ ...i, revisions: submissions.length })),
      })),
      reminders: this.reminders,
      events: this.events,
      stats: {
        requests: this.requests.length,
        approved: this.requests.reduce(
          (n, r) => n + r.items.filter((i) => i.status === "approved").length,
          0,
        ),
      },
    };
  }
}
