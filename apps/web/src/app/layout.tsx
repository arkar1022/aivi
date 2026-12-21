import { auth } from "../auth";
import { AppHeader } from "./AppHeader";
import "./globals.css";

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();
  const user = session?.user;
  return (
    <html lang="en">
      <body>
        <AppHeader
          email={user?.email ?? null}
          role={(user as { role?: string } | undefined)?.role ?? null}
        />
        <div className="app-content">{children}</div>
      </body>
    </html>
  );
}
