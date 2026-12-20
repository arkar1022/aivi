"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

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

interface ObjectCard {
  id: string; slug: string; name: string; kind: string; description: string;
  imagePrompt: string; visualAnchor: string; order: number;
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
  initialObjects: ObjectCard[];
  initialStoryJob: StoryPlanJob | null;
}

interface StoryPlanJob {
  id: string;
  status: string;
  attempt: number;
  maxAttempts: number;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string | Date | null;
  finishedAt: string | Date | null;
}

interface ProjectStateResponse {
  project: {
    status: string;
    story: StoryPlanJson | null;
    characters: CharacterCard[];
    objects?: ObjectCard[];
    scenes: unknown[];
  };
  storyPlanJob: StoryPlanJob | null;
}

export function StoryReview({ projectId, initialStatus, initialStory, initialCharacters, initialObjects, initialStoryJob }: StoryReviewProps) {
  const router = useRouter();
  const [status, setStatus] = useState(initialStatus);
  const [story, setStory] = useState<StoryPlanJson | null>(initialStory);
  const [characters, setCharacters] = useState<CharacterCard[]>(initialCharacters);
  const [objects, setObjects] = useState<ObjectCard[]>(initialObjects);
  const [storyJob, setStoryJob] = useState<StoryPlanJob | null>(initialStoryJob);
  const [jobInFlight, setJobInFlight] = useState(initialStoryJob?.status === "QUEUED" || initialStoryJob?.status === "RUNNING");
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(initialStoryJob?.status === "FAILED" ? initialStoryJob.errorMessage : null);
  const [generating, setGenerating] = useState(false);
  const [approving, setApproving] = useState(false);
  // Set once `story/approve` returns 202 -- that route only guarantees a
  // SCENE_SCRIPT job was enqueued, not that it finished; the real
  // CHARACTERS_READY -> SCENES_READY transition happens asynchronously once
  // the worker runs it. Bug fix: this screen previously set a locally-
  // guessed `status` string here and never navigated anywhere once approve
  // succeeded, so the user saw no visible change at all even though the
  // backend had already finished and moved the project on to SCENES_READY.
  const [scenesPending, setScenesPending] = useState(false);

  const refetchProject = useCallback(async () => {
    const res = await fetch(`/api/projects/${projectId}`);
    if (!res.ok) return;
    const data = (await res.json()) as ProjectStateResponse;
    setStatus(data.project.status);
    setStory(data.project.story);
    setCharacters(data.project.characters);
    setObjects(data.project.objects ?? []);
    setStoryJob(data.storyPlanJob);
    const active = data.storyPlanJob?.status === "QUEUED" || data.storyPlanJob?.status === "RUNNING";
    setJobInFlight(active);
    if (data.storyPlanJob?.status === "FAILED") {
      setError(data.storyPlanJob.errorMessage || "Story generation failed. You can retry it.");
      setProgress(null);
    } else if (data.storyPlanJob?.status === "SUCCEEDED") {
      setError(null);
      setProgress(null);
    }
  }, [projectId]);

  // SSE has no replay for events sent before this page opened. Poll persisted
  // job state while the story is being generated so refreshes and missed
  // events still show completion or the actual failure reason.
  useEffect(() => {
    if (!jobInFlight || status !== "DRAFT") return;
    const poll = window.setInterval(() => void refetchProject(), 2500);
    return () => window.clearInterval(poll);
  }, [jobInFlight, status, refetchProject]);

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
        void refetchProject();
      } else if (message.status) {
        setProgress(message.status === "RUNNING" ? "Writing your story…" : "Waiting for a worker to start…");
      }
    };

    return () => {
      source.close();
    };
  }, [projectId, status, jobInFlight, refetchProject]);

  // Same SSE channel, now waiting on the SCENE_SCRIPT job `story/approve`
  // enqueues. On success, navigate on to the scenes review screen -- the
  // next real step -- instead of leaving the user on this page with no
  // visible change. On failure, surface it and let them retry.
  useEffect(() => {
    if (!scenesPending) return;

    const source = new EventSource(`/api/projects/${projectId}/events`);
    source.onmessage = (event) => {
      let message: { type?: string; status?: string };
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.type !== "SCENE_SCRIPT") return;

      if (message.status === "SUCCEEDED") {
        setScenesPending(false);
        // Not /scenes: scene image generation requires each character's
        // CHARACTER_IMAGE to be locked first (apps/worker/src/processors/
        // sceneImage.ts's CHARACTER_NOT_LOCKED skip branch) and that only
        // happens on /characters (CharacterBoard.tsx's "Lock this one").
        // Sending the user straight to /scenes here was the bug: every
        // "Generate images" click there silently skipped (no locked
        // character), the board never showed a visible error, and nothing
        // appeared to happen.
        router.push(`/projects/${projectId}/characters`);
      } else if (message.status === "FAILED") {
        setScenesPending(false);
        setError("Scene generation failed — please try approving again.");
      } else if (message.status) {
        setProgress(`Generating scenes… (${message.status})`);
      }
    };

    return () => {
      source.close();
    };
  }, [projectId, scenesPending, router]);

  async function handleGenerateStory() {
    setError(null);
    setGenerating(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/story/generate`, { method: "POST" });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(describeStoryRequestError(data?.error, res.status));
        return;
      }
      const data = (await res.json()) as { job?: StoryPlanJob };
      const nextJob = data.job ?? null;
      setStoryJob(nextJob);
      setError(nextJob?.status === "FAILED" ? nextJob.errorMessage : null);
      const active = nextJob?.status === "QUEUED" || nextJob?.status === "RUNNING";
      setJobInFlight(active);
      setProgress(active ? (nextJob?.status === "RUNNING" ? "Writing your story…" : "Waiting for a worker to start…") : null);
      if (nextJob?.status === "SUCCEEDED") void refetchProject();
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
      setProgress("Generating scenes…");
      setScenesPending(true);
      // Under MOCK_PROVIDERS (or just a fast worker) the SCENE_SCRIPT job
      // can finish before this screen's SSE subscription above even
      // attaches, so that message is missed entirely -- poll once, shortly
      // after, as a fallback so a fast-finishing approval still navigates
      // on instead of leaving scenesPending stuck true with nothing to
      // clear it.
      setTimeout(() => {
        void (async () => {
          const projectRes = await fetch(`/api/projects/${projectId}`);
          if (!projectRes.ok) return;
          const data = (await projectRes.json()) as ProjectStateResponse;
          // `status` stays "CHARACTERS_READY" after SCENE_SCRIPT succeeds --
          // it only becomes "SCENES_READY" once the user explicitly clicks
          // "Approve scenes" on /characters -> /scenes, a later step. The
          // real signal that the SCENE_SCRIPT job finished is scenes
          // actually existing yet.
          if (data.project.scenes.length > 0) {
            setScenesPending(false);
            router.push(`/projects/${projectId}/characters`);
          }
        })();
      }, 1500);
    } catch {
      setError("Network error — please try again.");
    } finally {
      setApproving(false);
    }
  }

  return (
    <section className="story-review-page">
      <header className="story-review-heading">
        <div>
          <p className="eyebrow">Story development</p>
          <h1>Story review</h1>
          <p>Turn your brief into a story plan and cast you can review before production.</p>
        </div>
        {status === "DRAFT" && <span className="story-step-badge">Step 1 · Story</span>}
      </header>

      {status === "DRAFT" && (
        <div className={`story-generation-card ${storyJob?.status === "FAILED" ? "is-failed" : jobInFlight ? "is-active" : ""}`}>
          <div className="story-generation-topline">
            <div className="story-generation-icon" aria-hidden="true">{storyJob?.status === "FAILED" ? "!" : jobInFlight ? <span className="spinner" /> : "✦"}</div>
            <div className="story-generation-copy">
              <p className="story-generation-kicker">{jobInFlight ? "Generating" : storyJob?.status === "FAILED" ? "Needs attention" : "Ready when you are"}</p>
              <h2>{jobInFlight ? "Your story is being written" : storyJob?.status === "FAILED" ? "Story generation stopped" : "Start with your story"}</h2>
              <p>{jobInFlight ? storyJob?.status === "QUEUED" ? "Your request is in the queue. We’ll start as soon as a worker is available." : "The writer is shaping your brief into a story and scene plan." : storyJob?.status === "FAILED" ? "The generation job failed. Review the details below, then retry." : "Generate a title, story outline, characters, and scene plan from your brief."}</p>
            </div>
            <span className={`story-job-pill ${jobInFlight ? "is-running" : storyJob?.status === "FAILED" ? "is-failed" : ""}`}>
              {generating ? "Submitting" : storyJob?.status ?? "Not started"}
            </span>
          </div>

          {jobInFlight && (
            <div className="story-job-progress" role="status" aria-live="polite">
              <div className="story-progress-track"><span className={storyJob?.status === "QUEUED" ? "is-indeterminate" : ""} /></div>
              <div className="story-progress-meta"><span>{storyJob?.status === "QUEUED" ? "Waiting for worker" : "Writing story and characters"}</span><span>Attempt {(storyJob?.attempt ?? 0) + 1} of {storyJob?.maxAttempts ?? 3}</span></div>
            </div>
          )}

          {error && <div className="story-job-error" role="alert"><strong>What happened</strong><p>{error}</p>{storyJob?.errorCode && <small>Error code: {storyJob.errorCode}</small>}</div>}
          {progress && !jobInFlight && <p className="story-live-message" role="status">{progress}</p>}

          <div className="story-generation-actions">
            {storyJob?.status === "FAILED" ? (
              <button className="button button-primary" type="button" onClick={handleGenerateStory} disabled={generating}>
                {generating ? <><span className="spinner" /> Retrying…</> : "Retry story generation"}
              </button>
            ) : !jobInFlight && (
              <button className="button button-primary" type="button" onClick={handleGenerateStory} disabled={generating}>
                {generating ? <><span className="spinner" /> Starting…</> : storyJob?.status === "SUCCEEDED" ? "Generate again" : "Generate story"}
              </button>
            )}
            {jobInFlight && <span className="story-auto-refresh"><span className="spinner" /> Updating automatically</span>}
          </div>
        </div>
      )}

      {story && (
        <article className="story-result-card">
          <p className="eyebrow">Generated story</p>
          <h2>{story.title ?? ""}</h2>
          <p>{story.logline ?? ""}</p>
          <p>{story.synopsis ?? ""}</p>
          <p>{story.style_block ?? ""}</p>
        </article>
      )}

      {characters.length > 0 && (
        <ul className="review-list">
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

      {objects.length > 0 && <section><h2>Objects</h2><ul className="review-list">{objects.map((object) => <ObjectCardItem key={object.id} projectId={projectId} object={object} onSaved={(updated) => setObjects((prev) => prev.map((item) => item.id === updated.id ? { ...item, ...updated } : item))} />)}</ul></section>}

      {status === "STORY_READY" && (
        <button className="button button-primary" type="button" onClick={handleApproveCharacters} disabled={approving || scenesPending}>
          {approving || scenesPending ? "Preparing scenes…" : "Approve characters"}
        </button>
      )}

      {/* Bug fix: this screen had no UI at all once `status` moves past
          STORY_READY -- e.g. reloading this page (or landing here via a
          direct link/back-button) on an already-approved project showed
          no button and no next step, a dead end. */}
      {status !== "DRAFT" && status !== "STORY_READY" && (
        <p className="story-continue-note">
          Characters already approved.{" "}
          <a href={`/projects/${projectId}/scenes`}>Continue to scene review →</a>
        </p>
      )}
    </section>
  );
}

function ObjectCardItem({ projectId, object, onSaved }: { projectId: string; object: ObjectCard; onSaved: (updated: Pick<ObjectCard, "id" | "name" | "description" | "imagePrompt">) => void }) {
  const [name, setName] = useState(object.name);
  const [description, setDescription] = useState(object.description);
  const [imagePrompt, setImagePrompt] = useState(object.imagePrompt);
  const saved = useRef({ name: object.name, description: object.description, imagePrompt: object.imagePrompt });
  async function save() {
    const current = { name, description, imagePrompt };
    if (Object.keys(current).every((key) => current[key as keyof typeof current] === saved.current[key as keyof typeof saved.current])) return;
    const res = await fetch(`/api/projects/${projectId}/objects/${object.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(current) });
    if (!res.ok) return;
    const data = await res.json() as { object: ObjectCard };
    saved.current = current;
    onSaved(data.object);
  }
  return <li><strong>{object.kind}</strong><label>Name<input value={name} onChange={(e) => setName(e.target.value)} onBlur={save} /></label><label>Description<textarea value={description} onChange={(e) => setDescription(e.target.value)} onBlur={save} /></label><label>Image prompt<textarea value={imagePrompt} onChange={(e) => setImagePrompt(e.target.value)} onBlur={save} /></label></li>;
}

function describeStoryRequestError(code: string | undefined, statusCode: number): string {
  if (code === "BUDGET_EXCEEDED") return "This project has reached its generation budget. Adjust the budget in project settings before retrying.";
  if (code === "RATE_LIMITED") return "Another generation is already using your account. Wait for it to finish, then retry.";
  if (code === "UNAUTHENTICATED") return "Your session expired. Sign in again, then retry.";
  return code ? `Could not start story generation (${code}).` : `Could not start story generation (HTTP ${statusCode}).`;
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
