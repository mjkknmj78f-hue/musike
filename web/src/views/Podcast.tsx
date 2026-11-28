import { CheckCircleIcon, CheckIcon, PlayIcon, PlusIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { useParams, useSearchParams } from "react-router";
import { Artwork } from "../components/Artwork";
import { PageHeader } from "../components/Page";
import { useT } from "../i18n";
import { cn } from "../lib/format";
import { formatLong, resumeAt, spokenApi, useProgress, type Episode, type Show } from "../lib/spoken";
import { usePlayer } from "../player/player";
import { toast } from "../stores/ui";

const dateOf = (ms: number) =>
  ms ? new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: new Date(ms).getFullYear() === new Date().getFullYear() ? undefined : "numeric" }) : "";

function EpisodeRow({ ep }: { ep: Episode }) {
  const t = useT();
  const p = useProgress((s) => (ep.progressKey ? s.progress[ep.progressKey] : undefined));
  const save = useProgress((s) => s.save);
  const playAt = usePlayer((s) => s.playAt);
  const current = usePlayer((s) => s.queue[s.index]?.id === ep.id);
  const [open, setOpen] = useState(false);
  const dur = p?.dur || ep.duration;
  const started = p && !p.done && p.pos > 5;

  return (
    <li className="flex flex-col gap-2 border-b border-line px-4 py-4 md:px-6">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-xs text-fg-3">{dateOf(ep.published)}</p>
          <p className={cn("mt-0.5 font-semibold leading-snug", current && "text-accent-text", p?.done && "text-fg-2")}>{ep.title}</p>
          {ep.description && (
            <button type="button" onClick={() => setOpen(!open)} className="mt-1 text-left">
              <span className={cn("text-[13px] whitespace-pre-line text-fg-2", !open && "line-clamp-2")}>{ep.description}</span>
            </button>
          )}
        </div>
      </div>
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => playAt([ep], 0, resumeAt(ep, useProgress.getState().progress))}
          className="flex h-9 items-center gap-2 rounded-full bg-surface-3 pr-4 pl-3 text-[13px] font-medium hover:bg-surface-4"
        >
          <PlayIcon size={14} weight="fill" />
          {p?.done ? t.spoken.played : started ? t.spoken.left(formatLong(dur - p.pos)) : dur ? formatLong(dur) : t.spoken.play}
        </button>
        {started && (
          <span className="block h-1 w-20 overflow-hidden rounded-full bg-surface-4">
            <span className="block h-full bg-accent" style={{ width: `${(p.pos / (dur || 1)) * 100}%` }} />
          </span>
        )}
        <button
          type="button"
          aria-label={p?.done ? t.spoken.markUnplayed : t.spoken.markPlayed}
          title={p?.done ? t.spoken.markUnplayed : t.spoken.markPlayed}
          onClick={() => save(ep, 0, dur || 1, !p?.done)}
          className={cn("ml-auto grid size-9 place-items-center rounded-full hover:bg-surface-3", p?.done ? "text-accent-text" : "text-fg-3")}
        >
          {p?.done ? <CheckCircleIcon size={20} weight="fill" /> : <CheckIcon size={18} />}
        </button>
      </div>
    </li>
  );
}

export default function Podcast() {
  const t = useT();
  const { id } = useParams();
  const [params] = useSearchParams();
  const url = params.get("url") ?? undefined;
  const loadProgress = useProgress((s) => s.load);
  const [data, setData] = useState<{ show: Show; episodes: Episode[]; subscribed: boolean } | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void loadProgress();
    setData(null);
    spokenApi.show(id ? { id } : { url }).then(setData, (e: Error) => toast(t.spoken.loadFailed(e.message), "error"));
  }, [id, url, loadProgress, t]);

  if (!data) return <PageHeader />;
  const { show, episodes, subscribed } = data;
  const shown = showAll ? episodes : episodes.slice(0, 50);

  const toggleSub = async () => {
    setBusy(true);
    try {
      if (subscribed) await spokenApi.unsubscribe(show.id);
      else await spokenApi.subscribe(show.feedUrl);
      setData({ ...data, subscribed: !subscribed });
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pb-8">
      <PageHeader title={show.title} mobileOnly />
      <div className="flex flex-col items-center gap-5 px-4 pt-2 pb-6 md:flex-row md:items-end md:gap-6 md:px-6 md:pt-10">
        <Artwork src={show.art} className="size-44 shrink-0 rounded-[18px] shadow-[0_24px_60px_rgb(0_0_0/0.4)] md:size-52" />
        <div className="flex min-w-0 flex-col items-center gap-2 text-center md:items-start md:text-left">
          <h1 className="max-w-full text-[26px] leading-[1.1] font-bold tracking-tight break-words md:text-4xl">{show.title}</h1>
          <p className="text-sm text-fg-2">
            {show.author} · {t.spoken.episodes(episodes.length)}
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => void toggleSub()}
            className={cn(
              "mt-1 flex h-11 items-center gap-2 rounded-full px-5 text-sm font-semibold transition-transform active:scale-[0.97] disabled:opacity-60",
              subscribed ? "bg-surface-3 text-fg" : "bg-accent text-accent-ink",
            )}
          >
            {subscribed ? <CheckIcon size={18} /> : <PlusIcon size={18} />}
            {subscribed ? t.spoken.subscribed : t.spoken.subscribe}
          </button>
        </div>
      </div>
      {show.description && <p className="line-clamp-3 max-w-[80ch] px-4 pb-4 text-sm whitespace-pre-line text-fg-2 md:px-6">{show.description}</p>}
      <ul>
        {shown.map((ep) => (
          <EpisodeRow key={ep.id} ep={ep} />
        ))}
      </ul>
      {episodes.length > shown.length && (
        <div className="flex justify-center pt-4">
          <button type="button" onClick={() => setShowAll(true)} className="h-11 rounded-full bg-surface-3 px-6 text-sm font-medium hover:bg-surface-4">
            {t.spoken.more}
          </button>
        </div>
      )}
    </div>
  );
}
