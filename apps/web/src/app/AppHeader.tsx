"use client";

import Link from "next/link";
import { signOut } from "next-auth/react";

export function AppHeader({ email, role }: { email: string | null; role: string | null }) {
  return (
    <header className="app-header">
      <Link className="brand" href={email ? "/projects" : "/"} aria-label="StoryReel home">
        <span className="brand-mark" aria-hidden="true">S</span>
        <span className="brand-name">StoryReel</span>
      </Link>

      <nav className="main-nav" aria-label="Main navigation">
        {email ? (
          <>
            <Link className="nav-link" href="/projects">Projects</Link>
            <Link className="nav-link" href="/projects/new">Create video</Link>
            {role === "ADMIN" && <Link className="nav-link" href="/admin/credentials">Credentials</Link>}
          </>
        ) : (
          <Link className="nav-link" href="/api/auth/signin?callbackUrl=%2Fprojects">Sign in</Link>
        )}
      </nav>

      {email ? (
        <div className="account-menu">
          <div className="account-copy">
            <span className="account-email">{email}</span>
            <span className="account-role">{role === "ADMIN" ? "Administrator" : "Workspace"}</span>
          </div>
          <button className="button button-secondary signout-button" type="button" onClick={() => signOut({ callbackUrl: "/" })}>
            Sign out
          </button>
        </div>
      ) : null}
    </header>
  );
}
