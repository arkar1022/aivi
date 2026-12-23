"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

/**
 * `/projects/:id/characters` client half (this task's Goal). Plain
 * controlled UI, same convention as `story/StoryReview.tsx` (no form
 * library, direct `fetch` calls to the existing/new REST routes).
 *
 * - "Generate"/"Regenerate" per character: `POST
 *   /api/projects/:id/characters/generate` body `{ ids: [characterId] }`
 *   (Task 4's route, scoped to one character here).
 * - "Lock this one" per take: `POST
 *   /api/projects/:id/characters/:cid/lock` body `{ assetId }` (this
 *   task's new route).
 * - Upload fallback: measures the chosen file's pixel dimensions
 *   client-side (an offscreen `Image`, same "caller supplies width/height"
 *   contract `references/route.ts` and this task's `upload/route.ts` use),
 *   presigns via `POST .../upload`, then `PUT`s the file straight to the
 *   returned URL.
 * - The board refreshes its server-rendered takes after a completed image
 *   job, lock, upload, or matching SSE message.
 */
interface CharacterTake {
  id: string;
  characterId: string | null;
  version: number;
  source: string;
  storageKey: string;
  /** Which model/engine actually generated this take (e.g. "gemini",
   * "openai", "cloudflare"), read from Asset.params.provider. Null for an
   * older take persisted before this labelling existed. */
  provider: string | null;
}

/** Same short-label mapping as SceneBoard.tsx's own `providerDisplayName`. */
function providerDisplayName(provider: string | null): string | null {
  if (!provider) return null;
  const name = provider.split(":")[0] ?? provider;
  const labels: Record<string, string> = {
    gemini: "Gemini",
    openai: "OpenAI",
    "openai-image": "OpenAI",
    cloudflare: "Cloudflare",
    meta_muse: "Meta Muse",
    mock: "Mock (dev)",
  };
  return labels[name] ?? name;
}

interface CharacterBoardCharacter {
  id: string;
  slug: string;
  name: string;
  lockedAssetId: string | null;
  order: number;
  assets: CharacterTake[];
}

interface ObjectTake {
  id: string;
  objectId: string | null;
  version: number;
  source: string;
  storageKey: string;
  provider: string | null;
}

interface ObjectBoardObject {
  id: string;
  slug: string;
  name: string;
  kind: string;
  lockedAssetId: string | null;
  order: number;
  assets: ObjectTake[];
}

interface CharacterBoardProps {
  projectId: string;
  initialCharacters: CharacterBoardCharacter[];
  initialObjects: ObjectBoardObject[];
  initialImageProvider: string;
  projectVersion: number;
}

type CharacterJobStatus = "QUEUED" | "RUNNING" | "WAITING_CREDENTIAL" | "SUCCEEDED" | "FAILED" | "CANCELLED";
type CharacterJob = { id: string; status: CharacterJobStatus };

