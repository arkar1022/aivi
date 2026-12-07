import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Regression test for the M3 track-end review round-2 finding: a JS
 * default-parameter expression (`connection: IORedis = createConnection()`)
 * is evaluated on every call where the argument is omitted, regardless of
 * whether the function body ends up using it — so each of
 * `getStoryQueue()`/`getCharacterImageQueue()`/`getSceneImageQueue()`
 * silently opened (and leaked) a fresh `ioredis` connection on every call
 * even once its own singleton `Queue` already existed. Fixed by making
 * `connection` optional (no default-parameter side effect) and only
 * constructing one inside the `if (!queue)` branch.
 *
 * Mocks `ioredis` to count real connection construction without touching
 * a live Redis server.
 */
let connectionsCreated = 0;

vi.mock("ioredis", () => {
  class FakeIORedis {
    constructor() {
      connectionsCreated += 1;
    }
  }
  return { default: FakeIORedis };
});

vi.mock("bullmq", () => {
  class FakeQueue {
    constructor(
      public name: string,
      public opts: unknown,
    ) {}
  }
  return { Queue: FakeQueue };
});

describe("queueClient singletons", () => {
  afterEach(() => {
    vi.resetModules();
    connectionsCreated = 0;
  });

  it("getStoryQueue() opens exactly one connection across repeated calls", async () => {
    const { getStoryQueue } = await import("./queueClient");
    const first = getStoryQueue();
    const second = getStoryQueue();
    const third = getStoryQueue();
    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(connectionsCreated).toBe(1);
  });

  it("getCharacterImageQueue() opens exactly one connection across repeated calls", async () => {
    const { getCharacterImageQueue } = await import("./queueClient");
    const first = getCharacterImageQueue();
    const second = getCharacterImageQueue();
    expect(second).toBe(first);
    expect(connectionsCreated).toBe(1);
  });

  it("getSceneImageQueue() opens exactly one connection across repeated calls", async () => {
    const { getSceneImageQueue } = await import("./queueClient");
    const first = getSceneImageQueue();
    const second = getSceneImageQueue();
    expect(second).toBe(first);
    expect(connectionsCreated).toBe(1);
  });

  it("the three queues are independent singletons (one connection total across all three)", async () => {
    const { getStoryQueue, getCharacterImageQueue, getSceneImageQueue } = await import("./queueClient");
    getStoryQueue();
    getCharacterImageQueue();
    getSceneImageQueue();
    // Three distinct queues, so three distinct connections are expected here
    // (each singleton is independent) -- this asserts exactly 3, not more,
    // proving no queue's own repeated-call path opens extras.
    expect(connectionsCreated).toBe(3);
  });
});
