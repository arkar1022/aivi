import { randomUUID, createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../../auth";
import { checkBudget } from "../../../../../../lib/budget";
import { CONCURRENT_PIPELINE_RETRY_AFTER_SECONDS, getConcurrentPipelineStatus } from "../../../../../../lib/rateLimit";
import { getObjectImageQueue } from "../../../../../../lib/queueClient";
import { requireProjectOwner } from "../../../../../../lib/requireProjectAccess";

const bodySchema = z.object({ ids: z.array(z.string()).optional(), force: z.boolean().optional() });

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  const { id: projectId } = await params;
  const access = await requireProjectOwner(projectId, session.user.id);
  if (!access.ok) return NextResponse.json({ error: "NOT_FOUND" }, { status: access.status });
  const parsed = bodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "VALIDATION_ERROR", issues: parsed.error.issues }, { status: 400 });
  const budget = await checkBudget(prisma, projectId);
  if (!budget.withinBudget) return NextResponse.json({ error: "BUDGET_EXCEEDED", spentUsd: budget.spentUsd, capUsd: budget.capUsd }, { status: 402 });
  const concurrency = await getConcurrentPipelineStatus(prisma, access.project.userId);
  if (!concurrency.allowed) return NextResponse.json({ error: "RATE_LIMITED", reason: "concurrent_pipelines", ...concurrency, retryAfterSeconds: CONCURRENT_PIPELINE_RETRY_AFTER_SECONDS }, { status: 429 });
  const objects = await prisma.storyObject.findMany({ where: { projectId, ...(parsed.data.ids ? { id: { in: parsed.data.ids } } : {}) }, orderBy: { order: "asc" } });
  const queue = getObjectImageQueue();
  const jobs = await Promise.all(objects.map(async (object) => {
    const force = parsed.data.force === true;
    const idempotencyKey = createHash("sha256").update(`OBJECT_IMAGE:${object.id}${force ? `:${randomUUID()}` : ""}`).digest("hex");
    if (!force) {
      const existing = await prisma.job.findUnique({ where: { idempotencyKey } });
      if (existing) return existing;
    }
    const jobId = randomUUID();
    const job = await prisma.job.create({ data: { id: jobId, projectId, type: "OBJECT_IMAGE", status: "QUEUED", maxAttempts: 4, idempotencyKey } });
    await queue.add("object-image-job", { jobId, projectId, objectId: object.id, ...(force ? { forceRegenerate: true } : {}) });
    return job;
  }));
  return NextResponse.json({ jobs }, { status: 202 });
}
