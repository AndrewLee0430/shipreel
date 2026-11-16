import * as React from 'react';
import { cn } from '@/lib/utils';

// shadcn/ui Input (CLI 4.23.0), restyled to the design's `.inp` (1.5 px border, 10 px radius, 14 px text).
function Input({ className, type, ...props }: React.ComponentProps<'input'>) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        'min-h-9 w-full min-w-0 rounded-[10px] border-[1.5px] border-input bg-background px-3 py-1 text-[14px] text-foreground transition-[color,box-shadow] outline-none placeholder:text-placeholder disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50',
        'focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30',
        'aria-invalid:border-destructive aria-invalid:ring-destructive/20',
        className,
      )}
      {...props}
    />
  );
}

export { Input };
