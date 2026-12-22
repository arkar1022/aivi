/**
 * Fixed baseline `style` text seeded server-side (Task 1, Adapt-a-Story)
 * when a caller creates a project with `styleMode: "REALISTIC"` or
 * `"CARTOON"` and leaves the `style` field at its empty default. Wording
 * matches the tone of `storyPlan.ts`'s own system prompt, which describes
 * `style_block` as fixing "medium, line/rendering style, palette, lighting
 * and mood so every image looks like the same film."
 */
export const styleModes = {
  REALISTIC:
    "Photorealistic cinematic style: natural lighting, lifelike textures, a grounded color " +
    "palette, shallow depth of field and subtle film grain. Mood is believable and " +
    "restrained, like a live-action drama, so every character and scene reads as the same " +
    "real-world film.",
  CARTOON:
    "2D storybook cartoon style: bold clean outlines, flat cel-shaded colors, simplified " +
    "expressive shapes and a bright warm palette. Mood is playful and gentle, like a " +
    "children's animated storybook, so every character and scene reads as the same " +
    "animated film.",
} as const;

export type StyleModeBaselineKey = keyof typeof styleModes;
