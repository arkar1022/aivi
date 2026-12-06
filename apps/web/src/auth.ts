import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { prisma } from "@storyreel/db";

/**
 * Auth.js (v5) setup — ARCHITECTURE.md §1 "Auth: Auth.js (or Clerk) |
 * Roles: user, admin". JWT session strategy (no `Session`/`Account`/
 * `VerificationToken` tables exist in packages/db/prisma/schema.prisma —
 * ARCHITECTURE.md §5's `User` model has no password field either), so this
 * cannot use `@auth/prisma-adapter` or a real password check. The
 * Credentials provider here looks the user up by email only — a dev/test
 * stub for M1 Foundation's auth *plumbing* (roles in the session, 401 on
 * missing session). Real credential verification (password hash or an
 * OAuth provider) is out of this task's scope and is not named by the
 * brief or by ARCHITECTURE.md, which only specifies "Auth.js ... roles:
 * user, admin" with no login-flow detail.
 */
export const { handlers, auth, signIn, signOut } = NextAuth({
  session: { strategy: "jwt" },
  providers: [
    Credentials({
      name: "credentials",
      credentials: {
        email: { label: "Email", type: "email" },
      },
      async authorize(credentials) {
        const email = typeof credentials?.email === "string" ? credentials.email : undefined;
        if (!email) return null;
        const user = await prisma.user.findUnique({ where: { email } });
        if (!user) return null;
        return { id: user.id, email: user.email, role: user.role };
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.role = (user as { role?: string }).role;
        token.sub = user.id;
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.id = token.sub as string;
        (session.user as { role?: string }).role = token.role as string | undefined;
      }
      return session;
    },
  },
});
