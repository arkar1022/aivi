/**
 * Root layout — required by Next.js App Router for any `page.tsx` to
 * render (e.g. `apps/web/src/app/admin/credentials/page.tsx`, Task 6).
 * No task's Files allowed listed this path, so it was never created;
 * without it `next dev` 500s on every request. Minimal passthrough only —
 * no styling/shell was named by any brief.
 */
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
