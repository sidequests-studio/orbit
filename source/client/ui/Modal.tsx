import type { ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { t } from '../i18n';
import { dialogKeepsMenu } from '../overlays';
import { useBackCloses } from '../phone';

export function Modal({
  open,
  onOpenChange,
  onOpenAutoFocus,
  onCloseAutoFocus,
  title,
  children,
  className = '',
}: {
  open: boolean;
  onOpenChange: (value: boolean) => void;
  onOpenAutoFocus?: (event: Event) => void;
  onCloseAutoFocus?: (event: Event) => void;
  title: string;
  children: ReactNode;
  className?: string;
}) {
  useBackCloses(open, () => onOpenChange(false));
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal
        container={document.querySelector<HTMLElement>('.app-shell:not(.appearance-preview)') ?? undefined}
      >
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content
          aria-modal="true"
          className={`modal-content ${className}`.trim()}
          onOpenAutoFocus={onOpenAutoFocus}
          onCloseAutoFocus={onCloseAutoFocus}
          {...dialogKeepsMenu}
        >
          <div className="modal-head">
            <Dialog.Title>{t(title)}</Dialog.Title>
            <Dialog.Close className="icon-button" aria-label="Close">
              <X size={19} />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
