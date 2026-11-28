import { BookOpenTextIcon, MagnifyingGlassIcon, MicrophoneIcon, PlayIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Artwork } from "../components/Artwork";
import { EmptyState, PageHeader, Section } from "../components/Page";
import { useT } from "../i18n";
import { cn } from "../lib/format";
import { paths } from "../lib/routes";
import { formatLong, spokenApi, useProgress, type BookCard, type FreeBook, type Show } from "../lib/spoken";
import type { Track } from "../lib/types";
import { usePlayer } from "../player/player";
import { toast } from "../stores/ui";

type Tab = "podcasts" | "books";

/** Plays an episode or audiobook part from where it was left; a book part brings the rest of the book with it. */
export async function resume(track: Track, pos: number) {
  const playAt = usePlayer.getState().playAt;
  const m = /^bk-([0-9a-f]+)-(\d+)$/.exec(track.progressKey ?? "");
  if (m) {
    try {
      const { tracks } = await spokenApi.book(m[1]!);
      return playAt(tracks, Number(m[2]), pos);
    } catch {
      /* fall back to just this part */
    }
  }
  playAt([track], 0, pos);
}

function ProgressBar({ value, className }: { value: number; className?: string }) {
  return (
    <span className={cn("block h-1 overflow-hidden rounded-full bg-surface-4", className)}>
      <span className="block h-full rounded-full bg-accent" style={{ width: `${Math.min(100, Math.max(2, value * 100))}%` }} />
    </span>
  );
}

function ContinueListening() {
  const t = useT();
  const progress = useProgress((s) => s.progress);
  const items = Object.values(progress)
    .filter((p) => !p.done && p.track && p.pos > 5)
    .sort((a, b) => b.at - a.at)
    .slice(0, 12);
  if (!items.length) return null;
  return (
    <Section title={t.spoken.continue}>
      <div className="no-scrollbar flex snap-x snap-mandatory scroll-px-4 gap-4 overflow-x-auto px-4 md:scroll-px-6 md:px-6">
        {items.map((p) => (
          <button
            key={p.track!.progressKey}
            type="button"
            onClick={() => void resume(p.track!, Math.max(0, p.pos - 3))}
            className="group w-40 shrink-0 snap-start text-left md:w-44"
          >
            <span className="relative block">
              <Artwork src={p.track!.thumb} className="aspect-square w-full rounded-[14px] ring-1 ring-line" />
              <span className="absolute right-2 bottom-2 grid size-10 place-items-center rounded-full bg-accent text-accent-ink shadow-[0_6px_18px_rgb(0_0_0/0.35)]">
                <PlayIcon size={16} weight="fill" />
              </span>
            </span>
            <ProgressBar value={p.pos / (p.dur || 1)} className="mt-2" />
            <span className="mt-1.5 line-clamp-2 text-sm leading-snug font-semibold">{p.track!.title}</span>
            <span className="block truncate text-xs text-fg-3">
              {p.track!.artist} · {t.spoken.left(formatLong(p.dur - p.pos))}
            </span>
          </button>
        ))}
      </div>
    </Section>
  );
}

function ShowGrid({ shows }: { shows: Show[] }) {
  return (
    <div className="grid grid-cols-2 gap-4 px-4 sm:grid-cols-3 md:px-6 lg:grid-cols-4 2xl:grid-cols-6">
      {shows.map((s) => (
        <Link key={s.id} to={paths.podcastFeed(s.feedUrl)} className="group min-w-0">
          <Artwork src={s.art} className="aspect-square w-full rounded-[14px] ring-1 ring-line transition-transform group-active:scale-[0.98]" />
          <span className="mt-2 line-clamp-2 text-sm leading-snug font-semibold">{s.title}</span>
          <span className="block truncate text-xs text-fg-3">{s.author}</span>
        </Link>
      ))}
    </div>
  );
}

function Podcasts() {
  const t = useT();
  const [shows, setShows] = useState<Show[] | null>(null);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Show[] | null>(null);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    spokenApi.subs().then(
      (r) => setShows(r.shows),
      (e: Error) => {
        setShows([]);
        toast(t.spoken.loadFailed(e.message), "error");
      },
    );
  }, [t]);

  const search = async () => {
    if (!q.trim()) return setResults(null);
    setSearching(true);
    try {
      setResults((await spokenApi.search(q.trim())).shows);
    } catch (e) {
      toast(t.spoken.loadFailed((e as Error).message), "error");
    } finally {
      setSearching(false);
    }
  };

  return (
    <div className="flex flex-col gap-8">
      <form
        className="px-4 md:px-6"
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <label className="flex h-12 max-w-xl items-center gap-3 rounded-full bg-surface-2 px-4 ring-1 ring-line focus-within:ring-2 focus-within:ring-accent">
          <MagnifyingGlassIcon size={20} className={cn("shrink-0 text-fg-3", searching && "animate-pulse")} />
          <input
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              if (!e.target.value) setResults(null);
            }}
            placeholder={t.spoken.searchPlaceholder}
            enterKeyHint="search"
            className="h-full min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-fg-3"
          />
        </label>
      </form>

      {results ? (
        <ShowGrid shows={results} />
      ) : shows && !shows.length ? (
        <EmptyState icon={<MicrophoneIcon size={28} />} title={t.spoken.yourShows} body={t.spoken.noShows} />
      ) : shows ? (
        <Section title={t.spoken.yourShows}>
          <ShowGrid shows={shows} />
        </Section>
      ) : null}
    </div>
  );
}

