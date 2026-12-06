"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * `/projects/:id/story` review/edit screen (ARCHITECTURE.md §4.1, §4.3,
 * §5, §6.1). Plain controlled UI, same convention as
 * `projects/new/NewProjectForm.tsx` (no form-library/CSS dependency,
 * direct `fetch` calls to the existing REST routes).
 *
 * - "Generate story" (`status === "DRAFT"`): `POST
 *   /api/projects/:id/story/generate`, the same idempotent-enqueue route
 *   Task 4 built.
 * - While `status === "DRAFT"` or a STORY_PLAN job is in flight (tracked
 *   locally from the moment "Generate story" is clicked), subscribes to
 *   `/api/projects/:id/events` (the existing SSE route/contract — plain
 *   `data: {"projectId","type","status"}` messages, no new wiring) to show
 *   live progress, and re-fetches `GET /api/projects/:id` on a
 *   `SUCCEEDED`/`FAILED` STORY_PLAN message to pick up the generated
 *   story + Character rows.
 * - Character cards: editable `name` / `description` / `imagePrompt`;
 *   saved on blur via `PATCH /api/projects/:id/characters/:cid`.
 * - "Approve characters" (`status === "STORY_READY"`): `POST
 *   /projects/:id/story/approve` (this task's new route — sets
 *   `status="CHARACTERS_READY"` and enqueues `SCENE_SCRIPT` in one request).
 */

interface CharacterCard {
  id: string;
  slug: string;
  name: string;
  description: string;
  imagePrompt: string;
  visualAnchor: string;
  order: number;
}

interface StoryPlanJson {
  title?: string;
  logline?: string;
  synopsis?: string;
  style_block?: string;
}

interface StoryReviewProps {
  projectId: string;
  initialStatus: string;
  initialStory: Record<string, unknown> | null;
  initialCharacters: CharacterCard[];
}

interface ProjectStateResponse {
  project: {
    status: string;
    story: StoryPlanJson | null;
    characters: CharacterCard[];
  };
}

export function StoryReview({ projectId, initialStatus, initialStory, initialCharacters }: StoryReviewProps) {
  const [status, setStatus] = useState(initialStatus);
  const [story, setStory] = useState<StoryPlanJson | null>(initialStory);
  const [characters, setCharacters] = useState<CharacterCard[]>(initialCharacters);
  const [jobInFlight, setJobInFlight] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [approving, setApproving] = useState(false);

  const refetchProject = useCallback(async () => {
    const res = await fetch(`/api/projects/${projectId}`);
    if (!res.ok) return;
    const data = (await res.json()) as ProjectStateResponse;
    setStatus(data.project.status);
    setStory(data.project.story);
    setCharacters(data.project.characters);
  }, [projectId]);

  // Subscribe to SSE while waiting on a STORY_PLAN job: either the project
  // hasn't started one yet (status === "DRAFT") or one was just enqueued
  // from this screen (jobInFlight, set on "Generate story" click and
  // cleared on SUCCEEDED/FAILED below).
  useEffect(() => {
    if (status !== "DRAFT" && !jobInFlight) return;

    const source = new EventSource(`/api/projects/${projectId}/events`);
    source.onmessage = (event) => {
      let message: { type?: string; status?: string };
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.type !== "STORY_PLAN") return;

      if (message.status === "SUCCEEDED" || message.status === "FAILED") {
        setJobInFlight(false);
        setProgress(message.status === "FAILED" ? "Story generation failed." : null);
        void refetchProject();
      } else if (message.status) {
        setProgress(`Generating story… (${message.status})`);
      }
    };

    return () => {
      source.close();
    };
  }, [projectId, status, jobInFlight, refetchProject]);

  async function handleGenerateStory() {
    setError(null);
    setGenerating(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/story/generate`, { method: "POST" });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(data?.error ?? `Request failed: ${res.status}`);
        return;
      }
      setJobInFlight(true);
      setProgress("Generating story… (QUEUED)");
    } catch {
      setError("Network error — please try again.");
    } finally {
      setGenerating(false);
    }
  }

  async function handleApproveCharacters() {
    setError(null);
    setApproving(true);
    try {
      const res = await fetch(`/projects/${projectId}/story/approve`, { method: "POST" });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(data?.error ?? `Request failed: ${res.status}`);
        return;
      }
      setStatus("CHARACTERS_READY");
    } catch {
      setError("Network error — please try again.");
    } finally {
      setApproving(false);
    }
  }

  return (
    <section>
      {error && <p role="alert">{error}</p>}
      {progress && <p>{progress}</p>}

      {status === "DRAFT" && (
        <button type="button" onClick={handleGenerateStory} disabled={generating || jobInFlight}>
          {generating || jobInFlight ? "Generating…" : "Generate story"}
        </button>
      )}

      {story && (
        <article>
          <h2>{story.title ?? ""}</h2>
          <p>{story.logline ?? ""}</p>
          <p>{story.synopsis ?? ""}</p>
          <p>{story.style_block ?? ""}</p>
        </article>
      )}

      {characters.length > 0 && (
        <ul>
          {characters.map((character) => (
            <CharacterCardItem
              key={character.id}
              projectId={projectId}
              character={character}
              onSaved={(updated) =>
                setCharacters((prev) => prev.map((c) => (c.id === updated.id ? { ...c, ...updated } : c)))
              }
            />
          ))}
        </ul>
      )}

      {status === "STORY_READY" && (
        <button type="button" onClick={handleApproveCharacters} disabled={approving}>
          {approving ? "Approving…" : "Approve characters"}
        </button>
      )}
    </section>
  );
}

function CharacterCardItem({
  projectId,
  character,
  onSaved,
}: {
  projectId: string;
  character: CharacterCard;
  onSaved: (updated: Pick<CharacterCard, "id" | "name" | "description" | "imagePrompt">) => void;
}) {
  const [name, setName] = useState(character.name);
  const [description, setDescription] = useState(character.description);
  const [imagePrompt, setImagePrompt] = useState(character.imagePrompt);
  // Avoids re-saving on every blur when the field didn't actually change.
  const saved = useRef({ name: character.name, description: character.description, imagePrompt: character.imagePrompt });

  async function save() {
    const current = { name, description, imagePrompt };
    if (
      current.name === saved.current.name &&
      current.description === saved.current.description &&
      current.imagePrompt === saved.current.imagePrompt
    ) {
      return;
    }
    const res = await fetch(`/api/projects/${projectId}/characters/${character.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(current),
    });
    if (!res.ok) return;
    const data = (await res.json()) as { character: { id: string; name: string; description: string; imagePrompt: string } };
    saved.current = current;
    onSaved(data.character);
  }

  return (
    <li>
      <label>
        Name
        <input value={name} onChange={(e) => setName(e.target.value)} onBlur={save} />
      </label>
      <label>
        Description
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} onBlur={save} />
      </label>
      <label>
        Image prompt
        <textarea value={imagePrompt} onChange={(e) => setImagePrompt(e.target.value)} onBlur={save} />
      </label>
    </li>
  );
}
