"use client";
import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { Shell, Panel, Field, Status, input, button, colors } from "../../../components/Design";
type Item = {
  id: string;
  label: string;
  type: "text" | "url" | "file";
  status: string;
  rejection: string;
};
type Intake = { title: string; client: string; expiresAt: string; items: Item[] };
export default function Page() {
  const params = useParams(),
    token = String(params.token || ""),
    endpoint = "/api/public/" + encodeURIComponent(token);
  const [data, setData] = useState<Intake | null>(null),
    [message, setMessage] = useState("Loading..."),
    [answers, setAnswers] = useState<Record<string, string>>({}),
    [files, setFiles] = useState<Record<string, File | undefined>>({});
  async function refresh() {
    const r = await fetch(endpoint, { cache: "no-store" }),
      d = await r.json();
    if (!r.ok) throw Error(d.error || "Link unavailable");
    setData(d);
    setMessage("");
  }
  useEffect(() => {
    refresh().catch((e) => setMessage((e as Error).message));
  }, [token]);
  async function submit(item: Item) {
    try {
      let payload: Record<string, string>;
      if (item.type === "file") {
        const file = files[item.id];
        if (!file) throw Error("Select file");
        if (file.size > 1_000_000) throw Error("Demo file maximum 1 MB");
        const base64 = await new Promise<string>((ok, bad) => {
          const reader = new FileReader();
          reader.onload = () => ok(String(reader.result).split(",")[1] || "");
          reader.onerror = () => bad(Error("Cannot read file"));
          reader.readAsDataURL(file);
        });
        payload = { name: file.name, base64 };
      } else {
        const answer = answers[item.id] || "";
        // The production SQL handler accepts 'answer'; the isolated demo
        // remains compatible with its historical 'value' field.
        payload = { answer, value: answer };
      }
      const r = await fetch(endpoint + "/items/" + item.id + "/submit", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        }),
        d = await r.json();
      if (!r.ok) throw Error(d.error || "Submission failed");
      await refresh();
      setMessage("Submitted for review.");
    } catch (e) {
      setMessage((e as Error).message);
    }
  }
  return (
    <Shell
      brand="gatherlane"
      kicker="CLIENT INTAKE"
      title={data?.title || "Client request"}
      description={
        data
          ? "For " + data.client + " · expires " + new Date(data.expiresAt).toLocaleString()
          : "A private intake link. Submissions are available only while this link is active."
      }
    >
      <Status message={message} />
      {data && (
        <Panel heading="Requested information">
          {data.items.map((i) => (
            <div key={i.id} style={{ borderTop: "1px solid " + colors.border, padding: "18px 0" }}>
              <strong>{i.label}</strong>
              <p style={{ color: colors.muted }}>
                {i.type} · {i.status}
                {i.rejection ? " · " + i.rejection : ""}
              </p>
              {["pending", "rejected"].includes(i.status) && (
                <>
                  <Field label="Your submission">
                    {i.type === "file" && process.env.NODE_ENV === "production" ? (
                      <p>Secure file uploads are unavailable until private object storage and scanning are configured.</p>
                    ) : i.type === "file" ? (
                      <input
                        type="file"
                        accept=".txt,.pdf,.png,.jpg,.jpeg"
                        style={input}
                        onChange={(e) => setFiles((v) => ({ ...v, [i.id]: e.target.files?.[0] }))}
                      />
                    ) : (
                      <input
                        type={i.type === "url" ? "url" : "text"}
                        style={input}
                        value={answers[i.id] || ""}
                        onChange={(e) => setAnswers((v) => ({ ...v, [i.id]: e.target.value }))}
                      />
                    )}
                  </Field>
                  <button style={button}
                    disabled={i.type === "file" && process.env.NODE_ENV === "production"}
                    onClick={() => submit(i)}>
                    Submit
                  </button>
                </>
              )}
            </div>
          ))}
        </Panel>
      )}
    </Shell>
  );
}
