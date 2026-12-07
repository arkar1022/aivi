import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@storyreel/db";
import { checkBudget } from "./budget";

/**
 * Live-Postgres decision-table test (brief's Command: `pnpm --filter
 * @storyreel/web test`): no `budgetCapUsd` set -> always withinBudget: true
 * regardless of spend; spend under cap -> true; spend at/over cap -> false,
 * with spentUsd correctly summed from seeded UsageLedger rows.
 */
describe("checkBudget", () => {
  let userId: string;
  const projectIds: string[] = [];

  afterAll(async () => {
    await prisma.usageLedger.deleteMany({ where: { projectId: { in: projectIds } } });
    await prisma.project.deleteMany({ where: { id: { in: projectIds } } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  async function createProject(budgetCapUsd: number | null): Promise<string> {
    if (!userId) {
      userId = randomUUID();
      await prisma.user.create({ data: { id: userId, email: `${userId}@example.test`, role: "USER" } });
    }
    const projectId = randomUUID();
    projectIds.push(projectId);
    await prisma.project.create({
      data: {
        id: projectId,
        userId,
        title: "budget test project",
        status: "DRAFT",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
        budgetCapUsd: budgetCapUsd ?? undefined,
      },
    });
    return projectId;
  }

  async function seedUsage(projectId: string, costs: number[]): Promise<void> {
    await prisma.usageLedger.createMany({
      data: costs.map((costUsd) => ({
        id: randomUUID(),
        projectId,
        provider: "gemini",
        unitType: "image",
        units: 1,
        costUsd,
      })),
    });
  }

  it("no budgetCapUsd set -> withinBudget: true regardless of spend", async () => {
    const projectId = await createProject(null);
    await seedUsage(projectId, [100, 200]);

    const result = await checkBudget(prisma, projectId);
    expect(result.capUsd).toBeNull();
    expect(result.spentUsd).toBeCloseTo(300);
    expect(result.withinBudget).toBe(true);
  });

  it("spend under cap -> withinBudget: true", async () => {
    const projectId = await createProject(10);
    await seedUsage(projectId, [1, 2, 3]);

    const result = await checkBudget(prisma, projectId);
    expect(result.capUsd).toBe(10);
    expect(result.spentUsd).toBeCloseTo(6);
    expect(result.withinBudget).toBe(true);
  });

  it("spend exactly at cap -> withinBudget: false", async () => {
    const projectId = await createProject(10);
    await seedUsage(projectId, [4, 6]);

    const result = await checkBudget(prisma, projectId);
    expect(result.spentUsd).toBeCloseTo(10);
    expect(result.withinBudget).toBe(false);
  });

  it("spend over cap -> withinBudget: false", async () => {
    const projectId = await createProject(10);
    await seedUsage(projectId, [8, 5]);

    const result = await checkBudget(prisma, projectId);
    expect(result.spentUsd).toBeCloseTo(13);
    expect(result.withinBudget).toBe(false);
  });

  it("no UsageLedger rows at all -> spentUsd: 0", async () => {
    const projectId = await createProject(5);

    const result = await checkBudget(prisma, projectId);
    expect(result.spentUsd).toBe(0);
    expect(result.withinBudget).toBe(true);
  });
});
