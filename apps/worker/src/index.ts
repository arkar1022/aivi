import { Worker } from "bullmq";
import { MockLLMProvider } from "@storyreel/core";
import { prisma } from "@storyreel/db";
import { QUEUE_NAMES, createConnection, type QueueName } from "./queues";
import { RedisPublisher } from "./lib/redisPubSub";
import { mockStoryPlanPayloadSchema, processMockStoryPlan } from "./processors/mockStoryPlan";

/**
 * Boots one BullMQ Worker per named queue (ARCHITECTURE.md §2). Only the
 * `story` queue has a real processor for M1 (the placeholder STORY_PLAN
 * job); the rest get a no-op processor so the queue exists and is
 * observable, pending their own tasks.
 */
export interface WorkerHandle {
  workers: Record<QueueName, Worker>;
  /** The publisher's own duplicated connection, tracked here so `shutdown` can close it too. */
  publisherConnection: ReturnType<typeof createConnection>;
}

export function startWorkers(connection = createConnection()): WorkerHandle {
  const publisherConnection = connection.duplicate();
  const publisher = new RedisPublisher(publisherConnection);
  const llm = new MockLLMProvider();

  const workers: Record<QueueName, Worker> = {} as Record<QueueName, Worker>;

  for (const name of QUEUE_NAMES) {
    if (name === "story") {
      workers[name] = new Worker(
        name,
        async (job) => {
          const payload = mockStoryPlanPayloadSchema.parse(job.data);
          // The shared MockLLMProvider's json() fallback (no queued result)
          // tries `schema.safeParse({})`, which fails for this processor's
          // `{ title: z.string() }` placeholder schema (title is required)
          // — surfaced by Task 7's end-to-end smoke run against the real
          // boot path (unlike unit tests, which build their own
          // queueResult()-seeded LLM instance). One fixture queued per job
          // keeps every real run passing until M2 replaces this placeholder
          // with the real STORY_PLAN prompt.
          llm.queueResult({ title: "Placeholder story" });
          return processMockStoryPlan(payload, { prisma, llm, publisher });
        },
        { connection },
      );
    } else {
      workers[name] = new Worker(name, async () => undefined, { connection });
    }
  }

  return { workers, publisherConnection };
}

/** Bound on how long SIGTERM waits for in-flight jobs before forcing worker close. */
const SHUTDOWN_TIMEOUT_MS = 10_000;

export async function shutdown(handle: WorkerHandle, connection: ReturnType<typeof createConnection>) {
  const { workers, publisherConnection } = handle;

  const closeAll = Promise.all(Object.values(workers).map((w) => w.close())).then(() => "closed" as const);
  const timedOut = new Promise<"timeout">((resolve) => {
    setTimeout(() => resolve("timeout"), SHUTDOWN_TIMEOUT_MS).unref();
  });

  const outcome = await Promise.race([closeAll, timedOut]);
  if (outcome === "timeout") {
    console.warn(
      `shutdown: workers did not close within ${SHUTDOWN_TIMEOUT_MS}ms (a job may be stuck); forcing close`,
    );
    await Promise.all(Object.values(workers).map((w) => w.close(true))).catch((err) => {
      console.error("error force-closing workers", err);
    });
  }

  await prisma.$disconnect();
  connection.disconnect();
  publisherConnection.disconnect();
}

/* c8 ignore start -- process bootstrap, exercised by running the service, not unit tests */
const isEntryPoint = process.argv[1] !== undefined && import.meta.url === `file://${process.argv[1]}`;
if (isEntryPoint) {
  const connection = createConnection();
  const handle = startWorkers(connection);

  process.on("SIGTERM", () => {
    shutdown(handle, connection)
      .then(() => process.exit(0))
      .catch((err) => {
        console.error("error during shutdown", err);
        process.exit(1);
      });
  });
}
/* c8 ignore stop */
