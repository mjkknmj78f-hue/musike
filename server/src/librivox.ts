import { existsSync } from "node:fs";
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createWriteStream } from "node:fs";
import { listBooks } from "./books.js";
import { config } from "./config.js";
import { HttpError } from "./types.js";

/**
 * Free audiobooks: LibriVox recordings of public-domain books, found and downloaded through the Internet Archive
 * (which hosts all of them). "Add" downloads a book's chapters and cover into the audiobooks folder as
 * <Author>/<Title>/NN - Chapter.mp3, where books.ts picks it up like any other book.
 */

const IA = "https://archive.org";
const MARKER = ".librivox";

export interface FreeBook {
  id: string;
  title: string;
  author: string;
  runtime: string;
  cover: string;
}

export interface FreeBookDetail extends FreeBook {
  description: string;
  chapters: { title: string; file: string; length: string }[];
}

export interface FreeJob {
  status: "queued" | "downloading" | "done" | "error";
  done: number;
  total: number;
  error?: string;
  bookId?: string;
}

const cover = (id: string) => `${IA}/services/img/${id}`;
const first = (v: unknown) => (Array.isArray(v) ? String(v[0] ?? "") : String(v ?? ""));
const plain = (html: string) =>
  html
    .replace(/<(br|\/p|\/div|\/li)\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 4000);

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000), headers: { "user-agent": "Musike audiobooks" } });
  if (!res.ok) throw new HttpError(502, `The Internet Archive didn't answer (HTTP ${res.status})`);
  return (await res.json()) as T;
}

async function iaSearch(query: string): Promise<FreeBook[]> {
  const params = new URLSearchParams({ q: query, rows: "40", output: "json" });
  for (const f of ["identifier", "title", "creator", "runtime"]) params.append("fl[]", f);
  params.append("sort[]", "downloads desc");
  const data = await getJson<{ response: { docs: Record<string, unknown>[] } }>(`${IA}/advancedsearch.php?${params}`);
  return data.response.docs.map((d) => {
    const id = first(d.identifier);
    return { id, title: first(d.title), author: first(d.creator), runtime: first(d.runtime), cover: cover(id) };
  });
}

