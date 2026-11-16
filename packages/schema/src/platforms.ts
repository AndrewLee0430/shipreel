import { z } from 'zod';

// ARCHITECTURE §6 — platforms (PRD F-4, F-7, F-8).

/** Platforms that get social copy. 'shorts' is the Shorts / TikTok title. */
export const CopyPlatformSchema = z.enum(['x', 'linkedin', 'threads', 'instagram', 'shorts']);
export type CopyPlatform = z.infer<typeof CopyPlatformSchema>;

/** Platforms that get brief hooks (PRD F-4: X, LinkedIn, Threads, Instagram). A Shorts title has no hook. */
export const HookPlatformSchema = CopyPlatformSchema.exclude(['shorts']);
export type HookPlatform = z.infer<typeof HookPlatformSchema>;
