import IORedis from "ioredis";

/**
 * Channel naming convention (ARCHITECTURE.md §1 "Realtime" + §2 "SSE
 * progress"): one channel per project, `project:{projectId}:events`.
 * apps/web (Task 5) subscribes to this exact channel name to feed its
 * SSE stream — keep both sides in sync if this ever changes.
 */
export function projectEventsChannel(projectId: string): string {
  return `project:${projectId}:events`;
}

export interface JobProgressMessage {
  projectId: string;
  type: string;
  status: string;
  [key: string]: unknown;
}

/** Thin publish helper over ioredis `PUBLISH`. */
export class RedisPublisher {
  constructor(private readonly redis: IORedis) {}

  async publishJobProgress(message: JobProgressMessage): Promise<number> {
    const channel = projectEventsChannel(message.projectId);
    return this.redis.publish(channel, JSON.stringify(message));
  }
}
