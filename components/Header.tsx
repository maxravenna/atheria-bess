"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";

export default function Header() {
  const router = useRouter();
  async function handleLogout() {
    try {
      // invalida le credenziali in background
      fetch("/api/logout", { cache: "no-store", credentials: "include", keepalive: true });
    } catch {}
    // reindirizza SUBITO alla home
    router.replace("/");
  }

  return (
    <header className="w-full bg-transparent">
      <div className="mx-auto max-w-6xl flex items-center gap-3 p-3">
        <Link href="/" className="flex items-center gap-3">
          <img src="/logo-atheria.png" alt="Atheria" className="h-16 md:h-20 w-auto" />
          <span className="sr-only">Atheria</span>
        </Link>
        <nav className="ml-auto flex items-center gap-2">
          <Link
            href="/sizer"
            className="px-3 py-1.5 rounded-lg border text-brand border-brand/30 hover:bg-brand/5"
          >
            Apri il tool
          </Link>
          <button
            onClick={handleLogout}
            className="px-3 py-1.5 rounded-lg text-sm text-slate-500 hover:text-brand/80"
            title="Esci"
          >
            Logout
          </button>
        </nav>
      </div>
    </header>
  );
}
