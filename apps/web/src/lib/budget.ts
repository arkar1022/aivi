import type { PrismaClient } from "@storyreel/db";

export interface BudgetStatus {
  withinBudget: boolean;
  spentUsd: number;
  capUsd: number | null;
}

/**
 * ARCHITECTURE.md §8.2's "Per-project budget cap: worker checks UsageLedger
 * sum before each paid call; stops with BUDGET_EXCEEDED" — this is the web
 * side of that gate, read by the four job-creation routes (characters/
 * generate, scenes/generate, scenes/run, story/generate) before they create
 * a Job.
 *
 * `capUsd === null` (`Project.budgetCapUsd` was never set at project
 * creation) always returns `withinBudget: true` — an unset cap never
 * blocks. Otherwise the comparison is strictly-under: `spentUsd < capUsd`.
 * "Cap" reads as a ceiling never to be crossed rather than a floor that may
 * be reached exactly and then exceeded by one more paid call, so spending
 * exactly at the cap still blocks the *next* request (this task's Goal line
 * 3 names this choice explicitly and asks for consistency, not a specific
 * direction).
 */
export async function checkBudget(prisma: PrismaClient, projectId: string): Promise<BudgetStatus> {
  const [project, aggregate] = await Promise.all([
    prisma.project.findUnique({ where: { id: projectId }, select: { budgetCapUsd: true } }),
    prisma.usageLedger.aggregate({ where: { projectId }, _sum: { costUsd: true } }),
  ]);

  const spentUsd = Number(aggregate._sum.costUsd ?? 0);
  const capUsd = project?.budgetCapUsd != null ? Number(project.budgetCapUsd) : null;

  if (capUsd === null) {
    return { withinBudget: true, spentUsd, capUsd: null };
  }

  return { withinBudget: spentUsd < capUsd, spentUsd, capUsd };
}
