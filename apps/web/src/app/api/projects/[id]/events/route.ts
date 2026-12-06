import { NextRequest } from "next/server";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../auth";
import { createConnection } from "../../../../../lib/queueClient";

export const runtime = "nodejs";

/**
 * GET /api/projects/:id/events — SSE stream (ARCHITECTURE.md §2 "Realtime:
 * Server-Sent Events from Next.js, fed by Redis pub/sub"). Subscribes to
 * the exact channel apps/worker publishes to:
 * `apps/worker/src/lib/redisPubSub.ts`'s `projectEventsChannel(projectId)`
 * -> `project:{projectId}:events`.
 *
 * `Last-Event-ID` (§14 "Network drop on client -> SSE reconnect with
 * Last-Event-ID") is read and echoed back as a comment so a client can see
 * the server saw it, but no event-id backlog/replay is implemented yet —
 * full reconnect semantics (replaying missed JobEvents by id) are deferred;
 * Task 7 should carry that gap into docs/STATUS.md.
 */
function projectEventsChannel(projectId: string): string {
  return `project:${projectId}:events`;
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) {
    return new Response(JSON.stringify({ error: "UNAUTHENTICATED" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  }

  const { id: projectId } = await params;
  const project = await prisma.project.findUnique({ where: { id: projectId } });
  if (!project) {
    return new Response(JSON.stringify({ error: "NOT_FOUND" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  }

  const lastEventId = req.headers.get("last-event-id");
  const subscriber = createConnection();
  const channel = projectEventsChannel(projectId);

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const encoder = new TextEncoder();
      if (lastEventId) {
        controller.enqueue(encoder.encode(`: resuming after ${lastEventId} (replay not implemented)\n\n`));
      }
      await subscriber.subscribe(channel);
      subscriber.on("message", (_channel, message) => {
        controller.enqueue(encoder.encode(`data: ${message}\n\n`));
      });
    },
    async cancel() {
      await subscriber.unsubscribe(channel).catch(() => {});
      await subscriber.quit().catch(() => {});
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    },
  });
}
