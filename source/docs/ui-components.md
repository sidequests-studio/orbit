# Shared UI components

Orbit uses shadcn/ui source components with Radix UI for the Button, Input, and Textarea primitives. They are project-owned source files, not a runtime connection to a hosted UI service. The upstream MIT license is included in `scripts/third-party-extras.txt`, shipped in `third-party-notices.txt`.

The original registry URLs and downloaded registry hashes are recorded in `ui-component-sources.json`. Source files were retrieved from the official New York registry. Local imports use `client/lib/utils.ts`; `cn` uses clsx and tailwind-merge. Radix Slot, class-variance-authority, clsx, and tailwind-merge are direct pinned dependencies. Their license texts are in `third-party-notices.txt`, written on every build (`scripts/third-party-notices.mjs`).

Button retains the upstream variants and adds a `nexus` variant/size as the default for existing app classes. That mode preserves Orbit's layout and explicitly sized icons. Input uses natural height so existing field padding and label layout remain readable. Textarea keeps its native DOM element, refs, selection, and keyboard events, including in the composer. Theme tokens map to Orbit's current light/dark/aurora and accent colors. Native checkboxes, ranges, file pickers, and color controls keep their specialized elements.

Buttons across authentication, navigation, dialogs, message actions, emoji, notifications, media settings, and call controls use the shared primitive. Text fields, searches, and textareas also use their shared primitives. Existing Radix dialogs, dropdowns, tooltips, and scrolling remain in place.

When extending the UI, use these primitives and pass semantic native attributes, including labels, button type, disabled state, autocomplete, and input mode. Preserve the native textarea behavior for IME composition and Enter/Shift+Enter. Specialized Radix triggers receive forwarded refs and event handlers.
