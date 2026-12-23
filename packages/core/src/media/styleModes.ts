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
    "Photorealistic live-action cinematography: shot on a real camera, like a still from a " +
    "live-action movie or a real photograph of real human beings -- natural skin texture and " +
    "pores, real hair strands, natural lighting, lifelike fabric and material textures, a " +
    "grounded color palette, shallow depth of field and subtle film grain. Mood is believable " +
    "and restrained, like a live-action drama. Absolutely NOT a cartoon, NOT an illustration, " +
    "NOT anime, NOT a 3D render, NOT a painting, NOT stylized or cel-shaded -- every character " +
    "and scene must read as a real photograph of the same real-world film.",
  CARTOON:
    "2D storybook cartoon style: bold clean outlines, flat cel-shaded colors, simplified " +
    "expressive shapes and a bright warm palette. Mood is playful and gentle, like a " +
    "children's animated storybook, so every character and scene reads as the same " +
    "animated film.",
} as const;

export type StyleModeBaselineKey = keyof typeof styleModes;
