import { ArrowSquareOutIcon, HeartIcon, MusicNotesIcon, PlayIcon, UploadSimpleIcon, WaveformIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { Artwork } from "../components/Artwork";
import { PageHeader, Section } from "../components/Page";
import { TrackList } from "../components/TrackList";
import { useT } from "../i18n";
import { cn } from "../lib/format";
import { paths } from "../lib/routes";
import type { Track } from "../lib/types";
import { usePlayer } from "../player/player";
import { useLibrary } from "../stores/library";

interface Hit {
  title: string;
  artist: string;
  album?: string;
  cover?: string;
  shazamUrl?: string;
  track: Track | null;
  playlistId?: string;
}

type State = { kind: "idle" } | { kind: "listening"; seconds: number } | { kind: "found"; hit: Hit } | { kind: "none" } | { kind: "error"; message: string };

// Ask after 5 s of audio, then again with more if Shazam didn't know it yet.
const TRIES = [5, 9, 14];

async function identify(audio: Blob): Promise<Hit | null> {
  const res = await fetch("/api/shazam", { method: "POST", headers: { "content-type": audio.type || "application/octet-stream" }, body: audio });
  const data = (await res.json().catch(() => ({}))) as { hit?: Hit | null; error?: string };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data.hit ?? null;
}

const pickType = () =>
  ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg;codecs=opus"].find((m) => window.MediaRecorder?.isTypeSupported?.(m)) ?? "";

/** "What's this song?": listens through the microphone and names the song, then it can be played or kept. */
export default function Shazam() {
  const t = useT();
  const [state, setState] = useState<State>({ kind: "idle" });
  const [secureUrl, setSecureUrl] = useState("");
  const stop = useRef<() => void>(() => {});
  const file = useRef<HTMLInputElement>(null);
  const playAt = usePlayer((s) => s.playAt);
  const playlists = useLibrary((s) => s.playlists);
  const loadLibrary = useLibrary((s) => s.load);
  const isFavorite = useLibrary((s) => s.isFavorite);
  const toggleFavorite = useLibrary((s) => s.toggleFavorite);
  useLibrary((s) => s.favorites); // re-render when the heart changes
  const history = playlists.find((p) => /shazam/i.test(p.name));
  const micOk = !!navigator.mediaDevices?.getUserMedia && typeof window.MediaRecorder !== "undefined";

  useEffect(() => {
    if (!micOk)
      fetch("/api/shazam")
        .then((r) => r.json())
        .then((d: { secureUrl?: string }) => setSecureUrl(d.secureUrl ?? ""), () => {});
    return () => stop.current();
  }, [micOk]);

  const done = (hit: Hit | null) => {
    setState(hit ? { kind: "found", hit } : { kind: "none" });
    if (hit?.track) void loadLibrary();
  };

  const listen = async () => {
    if (state.kind === "listening") return stop.current();
    let stream: MediaStream;
    try {
      // Raw sound: phone voice processing strips the music out.
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    } catch {
      return setState({ kind: "error", message: t.shazam.noMic });
    }
    // Musike playing out loud would drown out the song in the room.
    const player = usePlayer.getState();
    if (player.status === "playing") player.toggle();

    const type = pickType();
    const recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    let cancelled = false;
    const started = Date.now();
    const tick = setInterval(() => setState({ kind: "listening", seconds: Math.floor((Date.now() - started) / 1000) }), 250);
    const end = () => {
      cancelled = true;
      clearInterval(tick);
      if (recorder.state !== "inactive") recorder.stop();
      stream.getTracks().forEach((tr) => tr.stop());
    };
    stop.current = () => {
      end();
      setState({ kind: "idle" });
    };
    recorder.start(500);
    setState({ kind: "listening", seconds: 0 });

    try {
      for (const [i, at] of TRIES.entries()) {
        await new Promise((r) => setTimeout(r, Math.max(0, started + at * 1000 - Date.now())));
        if (cancelled) return;
        recorder.requestData();
        await new Promise((r) => setTimeout(r, 150));
        const hit = await identify(new Blob(chunks, { type: recorder.mimeType || type }));
        if (cancelled) return;
        if (hit || i === TRIES.length - 1) {
          end();
          return done(hit);
        }
      }
    } catch (e) {
      end();
      setState({ kind: "error", message: (e as Error).message });
    }
  };

  const fromFile = async (f: File | undefined) => {
    if (!f) return;
    setState({ kind: "listening", seconds: 0 });
    try {
      done(await identify(f));
    } catch (e) {
      setState({ kind: "error", message: (e as Error).message });
    }
  };

  const listening = state.kind === "listening";
  const hit = state.kind === "found" ? state.hit : null;

  return (
    <div className="flex flex-col gap-8 pb-8">
      <PageHeader title={t.shazam.title} mobileOnly />
      <div className="px-4 pt-2 md:px-6 md:pt-8">
        <h1 className="text-[28px] leading-tight font-semibold tracking-tight md:text-4xl">{t.shazam.title}</h1>
      </div>

      <div className="flex flex-col items-center gap-5 px-4 text-center">
        {micOk ? (
          <button
            type="button"
            onClick={() => void listen()}
            aria-label={listening ? t.shazam.stop : t.shazam.tap}
            className="relative grid size-44 place-items-center rounded-full bg-accent text-accent-ink shadow-[0_24px_60px_rgb(0_0_0/0.35)] transition-transform active:scale-95"
          >
            {listening && <span className="absolute inset-0 animate-ping rounded-full bg-accent opacity-40" />}
            <WaveformIcon size={72} weight="bold" className={cn("relative", listening && "animate-pulse")} />
          </button>
        ) : (
          <div className="max-w-md rounded-2xl bg-surface-2 p-5 text-sm text-fg-2 ring-1 ring-line">
            <p>{t.shazam.needsHttps}</p>
            {secureUrl && (
              <a href={secureUrl + location.pathname} className="mt-3 inline-flex items-center gap-1.5 font-semibold text-accent-text">
                {t.shazam.openSecure} <ArrowSquareOutIcon size={16} />
              </a>
            )}
          </div>
        )}
        <p className="min-h-6 text-base font-medium text-fg-2">
          {listening
            ? t.shazam.listening(state.seconds)
            : state.kind === "none"
              ? t.shazam.none
              : state.kind === "error"
                ? state.message
                : !hit && micOk
                  ? t.shazam.tap
                  : ""}
        </p>
        <button
          type="button"
          onClick={() => file.current?.click()}
          className="flex items-center gap-1.5 text-sm font-medium text-fg-3 hover:text-fg"
        >
          <UploadSimpleIcon size={16} /> {t.shazam.fromFile}
        </button>
        <input
          ref={file}
          type="file"
          accept="audio/*,video/*"
          className="hidden"
          onChange={(e) => {
            void fromFile(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </div>

      {hit && (
        <div className="mx-4 flex max-w-2xl items-center gap-4 self-center rounded-2xl bg-surface-2 p-4 ring-1 ring-line md:mx-6">
          <Artwork src={hit.cover ?? hit.track?.art ?? ""} className="size-24 shrink-0 rounded-xl" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-lg font-semibold">{hit.title}</p>
            <p className="truncate text-sm text-fg-2">{hit.artist}</p>
            {hit.album && <p className="truncate text-xs text-fg-3">{hit.album}</p>}
            {!hit.track && <p className="mt-1 text-xs text-fg-3">{t.shazam.notOnYouTube}</p>}
          </div>
          {hit.track && (
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => void toggleFavorite(hit.track!)}
                aria-label={t.shazam.favorite}
                className="grid size-11 place-items-center rounded-full text-fg-2 hover:text-fg"
              >
                <HeartIcon size={24} weight={isFavorite(hit.track.id) ? "fill" : "regular"} className={cn(isFavorite(hit.track.id) && "text-accent")} />
              </button>
              <button
                type="button"
                onClick={() => playAt([hit.track!], 0, 0)}
                aria-label={t.shazam.play}
                className="grid size-12 place-items-center rounded-full bg-accent text-accent-ink active:scale-95"
              >
                <PlayIcon size={22} weight="fill" />
              </button>
            </div>
          )}
        </div>
      )}

      {history && history.tracks.length > 0 ? (
        <Section
          title={history.name}
          action={
            <Link to={paths.playlist(history.id)} className="text-sm font-medium text-fg-3 hover:text-fg">
              {t.shazam.seeAll}
            </Link>
          }
        >
          <TrackList tracks={history.tracks.slice(0, 20)} context={history.tracks} playlistId={history.id} showAlbum={false} header={false} />
        </Section>
      ) : (
        <p className="flex items-center justify-center gap-2 px-4 text-sm text-fg-3">
          <MusicNotesIcon size={18} /> {t.shazam.historyEmpty}
        </p>
      )}
    </div>
  );
}
