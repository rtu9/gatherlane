"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Shell, Panel, Field, Status, input, button, subtle, colors } from "../../components/Design";

type Item = { id: string; label: string; type: string; status: string; rejection: string; revision: number };
type RequestSummary = {
  id: string; title: string; client: string; expiresAt: string;
  revokedAt: string | null; items: Item[];
};
type Dashboard = {
  requests: RequestSummary[];
  stats: { requests: number; approved: number };
  hasMore: boolean;
  role: "owner" | "admin" | "reviewer" | "viewer";
};
type CreatedCapability = { id: string; token: string; expiresAt: string };

/**
 * No demo secret or reusable link is stored in browser storage. The server
 * verifies the Better Auth session cookie, membership and RLS tenant scope.
 */
export default function Workspace() {
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [message, setMessage] = useState("Loading your workspace...");
  const [signInRequired, setSignInRequired] = useState(false);
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState("");
  const [clientLabel, setClientLabel] = useState("");
  const [clientEmail, setClientEmail] = useState("");
  const [itemsText, setItemsText] = useState("Brief|text\nWebsite|url");
  const [capability, setCapability] = useState<CreatedCapability | null>(null);
  const [reason, setReason] = useState<Record<string, string>>({});
  const [uncertain, setUncertain] = useState<Array<{
    id: string; event_type: string; attempts: number; leased_until: string;
  }>>([]);
  const [providerProof, setProviderProof] = useState<Record<string, string>>({});
  const [retentionJobs,setRetentionJobs]=useState<Array<{
    id:string;state:string;attempts:number;created_at:string;
  }>>([]);
  const [retentionEvidence,setRetentionEvidence]=useState<Record<string,string>>({});
  type Submission = {
    itemId: string; label: string; kind: string; revision: number;
    answer: string | null; hasFile: boolean; submittedAt: string;
  };
  const [submissionsByRequest, setSubmissionsByRequest] =
    useState<Record<string, Submission[]>>({});
  const [submissionErrors, setSubmissionErrors] = useState<Record<string, string>>({});

  async function api<T>(path: string, data?: unknown): Promise<T> {
    const response = await fetch(path, {
      method: data === undefined ? "GET" : "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: data === undefined ? {} : { "content-type": "application/json" },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    const result = await response.json() as T & { error?: string };
    if (response.status === 401) setSignInRequired(true);
    if (!response.ok) throw new Error(
      response.status === 401 ? "Sign in with your authorized account to continue." :
      result.error || "Request failed",
    );
    return result;
  }

  async function refresh() {
    const response = await api<Dashboard>("/api/admin/requests");
    setSignInRequired(false);
    setDashboard(response);
    if(response.role==="owner"){
      const result=await api<{items:typeof retentionJobs}>("/api/admin/retention/jobs");
      setRetentionJobs(result.items);
    }else{
      setRetentionJobs([]);
    }
    if (response.role === "owner" || response.role === "admin") {
      const pending = await api<{ items: typeof uncertain }>("/api/admin/notifications/uncertain");
      setUncertain(pending.items);
    } else {
      setUncertain([]);
    }
    setMessage("");
  }

  useEffect(() => { void refresh().catch(error => setMessage(error.message)); }, []);

  async function mutation(path: string, payload: unknown, revealCapability = false) {
    setBusy(true);
    setCapability(null);
    try {
      const result = await api<CreatedCapability | { status: string }>(path, payload);
      if (revealCapability && "token" in result) setCapability(result);
      await refresh();
      setMessage(revealCapability ? "Copy the client link now. It cannot be retrieved later." : "Saved.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Request failed");
    } finally {
      setBusy(false);
    }
  }

  async function showSubmissions(requestId: string) {
    setSubmissionErrors(prev => ({ ...prev, [requestId]: "" }));
    try {
      const data = await api<{ submissions: Submission[] }>(
        "/api/admin/requests/" + requestId + "/submissions",
      );
      setSubmissionsByRequest(prev => ({ ...prev, [requestId]: data.submissions }));
    } catch (error) {
      setSubmissionErrors(prev => ({
        ...prev, [requestId]: error instanceof Error ? error.message : "Cannot load submissions",
      }));
    }
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const items = itemsText.split("\n").filter(Boolean).map(line => {
      const [label = "", kind = "text"] = line.split("|");
      return { label: label.trim(), kind: kind.trim() };
    });
    void mutation("/api/admin/requests", {
      title, clientLabel, clientEmail, items, linkLifetimeDays: 14,
    }, true);
  }

  const canWrite = dashboard?.role === "owner" || dashboard?.role === "admin";
  const canReview = canWrite || dashboard?.role === "reviewer";

  return (
    <Shell
      brand="gatherlane"
      kicker="SECURE CLIENT INTAKE"
      title="Your workspace"
      description="Tenant-scoped requests, versioned submissions, and controlled approvals."
    >
      <Status message={message} />
      {signInRequired && <a href="/api/workspace/sign-in" style={button}>Sign in</a>}
      {!signInRequired && capability && (
        <Panel heading="New private client link — copy once">
          <p style={{ overflowWrap: "anywhere" }}>
            {typeof window !== "undefined" ? window.location.origin : ""}
            /request/{encodeURIComponent(capability.token)}
          </p>
          <button style={subtle} type="button" onClick={() =>
            navigator.clipboard.writeText(window.location.origin + "/request/" +
              encodeURIComponent(capability.token))
          }>Copy link</button>
          <button style={subtle} type="button" onClick={() => setCapability(null)}>Dismiss</button>
        </Panel>
      )}
      {!signInRequired && dashboard && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 20 }}>
          {canWrite && (
            <Panel heading="New request">
              <form onSubmit={create}>
                <Field label="Project title">
                  <input style={input} required minLength={3} maxLength={200}
                    value={title} onChange={e => setTitle(e.target.value)} />
                </Field>
                <Field label="Client name">
                  <input style={input} required maxLength={200} value={clientLabel}
                    onChange={e => setClientLabel(e.target.value)} />
                </Field>
                <Field label="Client notification email (optional)">
                  <input style={input} type="email" maxLength={254}
                    value={clientEmail} onChange={e => setClientEmail(e.target.value)}
                    placeholder="client@example.com" />
                </Field>
                <Field label="Requested items (one label|text, label|url or label|file per line)">
                  <textarea style={{ ...input, minHeight: 120 }} value={itemsText}
                    onChange={e => setItemsText(e.target.value)} />
                </Field>
                <button style={button} disabled={busy}>Create private intake link</button>
              </form>
            </Panel>
          )}
          <>
          {dashboard.role === "owner" && (
            <Panel heading="Private-file retention">
              <p>Purging is irreversible. Review your backup and retention policy before selecting either action. Files less than 90 days old are excluded.</p>
              <button type="button" style={subtle} disabled={busy}
                onClick={() => {
                  if (!window.confirm("Queue private files older than 90 days for deletion? Confirm backup and retention obligations first.")) return;
                  void mutation("/api/admin/retention/queue", {
                    confirmed: true, retentionDays: 90,
                  });
                }}>Queue files older than 90 days</button>
              <button type="button" style={subtle} disabled={busy}
                onClick={() => {
                  if (!window.confirm("Permanently delete the next five queued private files? This cannot be undone.")) return;
                  void mutation("/api/admin/retention/run", { confirmed: true });
                }}>Purge up to five queued files</button>
              {retentionJobs.filter(job=>job.state==="leased").map(job=>(
                <div key={job.id}>
                  <p>Uncertain file deletion · job {job.id} · attempt {job.attempts}</p>
                  <p>Verify the exact object deletion independently in your private
                     storage provider before recording a receipt.</p>
                  <input style={input} aria-label={"Storage deletion evidence for "+job.id}
                    placeholder="Verified deletion reference or audit event ID"
                    value={retentionEvidence[job.id]||""}
                    onChange={event=>setRetentionEvidence(prev=>({
                      ...prev,[job.id]:event.target.value,
                    }))}/>
                  <button type="button" style={subtle} disabled={busy}
                    onClick={()=>{
                      if(!window.confirm(
                        "Confirm only after independently verifying this exact object is deleted."
                      ))return;
                      void mutation("/api/admin/retention/confirm",{
                        confirmed:true,jobId:job.id,attempt:job.attempts,
                        evidence:retentionEvidence[job.id],
                      });
                    }}>Record verified deletion</button>
                </div>
              ))}
            </Panel>
          )}
          {canWrite && (
            <Panel heading="Optional email notices">
              <p>Send queued client status notices to opted-in addresses. Private links and files are never emailed automatically.</p>
              <button style={button} disabled={busy} onClick={() =>
                void mutation("/api/admin/notifications/dispatch", { limit: 5 })
              }>Send pending notices</button>
              {uncertain.length > 0 && (
                <div>
                  <p>Uncertain delivery outcomes require independent verification in the email provider.</p>
                  {uncertain.map(item => (
                    <div key={item.id}>
                      <p>{item.event_type} · attempt {item.attempts}</p>
                      <input style={input} aria-label={"Verified provider receipt for " + item.id}
                        value={providerProof[item.id] || ""}
                        onChange={e => setProviderProof(prev => ({
                          ...prev, [item.id]: e.target.value,
                        }))}
                        placeholder="Verified provider message ID" />
                      <button style={subtle} disabled={busy}
                        onClick={() => {
                          if (!window.confirm("Confirm only after checking this exact message in the email provider.")) return;
                          void mutation("/api/admin/notifications/confirm", {
                            confirmed: true,
                            deliveryId: item.id,
                            attempt: item.attempts,
                            providerId: providerProof[item.id],
                          });
                        }}>Record provider confirmation</button>
                    </div>
                  ))}
                </div>
              )}
            </Panel>
          )}
          <Panel heading={"Client requests (" + dashboard.stats.requests + ")"}>
            {dashboard.hasMore && <p>Displaying the 100 newest requests.</p>}
            {dashboard.requests.length === 0 && <p>No requests yet.</p>}
            {dashboard.requests.map(request => (
              <article key={request.id} style={{
                borderTop: "1px solid " + colors.border,
                padding: "16px 0",
              }}>
                <strong>{request.title}</strong>
                <p>{request.client} · {request.revokedAt ? "Revoked" :
                  "Expires " + new Date(request.expiresAt).toLocaleDateString()}</p>
                {canReview && (
                  <div>
                    <button type="button" style={subtle} disabled={busy}
                      onClick={() => void showSubmissions(request.id)}>
                      View submitted answers
                    </button>
                    {submissionErrors[request.id] && <p role="alert">{submissionErrors[request.id]}</p>}
                    {(submissionsByRequest[request.id] || []).map(submission => (
                      <div key={submission.itemId} style={{ margin: "8px 0" }}>
                        <strong>{submission.label} · revision {submission.revision}</strong>
                        {submission.answer !== null && (
                          <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                            {submission.answer}
                          </p>
                        )}
                        {submission.hasFile && (
                          <a href={"/api/admin/requests/" + request.id + "/items/" +
                              submission.itemId + "/download"}
                            rel="noreferrer">
                            Download reviewed file
                          </a>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {request.items.map(item => (
                  <div key={item.id} style={{ padding: "8px 0" }}>
                    <span>{item.label} · {item.status}</span>
                    {item.rejection && <p>{item.rejection}</p>}
                    {canReview && item.status === "submitted" && (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                        <button style={subtle} disabled={busy}
                          onClick={() => void mutation(
                            "/api/admin/requests/" + request.id + "/items/" + item.id + "/review",
                            { decision: "approved", revision: item.revision },
                          )}>Approve</button>
                        <input style={{ ...input, maxWidth: 200 }}
                          aria-label={"Rejection reason for " + item.label}
                          placeholder="Reason for rejection"
                          value={reason[item.id] || ""}
                          onChange={e => setReason(prev => ({ ...prev, [item.id]: e.target.value }))} />
                        <button style={subtle} disabled={busy || !reason[item.id]?.trim()}
                          onClick={() => void mutation(
                            "/api/admin/requests/" + request.id + "/items/" + item.id + "/review",
                            { decision: "rejected", revision: item.revision, reason: reason[item.id] },
                          )}>Request changes</button>
                      </div>
                    )}
                  </div>
                ))}
                {canWrite && !request.revokedAt && (
                  <div style={{ display: "flex", gap: 8 }}>
                    <button style={subtle} disabled={busy}
                      onClick={() => void mutation(
                        "/api/admin/requests/" + request.id + "/renew",
                        { linkLifetimeDays: 14 }, true,
                      )}>Rotate client link</button>
                    <button style={subtle} disabled={busy}
                      onClick={() => void mutation(
                        "/api/admin/requests/" + request.id + "/revoke", {},
                      )}>Revoke</button>
                  </div>
                )}
              </article>
            ))}
          </Panel>
          </>
        </div>
      )}
    </Shell>
  );
}