export function CharacterBoard({ projectId, initialCharacters, initialObjects, initialImageProvider, projectVersion }: CharacterBoardProps) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [imageProvider, setImageProvider] = useState(initialImageProvider);
  const [imageProviderVersion, setImageProviderVersion] = useState(projectVersion);
  const [imageProviderSaving, setImageProviderSaving] = useState(false);

  // Same `PATCH /api/projects/:id` field SceneBoard.tsx's own picker
  // writes -- processors/characterImage.ts and objectImage.ts both read
  // this same `project.imageProvider` column, so either board can set it.
  async function handleImageProviderChange(next: string) {
    const previous = imageProvider;
    setImageProvider(next);
    setImageProviderSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${projectId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageProvider: next, version: imageProviderVersion }),
      });
      if (!res.ok) {
        setImageProvider(previous);
        setError(`Could not save the image model choice (request failed: ${res.status}).`);
        return;
      }
      const data = (await res.json()) as { project: { version: number } };
      setImageProviderVersion(data.project.version);
    } catch {
      setImageProvider(previous);
      setError("Network error while saving the image model choice — please try again.");
    } finally {
      setImageProviderSaving(false);
    }
  }

  // Subscribes once for the whole board: the SSE payload carries no
  // per-character id (`apps/worker/src/lib/redisPubSub.ts`'s
  // `publishJobProgress({ projectId, type, status })`), only
  // `type: "CHARACTER_IMAGE"` project-wide, so any finished CHARACTER_IMAGE
  // job refreshes the whole board rather than one card.
  useEffect(() => {
    const source = new EventSource(`/api/projects/${projectId}/events`);
    source.onmessage = (event) => {
      let message: { type?: string; status?: string };
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.type !== "CHARACTER_IMAGE" && message.type !== "OBJECT_IMAGE") return;
      if (message.status === "SUCCEEDED" || message.status === "FAILED") {
        router.refresh();
      }
    };

    return () => {
      source.close();
    };
  }, [projectId, router]);

  // Bug fix: this board had no next-step affordance at all once every
  // character was locked -- the only way forward was guessing/typing
  // "/scenes" in the URL bar, which (separately fixed in SceneBoard.tsx)
  // used to render as an empty-looking page with no error if clicked
  // before scene image generation would actually work (characters not
  // locked yet) or before SCENE_SCRIPT had finished.
  const allCharactersLocked = initialCharacters.length > 0 && initialCharacters.every((c) => c.lockedAssetId);
  const allObjectsLocked = initialObjects.length === 0 || initialObjects.every((o) => o.lockedAssetId);
  const allLocked = allCharactersLocked && allObjectsLocked;

  return (
    <section>
      {error && <p role="alert">{error}</p>}
      <label className="field image-provider-field">
        Image model
        <select
          value={imageProvider}
          disabled={imageProviderSaving}
          onChange={(e) => void handleImageProviderChange(e.target.value)}
        >
          <option value="auto">Auto (free Cloudflare model first, OpenAI when character consistency needs it)</option>
          <option value="openai">Always OpenAI (consistent look across every image, no free tier)</option>
          <option value="muse">Always Meta Muse (most photorealistic, best for real-human-photo likeness)</option>
        </select>
        <span className="field-hint">
          Applies to every character and object image generated after this change (and to scenes too — this is the
          same setting as the Scenes page's picker). If Realistic mode still looks illustrated, switch to Meta Muse.
        </span>
      </label>
      <ul>
        {initialCharacters.map((character) => (
          <CharacterCard key={character.id} projectId={projectId} character={character} onError={setError} />
        ))}
      </ul>
      {initialObjects.length > 0 && (
        <>
          <h2>Objects</h2>
          <ul>
            {initialObjects.map((object) => (
              <ObjectCard key={object.id} projectId={projectId} object={object} onError={setError} />
            ))}
          </ul>
        </>
      )}
      {allLocked ? (
        <p>
          {initialObjects.length > 0 ? "Every character and object is locked." : "Every character is locked."}{" "}
          <a href={`/projects/${projectId}/scenes`}>Continue to scene review →</a>
        </p>
      ) : (
        <p>
          {initialObjects.length > 0
            ? "Generate and lock a reference take for every character and object above before continuing to scenes."
            : "Generate and lock a reference take for every character above before continuing to scenes."}
        </p>
      )}
    </section>
  );
}

