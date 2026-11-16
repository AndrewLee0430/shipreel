// The pipeline packages, loaded at runtime by Node rather than bundled by Next: they locate prompts, fonts, the
// Remotion entry and the audio library from `import.meta.url`, and Remotion, ffmpeg, Playwright and sharp cannot
// be bundled anyway. `turbopackIgnore` / `webpackIgnore` keep the bundler from tracing the imports, so the web
// server runs the very same built packages as `pnpm cli` (ARCHITECTURE §4 ADR 20). Loaded once per process.

async function load() {
  const [cli, ai, audio, capture, compositions, config, media] = await Promise.all([
    import(/* turbopackIgnore: true */ /* webpackIgnore: true */ '@shipreel/cli'),
    import(/* turbopackIgnore: true */ /* webpackIgnore: true */ '@shipreel/ai'),
    import(/* turbopackIgnore: true */ /* webpackIgnore: true */ '@shipreel/audio'),
    import(/* turbopackIgnore: true */ /* webpackIgnore: true */ '@shipreel/capture'),
    import(/* turbopackIgnore: true */ /* webpackIgnore: true */ '@shipreel/compositions'),
    import(/* turbopackIgnore: true */ /* webpackIgnore: true */ '@shipreel/config'),
    import(/* turbopackIgnore: true */ /* webpackIgnore: true */ '@shipreel/media'),
  ]);
  return {
    runKit: cli.runKit,
    rerenderOptions: cli.rerenderOptions,
    editKitText: cli.editKitText,
    switchHook: cli.switchHook,
    planMusicChange: cli.planMusicChange,
    readKitMasks: cli.readKitMasks,
    mergeMasks: cli.mergeMasks,
    runResearch: cli.runResearch,
    KitStop: cli.KitStop,
    parseKitArgs: cli.parseKitArgs,
    parseResearchArgs: cli.parseResearchArgs,
    ArgsError: cli.ArgsError,
    slug: cli.slug,
    createLlmClient: ai.createLlmClient,
    intent: ai.intent,
    detectLocale: ai.detectLocale,
    resolveMusicTrack: audio.resolveMusicTrack,
    captureProductUrl: capture.captureProductUrl,
    captureReference: capture.captureReference,
    DEFAULT_RENDER_DEPS: compositions.DEFAULT_RENDER_DEPS,
    loadConfig: config.loadConfig,
    EnvError: config.EnvError,
    DEFAULT_TOOLS: media.DEFAULT_TOOLS,
    validateUploads: media.validateUploads,
    MediaError: media.MediaError,
  };
}

export type Pipeline = Awaited<ReturnType<typeof load>>;

let loaded: Promise<Pipeline> | undefined;

export function pipeline(): Promise<Pipeline> {
  loaded ??= load();
  return loaded;
}
