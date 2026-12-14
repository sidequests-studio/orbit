import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isGifProvenance, type GifCatalogResults, type GifProvenance } from '../shared/gifCatalog';
import type { SavedMedia } from '../shared/types';
import { api, post } from './api';
import { Button } from './ui/button';
import { Input } from './ui/input';
import './gif-catalog.css';

export function GifAttribution({ provenance }: { provenance?: GifProvenance }) {
  if (!isGifProvenance(provenance)) return null;
  return (
    <span className="gif-attribution">
      {/* 0.82 (legal): the title too, as CC BY 2.0 and 3.0 ask. */}
      “{provenance.title}” · {provenance.artist} ·{' '}
      <a href={provenance.sourceUrl} target="_blank" rel="noopener noreferrer">
        Wikimedia Commons
      </a>{' '}
      ·{' '}
      <a href={provenance.licenseUrl} target="_blank" rel="noopener noreferrer">
        {provenance.license}
      </a>
      {provenance.credit && <span className="gif-attribution-credit">{provenance.credit}</span>}
    </span>
  );
}

/** Mount with key={userId} inside the saved GIF picker to isolate per-account UI state. */
export function GifCatalog({
  userId,
  onSaved,
  notify,
}: {
  userId: string;
  onSaved?: (item: SavedMedia) => void;
  notify: (message: string) => void;
}) {
  const [input, setInput] = useState('');
  const [search, setSearch] = useState('');
  const pending = useRef(false);
  const client = useQueryClient();
  const results = useQuery({
    queryKey: ['gif-catalog', userId, search],
    queryFn: ({ signal }) =>
      api<GifCatalogResults>(`/gif-catalog/search?q=${encodeURIComponent(search)}`, {
        signal,
        headers: { 'x-nexus-account': userId },
      }),
    enabled: !!search,
    staleTime: 60_000,
    gcTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const save = useMutation({
    mutationFn: (id: string) =>
      post<SavedMedia>(`/gif-catalog/import/${id}`, {}, { 'x-nexus-account': userId }),
    onSuccess: async (item) => {
      await client.invalidateQueries({ queryKey: ['media-library', userId] });
      notify('GIF saved to your library.');
      onSaved?.(item);
    },
    onError: (error) => notify(error instanceof Error ? error.message : 'Could not save this GIF'),
  });
  async function importGif(id: string) {
    if (pending.current) return;
    pending.current = true;
    try {
      await save.mutateAsync(id);
    } catch {
      /* Mutation displays the failure. */
    } finally {
      pending.current = false;
    }
  }
  return (
    <section className="gif-catalog" aria-label="Wikimedia GIF search">
      <p className="modal-copy">
        Search Wikimedia Commons for educational and illustrative GIFs. Source and license stay with saved
        images.
      </p>
      <form
        className="gif-catalog-search"
        onSubmit={(event) => {
          event.preventDefault();
          const value = input.trim();
          if (!value) return;
          if (value === search) void results.refetch();
          else setSearch(value);
        }}
      >
        <label className="sr-only" htmlFor="gif-catalog-query">
          Search GIFs
        </label>
        <Input
          id="gif-catalog-query"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          maxLength={100}
          placeholder="Try cats, space, or waves"
        />
        <Button type="submit" className="secondary-button" disabled={!input.trim() || results.isFetching}>
          Search
        </Button>
      </form>
      {results.isFetching && (
        <p role="status" className="modal-copy">
          Searching Wikimedia…
        </p>
      )}
      {results.isError && (
        <p role="alert" className="modal-copy">
          {results.error.message}
        </p>
      )}
      {!!search && !results.isFetching && !results.isError && results.data?.items.length === 0 && (
        <p className="modal-copy">No supported GIFs found. Try another search.</p>
      )}
      <div className="gif-catalog-grid">
        {(results.data?.items ?? [])
          .filter(
            (item) =>
              /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(item.id) &&
              isGifProvenance(item.provenance),
          )
          .map((item) => (
            <article className="gif-catalog-card" key={item.id}>
              <img
                src={`/api/gif-catalog/previews/${item.id}`}
                alt={item.title}
                loading="lazy"
                width={item.width}
                height={item.height}
              />
              <strong>{item.title}</strong>
              <span className="gif-catalog-credit">{item.provenance.artist}</span>
              <div className="gif-catalog-links">
                <a href={item.provenance.sourceUrl} target="_blank" rel="noopener noreferrer">
                  Source
                </a>
                <a href={item.provenance.licenseUrl} target="_blank" rel="noopener noreferrer">
                  {item.provenance.license}
                </a>
              </div>
              <Button
                type="button"
                className="secondary-button"
                disabled={save.isPending}
                onClick={() => void importGif(item.id)}
              >
                {save.isPending && save.variables === item.id ? 'Saving…' : 'Save GIF'}
              </Button>
            </article>
          ))}
      </div>
      <p className="saved-media-limit">
        Up to 10 MiB each. GIF searches are sent to Wikimedia by your Orbit host.
      </p>
    </section>
  );
}

type GiphyResult = { id: string; title: string; preview: string; width: number; height: number; url: string };

/**
 * 0.58 (session 2 #5): Giphy search, when the server has a Giphy key. Trending until you type; a pause in typing
 * searches. Picking one sends its giphy.com link, which shows as the moving GIF.
 */
export function GiphySearch({ onPick }: { onPick: (url: string) => void }) {
  const [input, setInput] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setSearch(input.trim()), 450);
    return () => clearTimeout(timer);
  }, [input]);
  const results = useQuery({
    queryKey: ['giphy', search],
    queryFn: ({ signal }) =>
      api<{ results: GiphyResult[] }>(`/giphy/search?q=${encodeURIComponent(search)}`, { signal }),
    staleTime: 5 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  // 0.59 bugs (#2.4): whole GIFs in their own shape (they overlapped in squeezed boxes): three columns, each GIF
  // going under the shortest one, so the order still reads across and down.
  const columns = useMemo(() => {
    const lists: GiphyResult[][] = [[], [], []];
    const heights = [0, 0, 0];
    for (const gif of results.data?.results ?? []) {
      const shortest = heights.indexOf(Math.min(...heights));
      lists[shortest].push(gif);
      heights[shortest] += gif.height / gif.width;
    }
    return lists;
  }, [results.data]);
  return (
    <section className="gif-catalog giphy-search" aria-label="Giphy GIF search">
      <label className="sr-only" htmlFor="giphy-query">
        Search Giphy
      </label>
      <Input
        id="giphy-query"
        value={input}
        autoFocus
        onChange={(event) => setInput(event.target.value)}
        maxLength={100}
        placeholder="Search Giphy"
      />
      {results.isPending && <p role="status" className="modal-copy">Loading GIFs…</p>}
      {results.isError && (
        <p role="alert" className="modal-copy">
          {results.error.message}
        </p>
      )}
      {results.data?.results.length === 0 && <p className="modal-copy">No GIFs found. Try another search.</p>}
      <div className="giphy-grid">
        {columns.map((column, index) => (
          <div key={index} className="giphy-column">
            {column.map((gif) => (
              <button
                type="button"
                key={gif.id}
                className="giphy-card"
                title={gif.title ? `Send “${gif.title}”` : 'Send this GIF'}
                onClick={() => onPick(gif.url)}
              >
                <img src={gif.preview} alt={gif.title} loading="lazy" width={gif.width} height={gif.height} />
              </button>
            ))}
          </div>
        ))}
      </div>
      <p className="saved-media-limit">Powered by GIPHY. Searches go to Giphy through your Orbit server.</p>
    </section>
  );
}
