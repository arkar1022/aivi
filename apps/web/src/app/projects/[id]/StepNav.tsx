"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const STEPS = [
  { segment: "story", label: "Story" },
  { segment: "characters", label: "Characters" },
  { segment: "scenes", label: "Scenes" },
  { segment: "editor", label: "Editor" },
] as const;

/**
 * Persistent step nav for `/projects/:id/*`. Every step is a real page
 * backed by its own DB-loaded snapshot (no client-side wizard state to
 * lose), so every step stays a plain link the whole time -- clicking back
 * into an earlier step re-fetches and shows its current data, and is also
 * where you go to edit it.
 */
export function StepNav({ projectId }: { projectId: string }) {
  const pathname = usePathname();
  const current = STEPS.find((step) => pathname?.includes(`/${step.segment}`))?.segment;

  return (
    <nav className="step-nav" aria-label="Project steps">
      {STEPS.map((step, index) => (
        <Link
          key={step.segment}
          href={`/projects/${projectId}/${step.segment}`}
          className={`step-nav-item${step.segment === current ? " step-nav-item-current" : ""}`}
          aria-current={step.segment === current ? "step" : undefined}
        >
          <span className="step-nav-number">{index + 1}</span>
          {step.label}
        </Link>
      ))}
    </nav>
  );
}
