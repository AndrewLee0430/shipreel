import * as React from 'react';
import { cn } from '@/lib/utils';

// shadcn/ui Card (CLI 4.23.0), restyled to the design's `.card` (16 px radius, line border, faint shadow). Padding and
// gaps come from the caller: each UX4 card has its own.
function Card({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card"
      className={cn(
        'flex flex-col rounded-[16px] border border-border bg-card text-card-foreground shadow-[0_1px_2px_rgba(21,24,30,0.04)]',
        className,
      )}
      {...props}
    />
  );
}

function CardTitle({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card-title"
      className={cn('text-[18px] font-extrabold', className)}
      {...props}
    />
  );
}

function CardDescription({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card-description"
      className={cn('text-[12px] text-muted-foreground', className)}
      {...props}
    />
  );
}

export { Card, CardTitle, CardDescription };
