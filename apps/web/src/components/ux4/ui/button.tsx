import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';
import { Slot } from 'radix-ui';

// shadcn/ui Button (CLI 4.23.0, new-york), restyled to design/ux4-*.html: `default` = .btn.pri, `outline` = .btn.quiet,
// `accent` = .btn (accent outline), `link`.
const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-[10px] font-bold whitespace-nowrap transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 disabled:cursor-default disabled:opacity-50 aria-invalid:border-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          'border-[1.5px] border-primary bg-primary text-primary-foreground hover:bg-accent-strong',
        outline:
          'border-[1.5px] border-input bg-background font-semibold text-foreground hover:bg-ground',
        accent: 'border-[1.5px] border-primary bg-background text-primary hover:bg-accent-faint',
        link: 'rounded-md text-primary underline-offset-4 hover:underline',
      },
      size: {
        default: 'min-h-[46px] rounded-[12px] px-5 py-3 text-[15px]',
        sm: 'min-h-9 rounded-[9px] px-3 py-[7px] text-[13px]',
        inline: 'min-h-9 px-1 text-[14px]',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

function Button({
  className,
  variant = 'default',
  size = 'default',
  asChild = false,
  type = 'button',
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : 'button';

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      type={asChild ? undefined : type}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
