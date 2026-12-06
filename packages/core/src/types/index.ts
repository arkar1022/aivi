// Public entry point for @storyreel/core's domain types.
// Each type here is `z.infer` of its matching Zod schema in ../schemas,
// which mirrors the Prisma models in packages/db/prisma/schema.prisma
// (transcribed from ARCHITECTURE.md §5).
export * from "../schemas";

// Provider interfaces + mock implementations (Task 3), re-exported here so
// apps/worker (Task 4) and apps/web can import them from the package root
// instead of reaching into @storyreel/core's internal src paths.
export * from "../providers/types";
export { MockLLMProvider } from "../providers/mock/mockLLMProvider";
export { MockImageProvider } from "../providers/mock/mockImageProvider";
export { MockVideoProvider } from "../providers/mock/mockVideoProvider";
export { MockTTSProvider } from "../providers/mock/mockTTSProvider";

// `callWithRepair` (Task 1, packages/core/src/pipeline/llmJsonWithRepair.ts)
// wasn't re-exported from the package root yet; Task 2 (M2 story) is its
// first real-processor caller (apps/worker/src/processors/storyPlan.ts).
export { callWithRepair } from "../pipeline/llmJsonWithRepair";
export type { LLMJsonRequest, CallWithRepairOpts } from "../pipeline/llmJsonWithRepair";

// Task 4 (M2 Story): §13's pricing config + estimate formula, re-exported
// so apps/web's estimate route can import from the package root.
export { PRICING, estimateProject } from "../pricing/pricing";
export type { EstimateProjectInput, EstimateProjectResult } from "../pricing/pricing";
