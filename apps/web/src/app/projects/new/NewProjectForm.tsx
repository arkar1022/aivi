"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * `/projects/new` setup wizard form (ARCHITECTURE.md §4.1, §4.3, §11).
 * A plain controlled form (no form-library dependency) for every
 * `createProjectInputSchema` field (apps/web/src/app/api/projects/route.ts):
 * required — title, layout, style, targetSeconds, genre, audience, brief;
 * optional, collapsed under "Advanced" — stylePreset, tone, characterNotes,
 * language, voiceId, speechRate, budgetCapUsd.
 *
 * Two-step flow: (1) submit creates the project via `POST /api/projects`;
 * (2) once created, a file input lets the user attach reference images,
 * each tagged (CHARACTER / STYLE) and measured client-side (pixel
 * width/height, via `createImageBitmap`) before presigning and PUT via the
 * `POST /api/projects/:id/references` contract (body now also carries
 * `tag`/`width`/`height`; response is `{ url, key, referenceImageId }` --
 * the client PUTs the file body straight to `url`), before navigating to
 * `/projects/{id}/story`. "Skip" / "Continue" both navigate once any
 * selected uploads finish, since reference images are optional at setup
 * time (ARCHITECTURE.md §6.1). SETTING/OTHER are out of this form's UI
 * scope (the API still accepts them) -- the tag selector only offers
 * CHARACTER/STYLE, defaulting to CHARACTER.
 */

const LAYOUTS = ["LANDSCAPE", "PORTRAIT", "SQUARE"] as const;
const UPLOAD_TAGS = ["CHARACTER", "STYLE"] as const;
type UploadTag = (typeof UPLOAD_TAGS)[number];

interface RequiredFields {
  title: string;
  layout: (typeof LAYOUTS)[number];
  style: string;
  targetSeconds: string;
  genre: string;
  audience: string;
  brief: string;
}

interface AdvancedFields {
  stylePreset: string;
  tone: string;
  characterNotes: string;
  language: string;
  voiceId: string;
  speechRate: string;
  budgetCapUsd: string;
}

const initialRequired: RequiredFields = {
  title: "",
  layout: "LANDSCAPE",
  style: "",
  targetSeconds: "60",
  genre: "",
  audience: "",
  brief: "",
};

const initialAdvanced: AdvancedFields = {
  stylePreset: "",
  tone: "",
  characterNotes: "",
  language: "",
  voiceId: "",
  speechRate: "",
  budgetCapUsd: "",
};

