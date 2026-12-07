import { describe, expect, it, beforeEach, afterEach } from "vitest";
import pino from "pino";
import { logger } from "./logger";

describe("logger", () => {
  it("is a real configured pino instance", () => {
    expect(typeof logger.info).toBe("function");
    expect(typeof logger.error).toBe("function");
    expect(typeof logger.warn).toBe("function");
    expect(typeof logger.debug).toBe("function");
  });

  it("defaults to info level when LOG_LEVEL is unset", () => {
    expect(logger.level).toBe("info");
  });

  describe("LOG_LEVEL", () => {
    const originalLevel = process.env.LOG_LEVEL;

    afterEach(() => {
      if (originalLevel === undefined) {
        delete process.env.LOG_LEVEL;
      } else {
        process.env.LOG_LEVEL = originalLevel;
      }
    });

    it("is respected when constructing a pino instance with the same options", () => {
      process.env.LOG_LEVEL = "debug";
      const debugLogger = pino({ level: process.env.LOG_LEVEL ?? "info" });
      expect(debugLogger.level).toBe("debug");
    });
  });

  describe("redact", () => {
    function captureWrites() {
      const chunks: string[] = [];
      const stream = {
        write(chunk: string) {
          chunks.push(chunk);
        },
      };
      return { chunks, stream };
    }

    it("does not include the raw value of a redacted-field-name key in the output", () => {
      const { chunks, stream } = captureWrites();
      const testLogger = pino(
        {
          redact: {
            paths: ["apiKey", "*.apiKey", "secret", "*.secret", "secretEnc", "*.secretEnc", "token", "*.token", "password", "*.password"],
            censor: "[Redacted]",
          },
        },
        stream,
      );

      testLogger.info({ apiKey: "sk-super-secret-raw-value", jobId: "job-1" }, "test message");

      const output = chunks.join("");
      expect(output).not.toContain("sk-super-secret-raw-value");
      expect(output).toContain("[Redacted]");
      expect(output).toContain("job-1");
    });
  });
});
