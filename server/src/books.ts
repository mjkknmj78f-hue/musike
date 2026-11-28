import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";
import { tools } from "./tools.js";
import { HttpError, type Track } from "./types.js";

/**
 * Audiobooks from a folder (MUSIKE_BOOKS_DIR). A book is a folder of audio files (one per part or chapter), or
 * a single file; .m4b/.m4a files from Audible (via Libation) carry their own chapters, cover and narrator.
 * Details are read with ffprobe once and remembered in data/books-index.json until the file changes.
 */

const AUDIO = /\.(m4b|m4a|mp3|aac|ogg|opus|flac)$/i;
const IMAGE = /^(cover|folder|front)\.(jpe?g|png|webp)$/i;

export interface Chapter {
  title: string;
  /** Which file, and where in it. */
  file: number;
  start: number;
}

export interface Book {
  id: string;
  title: string;
  author: string;
  narrator: string;
  year: string;
  description: string;
  duration: number;
  files: { path: string; title: string; duration: number }[];
  chapters: Chapter[];
  /** A cover.jpg next to the files, if any (otherwise the one inside the first file). */
  coverFile: string | null;
}

interface Probe {
  mtime: number;
  duration: number;
  tags: Record<string, string>;
  chapters: { title: string; start: number }[];
}

const naturally = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }).compare;
const hash = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 12);
const indexFile = () => path.join(config.dataDir, "books-index.json");

let probes: Record<string, Probe> | null = null;
let books: Book[] = [];
let scannedAt = 0;
let scanning: Promise<Book[]> | null = null;

function ffprobePath(): string {
  const ffmpeg = tools().ffmpeg;
  if (ffmpeg) {
    const sibling = path.join(path.dirname(ffmpeg), path.basename(ffmpeg).replace(/ffmpeg/i, "ffprobe"));
    if (existsSync(sibling)) return sibling;
  }
  return "ffprobe";
}

function run(bin: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`${path.basename(bin)} exited ${code}`))));
  });
}

async function probe(file: string): Promise<Probe> {
  probes ??= existsSync(indexFile()) ? (JSON.parse(await readFile(indexFile(), "utf8")) as Record<string, Probe>) : {};
  const mtime = (await stat(file)).mtimeMs;
  const hit = probes[file];
  if (hit && hit.mtime === mtime) return hit;
  const json = JSON.parse(
    await run(ffprobePath(), ["-v", "quiet", "-print_format", "json", "-show_format", "-show_chapters", file]),
  ) as {
    format?: { duration?: string; tags?: Record<string, string> };
    chapters?: { start_time: string; tags?: { title?: string } }[];
  };
  const tags = Object.fromEntries(Object.entries(json.format?.tags ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  const p: Probe = {
    mtime,
    duration: Number(json.format?.duration) || 0,
    tags,
    chapters: (json.chapters ?? []).map((c, i) => ({ title: c.tags?.title || `Chapter ${i + 1}`, start: Number(c.start_time) || 0 })),
  };
  probes[file] = p;
  return p;
}

async function makeBook(dir: string, audio: string[], images: string[]): Promise<Book | null> {
  const files: Book["files"] = [];
  const chapters: Chapter[] = [];
  let first: Probe | null = null;
  for (const f of audio) {
    let p: Probe;
    try {
      p = await probe(f);
    } catch {
      continue;
    }
    first ??= p;
    const title = p.tags.title || path.basename(f).replace(AUDIO, "");
    files.push({ path: f, title, duration: p.duration });
    if (p.chapters.length > 1) for (const c of p.chapters) chapters.push({ title: c.title, file: files.length - 1, start: c.start });
    else chapters.push({ title, file: files.length - 1, start: 0 });
  }
  if (!first || !files.length) return null;
  const t = first.tags;
  const rel = path.relative(config.booksDir!, audio.length === 1 ? audio[0]! : dir);
  const folderName = path.basename(audio.length === 1 ? audio[0]!.replace(AUDIO, "") : dir);
  return {
    id: hash(rel),
    title: (t.album || (audio.length === 1 ? t.title : "") || folderName).replace(/\s*\[[A-Z0-9]{10}\]$/, ""),
    author: t.album_artist || t.artist || path.basename(path.dirname(dir)) || "",
    narrator: t.composer || t.narrator || "",
    year: (t.date || t.year || "").slice(0, 4),
    description: (t.description || t.synopsis || (await readFile(path.join(dir, "description.txt"), "utf8").catch(() => "")) || t.comment || "").slice(0, 4000),
    duration: files.reduce((s, f) => s + f.duration, 0),
    files,
    chapters,
    coverFile: images[0] ?? null,
  };
}

async function walk(dir: string, out: Book[]): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const audio = entries.filter((e) => e.isFile() && AUDIO.test(e.name)).map((e) => path.join(dir, e.name)).sort(naturally);
  const images = entries.filter((e) => e.isFile() && IMAGE.test(e.name)).map((e) => path.join(dir, e.name));
  const subdirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => path.join(dir, e.name));
  const isRoot = dir === config.booksDir;
  // Several .m4b files side by side are separate books; anything else in one folder is one book in parts.
  const separate = isRoot || (audio.length > 1 && audio.every((f) => /\.m4b$/i.test(f)));
  if (audio.length && !separate) {
    const b = await makeBook(dir, audio, images);
    if (b) out.push(b);
  } else {
    for (const f of audio) {
      const b = await makeBook(dir, [f], audio.length === 1 ? images : []);
      if (b) out.push(b);
    }
  }
  for (const d of subdirs) await walk(d, out);
}