function CharacterCard({
  projectId,
  character,
  onError,
}: {
  projectId: string;
  character: CharacterBoardCharacter;
  onError: (message: string | null) => void;
}) {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  const [job, setJob] = useState<CharacterJob | null>(null);
  const [generationFailed, setGenerationFailed] = useState(false);
  const [generationRequestError, setGenerationRequestError] = useState<string | null>(null);
  const [statusCheckFailed, setStatusCheckFailed] = useState(false);
  const [locking, setLocking] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const jobStorageKey = `storyreel:character-job:${projectId}:${character.id}`;
  const generating = submitting || job !== null;

  // Keep the job visible after a reload; its ID is scoped to this card.
  useEffect(() => {
    const savedJobId = window.localStorage.getItem(jobStorageKey);
    if (savedJobId) setJob({ id: savedJobId, status: "QUEUED" });
  }, [jobStorageKey]);

  useEffect(() => {
    if (!job) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function checkStatus() {
      try {
        const res = await fetch(`/api/projects/${projectId}/characters/jobs/${job!.id}`, { cache: "no-store" });
        if (!res.ok) throw new Error(`Status request failed: ${res.status}`);
        const latest = (await res.json()) as CharacterJob;
        if (stopped) return;
        setStatusCheckFailed(false);
        if (latest.status === "SUCCEEDED" || latest.status === "FAILED" || latest.status === "CANCELLED") {
          window.localStorage.removeItem(jobStorageKey);
          setJob(null);
          if (latest.status === "SUCCEEDED") {
            setGenerationFailed(false);
            router.refresh();
          } else {
            setGenerationFailed(true);
          }
          return;
        }
        setJob((current) => current?.id === latest.id ? latest : current);
      } catch {
        // A transient network error does not mean the image job stopped.
        if (!stopped) setStatusCheckFailed(true);
      }
      if (!stopped) timer = setTimeout(checkStatus, 2500);
    }

    void checkStatus();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [job?.id, projectId, jobStorageKey, router]);

  async function handleGenerate() {
    onError(null);
    setGenerationFailed(false);
    setGenerationRequestError(null);
    setStatusCheckFailed(false);
    setSubmitting(true);
    try {
      // "Regenerate" (an existing take already exists) always forces a new
      // version; plain "Generate" (no assets yet) keeps the existing-Job
      // reuse behavior, per fix-track-end finding 4c.
      const body =
        character.assets.length > 0 || generationFailed ? { ids: [character.id], force: true } : { ids: [character.id] };
      const res = await fetch(`/api/projects/${projectId}/characters/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setGenerationRequestError(data?.message ?? data?.error ?? `Request failed: ${res.status}`);
        return;
      }
      const data = (await res.json()) as { jobs?: CharacterJob[] };
      const nextJob = data.jobs?.[0];
      if (!nextJob) {
        setGenerationRequestError(`No image job was started for ${character.name}.`);
        return;
      }
      if (nextJob.status === "SUCCEEDED") {
        router.refresh();
      } else if (nextJob.status === "FAILED" || nextJob.status === "CANCELLED") {
        setGenerationFailed(true);
      } else {
        window.localStorage.setItem(jobStorageKey, nextJob.id);
        setJob(nextJob);
      }
    } catch {
      setGenerationRequestError("Network error — please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLock(assetId: string) {
    onError(null);
    setLocking(assetId);
    try {
      const res = await fetch(`/api/projects/${projectId}/characters/${character.id}/lock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assetId }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        onError(data?.error ?? `Request failed: ${res.status}`);
        return;
      }
      router.refresh();
    } catch {
      onError("Network error — please try again.");
    } finally {
      setLocking(null);
    }
  }

  /** Reads a `File`'s pixel dimensions via an offscreen `Image`, never the file's bytes server-side. */
  function measureImage(file: File): Promise<{ width: number; height: number }> {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve({ width: img.naturalWidth, height: img.naturalHeight });
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("could not read image dimensions"));
      };
      img.src = url;
    });
  }

  async function handleUpload(file: File) {
    onError(null);
    setUploading(true);
    try {
      const { width, height } = await measureImage(file);
      const presignRes = await fetch(`/api/projects/${projectId}/characters/${character.id}/upload`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: file.name, mime: file.type || "application/octet-stream", width, height }),
      });
      if (!presignRes.ok) {
        const data = await presignRes.json().catch(() => null);
        onError(data?.error ?? `Request failed: ${presignRes.status}`);
        return;
      }
      const { url } = (await presignRes.json()) as { url: string };

      const putRes = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": file.type || "application/octet-stream" },
        body: file,
      });
      if (!putRes.ok) {
        onError(`Upload failed: ${putRes.status}`);
        return;
      }

      router.refresh();
    } catch {
      onError("Network error — please try again.");
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  return (
    <li>
      <h2>{character.name}</h2>
      <button type="button" onClick={handleGenerate} disabled={generating} aria-busy={generating}>
        {submitting ? "Starting…" : job?.status === "QUEUED" ? "Queued…" : job ? "Generating…" : generationFailed ? "Retry generation" : character.assets.length > 0 ? "Regenerate" : "Generate"}
      </button>
      {generating && (
        <div className="character-generation-status" role="status" aria-live="polite">
          <progress aria-label={`Image generation progress for ${character.name}`} />
          <span> {submitting ? `Starting ${character.name}…` : job?.status === "QUEUED" ? `${character.name} is queued for image generation…` : job?.status === "WAITING_CREDENTIAL" ? `${character.name} is waiting for an image provider…` : `Generating an image for ${character.name}…`}</span>
        </div>
      )}
      {statusCheckFailed && <p role="alert">Could not check progress for {character.name}. Retrying…</p>}
      {generationRequestError && <p role="alert">{generationRequestError}</p>}
      {generationFailed && <p role="alert">Image generation failed for {character.name}. Try again.</p>}

      <ul>
        {character.assets.map((asset) => {
          const isLocked = character.lockedAssetId === asset.id;
          return (
            <li key={asset.id}>
              {/* eslint-disable-next-line @next/next/no-img-element -- a plain <img> is fine for a presigned-redirect URL that changes per request */}
              <img
                src={`/api/projects/${projectId}/assets/${asset.id}`}
                alt={`take v${asset.version} (${asset.source})`}
                title={asset.storageKey}
                width={160}
                height={160}
              />
              {providerDisplayName(asset.provider) && <p>via {providerDisplayName(asset.provider)}</p>}
              {isLocked ? (
                <span>Locked</span>
              ) : (
                <button type="button" onClick={() => handleLock(asset.id)} disabled={locking === asset.id}>
                  {locking === asset.id ? "Locking…" : "Lock this one"}
                </button>
              )}
            </li>
          );
        })}
      </ul>

      <label>
        Upload a replacement take
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          disabled={uploading}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void handleUpload(file);
          }}
        />
      </label>
    </li>
  );
}

