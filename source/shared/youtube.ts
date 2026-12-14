/** 0.62.1 (report 1): the video id of an https YouTube link (watch, youtu.be, Shorts, live, embed), or null. */
export function youtubeId(link: string): string | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  const host = url.hostname.replace(/^(?:www|m|music)\./, '');
  const id =
    host === 'youtu.be'
      ? url.pathname.slice(1)
      : host === 'youtube.com' || host === 'youtube-nocookie.com'
        ? url.pathname === '/watch'
          ? url.searchParams.get('v')
          : /^\/(?:shorts|live|embed)\/([^/]+)/.exec(url.pathname)?.[1]
        : null;
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}