export const booksEnabled = () => !!config.booksDir;

export function listBooks(fresh = false): Promise<Book[]> {
  if (!config.booksDir) return Promise.resolve([]);
  if (!fresh && scannedAt && Date.now() - scannedAt < 10 * 60_000) return Promise.resolve(books);
  scanning ??= (async () => {
    const found: Book[] = [];
    await walk(config.booksDir!, found);
    books = found.sort((a, b) => naturally(a.author, b.author) || naturally(a.title, b.title));
    scannedAt = Date.now();
    if (probes) await writeFile(indexFile(), JSON.stringify(probes)).catch(() => {});
    return books;
  })().finally(() => (scanning = null));
  return scanning;
}

export async function getBook(id: string): Promise<Book> {
  const b = (await listBooks()).find((x) => x.id === id) ?? (await listBooks(true)).find((x) => x.id === id);
  if (!b) throw new HttpError(404, "Audiobook not found.");
  return b;
}

/** A book's files as tracks the player can queue. */
export function bookTracks(b: Book): Track[] {
  const cover = `/api/books/${b.id}/cover`;
  return b.files.map((f, i) => ({
    id: `bk-${b.id}-${i}`,
    title: b.files.length > 1 ? f.title : b.title,
    artist: b.author,
    album: b.title,
    duration: f.duration,
    thumb: cover,
    art: cover,
    kind: "book" as const,
    src: `/api/books/${b.id}/file/${i}`,
    progressKey: `bk-${b.id}-${i}`,
  }));
}

/** The cover as a file: next to the book, or taken out of the first audio file once and kept in the cache. */
export async function coverOf(b: Book): Promise<string | null> {
  if (b.coverFile) return b.coverFile;
  const out = path.join(config.cacheDir, "books", `${b.id}.jpg`);
  if (existsSync(out)) return out;
  const ffmpeg = tools().ffmpeg;
  if (!ffmpeg) return null;
  await mkdir(path.dirname(out), { recursive: true });
  try {
    await run(ffmpeg, ["-v", "quiet", "-y", "-i", b.files[0]!.path, "-an", "-frames:v", "1", "-q:v", "3", out]);
    return existsSync(out) ? out : null;
  } catch {
    return null;
  }
}

export function mimeOf(file: string): string {
  const ext = path.extname(file).toLowerCase();
  return ext === ".mp3" ? "audio/mpeg" : ext === ".ogg" || ext === ".opus" ? "audio/ogg" : ext === ".flac" ? "audio/flac" : "audio/mp4";
}
