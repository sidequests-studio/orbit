import { useEffect, useState } from 'react';
import { BrandName } from './OrbitBrand';
import { ArrowLeft, ArrowRight, Copy, Minus, Square, X } from 'lucide-react';

/**
 * Window chrome for screens outside the workspace (sign-in, loading, errors). The window is
 * frameless, so without it those screens could not be moved, minimized or closed. Hidden by
 * CSS whenever the workspace shows its own title bar.
 */
export function WindowChrome() {
  if (!window.nexusDesktop?.windowControls) return null;
  return (
    <TitleBar
      floating
      location=""
      canGoBack={false}
      canGoForward={false}
      onBack={() => {}}
      onForward={() => {}}
    />
  );
}

/** Slim app title bar: history arrows, the current location, and window controls in the desktop app. */
export function TitleBar({
  location,
  canGoBack,
  canGoForward,
  onBack,
  onForward,
  floating = false,
}: {
  location: string;
  canGoBack: boolean;
  canGoForward: boolean;
  onBack: () => void;
  onForward: () => void;
  floating?: boolean;
}) {
  const controls = window.nexusDesktop?.windowControls;
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    if (!controls) return;
    let active = true;
    void controls
      .getState()
      .then((state) => active && setMaximized(state.maximized))
      .catch(() => {});
    const unsubscribe = controls.onState((state) => setMaximized(state.maximized));
    return () => {
      active = false;
      unsubscribe();
    };
  }, [controls]);
  return (
    <header
      className={`title-bar${controls ? ' desktop' : ''}${floating ? ' floating' : ''}`}
      onDoubleClick={(event) => {
        if (controls && event.target === event.currentTarget) void controls.toggleMaximize();
      }}
    >
      <div className="title-bar-nav">
        <button
          type="button"
          aria-label="Back"
          title="Back (Alt+Left)"
          disabled={!canGoBack}
          onClick={onBack}
        >
          <ArrowLeft size={16} />
        </button>
        <button
          type="button"
          aria-label="Forward"
          title="Forward (Alt+Right)"
          disabled={!canGoForward}
          onClick={onForward}
        >
          <ArrowRight size={16} />
        </button>
      </div>
      <span className="title-bar-location" key={location}>
        <BrandName name={location} />
      </span>
      {controls && (
        <div className="window-controls">
          <button
            type="button"
            aria-label="Minimize"
            title="Minimize"
            onClick={() => void controls.minimize()}
          >
            <Minus size={16} />
          </button>
          <button
            type="button"
            aria-label={maximized ? 'Restore' : 'Maximize'}
            title={maximized ? 'Restore' : 'Maximize'}
            onClick={() => void controls.toggleMaximize()}
          >
            {maximized ? <Copy size={13} /> : <Square size={13} />}
          </button>
          <button
            type="button"
            className="window-close"
            aria-label="Close"
            title="Close"
            onClick={() => void controls.close()}
          >
            <X size={17} />
          </button>
        </div>
      )}
    </header>
  );
}
