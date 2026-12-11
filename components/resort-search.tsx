"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandDialog,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { parseSearchQuery, type SearchQuery, type SearchResult } from "@/lib/search-query";

const DEBOUNCE_MS = 150;

/** idle: nothing to search yet. loading keeps the previous results on screen until new ones arrive. */
type Search =
  | { status: "idle" }
  | { status: "loading"; query: SearchQuery; results: SearchResult[] }
  | { status: "done"; query: SearchQuery; results: SearchResult[] }
  | { status: "error"; query: SearchQuery };

const noSubscription = () => () => {};

/**
 * "Search resorts" button and ⌘K / Ctrl+K palette. Results come ranked from /api/search, so the
 * palette does no filtering of its own; Enter or a click opens the resort's page.
 */
export function ResortSearch() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [search, setSearch] = useState<Search>({ status: "idle" });
  const [selected, setSelected] = useState("");
  const timer = useRef<number | undefined>(undefined);
  const request = useRef<AbortController | null>(null);
  // Known only in the browser; the shortcut hint stays hidden in the prerendered HTML.
  const shortcut = useSyncExternalStore(
    noSubscription,
    () => (/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K"),
    () => null,
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => () => cancelPending(), []);

  function cancelPending() {
    window.clearTimeout(timer.current);
    request.current?.abort();
  }

  function onInput(value: string) {
    setInput(value);
    const query = parseSearchQuery(value);
    if (search.status !== "idle" && search.query === query && search.status !== "error") return;
    cancelPending();
    if (!query) {
      setSearch({ status: "idle" });
      return;
    }
    setSearch((s) => ({ status: "loading", query, results: "results" in s ? s.results : [] }));
    timer.current = window.setTimeout(async () => {
      const controller = new AbortController();
      request.current = controller;
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(query)}`, { signal: controller.signal });
        if (!res.ok) throw new Error(`${res.status} from /api/search`);
        const { results } = (await res.json()) as { results: SearchResult[] };
        setSearch({ status: "done", query, results });
        setSelected(results[0]?.slug ?? "");
      } catch {
        if (!controller.signal.aborted) setSearch({ status: "error", query });
      }
    }, DEBOUNCE_MS);
  }

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (next) return;
    cancelPending();
    setInput("");
    setSearch({ status: "idle" });
  }

  function go(slug: string) {
    onOpenChange(false);
    router.push(`/resorts/${slug}`);
  }

  const results = "results" in search ? search.results : [];
  const message =
    search.status === "idle"
      ? "Type a resort name or a nearby town."
      : search.status === "error"
        ? "Search failed. Try again."
        : search.status === "loading" && results.length === 0
          ? "Searching…"
          : search.status === "done" && results.length === 0
            ? `No resorts match “${input.trim()}”.`
            : null;

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)} aria-label="Search resorts">
        <SearchIcon />
        <span className="hidden sm:inline">Search resorts</span>
        {shortcut && (
          <kbd className="hidden rounded border bg-muted px-1 font-sans text-[0.7rem] text-muted-foreground sm:inline">
            {shortcut}
          </kbd>
        )}
      </Button>
      <CommandDialog
        open={open}
        onOpenChange={onOpenChange}
        title="Search resorts"
        description="Find a resort by name or nearby town."
      >
        <Command shouldFilter={false} value={selected} onValueChange={setSelected}>
          <CommandInput placeholder="Resort or town…" value={input} onValueChange={onInput} />
          <CommandList aria-busy={search.status === "loading"}>
            {message && (
              <p role="status" className="py-6 text-center text-sm text-muted-foreground">
                {message}
              </p>
            )}
            {results.length > 0 && (
              <CommandGroup className={search.status === "loading" ? "opacity-60" : undefined}>
                {results.map((r) => (
                  <CommandItem key={r.slug} value={r.slug} onSelect={go}>
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate font-medium">{r.name}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {r.town ? `${r.town}, ${r.state}` : r.state}
                      </span>
                    </div>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </CommandDialog>
    </>
  );
}
