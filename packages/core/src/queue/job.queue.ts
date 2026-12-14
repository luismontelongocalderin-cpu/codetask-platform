import { Queue, type JobsOptions } from "bullmq";
import { Redis } from "ioredis";
import { getEnv } from "../config/env.js";

export const CODETASK_QUEUE_NAME = "codetask-exercise-jobs";

export interface ExerciseJobPayload {
  jobId: string;
  userId: string;
  idempotencyKey: string;
}

export interface JobQueueProducer {
  enqueueExerciseJob(payload: ExerciseJobPayload): Promise<string>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

export function createRedisConnection(redisUrl: string = getEnv().REDIS_URL): Redis {
  return new Redis(redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: false,
  });
}

export const DEFAULT_JOB_OPTIONS: JobsOptions = {
  attempts: 25,
  backoff: {
    type: "codetask-capped",
  },
  removeOnComplete: {
    count: 500,
    age: 7 * 24 * 3600,
  },
  removeOnFail: {
    count: 1000,
    age: 30 * 24 * 3600,
  },
};

export function computeCappedBackoffMs(attemptsMade: number): number {
  const baseMs = 15_000;
  const maxMs = 3 * 60 * 1000; // cap at 3 minutes so prolonged Gemini spikes recover fast
  return Math.min(Math.round(baseMs * Math.pow(1.5, Math.max(0, attemptsMade - 1))), maxMs);
}

export class BullMQJobQueue implements JobQueueProducer {
  private readonly connection: Redis;
  private readonly queue: Queue<ExerciseJobPayload>;

  constructor(redisUrl?: string) {
    this.connection = createRedisConnection(redisUrl);
    this.queue = new Queue<ExerciseJobPayload>(CODETASK_QUEUE_NAME, {
      connection: this.connection as unknown as import("bullmq").ConnectionOptions,
      defaultJobOptions: DEFAULT_JOB_OPTIONS,
    });
  }

  async enqueueExerciseJob(payload: ExerciseJobPayload): Promise<string> {
    // Using jobId as BullMQ jobId guarantees idempotent enqueueing (no duplicate queue items)
    const job = await this.queue.add("process-exercise", payload, {
      jobId: payload.jobId,
    });
    return job.id ?? payload.jobId;
  }

  async ping(): Promise<boolean> {
    try {
      const pong = await this.connection.ping();
      return pong === "PONG";
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.queue.close();
    await this.connection.quit();
  }
}
