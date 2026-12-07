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
 * - No board-read API route is in this task's Files allowed, so after any
 *   mutation (or an SSE `CHARACTER_IMAGE` `SUCCEEDED`/`FAILED` message)
 *   this calls `router.refresh()`: the server component re-runs its own
 *   scoped Prisma queries and this component re-renders with fresh props.
 */
interface CharacterTake {
  id: string;
  characterId: string | null;
  version: number;
  source: string;
  storageKey: string;
}

interface CharacterBoardCharacter {
  id: string;
  slug: string;
  name: string;
  lockedAssetId: string | null;
  order: number;
  assets: CharacterTake[];
}

interface CharacterBoardProps {
  projectId: string;
  initialCharacters: CharacterBoardCharacter[];
}

export function CharacterBoard({ projectId, initialCharacters }: CharacterBoardProps) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);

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
      if (message.type !== "CHARACTER_IMAGE") return;
      if (message.status === "SUCCEEDED" || message.status === "FAILED") {
        router.refresh();
      }
    };

    return () => {
      source.close();
    };
  }, [projectId, router]);

  return (
    <section>
      {error && <p role="alert">{error}</p>}
      <ul>
        {initialCharacters.map((character) => (
          <CharacterCard key={character.id} projectId={projectId} character={character} onError={setError} />
        ))}
      </ul>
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
  const [generating, setGenerating] = useState(false);
  const [locking, setLocking] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  async function handleGenerate() {
    onError(null);
    setGenerating(true);
    try {
      // "Regenerate" (an existing take already exists) always forces a new
      // version; plain "Generate" (no assets yet) keeps the existing-Job
      // reuse behavior, per fix-track-end finding 4c.
      const body =
        character.assets.length > 0 ? { ids: [character.id], force: true } : { ids: [character.id] };
      const res = await fetch(`/api/projects/${projectId}/characters/generate`, {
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
      <button type="button" onClick={handleGenerate} disabled={generating}>
        {generating ? "Generating…" : character.assets.length > 0 ? "Regenerate" : "Generate"}
      </button>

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
