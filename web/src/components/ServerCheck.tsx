import { CloudSlashIcon, SignInIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { useT } from "../i18n";
import { capabilities } from "../lib/api";

type State = "ok" | "checking" | "down" | "login";

/** One request to the server: up, down (no answer), or behind the home login (it redirects instead of answering). */
async function probe(): Promise<State> {
  try {
    const res = await fetch("/api/profiles", { cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(8000) });
    if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400) || res.status === 401) return "login";
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes("json")) return "down";
    return "ok";
  } catch {
    return "down";
  }
}

/**
 * The app itself is cached on the device, so it opens even when the home server can't be reached; without this
 * it would sit on an empty screen. Says what's wrong, keeps trying, and reloads once the server answers.
 */
export function ServerCheck() {
  const t = useT();
  const [state, setState] = useState<State>("ok");

  useEffect(() => {
    if (!capabilities.engineSettings) return;
    let stop = false;
    let failed = false;
    const run = async () => {
      const s = await probe();
      if (stop) return;
      if (s === "ok") {
        if (failed) location.reload();
        return;
      }
      failed = true;
      setState(s);
      setTimeout(run, 15_000);
    };
    void run();
    return () => {
      stop = true;
    };
  }, []);

  if (state === "ok" || state === "checking") return null;

  // The cached app answers every page load itself, so the login page is only reached with it out of the way.
  const relogin = async () => {
    const regs = (await navigator.serviceWorker?.getRegistrations().catch(() => [])) ?? [];
    await Promise.all(regs.map((r) => r.unregister()));
    location.reload();
  };

  return (
    <div className="fixed inset-0 z-[110] flex flex-col items-center justify-center gap-4 bg-bg px-6 text-center">
      <span className="grid size-16 place-items-center rounded-full bg-surface-3 text-fg-2">
        {state === "login" ? <SignInIcon size={30} /> : <CloudSlashIcon size={30} />}
      </span>
      <h1 className="text-2xl font-bold tracking-tight">{state === "login" ? t.server.loginTitle : t.server.downTitle}</h1>
      <p className="max-w-[44ch] text-sm text-fg-2">{state === "login" ? t.server.loginBody : t.server.downBody}</p>
      <button
        type="button"
        onClick={() => (state === "login" ? void relogin() : location.reload())}
        className="mt-2 h-11 rounded-full bg-accent px-6 text-sm font-semibold text-accent-ink"
      >
        {state === "login" ? t.server.login : t.server.retry}
      </button>
    </div>
  );
}
