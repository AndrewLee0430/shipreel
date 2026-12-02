// The single place that reads environment variables (ARCHITECTURE §16, CLAUDE.md).
// Each process loads only the areas it needs, so a missing variable fails at startup with its name,
// and processes never see credentials they should not hold (the capture worker never loads 'database').

export type EnvSource = Readonly<Record<string, string | undefined>>;

export const CONFIG_AREAS = [
  'database',
  'queue',
  'storage',
  'auth',
  'billing',
  'ai',
  'evals',
  'capture',
  'render',
  'email',
  'observability',
  'links',
] as const;
export type ConfigArea = (typeof CONFIG_AREAS)[number];

export type EnvRequirement =
  'required' | 'optional' | 'required unless MOCK_LLM=true' | 'required unless R2_ENDPOINT is set';

export interface EnvVarSpec {
  readonly name: string;
  readonly area: ConfigArea;
  readonly requirement: EnvRequirement;
  readonly defaultValue?: string;
  readonly description: string;
}

/** Every variable from ARCHITECTURE §16, plus R2_ENDPOINT for local MinIO. `.env.example` mirrors this list. */
export const ENV_VARS: readonly EnvVarSpec[] = [
  {
    name: 'DATABASE_URL',
    area: 'database',
    requirement: 'required',
    description: 'Postgres connection string (postgres:// or postgresql://).',
  },
  {
    name: 'REDIS_URL',
    area: 'queue',
    requirement: 'required',
    description: 'Redis for BullMQ (redis:// or rediss://).',
  },
  {
    name: 'R2_ACCOUNT_ID',
    area: 'storage',
    requirement: 'required unless R2_ENDPOINT is set',
    description: 'Cloudflare account id; builds the R2 endpoint.',
  },
  {
    name: 'R2_ENDPOINT',
    area: 'storage',
    requirement: 'optional',
    description: 'S3 endpoint override for a local stand-in such as MinIO.',
  },
  {
    name: 'R2_ACCESS_KEY_ID',
    area: 'storage',
    requirement: 'required',
    description: 'R2 (or MinIO) access key id.',
  },
  {
    name: 'R2_SECRET_ACCESS_KEY',
    area: 'storage',
    requirement: 'required',
    description: 'R2 (or MinIO) secret access key.',
  },
  {
    name: 'R2_BUCKET',
    area: 'storage',
    requirement: 'required',
    description: 'Bucket for uploads, captures and outputs.',
  },
  {
    name: 'CLERK_PUBLISHABLE_KEY',
    area: 'auth',
    requirement: 'required',
    description: 'Clerk publishable key (apps/web).',
  },
  {
    name: 'CLERK_SECRET_KEY',
    area: 'auth',
    requirement: 'required',
    description: 'Clerk secret key (apps/web).',
  },
  {
    name: 'CLERK_WEBHOOK_SIGNING_SECRET',
    area: 'auth',
    requirement: 'optional',
    description:
      'Signing secret of the Clerk webhook endpoint (whsec_…); the webhook route answers 503 when unset.',
  },
  {
    name: 'PADDLE_API_KEY',
    area: 'billing',
    requirement: 'required',
    description: 'Paddle API key (provider pending BACKLOG H1).',
  },
  {
    name: 'PADDLE_WEBHOOK_SECRET',
    area: 'billing',
    requirement: 'required',
    description: 'Paddle webhook signing secret.',
  },
  {
    name: 'LLM_PROVIDER',
    area: 'ai',
    requirement: 'optional',
    defaultValue: 'openrouter',
    description: 'LLM provider; only "openrouter" is accepted.',
  },
  {
    name: 'LLM_API_KEY',
    area: 'ai',
    requirement: 'required unless MOCK_LLM=true',
    description: 'OpenRouter API key.',
  },
  {
    name: 'LLM_MODEL_VISION',
    area: 'ai',
    requirement: 'required unless MOCK_LLM=true',
    description: 'Model for analyze (reads frames), e.g. google/gemini-3.8-flash.',
  },
  {
    name: 'LLM_MODEL_WRITER',
    area: 'ai',
    requirement: 'required unless MOCK_LLM=true',
    description: 'Model for brief, hooks, storyboard and copy, e.g. anthropic/claude-sonnet-5.5.',
  },
  {
    name: 'LLM_MODEL_CHEAP',
    area: 'ai',
    requirement: 'required unless MOCK_LLM=true',
    description: 'Model for translation, classification and shortening, e.g. openai/gpt-6-luna.',
  },
  {
    name: 'MOCK_LLM',
    area: 'ai',
    requirement: 'optional',
    defaultValue: 'false',
    description: 'true replays recorded LLM fixtures instead of calling the provider.',
  },
  {
    name: 'STORYBOARD_CRITIC',
    area: 'ai',
    requirement: 'optional',
    defaultValue: 'false',
    description: 'Experimental storyboard critic loop (ARCHITECTURE §9.1).',
  },
  {
    name: 'ELEVENLABS_API_KEY',
    area: 'ai',
    requirement: 'optional',
    description: 'ElevenLabs TTS (Phase 1.5).',
  },
  {
    name: 'LLM_MODEL_JUDGE',
    area: 'evals',
    requirement: 'required unless MOCK_LLM=true',
    description: 'LLM judge model, used only by packages/evals.',
  },
  {
    name: 'EVAL_MONTHLY_BUDGET_USD',
    area: 'evals',
    requirement: 'optional',
    defaultValue: '10',
    description: 'Monthly API spend cap for eval runs (EVALS.md §9).',
  },
  {
    name: 'CAPTURE_USER_AGENT',
    area: 'capture',
    requirement: 'required',
    description: 'Identifiable capture user agent that includes a contact URL (ARCHITECTURE §10).',
  },
  {
    name: 'REMOTION_LICENSE_KEY',
    area: 'render',
    requirement: 'optional',
    description: 'Needed only once the team exceeds 3 people (ARCHITECTURE §14).',
  },
  {
    name: 'RESEND_API_KEY',
    area: 'email',
    requirement: 'required',
    description: 'Resend key for kit-done emails.',
  },
  {
    name: 'SENTRY_DSN',
    area: 'observability',
    requirement: 'optional',
    description: 'Sentry DSN; errors are not reported when unset.',
  },
  {
    name: 'POSTHOG_KEY',
    area: 'observability',
    requirement: 'optional',
    description: 'PostHog project key; analytics are off when unset.',
  },
  {
    name: 'LINKS_DOMAIN',
    area: 'links',
    requirement: 'required',
    description: 'Short-link host name without scheme, e.g. go.example.com (BACKLOG H2).',
  },
];

