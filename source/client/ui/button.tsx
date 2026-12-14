// Adapted from shadcn/ui (MIT). See docs/ui-components.md.
import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';

// 0.54: Orbit only ever used the plain style, so the variant table and class merging (run on every
// render of every button, a large share of drawing a chat) became this fixed string.
const BASE_CLASS = 'focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button';
    return (
      <Comp
        data-slot="button"
        className={className ? `${BASE_CLASS} ${className}` : BASE_CLASS}
        ref={ref}
        {...props}
      />
    );
  },
);
Button.displayName = 'Button';

export { Button };
