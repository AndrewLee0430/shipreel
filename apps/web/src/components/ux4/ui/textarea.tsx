import * as React from 'react';
import { cn } from '@/lib/utils';

// shadcn/ui Textarea (CLI 4.23.0), restyled to the home's "What did you ship?" box (12 px radius, 16 px text).
function Textarea({ className, ...props }: React.ComponentProps<'textarea'>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'flex field-sizing-content min-h-[92px] w-full rounded-[12px] border-[1.5px] border-input bg-background px-[14px] py-3 text-[16px] leading-[1.55] text-foreground transition-[color,box-shadow] outline-none placeholder:text-placeholder focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20',
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
