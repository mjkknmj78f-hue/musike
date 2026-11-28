import { fileURLToPath } from "node:url";
import path from "node:path";

// Folder of the server package (bundled builds pass every path through env instead).
const root = typeof import.meta.url === "string" ? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..") : process.cwd();

export const config = {
  port: Number(process.env.PORT ?? 4180),
  host: process.env.HOST ?? "0.0.0.0",
  /** Explicit yt-dlp executable. When unset it is located automatically (see tools.ts). */
  ytdlpPath: process.env.YTDLP_PATH || null,
  // Extra yt-dlp flags, e.g. YTDLP_EXTRA_ARGS="--cookies-from-browser firefox"
  ytdlpExtraArgs: (process.env.YTDLP_EXTRA_ARGS ?? "").split(" ").filter(Boolean),
  dataDir: process.env.MUSIKE_DATA_DIR ?? path.join(root, "data"),
  cacheDir: process.env.MUSIKE_CACHE_DIR ?? path.join(root, "cache"),
  /** HD video cache limit; least recently played videos are evicted first. */
  cacheMaxBytes: Number(process.env.MUSIKE_CACHE_MAX_MB ?? 2048) * 1024 * 1024,
  webDist: process.env.MUSIKE_WEB_DIST ?? path.resolve(root, "..", "web", "dist"),
  /**
   * Private folder for yt-dlp, Deno and FFmpeg downloaded by Musike itself (the desktop app sets it).
   * Searched before the system PATH, and where "Instalar" puts the tools when set.
   */
  binDir: process.env.MUSIKE_BIN_DIR || null,
  /** YouTube Music language when a request doesn't say (the app always does). */
  lang: process.env.MUSIKE_LANG ?? "en",
  location: process.env.MUSIKE_LOCATION ?? "BR",
  /**
   * Music library folder that "Save to library" downloads into, e.g. a Navidrome or Jellyfin music folder.
   * Unset turns the feature off. Files land in <dir>/<Album artist>/<Album>/<NN - Title>.m4a.
   */
  saveDir: process.env.MUSIKE_SAVE_DIR || null,
  /** Optional: tell Navidrome to rescan after saving, so new songs show up straight away (Subsonic API). */
  navidrome: {
    url: (process.env.NAVIDROME_URL ?? "").replace(/\/+$/, ""),
    user: process.env.NAVIDROME_USER ?? "",
    pass: process.env.NAVIDROME_PASS ?? "",
  },
  /** Audiobooks folder (e.g. on the NAS): one folder per book, or single .m4b files. Unset hides audiobooks. */
  booksDir: process.env.MUSIKE_BOOKS_DIR || null,
  /** HTTP for youtubei.js; the platform's own fetch here (the Android app passes its native one). */
  fetch: undefined as typeof fetch | undefined,
};