function SearchBox({ placeholder, busy, onSearch }: { placeholder: string; busy: boolean; onSearch: (q: string) => void }) {
  const [q, setQ] = useState("");
  return (
    <form
      className="px-4 md:px-6"
      onSubmit={(e) => {
        e.preventDefault();
        onSearch(q.trim());
      }}
    >
      <label className="flex h-12 max-w-xl items-center gap-3 rounded-full bg-surface-2 px-4 ring-1 ring-line focus-within:ring-2 focus-within:ring-accent">
        <MagnifyingGlassIcon size={20} className={cn("shrink-0 text-fg-3", busy && "animate-pulse")} />
        <input
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            if (!e.target.value) onSearch("");
          }}
          placeholder={placeholder}
          enterKeyHint="search"
          className="h-full min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-fg-3"
        />
      </label>
    </form>
  );
}

function FreeResults({ books }: { books: FreeBook[] }) {
  return (
    <div className="grid grid-cols-2 gap-4 px-4 sm:grid-cols-3 md:px-6 lg:grid-cols-4 2xl:grid-cols-6">
      {books.map((b) => (
        <Link key={b.id} to={paths.freeBook(b.id)} className="group min-w-0">
          <Artwork src={b.cover} className="aspect-square w-full rounded-[14px] ring-1 ring-line transition-transform group-active:scale-[0.98]" />
          <span className="mt-2 line-clamp-2 text-sm leading-snug font-semibold">{b.title}</span>
          <span className="block truncate text-xs text-fg-3">
            {b.author}
            {b.runtime && <> · {b.runtime.replace(/^0?(\d+):(\d\d):\d\d$/, "$1 h $2 min")}</>}
          </span>
        </Link>
      ))}
    </div>
  );
}

function Books() {
  const t = useT();
  const [results, setResults] = useState<FreeBook[] | null>(null);
  const [busy, setBusy] = useState(false);
  const search = async (q: string) => {
    if (!q) return setResults(null);
    setBusy(true);
    try {
      setResults((await spokenApi.freeSearch(q)).books);
    } catch (e) {
      toast(t.spoken.loadFailed((e as Error).message), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-8">
      <SearchBox placeholder={t.spoken.freeSearch} busy={busy} onSearch={(q) => void search(q)} />
      {results ? <FreeResults books={results} /> : <MyBooks />}
    </div>
  );
}

function MyBooks() {
  const t = useT();
  const progress = useProgress((s) => s.progress);
  const [books, setBooks] = useState<BookCard[] | null>(null);

  useEffect(() => {
    spokenApi.books().then(
      (r) => setBooks(r.books),
      () => setBooks([]),
    );
  }, []);

  if (!books) return null;
  if (!books.length) return <EmptyState icon={<BookOpenTextIcon size={28} />} title={t.spoken.audiobooks} body={t.spoken.noBooks} />;

  // How far through: finished parts plus the place in the current one.
  const done = (b: BookCard) => {
    let listened = 0;
    for (let i = 0; i < b.parts; i++) {
      const p = progress[`bk-${b.id}-${i}`];
      if (p) listened += p.done ? p.dur : p.pos;
    }
    return b.duration ? listened / b.duration : 0;
  };

  return (
    <div className="grid grid-cols-2 gap-4 px-4 sm:grid-cols-3 md:px-6 lg:grid-cols-4 2xl:grid-cols-6">
      {books.map((b) => {
        const f = done(b);
        return (
          <Link key={b.id} to={paths.book(b.id)} className="group min-w-0">
            <Artwork src={b.cover} className="aspect-square w-full rounded-[14px] ring-1 ring-line transition-transform group-active:scale-[0.98]" />
            {f > 0.005 && <ProgressBar value={f} className="mt-2" />}
            <span className="mt-2 line-clamp-2 text-sm leading-snug font-semibold">{b.title}</span>
            <span className="block truncate text-xs text-fg-3">{b.author}</span>
          </Link>
        );
      })}
    </div>
  );
}

export default function Listen() {
  const t = useT();
  const loadProgress = useProgress((s) => s.load);
  const [booksOn, setBooksOn] = useState(false);
  const [tab, setTab] = useState<Tab>(() => {
    try {
      return localStorage.getItem("musike:listen-tab") === "books" ? "books" : "podcasts";
    } catch {
      return "podcasts";
    }
  });

  useEffect(() => {
    void loadProgress();
    spokenApi.info().then((i) => setBooksOn(i.books), () => {});
  }, [loadProgress]);

  const choose = (next: Tab) => {
    setTab(next);
    try {
      localStorage.setItem("musike:listen-tab", next);
    } catch {
      /* private mode */
    }
  };

  return (
    <div className="flex flex-col gap-8 pb-8">
      <PageHeader title={t.spoken.title} mobileOnly />
      <div className="px-4 pt-2 md:px-6 md:pt-8">
        <h1 className="text-[28px] leading-tight font-semibold tracking-tight md:text-4xl">{t.spoken.title}</h1>
      </div>

      <ContinueListening />

      <div className="flex gap-2 px-4 md:px-6">
        {(["podcasts", "books"] as const).map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => choose(k)}
            className={cn(
              "flex h-10 items-center gap-2 rounded-full px-4 text-sm font-medium transition-colors",
              tab === k ? "bg-fg text-bg" : "bg-surface-3 text-fg-2 hover:text-fg",
            )}
          >
            {k === "podcasts" ? <MicrophoneIcon size={16} /> : <BookOpenTextIcon size={16} />}
            {k === "podcasts" ? t.spoken.podcasts : t.spoken.audiobooks}
          </button>
        ))}
      </div>

      {tab === "podcasts" ? (
        <Podcasts />
      ) : booksOn ? (
        <Books />
      ) : (
        <EmptyState icon={<BookOpenTextIcon size={28} />} title={t.spoken.audiobooks} body={t.spoken.booksOff} />
      )}
    </div>
  );
}
