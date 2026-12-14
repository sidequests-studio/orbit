// 0.50: preview cards under messages with links — YouTube, Spotify and any page with a title or
// picture; picture and GIF links show the picture itself. Hosts before 0.50 have no previews.
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Play } from 'lucide-react';
import type { LinkPreview } from '../shared/types';
import type { SealedPreview } from '../shared/e2ee';
import { api } from './api';
import { openExternal, openLightbox } from './overlays';

let supported = false;
/** Set from the bootstrap: does this host make previews? */
export const setLinkPreviewSupport = (value: boolean) => {
  supported = value;
};

/**
 * 0.68: an encrypted message carries the preview its sender's app made (receivers ask the host nothing).
 * `undefined`: not encrypted (ask the host as before); `null`: encrypted without a preview.
 */
export type CarriedPreview = SealedPreview | null | undefined;
const SAFE_PICTURE = /^(data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+|\/api\/link-preview\/image\?[^"'<>\s]+)$/;
function fromCarried(carried: SealedPreview): LinkPreview {
  return {
    url: carried.url,
    kind: carried.kind ?? 'page',
    title: carried.title ?? '',
    description: carried.description ?? '',
    siteName: carried.site ?? '',
    image: carried.image && SAFE_PICTURE.test(carried.image) ? carried.image : null,
  };
}

/** Up to three distinct web links in a message. */
export function linksIn(body: string) {
  const found: string[] = [];
  for (const match of body.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
    const url = match[0].replace(/[.,!?;:)\]}*_~]+$/, '');
    // 0.62: a link to an Orbit message needs no preview card.
    if (!found.includes(url) && !url.includes('/#message/')) found.push(url);
    if (found.length === 3) break;
  }
  return found;
}

function usePreview(url: string | null) {
  return useQuery({
    queryKey: ['link-preview', url],
    queryFn: ({ signal }) => api<LinkPreview>(`/link-preview?url=${encodeURIComponent(url!)}`, { signal }),
    enabled: supported && !!url,
    staleTime: 60 * 60_000,
    gcTime: 60 * 60_000,
    retry: false,
  });
}

/** The link, when a message is nothing but one link. */
export function soleLink(body: string) {
  const text = body.trim();
  return /^https?:\/\/\S+$/i.test(text) ? (linksIn(text)[0] ?? null) : null;
}

/** 0.51: a message that is just a GIF link shows only the GIF (like a GIF sent from the picker). */
export function useSoleGif(body: string, carried?: CarriedPreview) {
  const asked = usePreview(carried === undefined ? soleLink(body) : null).data;
  const preview = carried === undefined ? asked : carried && soleLink(body) === carried.url ? fromCarried(carried) : null;
  return preview?.kind === 'gif' && !!preview.image;
}

function PreviewCard({ url, carried }: { url: string; carried?: SealedPreview }) {
  const asked = usePreview(carried ? null : url).data;
  const preview = carried ? fromCarried(carried) : asked;
  if (!preview) return null;
  if (preview.kind === 'gif' && preview.image)
    return (
      <button
        type="button"
        className="link-preview-gif"
        aria-label={`GIF from ${preview.siteName}${preview.title ? `: ${preview.title}` : ''}`}
        title={preview.title || preview.siteName}
        onClick={() => openLightbox(preview.image!, preview.title || preview.siteName)}
      >
        <img src={preview.image} alt="" loading="lazy" />
        <span className="gif-badge" aria-hidden="true">
          GIF
        </span>
      </button>
    );
  if (preview.kind === 'image' && preview.image)
    return (
      <button
        type="button"
        className="link-preview-image"
        aria-label={`View picture from ${preview.siteName}`}
        onClick={() => openLightbox(preview.image!, preview.siteName)}
      >
        <img src={preview.image} alt="" loading="lazy" />
      </button>
    );
  return (
    <a
      className={`link-preview ${preview.kind}`}
      href={url}
      onClick={(event) => {
        event.preventDefault();
        openExternal(url);
      }}
    >
      <span className="link-preview-text">
        <small>{preview.siteName}</small>
        {preview.title && <strong>{preview.title}</strong>}
        {preview.description && <span className="link-preview-description">{preview.description}</span>}
      </span>
      {preview.image && (
        <span className="link-preview-thumb">
          <img src={preview.image} alt="" loading="lazy" />
          {preview.kind === 'video' && (
            <span className="link-preview-play" aria-hidden="true">
              <Play size={18} fill="currentColor" />
            </span>
          )}
        </span>
      )}
    </a>
  );
}

export function LinkPreviews({ body, carried }: { body: string; carried?: CarriedPreview }) {
  const urls = useMemo(() => (supported ? linksIn(body) : []), [body]);
  if (carried !== undefined)
    return carried && linksIn(body).includes(carried.url) ? (
      <div className="link-previews">
        <PreviewCard url={carried.url} carried={carried} />
      </div>
    ) : null;
  if (!urls.length) return null;
  return (
    <div className="link-previews">
      {urls.map((url) => (
        <PreviewCard key={url} url={url} />
      ))}
    </div>
  );
}