export function NewProjectForm() {
  const router = useRouter();
  const [fields, setFields] = useState<RequiredFields>(initialRequired);
  const [advanced, setAdvanced] = useState<AdvancedFields>(initialAdvanced);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [fileTags, setFileTags] = useState<UploadTag[]>([]);
  const [uploading, setUploading] = useState(false);

  function updateField<K extends keyof RequiredFields>(key: K, value: RequiredFields[K]) {
    setFields((prev) => ({ ...prev, [key]: value }));
  }

  function updateAdvanced<K extends keyof AdvancedFields>(key: K, value: AdvancedFields[K]) {
    setAdvanced((prev) => ({ ...prev, [key]: value }));
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const body: Record<string, unknown> = {
        title: fields.title,
        layout: fields.layout,
        style: fields.style,
        targetSeconds: Number(fields.targetSeconds),
        genre: fields.genre,
        audience: fields.audience,
        brief: fields.brief,
      };
      if (advanced.stylePreset) body.stylePreset = advanced.stylePreset;
      if (advanced.tone) body.tone = advanced.tone;
      if (advanced.characterNotes) body.characterNotes = advanced.characterNotes;
      if (advanced.language) body.language = advanced.language;
      if (advanced.voiceId) body.voiceId = advanced.voiceId;
      if (advanced.speechRate) body.speechRate = Number(advanced.speechRate);
      if (advanced.budgetCapUsd) body.budgetCapUsd = Number(advanced.budgetCapUsd);

      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(data?.error ?? `Request failed: ${res.status}`);
        return;
      }
      const data = (await res.json()) as { project: { id: string } };
      setProjectId(data.project.id);
    } catch {
      setError("Network error — please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  async function measureImage(file: File): Promise<{ width: number; height: number }> {
    const bitmap = await createImageBitmap(file);
    try {
      return { width: bitmap.width, height: bitmap.height };
    } finally {
      bitmap.close();
    }
  }

  async function handleContinue() {
    if (!projectId) return;
    setError(null);
    setUploading(true);
    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        if (!file) continue;
        const tag = fileTags[i] ?? "CHARACTER";
        const { width, height } = await measureImage(file);

        const presignRes = await fetch(`/api/projects/${projectId}/references`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            filename: file.name,
            mime: file.type || "application/octet-stream",
            tag,
            width,
            height,
          }),
        });
        if (!presignRes.ok) {
          const data = await presignRes.json().catch(() => null);
          setError(data?.error ?? `Upload presign failed: ${presignRes.status}`);
          return;
        }
        const { url } = (await presignRes.json()) as { url: string; key: string; referenceImageId: string };
        const putRes = await fetch(url, {
          method: "PUT",
          headers: { "Content-Type": file.type || "application/octet-stream" },
          body: file,
        });
        if (!putRes.ok) {
          setError(`Upload failed for ${file.name}: ${putRes.status}`);
          return;
        }
      }
      router.push(`/projects/${projectId}/story`);
    } catch {
      setError("Network error during upload — please try again.");
    } finally {
      setUploading(false);
    }
  }

  if (projectId) {
    return (
      <section>
        <h2>Add reference images (optional)</h2>
        {error && <p role="alert">{error}</p>}
        <input
          type="file"
          accept="image/*"
          multiple
          onChange={(e) => {
            const selected = Array.from(e.target.files ?? []);
            setFiles(selected);
            setFileTags(selected.map(() => "CHARACTER"));
          }}
        />
        {files.map((file, i) => (
          <label key={`${file.name}-${i}`}>
            {file.name}
            <select
              value={fileTags[i] ?? "CHARACTER"}
              onChange={(e) =>
                setFileTags((prev) => {
                  const next = [...prev];
                  next[i] = e.target.value as UploadTag;
                  return next;
                })
              }
            >
              {UPLOAD_TAGS.map((tag) => (
                <option key={tag} value={tag}>
                  {tag}
                </option>
              ))}
            </select>
          </label>
        ))}
        <div>
          <button type="button" onClick={handleContinue} disabled={uploading}>
            {uploading ? "Uploading…" : files.length > 0 ? "Upload & continue" : "Continue"}
          </button>
        </div>
      </section>
    );
  }

  return (
    <form onSubmit={handleCreate}>
      {error && <p role="alert">{error}</p>}

      <label>
        Title
        <input
          required
          value={fields.title}
          onChange={(e) => updateField("title", e.target.value)}
        />
      </label>

      <label>
        Layout
        <select value={fields.layout} onChange={(e) => updateField("layout", e.target.value as RequiredFields["layout"])}>
          {LAYOUTS.map((layout) => (
            <option key={layout} value={layout}>
              {layout}
            </option>
          ))}
        </select>
      </label>

      <label>
        Style
        <input
          required
          value={fields.style}
          onChange={(e) => updateField("style", e.target.value)}
        />
      </label>

      <label>
        Target length (seconds)
        <input
          required
          type="number"
          min={1}
          step={1}
          value={fields.targetSeconds}
          onChange={(e) => updateField("targetSeconds", e.target.value)}
        />
      </label>

      <label>
        Genre
        <input
          required
          value={fields.genre}
          onChange={(e) => updateField("genre", e.target.value)}
        />
      </label>

      <label>
        Audience
        <input
          required
          value={fields.audience}
          onChange={(e) => updateField("audience", e.target.value)}
        />
      </label>

      <label>
        Brief
        <textarea
          required
          value={fields.brief}
          onChange={(e) => updateField("brief", e.target.value)}
        />
      </label>

      <details open={advancedOpen} onToggle={(e) => setAdvancedOpen((e.target as HTMLDetailsElement).open)}>
        <summary>Advanced</summary>

        <label>
          Style preset
          <input value={advanced.stylePreset} onChange={(e) => updateAdvanced("stylePreset", e.target.value)} />
        </label>

        <label>
          Tone
          <input value={advanced.tone} onChange={(e) => updateAdvanced("tone", e.target.value)} />
        </label>

        <label>
          Character notes
          <textarea
            value={advanced.characterNotes}
            onChange={(e) => updateAdvanced("characterNotes", e.target.value)}
          />
        </label>

        <label>
          Language
          <input value={advanced.language} onChange={(e) => updateAdvanced("language", e.target.value)} />
        </label>

        <label>
          Voice ID
          <input value={advanced.voiceId} onChange={(e) => updateAdvanced("voiceId", e.target.value)} />
        </label>

        <label>
          Speech rate (%)
          <input
            type="number"
            step={1}
            value={advanced.speechRate}
            onChange={(e) => updateAdvanced("speechRate", e.target.value)}
          />
        </label>

        <label>
          Budget cap (USD)
          <input
            type="number"
            min={0}
            step="0.01"
            value={advanced.budgetCapUsd}
            onChange={(e) => updateAdvanced("budgetCapUsd", e.target.value)}
          />
        </label>
      </details>

      <button type="submit" disabled={submitting}>
        {submitting ? "Creating…" : "Create project"}
      </button>
    </form>
  );
}
