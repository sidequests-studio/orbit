import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Button } from './button';

type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'title' | 'children' | 'onClick'> & {
  title: string;
  children: ReactNode;
  onClick?: () => void;
};

/** A square icon button whose title doubles as its accessible name. Forwards refs for menu triggers. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(
  ({ title, children, onClick, className = '', disabled = false, ...rest }, ref) => (
    <Button
      {...rest}
      ref={ref}
      type="button"
      title={title}
      aria-label={rest['aria-label'] ?? title}
      className={`icon-button ${className}`}
      onClick={onClick ? () => onClick() : undefined}
      disabled={disabled}
    >
      {children}
    </Button>
  ),
);
IconButton.displayName = 'IconButton';
