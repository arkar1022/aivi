// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { styleModes } from "@storyreel/core";
import { NewProjectForm } from "./NewProjectForm";

/**
 * First component test in @storyreel/web (Testing decisions, form-simplification
 * spec). Covers the three Success criteria that name this file: the
 * language->voice coupling, the untouched-submission POST body, and the
 * engine-dependent disabling of the myanmar_tts option / speech-rate slider.
 * `next/navigation`'s useRouter is mocked (the component calls it but this
 * form never navigates before a project exists) and `fetch` is stubbed so
 * handleCreate's POST never hits a real server.
 */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

function fillRequiredFields() {
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: "My title" } });
  fireEvent.change(screen.getByLabelText("Genre"), { target: { value: "folk tale" } });
  fireEvent.change(screen.getByLabelText("Audience"), { target: { value: "kids" } });
  fireEvent.change(screen.getByLabelText("Brief"), { target: { value: "A test brief." } });
}

describe("NewProjectForm", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 201,
        json: async () => ({ project: { id: "test-id" } }),
      }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("switching Language to English changes Voice options to the two English voices and preselects en-US-AriaNeural", () => {
    render(<NewProjectForm />);

    fireEvent.change(screen.getByLabelText("Language"), { target: { value: "en-US" } });

    const voiceSelect = screen.getByLabelText("Voice") as HTMLSelectElement;
    const optionValues = Array.from(voiceSelect.querySelectorAll("option")).map((o) => o.getAttribute("value"));
    expect(optionValues).toEqual(["en-US-AriaNeural", "en-US-GuyNeural"]);
    expect(voiceSelect.value).toBe("en-US-AriaNeural");
  });

  it("submitting the form untouched sends language, voiceId and ttsEngine defaults", async () => {
    render(<NewProjectForm />);
    fillRequiredFields();

    fireEvent.submit(screen.getByText("Create project →").closest("form")!);

    await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());

    const call = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(call[0]).toBe("/api/projects");
    const sentBody = JSON.parse(call[1].body as string);

    expect(sentBody.language).toBe("my-MM");
    expect(sentBody.voiceId).toBe("my-MM-NilarNeural");
    expect(sentBody.speechRate).toBe(0);
    expect(sentBody.ttsEngine).toBe("edge");
    expect(sentBody.creationMode).toBe("AI_GENERATED");
    expect(sentBody.styleMode).toBe("REALISTIC");
    expect(sentBody.sourceText).toBeUndefined();
    // REALISTIC is the default styleMode and now stays prefilled with its
    // baseline text rather than being sent empty (final review fix 2).
    expect(sentBody.style).toBe(styleModes.REALISTIC);
  });

  it("selecting Adapt a Story reveals the source-text textarea and sends sourceText + creationMode: ADAPTATION", async () => {
    render(<NewProjectForm />);
    fillRequiredFields();

    fireEvent.change(screen.getByLabelText("Creation mode"), { target: { value: "ADAPTATION" } });
    fireEvent.change(screen.getByLabelText("Paste your story text"), {
      target: { value: "Once upon a time..." },
    });

    fireEvent.submit(screen.getByText("Create project →").closest("form")!);

    await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());

    const call = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0]!;
    const sentBody = JSON.parse(call[1].body as string);

    expect(sentBody.creationMode).toBe("ADAPTATION");
    expect(sentBody.sourceText).toBe("Once upon a time...");
    expect(sentBody.brief).toBe("A test brief.");
  });

  it("the style field is always visible, starts blank for Custom, and sends whatever is typed", async () => {
    render(<NewProjectForm />);
    fillRequiredFields();

    expect(screen.getByLabelText("Style")).not.toBeNull();

    fireEvent.change(screen.getByLabelText("Style mode"), { target: { value: "CUSTOM" } });
    expect((screen.getByLabelText("Style") as HTMLTextAreaElement).value).toBe("");
    fireEvent.change(screen.getByLabelText("Style"), { target: { value: "2D cartoon" } });

    fireEvent.submit(screen.getByText("Create project →").closest("form")!);

    await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());

    const call = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0]!;
    const sentBody = JSON.parse(call[1].body as string);

    expect(sentBody.styleMode).toBe("CUSTOM");
    expect(sentBody.style).toBe("2D cartoon");
  });

  it("selecting Cartoon prefills the style textarea with the CARTOON baseline text (final review fix 2)", async () => {
    render(<NewProjectForm />);
    fillRequiredFields();

    fireEvent.change(screen.getByLabelText("Style mode"), { target: { value: "CARTOON" } });

    const styleField = screen.getByLabelText("Style") as HTMLTextAreaElement;
    expect(styleField.value).toBe(styleModes.CARTOON);

    fireEvent.submit(screen.getByText("Create project →").closest("form")!);

    await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());

    const call = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0]!;
    const sentBody = JSON.parse(call[1].body as string);

    expect(sentBody.styleMode).toBe("CARTOON");
    expect(sentBody.style).toBe(styleModes.CARTOON);
  });

  it("editing the prefilled Cartoon style before submit sends the edited text, not the baseline (final review fix 2)", async () => {
    render(<NewProjectForm />);
    fillRequiredFields();

    fireEvent.change(screen.getByLabelText("Style mode"), { target: { value: "CARTOON" } });
    expect((screen.getByLabelText("Style") as HTMLTextAreaElement).value).toBe(styleModes.CARTOON);

    fireEvent.change(screen.getByLabelText("Style"), { target: { value: "Cartoon, but spookier" } });

    fireEvent.submit(screen.getByText("Create project →").closest("form")!);

    await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());

    const call = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0]!;
    const sentBody = JSON.parse(call[1].body as string);

    expect(sentBody.styleMode).toBe("CARTOON");
    expect(sentBody.style).toBe("Cartoon, but spookier");
  });

  it("selecting myanmar_tts disables the speech-rate slider and shows both hints; switching to English disables myanmar_tts and resets the engine", () => {
    render(<NewProjectForm />);

    // "Voice engine" and "Speech rate" live under the collapsed Advanced
    // <details>; open it so their controls are queryable/visible.
    fireEvent.click(screen.getByText("Advanced"));

    fireEvent.change(screen.getByLabelText(/Voice engine/), { target: { value: "myanmar_tts" } });

    const rateSlider = screen.getByLabelText(/Speech rate/) as HTMLInputElement;
    expect(rateSlider.disabled).toBe(true);
    // No `@testing-library/jest-dom` devDependency in this package (only
    // `@testing-library/react` and `jsdom` are present per the spec's
    // Testing decisions, and the brief allows no new dependency), so
    // `getByText` throwing on a miss is this file's "is present" check
    // rather than a `toBeInTheDocument()` matcher.
    expect(
      screen.getByText("MyanmarTTS does not support speech rate; it applies only if it falls back to edge-tts.")
        .textContent,
    ).not.toBe("");
    expect(
      screen.getByText("MyanmarTTS uses its own Burmese voice; this voice is used only if it falls back to edge-tts.")
        .textContent,
    ).not.toBe("");

    fireEvent.change(screen.getByLabelText("Language"), { target: { value: "en-US" } });

    const engineSelect = screen.getByLabelText(/Voice engine/) as HTMLSelectElement;
    const myanmarOption = Array.from(engineSelect.querySelectorAll("option")).find(
      (o) => o.getAttribute("value") === "myanmar_tts",
    ) as HTMLOptionElement;
    expect(myanmarOption.disabled).toBe(true);
    expect(engineSelect.value).toBe("edge");
  });
});
