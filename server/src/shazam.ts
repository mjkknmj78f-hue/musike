import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as library from "./library.js";
import { search } from "./search.js";
import { HttpError, type Track } from "./types.js";

/**
 * "What's this song?": a few seconds of microphone audio is turned into a Shazam fingerprint (shazamio-core, the
 * same signature the Shazam app sends), sent to Shazam's recognition service, then the song is looked up on YouTube
 * Music so it can be played, and kept in the profile's Shazam playlist.
 */

const RATE = 16_000;
const MAX_SECONDS = 12;

export interface ShazamHit {
  title: string;
  artist: string;
  album?: string;
  cover?: string;
  shazamUrl?: string;
  track: Track | null;
  playlistId?: string;
}

/** Any audio the browser recorded (webm/opus, mp4/aac, wav…) to mono 16 kHz float samples, via ffmpeg. */
function decode(audio: Buffer): Promise<Float32Array> {
  return new Promise((resolve, reject) => {
    const ff = spawn("ffmpeg", ["-v", "error", "-i", "pipe:0", "-t", String(MAX_SECONDS), "-ac", "1", "-ar", String(RATE), "-f", "f32le", "pipe:1"]);
    const out: Buffer[] = [];
    let err = "";
    ff.stdout.on("data", (b: Buffer) => out.push(b));
    ff.stderr.on("data", (b: Buffer) => (err += b.toString()));
    ff.on("error", () => reject(new HttpError(503, "ffmpeg isn't installed on the server.")));
    ff.on("close", () => {
      const pcm = Buffer.concat(out);
      if (pcm.length < RATE * 4 * 2) return reject(new HttpError(400, `Couldn't read the recording${err ? ` (${err.trim().split("\n").pop()})` : ""}.`));
      // Copy into an aligned buffer: Float32Array needs a 4-byte aligned offset.
      resolve(new Float32Array(new Uint8Array(pcm).buffer, 0, Math.floor(pcm.length / 4)));
    });
    ff.stdin.on("error", () => {});
    ff.stdin.end(audio);
  });
}

async function identify(samples: Float32Array) {
  // Loaded on first use, from node_modules (it reads its .wasm file from beside itself, so it isn't bundled).
  const { DecodedSignature } = await import("shazamio-core");
  const sig = DecodedSignature.new(samples, RATE, 1);
  const signature = { uri: sig.uri, samplems: sig.samplems };
  sig.free();
  const id = () => randomUUID().toUpperCase();
  const url =
    `https://amp.shazam.com/discovery/v5/en/GB/iphone/-/tag/${id()}/${id()}` +
    "?sync=true&webv3=true&sampling=true&connected=&shazamapiversion=v3&sharehub=true&hubv5minorversion=v5.1&hidelb=true&video=v3";
  const res = await fetch(url, {
    method: "POST",
    signal: AbortSignal.timeout(15_000),
    headers: { "content-type": "application/json", "content-language": "en_US", "user-agent": "Shazam/3685 CFNetwork/1197 Darwin/20.0.0" },
    body: JSON.stringify({
      timezone: process.env.TZ || "Europe/London",
      signature,
      timestamp: Date.now(),
      context: {},
      geolocation: {},
    }),
  }).catch(() => null);
  if (!res?.ok) throw new HttpError(502, `Shazam didn't answer${res ? ` (HTTP ${res.status})` : ""}. Try again.`);
  const data = (await res.json()) as {
    track?: {
      title?: string;
      subtitle?: string;
      url?: string;
      images?: { coverart?: string; coverarthq?: string };
      sections?: { type?: string; metadata?: { title?: string; text?: string }[] }[];
    };
  };
  const t = data.track;
  if (!t?.title) return null;
  const album = t.sections?.find((s) => s.type === "SONG")?.metadata?.find((m) => m.title === "Album")?.text;
  return { title: t.title, artist: t.subtitle ?? "", album, cover: t.images?.coverarthq ?? t.images?.coverart, shazamUrl: t.url };
}

const flat = (s: string) =>
  s
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** The song on YouTube Music: a result whose title matches, preferring the same artist. */
async function findOnYouTube(title: string, artist: string): Promise<Track | null> {
  const results = await search(`${artist} ${title}`, "song").catch(() => [] as Track[]);
  const want = flat(title);
  const who = flat(artist.split(/,|&| feat\.? | x /i)[0] ?? "");
  const titled = results.filter((r) => flat(r.title).includes(want) || want.includes(flat(r.title)));
  return titled.find((r) => flat(r.artist).includes(who)) ?? titled[0] ?? results[0] ?? null;
}

/** Keeps found songs in the profile's Shazam playlist (an imported "My Shazam Tracks" counts), newest first. */
async function remember(track: Track): Promise<string> {
  const lib = await library.getLibrary();
  const list = lib.playlists.find((p) => /shazam/i.test(p.name));
  const tracks = [track, ...(list?.tracks ?? []).filter((t) => t.id !== track.id)];
  return (await library.upsertPlaylist(list?.id ?? "shazam", list?.name ?? "My Shazam Tracks", tracks, true)).id;
}

export async function recognize(audio: Buffer): Promise<ShazamHit | null> {
  if (!audio?.length) throw new HttpError(400, "No recording was sent.");
  const hit = await identify(await decode(audio));
  if (!hit) return null;
  const track = await findOnYouTube(hit.title, hit.artist);
  return { ...hit, track, playlistId: track ? await remember(track) : undefined };
}
