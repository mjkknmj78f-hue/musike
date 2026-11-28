import { create } from "zustand";
import { getLang } from "../i18n";
import { isSpoken, usePlayer } from "../player/player";
import type { Track } from "./types";

// Podcasts and audiobooks (server/src/podcasts.ts, books.ts). Only the server build has them.

export interface Show {
  id: string;
  feedUrl: string;
  title: string;
  author: string;
  art: string;
  description?: string;
  latest?: number;
}

export interface Episode extends Track {
  published: number;
  description: string;
}

export interface BookCard {
  id: string;
  title: string;
  author: string;
  narrator: string;
  year: string;
  duration: number;
  parts: number;
  cover: string;
}

export interface BookDetail extends Omit<BookCard, "parts"> {
  description: string;
  chapters: { title: string; file: number; start: number }[];
}

export interface Progress {
  pos: number;
  dur: number;
  done: boolean;
  at: number;
  track?: Track;
}

export async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: { "x-musike-lang": getLang(), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
  return data as T;
}

export interface FreeBook {
  id: string;
  title: string;
  author: string;
  runtime: string;
  cover: string;
}

export interface FreeState {
  status: "queued" | "downloading" | "done" | "error";
  done: number;
  total: number;
  error?: string;
  bookId?: string;
}

export const spokenApi = {
  freeSearch: (q: string) => call<{ books: FreeBook[] }>(`/api/freebooks/search?q=${encodeURIComponent(q)}`),
  free: (id: string) =>
    call<{ book: FreeBook & { description: string; chapters: { title: string; length: string }[] }; state: FreeState | null }>(
      `/api/freebooks/${id}`,
    ),
  freeState: (id: string) => call<{ state: FreeState | null }>(`/api/freebooks/${id}/state`),
  addFree: (id: string) => call<{ state: FreeState }>(`/api/freebooks/${id}`, "POST"),
  info: () => call<{ books: boolean }>("/api/spoken"),
  search: (q: string) => call<{ shows: Show[] }>(`/api/podcasts/search?q=${encodeURIComponent(q)}`),
  subs: () => call<{ shows: Show[] }>("/api/podcasts"),
  subscribe: (feedUrl: string) => call<Show>("/api/podcasts", "POST", { feedUrl }),
  unsubscribe: (id: string) => call<{ ok: true }>(`/api/podcasts/${id}`, "DELETE"),
  show: (by: { id?: string; url?: string }, fresh = false) =>
    call<{ show: Show; episodes: Episode[]; subscribed: boolean }>(
      `/api/podcasts/show?${new URLSearchParams({ ...(by.id ? { id: by.id } : { url: by.url! }), ...(fresh ? { fresh: "1" } : {}) })}`,
    ),
  books: () => call<{ books: BookCard[] }>("/api/books"),
  book: (id: string) => call<{ book: BookDetail; tracks: Track[] }>(`/api/books/${id}`),
};

interface ProgressState {
  progress: Record<string, Progress>;
  load: () => Promise<void>;
  save: (track: Track, pos: number, dur: number, done?: boolean) => void;
}

export const useProgress = create<ProgressState>((set) => ({
  progress: {},
  load: async () => {
    try {
      set({ progress: (await call<{ progress: Record<string, Progress> }>("/api/progress")).progress });
    } catch {
      /* no server: nothing remembered */
    }
  },
  save: (track, pos, dur, done) => {
    const key = track.progressKey;
    if (!key || !dur) return;
    const finished = done ?? pos >= Math.min(dur * 0.98, dur - 30);
    set((s) => ({ progress: { ...s.progress, [key]: { pos: finished ? 0 : pos, dur, done: finished, at: Date.now(), track } } }));
    call(`/api/progress/${key}`, "PUT", { pos, dur, done: finished, track }).catch(() => {});
  },
}));

/** Where to start an episode or audiobook part: where it was left, or the beginning. */
export const resumeAt = (track: Track, progress: Record<string, Progress>) => {
  const p = track.progressKey ? progress[track.progressKey] : undefined;
  return p && !p.done ? Math.max(0, p.pos - 3) : 0;
};

/** Saves the place in episodes and audiobooks while they play: every 15 s, on pause, and when moving on. */
export function installProgressSaver() {
  let last: { track: Track; pos: number; dur: number; saved: number } | null = null;
  usePlayer.subscribe((s, prev) => {
    const track = s.queue[s.index];
    const before = prev.queue[prev.index];
    // Moved on from an episode: store where it ended (the end counts as finished).
    if (last && track?.id !== last.track.id) {
      useProgress.getState().save(last.track, last.pos, last.dur);
      last = null;
    }
    if (!isSpoken(track) || !track) return;
    const dur = s.duration || track.duration;
    // Played to the end: the player rewinds to 0, which must not be saved as "not started".
    if (s.position === 0 && last && last.pos >= last.dur - 5) {
      useProgress.getState().save(track, last.dur, last.dur, true);
      last = { track, pos: 0, dur, saved: 0 };
      return;
    }
    if (s.status === "loading" && before?.id !== track.id) return;
    last = { track, pos: s.position, dur, saved: last?.track.id === track.id ? last.saved : 0 };
    const paused = prev.status === "playing" && s.status === "paused";
    if (s.position > 5 && (paused || Math.abs(s.position - last.saved) >= 15)) {
      last.saved = s.position;
      useProgress.getState().save(track, s.position, dur);
    }
  });
  window.addEventListener("pagehide", () => {
    if (last && last.pos > 5) useProgress.getState().save(last.track, last.pos, last.dur);
  });
}

export const SPEEDS = [1, 1.25, 1.5, 1.75, 2, 0.8];

export function formatLong(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  return h ? `${h} h ${m} min` : `${m} min`;
}
