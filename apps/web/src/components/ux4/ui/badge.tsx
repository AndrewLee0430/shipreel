import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';
import { Slot } from 'radix-ui';

// shadcn/ui Badge (CLI 4.23.0), restyled to the design's `.tag`: `default` indigo, `ok` green, `muted` grey, `flag` red.
const badgeVariants = cva(
  'inline-flex w-fit shrink-0 items-center justify-center gap-[6px] overflow-hidden rounded-full px-2 py-[3px] text-[12px] font-bold whitespace-nowrap [&>svg]:pointer-events-none [&>svg]:size-3',
  {
    variants: {
      variant: {
        default: 'bg-accent-soft text-accent-strong',
        ok: 'bg-ok-soft text-ok-ink',
        muted: 'bg-secondary text-secondary-foreground',
        flag: 'bg-red-50 text-flag',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

function Badge({
  className,
  variant = 'default',
  asChild = false,
  ...props
}: React.ComponentProps<'span'> & VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : 'span';

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  );
}

export { Badge, badgeVariants };
