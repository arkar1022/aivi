import { z } from "zod";

export interface LanguageVoiceOption {
  id: string;
  label: string;
  default?: true;
}

export interface LanguageCatalogEntry {
  label: string;
  voices: LanguageVoiceOption[];
}

/**
 * Shared language/voice catalog: the languages and real edge-tts voice ids a
 * project can pick from. Each entry's voices has exactly one `default: true`
 * voice, matching `projectSchema.voiceId`'s own default for `my-MM`. Voice
 * ids confirmed real via `msedge-tts`'s own `getVoices()` (en-US-AriaNeural
 * is also proven by production use in EdgeTTSProvider.test.ts).
 */
export const LANGUAGE_CATALOG: Record<string, LanguageCatalogEntry> = {
  "my-MM": {
    label: "Burmese (မြန်မာ)",
    voices: [
      { id: "my-MM-NilarNeural", label: "Nilar (female)", default: true },
      { id: "my-MM-ThihaNeural", label: "Thiha (male)" },
    ],
  },
  "en-US": {
    label: "English (US)",
    voices: [
      { id: "en-US-AriaNeural", label: "Aria (female)", default: true },
      { id: "en-US-GuyNeural", label: "Guy (male)" },
    ],
  },
};

export type LanguageCode = keyof typeof LANGUAGE_CATALOG;

export const languageCodeSchema = z.enum(
  Object.keys(LANGUAGE_CATALOG) as [LanguageCode, ...LanguageCode[]],
);

/** Percent speech-rate adjustment, bounded to -20..20. */
export const speechRateSchema = z.number().int().min(-20).max(20);
