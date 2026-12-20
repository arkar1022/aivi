import { prisma } from "@storyreel/db";
import { backfillSubClips } from "../apps/worker/src/lib/backfillSubClips";

backfillSubClips(prisma)
  .then((count) => console.log(`Backfilled ${count} scene sub-clips.`))
  .finally(() => prisma.$disconnect());
