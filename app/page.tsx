"use client";
import { useEffect, useState, type FormEvent } from "react";
import { Shell, Panel, Field, Status, input, button, subtle, colors } from "../components/Design";
type Item = { id: string; label: string; status: string; type: string; rejection: string };
type Intake = {
  id: string;
  title: string;
  client: string;
  token: string;
  expiresAt: string;
  revokedAt: string | null;
  items: Item[];
};
type View = { requests: Intake[]; stats: { requests: number; approved: number } };
function DemoPage() {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const [key, setKey] = useState(""),
    [view, setView] = useState<View | null>(null),
    [note, setNote] = useState("Enter your local development key."),
    [title, setTitle] = useState("Website assets"),
    [client, setClient] = useState("Northstar"),
    [items, setItems] = useState("Logo|file\nHomepage copy|text\nDomain|url");
  async function api(path: string, data?: unknown) {
    const r = await fetch(path, {
      method: data === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", "x-demo-admin-key": key },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    const j = await r.json();
    if (!r.ok) throw Error(j.error || "Request failed");
    return j;
  }
  async function refresh() {
    try {
      setView(await api("/api/admin/requests"));
      setNote("Development session unlocked.");
    } catch (e) {
      setNote((e as Error).message);
    }
  }
  async function action(path: string, data: unknown = {}) {
    try {
      await api(path, data);
      await refresh();
    } catch (e) {
      setNote((e as Error).message);
    }
  }
  function create(e: FormEvent) {
    e.preventDefault();
    const list = items
      .split("\n")
      .filter(Boolean)
      .map((row) => {
        const [label, type = "text"] = row.split("|");
        return { label: label.trim(), type: type.trim() };
      });
    action("/api/admin/requests", { title, client, items: list });
  }
  return (
    <Shell
      brand="gatherlane"
      kicker="CLIENT ASSET COLLECTION"
      title="Stop chasing. Start working."
      description="Private prototype: one checklist, one client link, and explicit approval. No persistent storage or real delivery yet."
    >
      <div style={{ maxWidth: 420 }}>
        <Field label="Development admin key">
          <input
            style={input}
            type="password"
            disabled={!ready}
            autoComplete="off"
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
        </Field>
        <button style={button} onClick={refresh} disabled={!ready}>
          Unlock demo
        </button>
        <Status message={note} />
      </div>
      {view && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 20, marginTop: 25 }}>
          <Panel heading="New request">
            <form onSubmit={create}>
              <Field label="Title">
                <input
                  required
                  minLength={3}
                  style={input}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </Field>
              <Field label="Client">
                <input
                  required
                  style={input}
                  value={client}
                  onChange={(e) => setClient(e.target.value)}
                />
              </Field>
              <Field label="One line per item: label|text, label|url, label|file">
                <textarea
                  style={{ ...input, minHeight: 115 }}
                  value={items}
                  onChange={(e) => setItems(e.target.value)}
                />
              </Field>
              <button style={button}>Create request</button>
            </form>
          </Panel>
          <Panel heading={"Active requests (" + view.stats.requests + ")"}>
            {view.requests.map((r) => (
              <article
                key={r.id}
                style={{ padding: "18px 0", borderTop: "1px solid " + colors.border }}
              >
                <strong>{r.title}</strong>
                <p style={{ color: colors.muted }}>
                  {r.client} · Expires {new Date(r.expiresAt).toLocaleDateString()}
                </p>
                <p>
                  {r.revokedAt ? (
                    "Revoked"
                  ) : (
                    <a
                      style={{ color: colors.gold }}
                      href={"/request/" + encodeURIComponent(r.token)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Client link
                    </a>
                  )}
                </p>
                {r.items.map((i) => (
                  <div
                    key={i.id}
                    style={{
                      display: "flex",
                      gap: 10,
                      justifyContent: "space-between",
                      alignItems: "center",
                      marginBottom: 9,
                      flexWrap: "wrap",
                    }}
                  >
                    <small>
                      {i.label} · {i.status}
                    </small>
                    {i.status === "submitted" && (
                      <span style={{ display: "flex", gap: 6 }}>
                        <button
                          style={subtle}
                          onClick={() =>
                            action("/api/admin/requests/" + r.id + "/items/" + i.id + "/review", {
                              status: "approved",
                            })
                          }
                        >
                          Approve
                        </button>
                        <button
                          style={subtle}
                          onClick={() =>
                            action("/api/admin/requests/" + r.id + "/items/" + i.id + "/review", {
                              status: "rejected",
                            })
                          }
                        >
                          Reject
                        </button>
                      </span>
                    )}
                  </div>
                ))}
                {!r.revokedAt && (
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button
                      style={subtle}
                      onClick={() => action("/api/admin/requests/" + r.id + "/remind")}
                    >
                      Mock reminder
                    </button>
                    <button
                      style={subtle}
                      onClick={() => action("/api/admin/requests/" + r.id + "/revoke")}
                    >
                      Revoke link
                    </button>
                  </div>
                )}
              </article>
            ))}
          </Panel>
        </div>
      )}
    </Shell>
  );
}

function ProductionLanding() {
  return (
    <Shell
      brand="gatherlane"
      kicker="PRIVATE CLIENT INTAKE"
      title="Collect what you need. Review with confidence."
      description="Organize client requests and approve submissions with tenant-scoped access."
    >
      <Panel heading="Client intake workspace">
        <p style={{ color: colors.muted }}>
          Secure request links, clear review states, and controlled access for your team.
        </p>
        <a href="/workspace" style={button}>Open your workspace</a>
        <p style={{ color: colors.muted, marginTop: 16 }}>
          Sign-in and secure storage must be configured by the service operator.
        </p>
      </Panel>
    </Shell>
  );
}

/** Never show the development admin-key flow in a production build. */
export default function Page() {
  return process.env.NODE_ENV === "production"
    ? <ProductionLanding />
    : <DemoPage />;
}
