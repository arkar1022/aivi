"use client";

import { useState } from "react";

interface CredentialRow {
  id: string;
  provider: string;
  label: string;
  enabled: boolean;
  status: string;
  inFlight: number;
  usedToday: number;
  priority: number;
  lastError: string | null;
  lastCheckedAt: string | Date | null;
  meta: unknown;
}

interface RowFeedback {
  kind: "working" | "success" | "warning" | "error";
  message: string;
}

const PROVIDERS = [
  ["hf_space", "Hugging Face Space"],
  ["openai", "OpenAI"],
  ["fal", "fal"],
  ["replicate", "Replicate"],
  ["azure_tts", "Azure Speech"],
  ["meta_muse", "Meta Muse"],
] as const;

function getSpaceId(row: CredentialRow, fallback: string) {
  const spaceId = (row.meta as { spaceId?: string } | null)?.spaceId;
  return spaceId || fallback;
}

export function CredentialsManager({ initialCredentials, defaultSpaceId }: {
  initialCredentials: CredentialRow[];
  defaultSpaceId: string;
}) {
  const [credentials, setCredentials] = useState(initialCredentials);
  const [spaceIds, setSpaceIds] = useState<Record<string, string>>(() => Object.fromEntries(
    initialCredentials.filter((row) => row.provider === "hf_space").map((row) => [row.id, getSpaceId(row, defaultSpaceId)]),
  ));
  const [provider, setProvider] = useState("hf_space");
  const [label, setLabel] = useState("");
  const [secret, setSecret] = useState("");
  const [newSpaceId, setNewSpaceId] = useState(defaultSpaceId);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [rowFeedback, setRowFeedback] = useState<Record<string, RowFeedback>>({});

  async function callApi(path: string, method: string, body?: unknown, signal?: AbortSignal) {
    const response = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.error ?? `Request failed (${response.status})`);
    return data;
  }

  function replaceRow(updated: CredentialRow) {
    setCredentials((rows) => rows.map((row) => row.id === updated.id ? updated : row));
    if (updated.provider === "hf_space") {
      setSpaceIds((current) => ({ ...current, [updated.id]: getSpaceId(updated, defaultSpaceId) }));
    }
  }

  async function testCredential(row: CredentialRow) {
    setBusyId(row.id); setError(""); setNotice("");
    setRowFeedback((current) => ({ ...current, [row.id]: { kind: "working", message: "Checking the saved token, Space access, and current GPU quota…" } }));
    try {
      const data = await callApi(`/api/admin/credentials/${row.id}/test`, "POST", undefined, AbortSignal.timeout(30_000));
      replaceRow(data.credential);
      const result = data.credential.status === "HEALTHY"
        ? data.mode === "live"
          ? { kind: data.credential.lastError ? "warning" as const : "success" as const, message: data.credential.lastError
            ? `${row.label}: Space access passed. ${data.credential.lastError}`
            : `${row.label}: token and live Space check passed; GPU quota is available.` }
          : { kind: "warning" as const, message: `${row.label}: fixture check passed; the saved provider token was not validated.` }
        : data.credential.status === "QUOTA_EXHAUSTED"
          ? { kind: "warning" as const, message: `${row.label}: the token and Space are reachable, but there is not enough video quota for a clip. ${data.credential.lastError ?? "Check the reported quota reset."}` }
          : { kind: "error" as const, message: `${row.label}: live check failed (${data.credential.status}). ${data.credential.lastError ?? "Check the token and Space ID."}` };
      setRowFeedback((current) => ({ ...current, [row.id]: result }));
    } catch (err) {
      const message = err instanceof Error && err.name === "TimeoutError"
        ? "Test timed out after 30 seconds. The Hugging Face Space may be waking up; try again shortly."
        : err instanceof Error ? err.message : "Credential test failed.";
      setRowFeedback((current) => ({ ...current, [row.id]: { kind: "error", message } }));
    } finally { setBusyId(null); }
  }

  async function toggleCredential(row: CredentialRow) {
    setBusyId(row.id); setError(""); setNotice("");
    try {
      const data = await callApi(`/api/admin/credentials/${row.id}`, "PATCH", { enabled: !row.enabled });
      replaceRow(data.credential);
      setNotice(`${row.label} ${row.enabled ? "disabled" : "enabled"}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update credential.");
    } finally { setBusyId(null); }
  }

  async function saveSpaceId(row: CredentialRow) {
    setBusyId(row.id); setError(""); setNotice("");
    try {
      const data = await callApi(`/api/admin/credentials/${row.id}`, "PATCH", { meta: { spaceId: spaceIds[row.id]?.trim() } });
      replaceRow(data.credential);
      setNotice(`Space ID saved for ${row.label}. Run the live test to validate it.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save Space ID.");
    } finally { setBusyId(null); }
  }

  async function deleteCredential(row: CredentialRow) {
    if (!window.confirm(`Delete ${row.label}? Its encrypted token will be removed.`)) return;
    setBusyId(row.id); setError(""); setNotice("");
    try {
      await callApi(`/api/admin/credentials/${row.id}`, "DELETE");
      setCredentials((rows) => rows.filter((item) => item.id !== row.id));
      setNotice(`${row.label} deleted.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete credential.");
    } finally { setBusyId(null); }
  }

  async function addCredential(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setError(""); setNotice("");
    try {
      const body: Record<string, unknown> = { provider, label: label.trim(), secret: secret.trim() };
      if (provider === "hf_space") body.meta = { spaceId: newSpaceId.trim() };
      const data = await callApi("/api/admin/credentials", "POST", body);
      setCredentials((rows) => [...rows, data.credential].sort((a, b) => a.priority - b.priority || a.label.localeCompare(b.label)));
      if (provider === "hf_space") setSpaceIds((rows) => ({ ...rows, [data.credential.id]: newSpaceId.trim() }));
      setLabel(""); setSecret("");
      setNotice(`${data.credential.label} added. Run Test now to check the saved token.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add credential.");
    } finally { setSaving(false); }
  }

  return (
    <section className="credentials-manager">
      <div className="credentials-intro">
        <div>
          <p className="eyebrow">Provider settings</p>
          <h1>Credentials</h1>
          <p>Tokens are encrypted at rest and never shown again after saving. Use <strong>Test now</strong> to validate Hugging Face tokens against the selected Space.</p>
        </div>
        <span className="credential-count">{credentials.length} saved</span>
      </div>

      {notice && <p className="credentials-notice" role="status">{notice}</p>}
      {error && <p className="credentials-error" role="alert">{error}</p>}

      <details className="add-credential-panel">
        <summary><span className="add-icon">＋</span> Add a credential</summary>
        <form className="credential-add-form" onSubmit={addCredential}>
          <label className="field">Provider
            <select value={provider} onChange={(event) => setProvider(event.target.value)}>
              {PROVIDERS.map(([value, title]) => <option value={value} key={value}>{title}</option>)}
            </select>
          </label>
          <label className="field">Label
            <input required value={label} onChange={(event) => setLabel(event.target.value)} placeholder="e.g. hf_space-6" />
          </label>
          <label className="field field-wide">Access token
            <input required type="password" autoComplete="new-password" value={secret} onChange={(event) => setSecret(event.target.value)} placeholder="Paste token; it will not be shown again" />
          </label>
          {provider === "hf_space" && <label className="field field-wide">Hugging Face Space ID
            <input required value={newSpaceId} onChange={(event) => setNewSpaceId(event.target.value)} placeholder="owner/space-name" />
            <span className="field-hint">A Hugging Face access token does not select a model. Use a compatible Gradio video Space.</span>
          </label>}
          <div className="credential-form-actions">
            <span className="field-hint">Existing credentials are write-only; adding a token creates a new encrypted entry.</span>
            <button className="button button-primary" type="submit" disabled={saving}>{saving ? "Saving…" : "Save credential"}</button>
          </div>
        </form>
      </details>

      <div className="credentials-table-wrap">
        <table className="credentials-table">
          <thead><tr>
            <th>Provider / label</th><th>Status</th><th>In flight</th><th>Used today</th><th>Priority</th><th>Actions</th>
          </tr></thead>
          <tbody>
            {credentials.map((row) => <tr key={row.id}>
              <td><strong>{row.label}</strong><span className="provider-caption">{PROVIDERS.find(([value]) => value === row.provider)?.[1] ?? row.provider}</span>
                {row.provider === "hf_space" && <label className="space-id-control">Space ID
                  <span className="space-id-row">
                    <input aria-label={`Space ID for ${row.label}`} value={spaceIds[row.id] ?? getSpaceId(row, defaultSpaceId)} onChange={(event) => setSpaceIds((current) => ({ ...current, [row.id]: event.target.value }))} />
                    <button className="button button-secondary button-small" type="button" disabled={busyId === row.id} onClick={() => saveSpaceId(row)}>Save</button>
                  </span>
                </label>}
                {row.lastError && <span className="credential-last-error">{row.lastError}</span>}
              </td>
              <td><span className={`status-pill status-${row.status.toLowerCase()}`}>{row.enabled ? row.status : "DISABLED"}</span>
                {row.lastCheckedAt && <span className="provider-caption">Checked {new Date(row.lastCheckedAt).toLocaleString()}</span>}
              </td>
              <td>{row.inFlight}</td><td>{row.usedToday}</td><td>{row.priority}</td>
              <td><div className="credential-actions">
                <button className="button button-primary button-small" type="button" disabled={busyId === row.id} onClick={() => testCredential(row)}>{busyId === row.id ? "Testing…" : "Test now"}</button>
                <button className="button button-secondary button-small" type="button" disabled={busyId === row.id} onClick={() => toggleCredential(row)}>{row.enabled ? "Disable" : "Enable"}</button>
                <button className="text-danger" type="button" disabled={busyId === row.id} onClick={() => deleteCredential(row)}>Delete</button>
              </div>
                {rowFeedback[row.id] && <span className={`credential-test-feedback credential-test-${rowFeedback[row.id]!.kind}`} role={rowFeedback[row.id]!.kind === "error" ? "alert" : "status"}>{rowFeedback[row.id]!.message}</span>}
              </td>
            </tr>)}
          </tbody>
        </table>
        {credentials.length === 0 && <p className="empty-credentials">No credentials saved yet. Add a provider token to get started.</p>}
      </div>
    </section>
  );
}
