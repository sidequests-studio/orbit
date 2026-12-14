// Motion layer for the Orbit skin (see skin.css).
// Drives the animations CSS cannot start on its own: markers that glide between
// server tabs and channels, the transition when the open conversation changes,
// and the arrival of new messages. It only observes the rendered DOM and adds its
// own nodes/attributes (prefixed nx-); it never touches app state.

const query = <T extends HTMLElement = HTMLElement>(selector: string, scope: ParentNode = document) =>
  scope.querySelector<T>(selector);

const timers = new WeakMap<Element, number>();

function replay(element: Element | null | undefined, attribute = 'data-nx-swap', lifetime = 700) {
  if (!element) return;
  // 0.65.2: only a running animation needs the restart trick (it measures the whole page, right as a new chat is drawn).
  if (element.hasAttribute(attribute)) {
    element.removeAttribute(attribute);
    void (element as HTMLElement).offsetWidth;
  }
  element.setAttribute(attribute, '');
  window.clearTimeout(timers.get(element));
  timers.set(
    element,
    window.setTimeout(() => element.removeAttribute(attribute), lifetime),
  );
}

function restartAnimation(element: HTMLElement) {
  element.style.animation = 'none';
  void element.offsetWidth;
  element.style.animation = '';
}

function assign(element: HTMLElement, styles: Record<string, string>) {
  for (const [name, value] of Object.entries(styles))
    if (element.style.getPropertyValue(name) !== value) element.style.setProperty(name, value);
}

function marker(parent: HTMLElement, className: string) {
  let node = query(`:scope > .${className}`, parent);
  if (!node) {
    node = document.createElement('span');
    node.className = className;
    node.setAttribute('aria-hidden', 'true');
    parent.append(node);
    parent.setAttribute('data-nx-indicator', '');
  }
  return node;
}

/** Offset from the top of `ancestor`, ignoring transforms so entrance animations do not skew it. */
function offsetWithin(element: HTMLElement, ancestor: HTMLElement) {
  let top = 0;
  for (
    let node: HTMLElement | null = element;
    node && node !== ancestor;
    node = node.offsetParent as HTMLElement | null
  )
    top += node.offsetTop;
  return top;
}

