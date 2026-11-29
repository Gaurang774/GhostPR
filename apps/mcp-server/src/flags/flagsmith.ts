/**
 * flagsmith.ts — Flagsmith Feature Flags & Remote Config wrapper for GhostPR MCP
 *
 * Manages runtime feature flags and remote config via Flagsmith Cloud (or self-hosted):
 *   - confidence_threshold (remote config, default 0.75):
 *       Cutoff above which getFileDecisions renders a full warning card instead of a soft note.
 *   - allow_write_tools (feature flag, default true):
 *       Live kill-switch for markDeprecated and ignoreDecision (e.g. lock hosted demo read-only).
 *   - enable_hindsight_fallback (feature flag, default true):
 *       Controls semantic vector recall fallback when SQLite has no exact match.
 *
 * When FLAGSMITH_ENVIRONMENT_KEY is not set (or Flagsmith is unreachable),
 * safely falls back to local defaults with zero network overhead.
 */

import { Flagsmith, DefaultFlag } from 'flagsmith-nodejs';

export const DEFAULT_CONFIDENCE_THRESHOLD = 0.75;

export interface GhostPRFlags {
  confidenceThreshold: number;
  allowWriteTools: boolean;
  enableHindsightFallback: boolean;
  source: 'flagsmith' | 'defaults';
}

export const DEFAULT_FLAGS: GhostPRFlags = {
  confidenceThreshold: DEFAULT_CONFIDENCE_THRESHOLD,
  allowWriteTools: true,
  enableHindsightFallback: true,
  source: 'defaults',
};

// Route internal SDK logs to stderr so STDIO JSON-RPC stdout is never corrupted.
const stderrLogger = {
  trace: () => {},
  debug: () => {},
  info: () => {},
  warn: (msg: unknown, ...args: unknown[]) => console.error('⚠ [Flagsmith]', msg, ...args),
  error: (msg: unknown, ...args: unknown[]) => console.error('❌ [Flagsmith]', msg, ...args),
  fatal: (msg: unknown, ...args: unknown[]) => console.error('❌ [Flagsmith]', msg, ...args),
  child: () => stderrLogger,
};

function parseConfidenceThreshold(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') {
    return DEFAULT_CONFIDENCE_THRESHOLD;
  }
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num) || num <= 0 || num > 1) {
    return DEFAULT_CONFIDENCE_THRESHOLD;
  }
  return num;
}

export class GhostPRFlagClient {
  private readonly client: Flagsmith | null;

  constructor(options?: { environmentKey?: string; apiUrl?: string }) {
    const key = options?.environmentKey?.trim();
    const apiUrl = options?.apiUrl?.trim();

    if (!key) {
      this.client = null;
      return;
    }

    this.client = new Flagsmith({
      environmentKey: key,
      ...(apiUrl ? { apiUrl } : {}),
      requestTimeoutSeconds: 3,
      retries: 1,
      logger: stderrLogger as unknown as NonNullable<ConstructorParameters<typeof Flagsmith>[0]>['logger'],
      defaultFlagHandler: (flagKey: string) => {
        if (flagKey === 'confidence_threshold') {
          return new DefaultFlag(DEFAULT_CONFIDENCE_THRESHOLD, true);
        }
        if (flagKey === 'allow_write_tools' || flagKey === 'enable_hindsight_fallback') {
          return new DefaultFlag(true, true);
        }
        return new DefaultFlag(undefined, false);
      },
    });
  }

  get isConfigured(): boolean {
    return this.client !== null;
  }

  async getFlags(context?: { module?: string; intent?: string }): Promise<GhostPRFlags> {
    if (!this.client) {
      return { ...DEFAULT_FLAGS };
    }

    try {
      const flags = context?.module
        ? await this.client.getIdentityFlags(`module:${context.module}`, {
            module: context.module,
            ...(context.intent ? { intent: context.intent } : {}),
          })
        : await this.client.getEnvironmentFlags();

      const rawThreshold = flags.getFeatureValue('confidence_threshold');
      const allDefaulted =
        flags.getFlag('confidence_threshold') instanceof DefaultFlag &&
        flags.getFlag('allow_write_tools') instanceof DefaultFlag &&
        flags.getFlag('enable_hindsight_fallback') instanceof DefaultFlag;

      return {
        confidenceThreshold: parseConfidenceThreshold(rawThreshold),
        allowWriteTools: flags.isFeatureEnabled('allow_write_tools'),
        enableHindsightFallback: flags.isFeatureEnabled('enable_hindsight_fallback'),
        source: allDefaulted ? 'defaults' : 'flagsmith',
      };
    } catch (err) {
      console.error('⚠ Flagsmith evaluation failed, using defaults:', err);
      return { ...DEFAULT_FLAGS };
    }
  }
}
