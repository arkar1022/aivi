// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CharacterBoard } from "./CharacterBoard";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

class FakeEventSource {
  onmessage: ((event: MessageEvent) => void) | null = null;
  close() {}
}

const characters = [
  { id: "character-a", slug: "a", name: "Daw Mya", lockedAssetId: null, order: 0, assets: [] },
  { id: "character-b", slug: "b", name: "Ma Hla", lockedAssetId: null, order: 1, assets: [] },
];

describe("CharacterBoard generation feedback", () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => { values.set(key, value); },
        removeItem: (key: string) => { values.delete(key); },
      },
    });
    vi.stubGlobal("EventSource", FakeEventSource);
    refresh.mockClear();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("keeps only the selected character busy after its enqueue request completes", async () => {
    let releaseStatus: ((status: string) => void) | undefined;
    const fetchMock = vi.fn((url: string) => {
      if (url.endsWith("/characters/generate")) {
        return Promise.resolve({ ok: true, json: async () => ({ jobs: [{ id: "job-a", status: "QUEUED" }] }) });
      }
      return new Promise((resolve) => {
        releaseStatus = (status) => resolve({ ok: true, json: async () => ({ id: "job-a", status }) });
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<CharacterBoard projectId="project-1" initialCharacters={characters} initialObjects={[]} initialImageProvider="auto" projectVersion={0} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Generate" })[0]!);

    await waitFor(() => expect(screen.getByRole("button", { name: "Queued…" })).toHaveProperty("disabled", true));
    expect(screen.getByText("Daw Mya is queued for image generation…")).toBeTruthy();
    expect(screen.getByLabelText("Image generation progress for Daw Mya")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Generate" })).toHaveProperty("disabled", false);
    expect(window.localStorage.getItem("storyreel:character-job:project-1:character-a")).toBe("job-a");

    releaseStatus?.("SUCCEEDED");
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(window.localStorage.getItem("storyreel:character-job:project-1:character-a")).toBeNull();
  });

  it("restores the selected character's in-flight state after a reload", async () => {
    window.localStorage.setItem("storyreel:character-job:project-1:character-b", "job-b");
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));

    render(<CharacterBoard projectId="project-1" initialCharacters={characters} initialObjects={[]} initialImageProvider="auto" projectVersion={0} />);

    await waitFor(() => expect(screen.getByText("Ma Hla is queued for image generation…")).toBeTruthy());
    expect(screen.getByLabelText("Image generation progress for Ma Hla")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Generate" })).toHaveProperty("disabled", false);
  });

  it("shows a retry action when the selected character's job fails", async () => {
    window.localStorage.setItem("storyreel:character-job:project-1:character-a", "failed-job");
    const fetchMock = vi.fn((url: string) => {
      if (url.endsWith("/failed-job")) {
        return Promise.resolve({ ok: true, json: async () => ({ id: "failed-job", status: "FAILED" }) });
      }
      return Promise.resolve({ ok: true, json: async () => ({ jobs: [{ id: "retry-job", status: "QUEUED" }] }) });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<CharacterBoard projectId="project-1" initialCharacters={characters} initialObjects={[]} initialImageProvider="auto" projectVersion={0} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Retry generation" })).toBeTruthy());
    expect(screen.getByText("Image generation failed for Daw Mya. Try again.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Retry generation" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      "/api/projects/project-1/characters/generate",
      expect.objectContaining({ body: JSON.stringify({ ids: ["character-a"], force: true }) }),
    ));
  });
});
