import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { languageCodeSchema, projectSchema, speechRateSchema, styleModes } from "@storyreel/core";
import { prisma } from "@storyreel/db";
import { auth } from "../../../auth";
import { checkProjectsPerDay, getRateLimitRedis } from "../../../lib/rateLimit";

/**
 * POST /api/projects (ARCHITECTURE.md §11 "create (setup)"). Body is the
 * setup-step subset of §3.1's fields; `projectSchema` (Task 1,
 * @storyreel/core) is the full persisted-row shape, so the create input
 * is that schema minus server-assigned fields (id/userId/status/story/edl/
 * version/createdAt/updatedAt).
 */
export const createProjectInputSchema = projectSchema
  .omit({
    id: true,
    userId: true,
    status: true,
    story: true,
    edl: true,
    version: true,
    createdAt: true,
    updatedAt: true,
  })
  .partial({
    creationMode: true,
    sourceText: true,
    stylePreset: true,
    styleMode: true,
    tone: true,
    characterNotes: true,
    language: true,
    voiceId: true,
    speechRate: true,
    budgetCapUsd: true,
    ttsEngine: true,
    imageProvider: true,
  })
  .extend({
    language: languageCodeSchema.optional(),
    speechRate: speechRateSchema.optional(),
  });

// Spec (adapt-a-story-core-2026-12-21.md:23): `sourceText` is populated
// only in ADAPTATION mode. Reject the mismatch here, at the POST API
// boundary, rather than let ADAPTATION with no source text run STORY_PLAN
// against an empty `<source_text></source_text>` (failing late and after
// LLM cost), and rather than silently persist a caller-supplied sourceText
// under AI_GENERATED, where it should never be populated. Kept as a
// separate schema (rather than folded into `createProjectInputSchema`
// itself) because `.superRefine` returns a `ZodEffects`, which has no
// `.partial()` -- `[id]/route.ts`'s PATCH handler still needs
// `createProjectInputSchema.partial()` to stay a plain `ZodObject`.
const createProjectBodySchema = createProjectInputSchema.superRefine((value, ctx) => {
  const trimmed = value.sourceText?.trim() ?? "";
  if (value.creationMode === "ADAPTATION" && trimmed.length === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["sourceText"],
      message: "sourceText is required when creationMode is ADAPTATION",
    });
  }
  if (value.creationMode !== "ADAPTATION" && trimmed.length > 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["sourceText"],
      message: "sourceText must be empty unless creationMode is ADAPTATION",
    });
  }
});

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const parsed = createProjectBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "VALIDATION_ERROR", issues: parsed.error.issues }, { status: 400 });
  }

  // Task 2 (M8 Hardening) rate-limit gate: projects/day, after validation but
  // before the Project row is created.
  const allowed = await checkProjectsPerDay(getRateLimitRedis(), session.user.id);
  if (!allowed) {
    return NextResponse.json({ error: "RATE_LIMITED", reason: "projects_per_day" }, { status: 429 });
  }

  // Task 1 (Adapt-a-Story core): when the caller leaves `style` empty and
  // didn't ask for CUSTOM, seed the REALISTIC/CARTOON baseline server-side
  // so every project always has a non-empty style. CUSTOM (or any
  // caller-supplied text) passes through untouched.
  const data = { ...parsed.data };
  if (data.styleMode !== "CUSTOM" && !data.style) {
    data.style = data.styleMode === "CARTOON" ? styleModes.CARTOON : styleModes.REALISTIC;
  }

  const project = await prisma.project.create({
    data: {
      id: randomUUID(),
      userId: session.user.id,
      status: "DRAFT",
      ...data,
    },
  });

  return NextResponse.json({ project }, { status: 201 });
}