export interface DatabaseConfig {
  readonly url: string;
}

export interface QueueConfig {
  readonly redisUrl: string;
}

export interface StorageConfig {
  /** R2_ENDPOINT when set, else https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com. */
  readonly endpoint: string;
  readonly accountId: string | undefined;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly bucket: string;
}

export interface AuthConfig {
  readonly clerkPublishableKey: string;
  readonly clerkSecretKey: string;
  /** Unset until a Clerk webhook endpoint exists (local dev has none without a tunnel). */
  readonly clerkWebhookSigningSecret: string | undefined;
}

export interface BillingConfig {
  readonly paddleApiKey: string;
  readonly paddleWebhookSecret: string;
}

export interface LlmModels {
  readonly vision: string;
  readonly writer: string;
  readonly cheap: string;
}

export interface AiConfigBase {
  readonly provider: 'openrouter';
  readonly storyboardCritic: boolean;
  readonly elevenLabsApiKey: string | undefined;
}

export type AiConfig = AiConfigBase &
  (
    | { readonly mock: false; readonly apiKey: string; readonly models: LlmModels }
    | {
        readonly mock: true;
        readonly apiKey: string | undefined;
        readonly models: Partial<LlmModels>;
      }
  );

export interface EvalsConfig {
  readonly monthlyBudgetUsd: number;
  /** Undefined only when MOCK_LLM=true. */
  readonly judgeModel: string | undefined;
}

export interface CaptureConfig {
  readonly userAgent: string;
}

export interface RenderConfig {
  readonly remotionLicenseKey: string | undefined;
}

export interface EmailConfig {
  readonly resendApiKey: string;
}

export interface ObservabilityConfig {
  readonly sentryDsn: string | undefined;
  readonly posthogKey: string | undefined;
}

export interface LinksConfig {
  readonly domain: string;
}

export interface Config {
  readonly database: DatabaseConfig;
  readonly queue: QueueConfig;
  readonly storage: StorageConfig;
  readonly auth: AuthConfig;
  readonly billing: BillingConfig;
  readonly ai: AiConfig;
  readonly evals: EvalsConfig;
  readonly capture: CaptureConfig;
  readonly render: RenderConfig;
  readonly email: EmailConfig;
  readonly observability: ObservabilityConfig;
  readonly links: LinksConfig;
}

export interface EnvIssue {
  readonly name: string;
  readonly reason: string;
}

function formatEnvError(missing: readonly string[], invalid: readonly EnvIssue[]): string {
  const parts: string[] = [];
  if (missing.length > 0) {
    const noun = missing.length === 1 ? 'variable' : 'variables';
    parts.push(`Missing required environment ${noun}: ${missing.join(', ')}`);
  }
  for (const issue of invalid) {
    parts.push(`Invalid environment variable ${issue.name}: ${issue.reason}`);
  }
  return `${parts.join('. ')}. See .env.example.`;
}