/**
 * Structural copy of `CharacterCard` (same Generate/Regenerate, takes list,
 * "Lock this one", upload fallback) for `StoryObject` instead of
 * `Character`. Generate is project-scoped (`POST
 * /api/projects/:id/objects/generate` with `{ ids: [objectId] }`, per Task
 * 8's route -- not a per-object URL); lock/upload are per-object
 * (`/api/projects/:id/objects/:oid/lock` and `/upload`), matching
 * `CharacterCard`'s per-character routes.
 */
function ObjectCard({
  projectId,
  object,
  onError,
}: {
  projectId: string;
  object: ObjectBoardObject;
  onError: (message: string | null) => void;
}) {
  const router = useRouter();
  const [generating, setGenerating] = useState(false);
  const [locking, setLocking] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  async function handleGenerate() {
    onError(null);
    setGenerating(true);
    try {
      const body = object.assets.length > 0 ? { ids: [object.id], force: true } : { ids: [object.id] };
      const res = await fetch(`/api/projects/${projectId}/objects/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        onError(data?.error ?? `Request failed: ${res.status}`);
        return;
      }
    } catch {
      onError("Network error — please try again.");
    } finally {
      setGenerating(false);
    }
  }

  async function handleLock(assetId: string) {
    onError(null);
    setLocking(assetId);
    try {
      const res = await fetch(`/api/projects/${projectId}/objects/${object.id}/lock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assetId }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        onError(data?.error ?? `Request failed: ${res.status}`);
        return;
      }
      router.refresh();
    } catch {
      onError("Network error — please try again.");
    } finally {
      setLocking(null);
    }
  }

  /** Same offscreen-`Image` dimension read as `CharacterCard`'s `measureImage`. */
  function measureImage(file: File): Promise<{ width: number; height: number }> {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve({ width: img.naturalWidth, height: img.naturalHeight });
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("could not read image dimensions"));
      };
      img.src = url;
    });
  }

  async function handleUpload(file: File) {
    onError(null);
    setUploading(true);
    try {
      const { width, height } = await measureImage(file);
      const presignRes = await fetch(`/api/projects/${projectId}/objects/${object.id}/upload`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: file.name, mime: file.type || "application/octet-stream", width, height }),
      });
      if (!presignRes.ok) {
        const data = await presignRes.json().catch(() => null);
        onError(data?.error ?? `Request failed: ${presignRes.status}`);
        return;
      }
      const { url } = (await presignRes.json()) as { url: string };

      const putRes = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": file.type || "application/octet-stream" },
        body: file,
      });
      if (!putRes.ok) {
        onError(`Upload failed: ${putRes.status}`);
        return;
      }

      router.refresh();
    } catch {
      onError("Network error — please try again.");
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  return (
    <li>
      <h3>
        {object.name} <small>({object.kind})</small>
      </h3>
      <button type="button" onClick={handleGenerate} disabled={generating}>
        {generating ? "Generating…" : object.assets.length > 0 ? "Regenerate" : "Generate"}
      </button>

      <ul>
        {object.assets.map((asset) => {
          const isLocked = object.lockedAssetId === asset.id;
          return (
            <li key={asset.id}>
              {/* eslint-disable-next-line @next/next/no-img-element -- a plain <img> is fine for a presigned-redirect URL that changes per request */}
              <img
                src={`/api/projects/${projectId}/assets/${asset.id}`}
                alt={`take v${asset.version} (${asset.source})`}
                title={asset.storageKey}
                width={160}
                height={160}
              />
              {providerDisplayName(asset.provider) && <p>via {providerDisplayName(asset.provider)}</p>}
              {isLocked ? (
                <span>Locked</span>
              ) : (
                <button type="button" onClick={() => handleLock(asset.id)} disabled={locking === asset.id}>
                  {locking === asset.id ? "Locking…" : "Lock this one"}
                </button>
              )}
            </li>
          );
        })}
      </ul>

      <label>
        Upload a replacement take
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          disabled={uploading}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void handleUpload(file);
          }}
        />
      </label>
    </li>
  );
}