/** Books whose title or author has every word, most listened first; failing that, any mention (e.g. a story inside a collection). */
export async function searchFree(q: string): Promise<FreeBook[]> {
  const words = q.replace(/[^\p{L}\p{N}\s'-]/gu, " ").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const all = words.join(" AND ");
  const strict = await iaSearch(`collection:librivoxaudio AND (title:(${all}) OR creator:(${all}))`);
  return strict.length ? strict : iaSearch(`collection:librivoxaudio AND (${all})`);
}

interface IaFile {
  name: string;
  format?: string;
  title?: string;
  length?: string;
  track?: string;
}

async function metadata(id: string) {
  if (!/^[\w.-]{1,120}$/.test(id)) throw new HttpError(400, "Bad book id.");
  const d = await getJson<{ metadata?: Record<string, unknown>; files?: IaFile[] }>(`${IA}/metadata/${id}`);
  if (!d.metadata) throw new HttpError(404, "Audiobook not found.");
  const files = d.files ?? [];
  // The 64 kbps MP3s are LibriVox's standard copies; fall back to any MP3 set.
  const mp3 = (fmt: RegExp) => files.filter((f) => f.name.endsWith(".mp3") && fmt.test(f.format ?? ""));
  const audio = [mp3(/^64Kbps MP3$/), mp3(/^128Kbps MP3$/), mp3(/MP3/)].find((set) => set.length) ?? [];
  audio.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const image = files.find((f) => f.format === "JPEG" && /\.jpe?g$/i.test(f.name) && !/_thumb|spectrogram/i.test(f.name));
  return { meta: d.metadata, audio, image };
}

export async function freeDetail(id: string): Promise<FreeBookDetail> {
  const { meta, audio } = await metadata(id);
  return {
    id,
    title: first(meta.title),
    author: first(meta.creator),
    runtime: first(meta.runtime),
    cover: cover(id),
    description: plain(first(meta.description)),
    chapters: audio.map((f, i) => ({ title: (f.title || "").replace(/^\d+\s*[-–.:]\s*/, "") || `Chapter ${i + 1}`, file: f.name, length: f.length ?? "" })),
  };
}

// Downloads, one book at a time

const jobs = new Map<string, FreeJob>();
const queue: string[] = [];
let busy = false;

const safe = (s: string, fallback: string) =>
  s.replace(/[\u0000-\u001f<>:"/\\|?*]+/g, " ").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "").slice(0, 100) || fallback;

/** Where a LibriVox book is (or would be) saved, found by the marker file left in its folder. */
async function installedDir(id: string): Promise<string | null> {
  if (!config.booksDir) return null;
  const walk = async (dir: string, depth: number): Promise<string | null> => {
    if (existsSync(path.join(dir, `${MARKER}-${id}`))) return dir;
    if (depth >= 3) return null;
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (!e.isDirectory() || e.name.startsWith(".")) continue;
      const hit = await walk(path.join(dir, e.name), depth + 1);
      if (hit) return hit;
    }
    return null;
  };
  return walk(config.booksDir, 0);
}

async function bookIdIn(dir: string): Promise<string | undefined> {
  const books = await listBooks(true);
  const rel = path.relative(config.booksDir!, dir);
  return books.find((b) => b.files.some((f) => path.dirname(path.relative(config.booksDir!, f.path)) === rel))?.id;
}

export async function freeState(id: string): Promise<FreeJob | null> {
  const job = jobs.get(id);
  if (job) return job;
  const dir = await installedDir(id);
  return dir ? { status: "done", done: 1, total: 1, bookId: await bookIdIn(dir) } : null;
}

export function addFree(id: string): FreeJob {
  if (!config.booksDir) throw new HttpError(404, "Audiobooks aren't set up on this server.");
  const existing = jobs.get(id);
  if (existing && existing.status !== "error") return existing;
  const job: FreeJob = { status: "queued", done: 0, total: 0 };
  jobs.set(id, job);
  queue.push(id);
  void pump();
  return job;
}

async function pump() {
  if (busy) return;
  busy = true;
  try {
    while (queue.length) {
      const id = queue.shift()!;
      const job = jobs.get(id)!;
      try {
        await download(id, job);
        job.status = "done";
      } catch (e) {
        job.status = "error";
        job.error = (e as Error).message.slice(0, 200);
      }
    }
  } finally {
    busy = false;
  }
}

async function fetchTo(url: string, file: string) {
  const res = await fetch(url, { signal: AbortSignal.timeout(10 * 60_000), headers: { "user-agent": "Musike audiobooks" } });
  if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status})`);
  await pipeline(Readable.fromWeb(res.body as never), createWriteStream(`${file}.part`));
  await rename(`${file}.part`, file);
}

async function download(id: string, job: FreeJob) {
  if (await installedDir(id)) {
    job.bookId = await bookIdIn((await installedDir(id))!);
    return;
  }
  const { meta, audio, image } = await metadata(id);
  if (!audio.length) throw new Error("This recording has no MP3 files.");
  job.status = "downloading";
  job.total = audio.length;
  const author = safe(first(meta.creator).split(/[;,]/)[0] ?? "", "Unknown Author");
  const dir = path.join(config.booksDir!, author, safe(first(meta.title), id));
  await mkdir(dir, { recursive: true });
  try {
    for (const [i, f] of audio.entries()) {
      const title = (f.title || "").replace(/^\d+\s*[-–.:]\s*/, "") || `Chapter ${i + 1}`;
      const name = `${String(i + 1).padStart(2, "0")} - ${safe(title, `Chapter ${i + 1}`)}.mp3`;
      const out = path.join(dir, name);
      if (!existsSync(out)) await fetchTo(`${IA}/download/${id}/${encodeURIComponent(f.name)}`, out);
      job.done = i + 1;
    }
    await fetchTo(image ? `${IA}/download/${id}/${encodeURIComponent(image.name)}` : cover(id), path.join(dir, "cover.jpg")).catch(() => {});
    const description = plain(first(meta.description));
    if (description) await writeFile(path.join(dir, "description.txt"), description).catch(() => {});
    await writeFile(path.join(dir, `${MARKER}-${id}`), "");
  } catch (e) {
    // Keep finished chapters for a retry, but never leave a half-written one.
    for (const f of await readdir(dir).catch(() => [] as string[])) if (f.endsWith(".part")) await rm(path.join(dir, f), { force: true });
    throw e;
  }
  job.bookId = await bookIdIn(dir);
}