export class EnvError extends Error {
  override readonly name = 'EnvError';
  readonly missing: readonly string[];
  readonly invalid: readonly EnvIssue[];

  constructor(missing: readonly string[], invalid: readonly EnvIssue[]) {
    super(formatEnvError(missing, invalid));
    this.missing = missing;
    this.invalid = invalid;
  }
}

const HTTP_PROTOCOLS = ['http:', 'https:'] as const;

function hasProtocol(value: string, protocols: readonly string[]): boolean {
  try {
    return protocols.includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

/** Reads variables and collects every problem, so one error names all of them. */
class EnvReader {
  private readonly env: EnvSource;
  private readonly missing = new Set<string>();
  private readonly invalid = new Map<string, string>();

  constructor(env: EnvSource) {
    this.env = env;
  }

  /** Blank values count as unset, so a copied `.env.example` line like `KEY=` is "missing". */
  optional(name: string): string | undefined {
    const value = this.env[name]?.trim();
    return value === undefined || value === '' ? undefined : value;
  }

  required(name: string): string {
    const value = this.optional(name);
    if (value === undefined) {
      this.missing.add(name);
      return '';
    }
    return value;
  }

  url(name: string, protocols: readonly string[]): string {
    const value = this.required(name);
    if (value !== '') {
      this.checkUrl(name, value, protocols);
    }
    return value;
  }

  optionalUrl(name: string, protocols: readonly string[]): string | undefined {
    const value = this.optional(name);
    if (value !== undefined) {
      this.checkUrl(name, value, protocols);
    }
    return value;
  }

  matching(name: string, pattern: RegExp, reason: string): string {
    const value = this.required(name);
    if (value !== '' && !pattern.test(value)) {
      this.invalid.set(name, reason);
    }
    return value;
  }

  oneOf<const T extends string>(name: string, allowed: readonly T[], defaultValue: T): T {
    const value = this.optional(name) ?? defaultValue;
    const match = allowed.find((option) => option === value);
    if (match === undefined) {
      this.invalid.set(name, `expected ${allowed.map((option) => `"${option}"`).join(' or ')}`);
      return defaultValue;
    }
    return match;
  }

  boolean(name: string, defaultValue: boolean): boolean {
    const value = this.optional(name)?.toLowerCase();
    if (value === undefined) {
      return defaultValue;
    }
    if (value === 'true' || value === '1') {
      return true;
    }
    if (value === 'false' || value === '0') {
      return false;
    }
    this.invalid.set(name, 'expected "true" or "false"');
    return defaultValue;
  }

  nonNegativeNumber(name: string, defaultValue: number): number {
    const value = this.optional(name);
    if (value === undefined) {
      return defaultValue;
    }
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < 0) {
      this.invalid.set(name, 'expected a number ≥ 0');
      return defaultValue;
    }
    return parsed;
  }

  assertValid(): void {
    if (this.missing.size > 0 || this.invalid.size > 0) {
      throw new EnvError(
        [...this.missing],
        [...this.invalid].map(([name, reason]) => ({ name, reason })),
      );
    }
  }

  private checkUrl(name: string, value: string, protocols: readonly string[]): void {
    if (!hasProtocol(value, protocols)) {
      this.invalid.set(name, `expected a URL starting with ${protocols.join('// or ')}//`);
    }
  }
}

function aiBase(r: EnvReader): AiConfigBase {
  return {
    provider: r.oneOf('LLM_PROVIDER', ['openrouter'], 'openrouter'),
    storyboardCritic: r.boolean('STORYBOARD_CRITIC', false),
    elevenLabsApiKey: r.optional('ELEVENLABS_API_KEY'),
  };
}

const LOADERS: { readonly [K in ConfigArea]: (reader: EnvReader) => Config[K] } = {
  database: (r) => ({ url: r.url('DATABASE_URL', ['postgres:', 'postgresql:']) }),

  queue: (r) => ({ redisUrl: r.url('REDIS_URL', ['redis:', 'rediss:']) }),

  storage: (r) => {
    const endpointOverride = r.optionalUrl('R2_ENDPOINT', HTTP_PROTOCOLS);
    const accountId =
      endpointOverride === undefined ? r.required('R2_ACCOUNT_ID') : r.optional('R2_ACCOUNT_ID');
    return {
      endpoint: endpointOverride ?? `https://${accountId ?? ''}.r2.cloudflarestorage.com`,
      accountId,
      accessKeyId: r.required('R2_ACCESS_KEY_ID'),
      secretAccessKey: r.required('R2_SECRET_ACCESS_KEY'),
      bucket: r.required('R2_BUCKET'),
    };
  },

  auth: (r) => ({
    clerkPublishableKey: r.required('CLERK_PUBLISHABLE_KEY'),
    clerkSecretKey: r.required('CLERK_SECRET_KEY'),
    clerkWebhookSigningSecret: r.optional('CLERK_WEBHOOK_SIGNING_SECRET'),
  }),

  billing: (r) => ({
    paddleApiKey: r.required('PADDLE_API_KEY'),
    paddleWebhookSecret: r.required('PADDLE_WEBHOOK_SECRET'),
  }),

  ai: (r) => {
    const base = aiBase(r);
    if (r.boolean('MOCK_LLM', false)) {
      return {
        ...base,
        mock: true,
        apiKey: r.optional('LLM_API_KEY'),
        models: {
          vision: r.optional('LLM_MODEL_VISION'),
          writer: r.optional('LLM_MODEL_WRITER'),
          cheap: r.optional('LLM_MODEL_CHEAP'),
        },
      };
    }
    return {
      ...base,
      mock: false,
      apiKey: r.required('LLM_API_KEY'),
      models: {
        vision: r.required('LLM_MODEL_VISION'),
        writer: r.required('LLM_MODEL_WRITER'),
        cheap: r.required('LLM_MODEL_CHEAP'),
      },
    };
  },

  evals: (r) => ({
    monthlyBudgetUsd: r.nonNegativeNumber('EVAL_MONTHLY_BUDGET_USD', 10),
    judgeModel: r.boolean('MOCK_LLM', false)
      ? r.optional('LLM_MODEL_JUDGE')
      : r.required('LLM_MODEL_JUDGE'),
  }),

  capture: (r) => ({
    userAgent: r.matching(
      'CAPTURE_USER_AGENT',
      /https?:\/\/\S+/,
      'must include a contact URL (ARCHITECTURE §10)',
    ),
  }),

  render: (r) => ({ remotionLicenseKey: r.optional('REMOTION_LICENSE_KEY') }),

  email: (r) => ({ resendApiKey: r.required('RESEND_API_KEY') }),

  observability: (r) => ({
    sentryDsn: r.optionalUrl('SENTRY_DSN', HTTP_PROTOCOLS),
    posthogKey: r.optional('POSTHOG_KEY'),
  }),

  links: (r) => ({
    domain: r.matching(
      'LINKS_DOMAIN',
      /^[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::\d+)?$/i,
      'expected a host name such as go.example.com, without scheme or path',
    ),
  }),
};

/**
 * Loads and validates the config for the given areas. Call it once at process startup.
 * Throws EnvError naming every missing or invalid variable.
 *
 * @example const { database, queue } = loadConfig(['database', 'queue']);
 */
export function loadConfig<const A extends readonly ConfigArea[]>(
  areas: A,
  env: EnvSource = process.env,
): Pick<Config, A[number]> {
  const reader = new EnvReader(env);
  const entries = areas.map((area) => [area, LOADERS[area](reader)] as const);
  reader.assertValid();
  return Object.fromEntries(entries) as Pick<Config, A[number]>;
}

/**
 * Who answers the AI steps of a CLI kit (D48, ARCHITECTURE v1.28 §9.3): OpenRouter (the default, with MOCK_LLM replay as
 * before) or the user's own coding agent through handoff files.
 */
export type AiBrain = 'openrouter' | 'agent';

export type BrainConfig =
  | { readonly brain: 'openrouter'; readonly ai: AiConfig }
  /** Handoff mode makes no model call: LLM_API_KEY, the model ids and MOCK_LLM are never read. */
  | { readonly brain: 'agent'; readonly ai: AiConfigBase };

/**
 * The AI config for a brain. `openrouter` is `loadConfig(['ai'])`: it still fails fast naming a missing LLM_API_KEY or
 * model id (unless MOCK_LLM=true); `agent` reads only the provider-independent settings.
 */
export function loadBrainConfig(brain: AiBrain, env: EnvSource = process.env): BrainConfig {
  if (brain === 'openrouter') {
    return { brain, ai: loadConfig(['ai'], env).ai };
  }
  const reader = new EnvReader(env);
  const ai = aiBase(reader);
  reader.assertValid();
  return { brain, ai };
}

/**
 * Whether each variable is set (non-empty after trimming), never its value (T42 `pnpm cli doctor`: it prints only
 * set / missing). Unknown names are allowed; the answer is the same.
 */
export function envPresence(
  names: readonly string[],
  env: EnvSource = process.env,
): Record<string, 'set' | 'missing'> {
  return Object.fromEntries(
    names.map((name) => [name, (env[name] ?? '').trim() === '' ? 'missing' : 'set']),
  );
}
