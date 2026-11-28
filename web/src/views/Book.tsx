import { PlayIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { useParams } from "react-router";
import { Artwork } from "../components/Artwork";
import { PageHeader } from "../components/Page";
import { useT } from "../i18n";
import { cn, formatTime } from "../lib/format";
import { formatLong, spokenApi, useProgress, type BookDetail } from "../lib/spoken";
import type { Track } from "../lib/types";
import { usePlayer } from "../player/player";
import { toast } from "../stores/ui";

export default function Book() {
  const t = useT();
  const { id = "" } = useParams();
  const progress = useProgress((s) => s.progress);
  const loadProgress = useProgress((s) => s.load);
  const playAt = usePlayer((s) => s.playAt);
  const playingKey = usePlayer((s) => s.queue[s.index]?.progressKey);
  const position = usePlayer((s) => s.position);
  const [data, setData] = useState<{ book: BookDetail; tracks: Track[] } | null>(null);
  const [more, setMore] = useState(false);

  useEffect(() => {
    void loadProgress();
    spokenApi.book(id).then(setData, (e: Error) => toast(t.spoken.loadFailed(e.message), "error"));
  }, [id, loadProgress, t]);

  if (!data) return <PageHeader />;
  const { book, tracks } = data;

  // Where to carry on: the most recently played part that isn't finished, else the first unfinished one.
  const states = tracks.map((tr) => progress[tr.progressKey!]);
  let resumeFile = -1;
  let latest = 0;
  states.forEach((p, i) => {
    if (p && !p.done && p.at > latest) {
      latest = p.at;
      resumeFile = i;
    }
  });
  if (resumeFile < 0) resumeFile = Math.max(0, states.findIndex((p) => !p?.done));
  const resumePos = states[resumeFile] && !states[resumeFile]!.done ? Math.max(0, states[resumeFile]!.pos - 3) : 0;
  const started = states.some((p) => p && (p.done || p.pos > 5));
  const listened = states.reduce((sum, p) => sum + (p ? (p.done ? p.dur : p.pos) : 0), 0);

  // The chapter playing now, to highlight it.
  const playingFile = tracks.findIndex((tr) => tr.progressKey === playingKey);
  const currentChapter =
    playingFile < 0 ? -1 : book.chapters.reduce((hit, c, i) => (c.file === playingFile && c.start <= position + 0.5 ? i : hit), -1);

  return (
    <div className="pb-8">
      <PageHeader title={book.title} mobileOnly />
      <div className="flex flex-col items-center gap-5 px-4 pt-2 pb-6 md:flex-row md:items-end md:gap-6 md:px-6 md:pt-10">
        <Artwork src={book.cover} className="size-48 shrink-0 rounded-[14px] shadow-[0_24px_60px_rgb(0_0_0/0.4)] md:size-56" />
        <div className="flex min-w-0 flex-col items-center gap-1.5 text-center md:items-start md:text-left">
          <h1 className="max-w-full text-[26px] leading-[1.1] font-bold tracking-tight break-words md:text-4xl">{book.title}</h1>
          <p className="text-sm text-fg-2">{t.spoken.by(book.author)}</p>
          {book.narrator && <p className="text-[13px] text-fg-3">{t.spoken.narratedBy(book.narrator)}</p>}
          <p className="font-mono text-[13px] text-fg-3">
            {formatLong(book.duration)}
            {started && <> · {t.spoken.left(formatLong(Math.max(0, book.duration - listened)))}</>}
          </p>
          <button
            type="button"
            onClick={() => playAt(tracks, resumeFile, resumePos)}
            className="mt-2 flex h-12 items-center gap-2 rounded-full bg-accent pr-6 pl-5 font-semibold text-accent-ink transition-transform active:scale-[0.97]"
          >
            <PlayIcon size={18} weight="fill" /> {started ? t.spoken.resume : t.spoken.play}
          </button>
        </div>
      </div>

      {book.description && (
        <div className="max-w-[80ch] px-4 pb-6 md:px-6">
          <p className={cn("text-sm whitespace-pre-line text-fg-2", !more && "line-clamp-4")}>{book.description}</p>
          <button type="button" onClick={() => setMore(!more)} className="mt-1 text-sm font-medium text-fg-3 hover:text-fg">
            {more ? t.spoken.less : t.spoken.more}
          </button>
        </div>
      )}

      <h2 className="px-4 pb-2 text-xl font-semibold tracking-tight md:px-6">{t.spoken.chapters}</h2>
      <ol>
        {book.chapters.map((c, i) => (
          <li key={`${c.file}-${c.start}`}>
            <button
              type="button"
              onClick={() => playAt(tracks, c.file, c.start)}
              className={cn(
                "flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-2 md:px-6",
                i === currentChapter && "text-accent-text",
              )}
            >
              <span className="w-8 shrink-0 font-mono text-xs text-fg-3 tabular-nums">{i + 1}</span>
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{c.title}</span>
              {tracks.length === 1 && <span className="font-mono text-xs text-fg-3 tabular-nums">{formatTime(c.start)}</span>}
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