export function startSkinMotion(root: HTMLElement) {
  const startedAt = performance.now();
  const arrivals = new Set<HTMLElement>();
  let scheduled = false;
  let lastMainKey: string | null = null;
  let lastSidebarKey: string | null = null;
  let lastDetailsKey: string | null = null;
  let lastSwitchAt = 0;

  function syncRail() {
    const rail = query('.app-shell > .server-rail');
    if (!rail) return;
    const indicator = marker(rail, 'nx-rail-indicator');
    const active = query('.rail-icon.active', rail);
    if (!active) return assign(indicator, { opacity: '0' });
    const tab = active.getBoundingClientRect();
    const bar = rail.getBoundingClientRect();
    const strip = active.closest('.rail-servers, .rail-chats, .rail-shortcuts')?.getBoundingClientRect();
    const hidden = strip && (tab.right < strip.left + 8 || tab.left > strip.right - 8);
    const inset = Math.min(14, tab.width / 4);
    assign(indicator, {
      opacity: hidden ? '0' : '1',
      width: `${Math.round(tab.width - inset * 2)}px`,
      translate: `${Math.round(tab.left - bar.left + inset)}px 0`,
    });
  }

  function syncChannels() {
    const list = query('.secondary-sidebar .sidebar-scroll');
    if (!list) return;
    const indicator = marker(list, 'nx-nav-indicator');
    const selected = query('.nav-row-wrap.selected', list) ?? query('.nav-row.selected', list);
    if (!selected) return assign(indicator, { opacity: '0' });
    const top = offsetWithin(selected, list) + (selected.offsetHeight - 18) / 2;
    assign(indicator, { opacity: '1', translate: `0 ${Math.round(top)}px` });
  }

  function syncSwitches() {
    const sidebar = query('.app-shell > .secondary-sidebar');
    const main = query('.app-shell > .workspace-main');
    const sidebarKey = sidebar?.getAttribute('aria-label') ?? '';
    const mainKey = [
      sidebarKey,
      query('.conversation-header h1', main ?? document)?.textContent ?? '',
      main?.children[1]?.className ?? '',
    ].join('›');
    const detailsKey = query('.details-tabs .active')?.textContent ?? '';

    // Nothing replays behind a fullscreen call (it made the call view jump).
    if (document.fullscreenElement) {
      lastMainKey = mainKey;
      lastSidebarKey = sidebarKey;
      lastDetailsKey = detailsKey;
      return;
    }
    if (lastMainKey !== null && mainKey !== lastMainKey) {
      lastSwitchAt = performance.now();
      replay(main);
      replay(query('.conversation-header', main ?? document));
    }
    if (lastSidebarKey !== null && sidebarKey !== lastSidebarKey) replay(sidebar);
    if (lastDetailsKey !== null && detailsKey !== lastDetailsKey) {
      const panel = query('.details-scroll');
      if (panel) restartAnimation(panel);
    }
    lastMainKey = mainKey;
    lastSidebarKey = sidebarKey;
    lastDetailsKey = detailsKey;
  }

  // Only genuinely new messages animate in; rows mounted by scrolling or by opening a
  // conversation are skipped.
  function syncArrivals() {
    if (!arrivals.size) return;
    const now = performance.now();
    const settling = now - lastSwitchAt < 1200 || now - startedAt < 2500;
    for (const row of arrivals) {
      if (settling || !row.isConnected) continue;
      const scroller = row.closest<HTMLElement>('[data-virtuoso-scroller], .message-list, .thread-scroll');
      if (!scroller) continue;
      const rows = scroller.querySelectorAll('.message-row');
      if (rows[rows.length - 1] !== row) continue;
      const remaining = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
      if (remaining > row.offsetHeight + 140) continue;
      replay(row, 'data-nx-new', 600);
    }
    arrivals.clear();
  }

  // 0.52: measuring the tabs and channels forces a layout, so it only happens when that area
  // changed. Changes inside a call, a video player or the typing line never move anything we
  // track (a call ticking its timer or someone speaking used to re-measure many times a second).
  let railDirty = true;
  let channelsDirty = true;
  let switchesDirty = true;

  function sync() {
    scheduled = false;
    if (switchesDirty) syncSwitches();
    syncArrivals();
    if (railDirty) syncRail();
    if (channelsDirty) syncChannels();
    railDirty = channelsDirty = switchesDirty = false;
  }

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(sync);
  }

  function scheduleAll() {
    railDirty = channelsDirty = switchesDirty = true;
    schedule();
  }

  const QUIET = '.call-view, .video-player, .typing-line, .call-audio';
  const observer = new MutationObserver((records) => {
    let changed = false;
    for (const record of records) {
      const target = record.target instanceof Element ? record.target : record.target.parentElement;
      if (record.type === 'attributes' && record.attributeName === 'src') {
        const image = record.target as HTMLElement;
        if (image.matches('.settings-banner img, .avatar img'))
          restartAnimation(image);
        continue;
      }
      if (!target || target.closest(QUIET)) continue;
      for (const node of record.addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        if (node.matches('.message-row')) arrivals.add(node);
        else for (const row of node.querySelectorAll<HTMLElement>('.message-row')) arrivals.add(row);
      }
      changed = true;
      if (target.closest('.server-rail')) railDirty = true;
      else if (target.closest('.secondary-sidebar')) channelsDirty = switchesDirty = true;
      else if (target.closest('.workspace-main, .details-sidebar')) switchesDirty = true;
      // Anything higher up (the shell itself, the title bar, dialogs) may move everything.
      else railDirty = channelsDirty = switchesDirty = true;
    }
    if (changed || arrivals.size) schedule();
  });
  observer.observe(root, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['class', 'aria-label', 'src'],
  });
  // While the tabs scroll, the underline sticks to its tab instead of gliding after it.
  let railScrollTimer = 0;
  const onRailScroll = (event: Event) => {
    if (!(event.target as Element | null)?.closest?.('.server-rail')) return;
    const indicator = query('.app-shell > .server-rail > .nx-rail-indicator');
    if (indicator) indicator.style.transition = 'none';
    window.clearTimeout(railScrollTimer);
    railScrollTimer = window.setTimeout(() => {
      if (indicator) indicator.style.transition = '';
    }, 160);
    railDirty = true;
    schedule();
  };
  // 0.59 bugs (#2.6): dragging pinned chats into a new order moves the tabs without changing the page, so the
  // underline stayed where its tab had been. While tabs move (and a moment after, while they settle) it is
  // measured every frame, sticking to the open chat's tab (or hidden when no tab is open).
  let followUntil = 0;
  let railMovedTimer = 0;
  const follow = () => {
    syncRail();
    if (performance.now() < followUntil) requestAnimationFrame(follow);
  };
  const onRailMoved = () => {
    const indicator = query('.app-shell > .server-rail > .nx-rail-indicator');
    if (indicator) indicator.style.transition = 'none';
    const following = performance.now() < followUntil;
    followUntil = performance.now() + 800;
    if (!following) requestAnimationFrame(follow);
    window.clearTimeout(railMovedTimer);
    railMovedTimer = window.setTimeout(() => {
      if (indicator) indicator.style.transition = '';
    }, 850);
  };
  window.addEventListener('resize', scheduleAll);
  window.addEventListener('nx-rail-moved', onRailMoved);
  root.addEventListener('scroll', onRailScroll, { capture: true, passive: true });
  schedule();

  return () => {
    observer.disconnect();
    window.removeEventListener('resize', scheduleAll);
    window.removeEventListener('nx-rail-moved', onRailMoved);
    root.removeEventListener('scroll', onRailScroll, { capture: true });
  };
}
