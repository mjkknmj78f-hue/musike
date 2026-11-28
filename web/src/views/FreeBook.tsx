import { ArrowRightIcon, DownloadSimpleIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { Artwork } from "../components/Artwork";
import { PageHeader } from "../components/Page";
import { useT } from "../i18n";
import { cn } from "../lib/format";
import { paths } from "../lib/routes";
import { spokenApi, type FreeBook as Card, type FreeState } from "../lib/spoken";
import { toast } from "../stores/ui";

type Detail = Card & { description: string; chapters: { title: string; length: string }[] };

/** A free LibriVox audiobook: details, and "Add" to download it into the audiobooks folder. */
export default function FreeBook() {
  const t = useT();
  const { id = "" } = useParams();
  const [book, setBook] = useState<Detail | null>(null);
  const [state, setState] = useState<FreeState | null>(null);
  const [more, setMore] = useState(false);

  useEffect(() => {
    spokenApi.free(id).then(
      (r) => {
        setBook(r.book);
        setState(r.state);
      },
      (e: Error) => toast(t.spoken.loadFailed(e.message), "error"),
    );
  }, [id, t]);

  // While downloading, check every couple of seconds.
  const active = state?.status === "queued" || state?.status === "downloading";
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      spokenApi.freeState(id).then((r) => {
        setState(r.state);
        if (r.state?.status === "error") toast(t.spoken.addFailed(r.state.error ?? ""), "error");
      }, () => {});
    }, 2000);
    return () => clearInterval(timer);
  }, [active, id, t]);

  if (!book) return <PageHeader />;

  const add = async () => {
    try {
      setState((await spokenApi.addFree(id)).state);
    } catch (e) {
      toast(t.spoken.addFailed((e as Error).message), "error");
    }
  };

  const button =
    state?.status === "done" && state.bookId ? (
      <Link
        to={paths.book(state.bookId)}
        className="mt-2 flex h-12 items-center gap-2 rounded-full bg-accent pr-6 pl-5 font-semibold text-accent-ink"
      >
        {t.spoken.added} <ArrowRightIcon size={18} />
      </Link>
    ) : active ? (
      <span className="mt-2 flex h-12 items-center gap-2 rounded-full bg-surface-3 px-5 text-sm font-medium">
        <span className="block size-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
        {state.status === "queued" ? t.spoken.queued : t.spoken.downloading(state.done, state.total)}
      </span>
    ) : (
      <button
        type="button"
        onClick={() => void add()}
        className="mt-2 flex h-12 items-center gap-2 rounded-full bg-accent pr-6 pl-5 font-semibold text-accent-ink transition-transform active:scale-[0.97]"
      >
        <DownloadSimpleIcon size={18} weight="bold" /> {t.spoken.add}
      </button>
    );

  return (
    <div className="pb-8">
      <PageHeader title={book.title} mobileOnly />
      <div className="flex flex-col items-center gap-5 px-4 pt-2 pb-6 md:flex-row md:items-end md:gap-6 md:px-6 md:pt-10">
        <Artwork src={book.cover} className="size-48 shrink-0 rounded-[14px] shadow-[0_24px_60px_rgb(0_0_0/0.4)] md:size-56" />
        <div className="flex min-w-0 flex-col items-center gap-1.5 text-center md:items-start md:text-left">
          <span className="text-xs font-medium text-accent-text">{t.spoken.freeLabel}</span>
          <h1 className="max-w-full text-[26px] leading-[1.1] font-bold tracking-tight break-words md:text-4xl">{book.title}</h1>
          <p className="text-sm text-fg-2">{t.spoken.by(book.author)}</p>
          <p className="font-mono text-[13px] text-fg-3">
            {book.runtime} · {t.spoken.chapters}: {book.chapters.length}
          </p>
          {button}
        </div>
      </div>
      <p className="max-w-[80ch] px-4 pb-2 text-xs text-fg-3 md:px-6">{t.spoken.freeNote}</p>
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
          <li key={i} className="flex items-center gap-3 px-4 py-2.5 md:px-6">
            <span className="w-8 shrink-0 font-mono text-xs text-fg-3 tabular-nums">{i + 1}</span>
            <span className="min-w-0 flex-1 truncate text-sm">{c.title}</span>
            <span className="font-mono text-xs text-fg-3 tabular-nums">{c.length}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
