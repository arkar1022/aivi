import { describe, expect, it } from "vitest";
import { userSchema } from "./user";

const validUser = {
  id: "user_1",
  email: "user@example.com",
  role: "USER",
  createdAt: new Date(),
};

describe("userSchema", () => {
  it("round-trips a valid user", () => {
    const parsed = userSchema.parse(validUser);
    expect(parsed.email).toBe("user@example.com");
    expect(parsed.role).toBe("USER");
  });

  it("rejects a user missing a required field (email)", () => {
    const { email: _email, ...missingEmail } = validUser;
    expect(() => userSchema.parse(missingEmail)).toThrow();
  });
});
