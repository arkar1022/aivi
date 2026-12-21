import { z } from "zod";

export const SCRIPT_STYLE_PRESETS = [
  {
    id: "documentary",
    label: "Documentary",
    description: "Observant, grounded narration with clear details and a measured pace.",
    instructions: "Use an observant documentary voice: concrete details, calm pacing, and clear context. Sound credible and human, not like a textbook or a list of facts. Separate confirmed story facts from interpretation.",
  },
  {
    id: "comedy",
    label: "Comedy",
    description: "Light, warm humor with natural timing and no forced punchlines.",
    instructions: "Use warm, family-friendly comedy. Find humor in character, contrast, or a small surprising detail. Keep jokes understandable when spoken, avoid constant punchlines, mockery, and slang that ages quickly.",
  },
  {
    id: "conversation",
    label: "Natural conversation",
    description: "Friendly, everyday speech that sounds like a person talking naturally.",
    instructions: "Sound like a thoughtful person explaining this naturally to another person. Use familiar words, varied sentence openings, and natural transitions. Avoid stiff narration, repeated discourse markers, and overly casual slang.",
  },
  {
    id: "presenter",
    label: "Presenter / host",
    description: "A confident host guides the viewer through the subject.",
    instructions: "Write for a warm, confident presenter speaking directly to viewers. Guide attention with occasional natural cues, explain why each detail matters, and keep the delivery clear. Do not overuse rhetorical questions or address the audience in every scene.",
  },
  {
    id: "educational",
    label: "Educational explainer",
    description: "Clear and engaging explanations, paced for the chosen audience.",
    instructions: "Teach one useful idea at a time in plain language suited to the stated audience. Explain unfamiliar terms briefly, use a simple example when useful, and connect each fact to the main idea without sounding like a lecture.",
  },
  {
    id: "storytelling",
    label: "Storyteller",
    description: "A vivid narrative arc with character, momentum, and a satisfying ending.",
    instructions: "Use an engaging spoken-story voice with vivid but concise details. Build momentum scene by scene, let actions and consequences carry the story, and give the final scene a complete, satisfying resolution.",
  },
  {
    id: "news",
    label: "News / reportage",
    description: "Direct, balanced reporting that distinguishes facts from claims.",
    instructions: "Use concise, neutral reportage. Lead with the clearest information, attribute claims when needed, and avoid sensational language, unsupported certainty, or editorial conclusions. Keep transitions factual and natural.",
  },
  {
    id: "inspirational",
    label: "Inspirational",
    description: "Hopeful and encouraging, grounded in the events rather than slogans.",
    instructions: "Use a hopeful, encouraging voice grounded in the actual events. Let the message emerge from people’s choices and outcomes. Avoid generic motivational slogans, exaggerated praise, and repeating the same lesson in every scene.",
  },
  {
    id: "interview",
    label: "Interview / conversation",
    description: "A natural exchange of viewpoints, summarized clearly for one narrator.",
    instructions: "Shape the narration around a natural exchange of viewpoints. Make clear whose perspective or experience is being described, vary the rhythm, and preserve a respectful tone. Do not invent direct quotes or attribute words to real people unless supplied in the brief.",
  },
  {
    id: "mixed",
    label: "Mixed narration & dialogue",
    description: "Most scenes are third-person narration; some scenes are a story character's own first-person words.",
    instructions: "Write most scenes as third-person narration, as in natural spoken storytelling. For a scene where it serves the story, let one character from the story plan speak their own words in the first person instead -- as if that character is talking, not being described. Every line, narrated or spoken-as-character, is still read aloud by the same one narrator voice, so write spoken-as-character lines the way that character would say them, without any dialect or vocal change the narrator cannot actually perform. Do not overuse character lines: most of the video should still be narration. A spoken-as-character line is invented for this story, so it is not the same as inventing a quote from a real person -- it is allowed here.",
  },
] as const;

export type ScriptStyleId = (typeof SCRIPT_STYLE_PRESETS)[number]["id"];
export const scriptStyleSchema = z.enum(SCRIPT_STYLE_PRESETS.map((style) => style.id) as [ScriptStyleId, ...ScriptStyleId[]]);

// Projects created before this prompt rollout retain their original narration
// behavior when a scene script is regenerated. No project rows are rewritten.
export const STORYTELLING_V2_ROLLOUT_AT = "2026-12-21T05:14:50.000Z";

export function usesStorytellingV2(createdAt: Date | string): boolean {
  const timestamp = new Date(createdAt).getTime();
  return Number.isFinite(timestamp) && timestamp >= Date.parse(STORYTELLING_V2_ROLLOUT_AT);
}

export function getScriptStyle(styleId: string | null | undefined) {
  return SCRIPT_STYLE_PRESETS.find((style) => style.id === styleId) ?? SCRIPT_STYLE_PRESETS[2];
}

/** This exact mode block is shown to users and appended to the scene writer prompt. */
export function buildScriptStylePromptSnapshot(styleId: string | null | undefined, languageCode = "my-MM", storytellingV2 = true): string {
  const style = getScriptStyle(styleId);
  const humanStorytelling = storytellingV2 && style.id === "storytelling" && languageCode === "my-MM";
  const burmeseRegister = humanStorytelling
    ? `\n\nBURMESE SPOKEN STORYTELLING REGISTER\nWrite as a human Burmese storyteller telling this particular story aloud, with warmth, rhythm, and a consistent narrator voice. Let each sentence ending follow its meaning: a plain event can end in “တယ်။”, a changed state in “ပြီ။”, an intended or expected action in “မယ်။”, a negative in “ဘူး။”, and an earned conversational emphasis may end in “တာပေါ့။” or another idiomatic form. These are examples, not a list to cycle through or a quota to meet. Use “ပါတယ်။” only when the moment genuinely calls for a respectful or polite register; do not use it as the default ending. Vary sentence shape, openings, and endings through the story without forcing variation. Keep every line a complete spoken thought ending in “။”, and keep the final scene's resolution specific to the events and characters rather than adding a stock moral or sign-off. Use connectors only when they express a real relationship; never leave a line unfinished on one.`
    : languageCode === "my-MM"
    ? `\n\nBURMESE SPOKEN REGISTER\nUse courteous, natural spoken Burmese. Prefer polite sentence endings such as “ပါတယ်။” where they fit; vary endings naturally and do not mechanically append “ပါတယ်” to every line. Avoid a bare informal “တယ်” ending in polite narration. Use connectors such as “နဲ့”, “ပြီးတော့”, “ဒါကြောင့်”, “ဒါပေမယ့်”, or “အပြင်” when they clarify a real relationship between ideas. Do not omit a connector that is needed for the meaning, and do not force one just to link scenes. Never leave a sentence unfinished on a connector.`
    : "";
  return `NARRATION STYLE: ${style.label}\n${style.instructions}${burmeseRegister}`;
}
