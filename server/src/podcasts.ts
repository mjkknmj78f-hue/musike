import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";
import { currentProfile } from "./profiles.js";
import { HttpError, type Track } from "./types.js";

/**
 * Podcasts from their RSS feeds (the same feeds Apple Podcasts and Pocket Casts read), found through Apple's free
 * podcast directory. Each listener profile has its own subscriptions and listening positions, which also cover
 * audiobooks (see books.ts): data/spoken.json, or spoken-<profile>.json.
 */

export interface Show {
  id: string;
  feedUrl: string;
  title: string;
  author: string;
  art: string;
  description?: string;
}

export interface Episode extends Track {
  published: number;
  description: string;
}

export interface Progress {
  pos: number;
  dur: number;
  done: boolean;
  at: number;
  /** What was playing, for "Continue listening". */
  track?: Track;
}

interface SpokenData {
  subs: (Show & { addedAt: number })[];
  progress: Record<string, Progress>;
}

const hash = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 16);
export const showId = (feedUrl: string) => hash(feedUrl);

// Per-profile data

const dataFile = () =>
  path.join(config.dataDir, currentProfile() === "default" ? "spoken.json" : `spoken-${currentProfile()}.json`);
const datas = new Map<string, SpokenData>();
const chains = new Map<string, Promise<void>>();

async function load(): Promise<SpokenData> {
  const cached = datas.get(currentProfile());
  if (cached) return cached;
  const d: SpokenData = existsSync(dataFile())
    ? (JSON.parse(await readFile(dataFile(), "utf8")) as SpokenData)
    : { subs: [], progress: {} };
  datas.set(currentProfile(), d);
  return d;
}

function persist(): Promise<void> {
  const profile = currentProfile();
  const file = dataFile();
  const snapshot = JSON.stringify(datas.get(profile));
  const chain = (chains.get(profile) ?? Promise.resolve()).then(async () => {
    await writeFile(`${file}.tmp`, snapshot);
    await rename(`${file}.tmp`, file);
  });
  chains.set(profile, chain);
  return chain;
}

// Finding podcasts

export async function searchPodcasts(q: string): Promise<Show[]> {
  const url = `https://itunes.apple.com/search?media=podcast&limit=20&term=${encodeURIComponent(q)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new HttpError(502, `Podcast search failed (HTTP ${res.status})`);
  const data = (await res.json()) as {
    results: { feedUrl?: string; collectionName: string; artistName: string; artworkUrl600?: string; artworkUrl100?: string }[];
  };
  return data.results
    .filter((r) => r.feedUrl)
    .map((r) => ({
      id: showId(r.feedUrl!),
      feedUrl: r.feedUrl!,
      title: r.collectionName,
      author: r.artistName,
      art: r.artworkUrl600 ?? r.artworkUrl100 ?? "",
    }));
}

// Reading feeds (RSS is simple enough for a small reader; no XML library needed)

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function text(raw: string | undefined): string {
  if (!raw) return "";
  let s = raw.trim();
  const cdata = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(s);
  if (cdata) s = cdata[1]!;
  return s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Show notes as plain text: tags out, paragraphs kept. */
function plain(html: string): string {
  return text(html)
    .replace(/<(br|\/p|\/div|\/li)\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#x?[0-9a-f]+|\w+);/gi, (m) => text(m))
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 4000);
}

const tag = (xml: string, name: string) => new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i").exec(xml)?.[1];
const attr = (xml: string, name: string, a: string) =>
  new RegExp(`<${name}\\s[^>]*?${a}\\s*=\\s*["']([^"']+)["']`, "i").exec(xml)?.[1];

function seconds(d: string | undefined): number {
  if (!d) return 0;
  const parts = d.trim().split(":").map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  return parts.reduce((sum, n) => sum * 60 + n, 0);
}

const feeds = new Map<string, { at: number; show: Show; episodes: Episode[] }>();

export async function readFeed(feedUrl: string, fresh = false): Promise<{ show: Show; episodes: Episode[] }> {
  const hit = feeds.get(feedUrl);
  if (hit && !fresh && Date.now() - hit.at < 30 * 60_000) return hit;
  if (!/^https?:\/\//i.test(feedUrl)) throw new HttpError(400, "That isn't a podcast feed address.");
  const res = await fetch(feedUrl, { signal: AbortSignal.timeout(20_000), headers: { "user-agent": "Musike podcast reader" } });
  if (!res.ok) throw new HttpError(502, `The podcast feed didn't load (HTTP ${res.status})`);
  const xml = await res.text();
  const head = xml.split(/<item[\s>]/i)[0] ?? "";
  const art = attr(head, "itunes:image", "href") ?? text(tag(tag(head, "image") ?? "", "url")) ?? "";
  const show: Show = {
    id: showId(feedUrl),
    feedUrl,
    title: text(tag(head, "title")) || "Podcast",
    author: text(tag(head, "itunes:author")) || text(tag(head, "managingEditor")) || "",
    art,
    description: plain(tag(head, "description") ?? tag(head, "itunes:summary") ?? ""),
  };
  const episodes: Episode[] = [];
  for (const m of xml.matchAll(/<item[\s>]([\s\S]*?)<\/item>/gi)) {
    const item = m[1]!;
    const src = attr(item, "enclosure", "url");
    if (!src) continue;
    const guid = text(tag(item, "guid")) || src;
    const id = `ep-${hash(feedUrl + guid)}`;
    const image = attr(item, "itunes:image", "href") ?? art;
    episodes.push({
      id,
      title: text(tag(item, "title")) || "Episode",
      artist: show.title,
      album: show.title,
      duration: seconds(text(tag(item, "itunes:duration"))),
      thumb: image,
      art: image,
      kind: "episode",
      src: text(src),
      progressKey: id,
      published: Date.parse(text(tag(item, "pubDate"))) || 0,
      description: plain(tag(item, "content:encoded") ?? tag(item, "description") ?? tag(item, "itunes:summary") ?? ""),
    });
  }
  episodes.sort((a, b) => b.published - a.published);
  const out = { at: Date.now(), show, episodes };
  feeds.set(feedUrl, out);
  return out;
}

