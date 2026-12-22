"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ScriptStylePicker } from "../../ScriptStylePicker";
import type { ScriptStyleId } from "@storyreel/core/src/schemas/scriptStyle";
import { LANGUAGE_CATALOG } from "@storyreel/core/src/schemas/languageVoice";
import { styleModes } from "@storyreel/core/src/media/styleModes";

/**
 * `/projects/new` setup wizard form (ARCHITECTURE.md §4.1, §4.3, §11).
 * A plain controlled form (no form-library dependency) for every
 * `createProjectInputSchema` field (apps/web/src/app/api/projects/route.ts):
 * required — title, layout, creationMode, styleMode, style, targetSeconds,
 * genre, audience, brief; `sourceText` required only in ADAPTATION mode;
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
 *
 * The style field stays visible and editable in all three style modes:
 * selecting REALISTIC or CARTOON prefills it with that mode's baseline
 * text (`styleModes.*` from `@storyreel/core`, the same catalog `route.ts`
 * seeds server-side when the field is left empty); the user can edit that
 * text before submitting, and whatever is currently in the field is sent
 * as `style`.
 */

const LAYOUTS = ["LANDSCAPE", "PORTRAIT", "SQUARE"] as const;
const UPLOAD_TAGS = ["CHARACTER", "STYLE"] as const;
type UploadTag = (typeof UPLOAD_TAGS)[number];
const CREATION_MODES = ["AI_GENERATED", "ADAPTATION"] as const;
const CREATION_MODE_LABELS: Record<(typeof CREATION_MODES)[number], string> = {
  AI_GENERATED: "Write an original story",
  ADAPTATION: "Adapt a Story",
};
const STYLE_MODES = ["REALISTIC", "CARTOON", "CUSTOM"] as const;
const STYLE_MODE_LABELS: Record<(typeof STYLE_MODES)[number], string> = {
  REALISTIC: "Realistic",
  CARTOON: "Cartoon",
  CUSTOM: "Custom",
};

interface RequiredFields {
  title: string;
  layout: (typeof LAYOUTS)[number];
  creationMode: (typeof CREATION_MODES)[number];
  sourceText: string;
  styleMode: (typeof STYLE_MODES)[number];
  style: string;
  targetSeconds: string;
  genre: string;
  audience: string;
  brief: string;
  scriptStyle: ScriptStyleId;
  language: string;
  voiceId: string;
}

interface AdvancedFields {
  stylePreset: string;
  characterNotes: string;
  speechRate: string;
  budgetCapUsd: string;
  ttsEngine: string;
  imageProvider: string;
  motionProvider: string;
}

const initialRequired: RequiredFields = {
  title: "",
  layout: "LANDSCAPE",
  creationMode: "AI_GENERATED",
  sourceText: "",
  styleMode: "REALISTIC",
  style: styleModes.REALISTIC,
  targetSeconds: "60",
  genre: "",
  audience: "",
  brief: "",
  scriptStyle: "conversation",
  language: "my-MM",
  voiceId: "my-MM-NilarNeural",
};