// Subscriptions

export async function listSubs(): Promise<(Show & { latest: number })[]> {
  const d = await load();
  return Promise.all(
    d.subs.map(async (s) => {
      // The newest episode date, from the cached feed when there is one; never fails the whole list.
      const latest = feeds.get(s.feedUrl)?.episodes[0]?.published ?? 0;
      return { ...s, latest };
    }),
  );
}

export async function subscribe(feedUrl: string): Promise<Show> {
  const { show } = await readFeed(feedUrl);
  const d = await load();
  if (!d.subs.some((s) => s.id === show.id)) {
    const { description: _, ...rest } = show;
    d.subs.unshift({ ...rest, addedAt: Date.now() });
    await persist();
  }
  return show;
}

export async function unsubscribe(id: string): Promise<void> {
  const d = await load();
  d.subs = d.subs.filter((s) => s.id !== id);
  await persist();
}

export async function subFeedUrl(id: string): Promise<string | null> {
  return (await load()).subs.find((s) => s.id === id)?.feedUrl ?? null;
}

/** Refreshes every subscribed feed in the background, so new episodes and dates are there when the page opens. */
export async function refreshSubs(): Promise<void> {
  for (const s of (await load()).subs) await readFeed(s.feedUrl).catch(() => {});
}

// Listening positions (podcasts and audiobooks)

export async function getProgress(): Promise<Record<string, Progress>> {
  return (await load()).progress;
}

export async function setProgress(key: string, p: { pos: number; dur: number; done?: boolean; track?: Track }): Promise<Progress> {
  if (!/^(ep|bk)-[\w-]{1,80}$/.test(key)) throw new HttpError(400, "Bad progress key.");
  const d = await load();
  const dur = Math.max(0, Number(p.dur) || 0);
  const pos = Math.max(0, Number(p.pos) || 0);
  // Within the last 2 % (or 30 s) counts as finished.
  const done = p.done ?? (dur > 0 && pos >= Math.min(dur * 0.98, dur - 30));
  const entry: Progress = { pos: done ? 0 : pos, dur, done, at: Date.now(), track: p.track ?? d.progress[key]?.track };
  d.progress[key] = entry;
  // Keep the file small: the 2000 most recent.
  const keys = Object.keys(d.progress);
  if (keys.length > 2000) {
    for (const k of keys.sort((a, b) => d.progress[a]!.at - d.progress[b]!.at).slice(0, keys.length - 2000)) delete d.progress[k];
  }
  await persist();
  return entry;
}