const initialAdvanced: AdvancedFields = {
  stylePreset: "",
  characterNotes: "",
  speechRate: "",
  budgetCapUsd: "",
  ttsEngine: "edge",
  imageProvider: "auto",
  motionProvider: "auto",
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
        creationMode: fields.creationMode,
        styleMode: fields.styleMode,
        // The style field is always visible and editable (REALISTIC/
        // CARTOON start prefilled with that mode's baseline, see the
        // Style mode <select>'s onChange below); whatever text is
        // currently in it is sent as-is. `POST /api/projects`'s own
        // seed-when-empty fallback (Task 1) still applies if this is
        // somehow empty.
        style: fields.style,
        targetSeconds: Number(fields.targetSeconds),
        genre: fields.genre,
        audience: fields.audience,
        brief: fields.brief,
        tone: fields.scriptStyle,
        language: fields.language,
        voiceId: fields.voiceId,
      };
      if (fields.creationMode === "ADAPTATION") body.sourceText = fields.sourceText;
      if (advanced.stylePreset) body.stylePreset = advanced.stylePreset;
      if (advanced.characterNotes) body.characterNotes = advanced.characterNotes;
      // Always sent, including the untouched default (0) -- the slider
      // (unlike the old free-text input) always has a concrete value, and
      // the spec's own Success criteria name an explicit speechRate: 0 on
      // an untouched submit.
      body.speechRate = Number(advanced.speechRate || "0");
      if (advanced.budgetCapUsd) body.budgetCapUsd = Number(advanced.budgetCapUsd);
      if (advanced.ttsEngine) body.ttsEngine = advanced.ttsEngine;
      if (advanced.imageProvider) body.imageProvider = advanced.imageProvider;
      if (advanced.motionProvider) body.motionProvider = advanced.motionProvider;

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
      <section className="upload-card">
        <div>
          <p className="eyebrow">Optional · step 2 of 2</p>
          <h2>Add reference images</h2>
          <p>Upload a character or style reference to help keep your scenes consistent.</p>
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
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
          <label className="upload-file-row" key={`${file.name}-${i}`}>
            <span>{file.name}</span>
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
          <button className="button button-primary" type="button" onClick={handleContinue} disabled={uploading}>
            {uploading ? "Uploading…" : files.length > 0 ? "Upload & continue" : "Continue"}
          </button>
        </div>
      </section>
    );
  }

  return (
    <form className="project-form" onSubmit={handleCreate}>
      {error && <p className="form-error" role="alert">{error}</p>}

      <label className="field field-wide">
        Creation mode
        <select
          value={fields.creationMode}
          onChange={(e) => updateField("creationMode", e.target.value as RequiredFields["creationMode"])}
        >
          {CREATION_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {CREATION_MODE_LABELS[mode]}
            </option>
          ))}
        </select>
      </label>

      <label className="field">
        Title
        <input
          required
          value={fields.title}
          onChange={(e) => updateField("title", e.target.value)}
        />
      </label>

      <label className="field">
        Layout
        <select value={fields.layout} onChange={(e) => updateField("layout", e.target.value as RequiredFields["layout"])}>
          {LAYOUTS.map((layout) => (
            <option key={layout} value={layout}>
              {layout}
            </option>
          ))}
        </select>
      </label>

      <label className="field">
        Style mode
        <select
          value={fields.styleMode}
          onChange={(e) => {
            const nextStyleMode = e.target.value as RequiredFields["styleMode"];
            updateField("styleMode", nextStyleMode);
            // REALISTIC/CARTOON prefill the style field with that mode's
            // baseline text -- the user can still see and edit it (spec).
            if (nextStyleMode === "REALISTIC") updateField("style", styleModes.REALISTIC);
            if (nextStyleMode === "CARTOON") updateField("style", styleModes.CARTOON);
            // CUSTOM starts blank, same as before this field was always
            // shown -- unless the field already holds user-authored text
            // (not one of the two baselines), which stays untouched.
            if (
              nextStyleMode === "CUSTOM" &&
              (fields.style === styleModes.REALISTIC || fields.style === styleModes.CARTOON)
            ) {
              updateField("style", "");
            }
          }}
        >
          {STYLE_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {STYLE_MODE_LABELS[mode]}
            </option>
          ))}
        </select>
      </label>

      <label className="field field-wide">
        Style
        <textarea
          required
          placeholder="e.g. warm watercolor storybook"
          value={fields.style}
          onChange={(e) => updateField("style", e.target.value)}
        />
      </label>

      <label className="field">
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

      <label className="field">
        Genre
        <input
          required
          value={fields.genre}
          onChange={(e) => updateField("genre", e.target.value)}
        />
      </label>

      <label className="field">
        Audience
        <input
          required
          placeholder="e.g. families, ages 6–10"
          value={fields.audience}
          onChange={(e) => updateField("audience", e.target.value)}
        />
      </label>

      <div className="field-wide">
        <ScriptStylePicker
          value={fields.scriptStyle}
          onChange={(scriptStyle) => updateField("scriptStyle", scriptStyle)}
          languageCode={fields.language || "my-MM"}
        />
      </div>

      <label className="field">
        Language
        <select
          value={fields.language}
          onChange={(e) => {
            const nextLanguage = e.target.value;
            const entry = LANGUAGE_CATALOG[nextLanguage];
            const defaultVoice = entry?.voices.find((voice) => voice.default)?.id ?? "";
            updateField("language", nextLanguage);
            updateField("voiceId", defaultVoice);
            if (nextLanguage !== "my-MM" && advanced.ttsEngine === "myanmar_tts") {
              updateAdvanced("ttsEngine", "edge");
            }
          }}
        >
          {Object.entries(LANGUAGE_CATALOG).map(([code, entry]) => (
            <option key={code} value={code}>
              {entry.label}
            </option>
          ))}
        </select>
      </label>

      <label className="field">
        Voice
        <select value={fields.voiceId} onChange={(e) => updateField("voiceId", e.target.value)}>
          {(LANGUAGE_CATALOG[fields.language]?.voices ?? []).map((voice) => (
            <option key={voice.id} value={voice.id}>
              {voice.label}
            </option>
          ))}
        </select>
        {advanced.ttsEngine === "myanmar_tts" && (
          <p className="form-hint">
            MyanmarTTS uses its own Burmese voice; this voice is used only if it falls back to edge-tts.
          </p>
        )}
      </label>

      {fields.creationMode === "ADAPTATION" && (
        <label className="field field-wide">
          Paste your story text
          <textarea
            required
            value={fields.sourceText}
            onChange={(e) => updateField("sourceText", e.target.value)}
          />
        </label>
      )}

      <label className="field field-wide">
        Brief
        <textarea
          required
          placeholder={
            fields.creationMode === "ADAPTATION"
              ? "A short genre/tone note for the adaptation (e.g. 'keep it whimsical, aimed at kids')."
              : "Describe what happens in your video, the feeling you want, and how it should end. A few sentences is enough."
          }
          value={fields.brief}
          onChange={(e) => updateField("brief", e.target.value)}
        />
      </label>

      <details open={advancedOpen} onToggle={(e) => setAdvancedOpen((e.target as HTMLDetailsElement).open)}>
        <summary>Advanced</summary>

        <div className="advanced-fields">
          <label className="field">
            Style preset
            <input value={advanced.stylePreset} onChange={(e) => updateAdvanced("stylePreset", e.target.value)} />
          </label>
          <label className="field field-wide">
            Character notes
            <textarea
              value={advanced.characterNotes}
              onChange={(e) => updateAdvanced("characterNotes", e.target.value)}
            />
          </label>
          <label className="field">
            Voice engine
            <select value={advanced.ttsEngine} onChange={(e) => updateAdvanced("ttsEngine", e.target.value)}>
              <option value="edge">edge-tts (default, free, unlimited)</option>
              <option value="myanmar_tts" disabled={fields.language !== "my-MM"}>
                MyanmarTTS (Burmese-specific, free, small daily quota — falls back to edge-tts automatically)
              </option>
              <option value="muse">Muse (Meta Muse realtime voice)</option>
            </select>
          </label>
          <label className="field">
            Image provider
            <select value={advanced.imageProvider} onChange={(e) => updateAdvanced("imageProvider", e.target.value)}>
              <option value="auto">Auto (default)</option>
              <option value="openai">OpenAI</option>
              <option value="muse">Muse (Meta Muse)</option>
            </select>
          </label>
          <label className="field">
            Motion provider
            <select value={advanced.motionProvider} onChange={(e) => updateAdvanced("motionProvider", e.target.value)}>
              <option value="auto">Auto (default)</option>
              <option value="muse">Muse (Meta Muse)</option>
            </select>
          </label>
          <label className="field">
            Speech rate (%) <span>{advanced.speechRate || 0}%</span>
            <input
              type="range"
              min={-20}
              max={20}
              step={5}
              value={advanced.speechRate || "0"}
              disabled={advanced.ttsEngine === "myanmar_tts"}
              onChange={(e) => updateAdvanced("speechRate", e.target.value)}
            />
            {advanced.ttsEngine === "myanmar_tts" && (
              <p className="form-hint">
                MyanmarTTS does not support speech rate; it applies only if it falls back to edge-tts.
              </p>
            )}
          </label>
          <label className="field">
            Budget cap (USD)
            <input
              type="number"
              min={0}
              step="0.01"
              value={advanced.budgetCapUsd}
              onChange={(e) => updateAdvanced("budgetCapUsd", e.target.value)}
            />
          </label>
        </div>
      </details>

      <div className="form-actions">
        <p className="form-note">You can review the story and scenes before anything is exported.</p>
        <button className="button button-primary" type="submit" disabled={submitting}>
          {submitting ? "Creating…" : "Create project →"}
        </button>
      </div>
    </form>
  );
}
