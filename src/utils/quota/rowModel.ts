/**
 * One credential, flattened into the shape the quota list renders.
 *
 * The list is a table now: every credential in a provider family is one row,
 * and a given window occupies the same column in every row so a column can be
 * scanned top to bottom. That only works if the six provider states, which
 * disagree about where a window lives, what it is called, and whether the
 * number is used or remaining, are read into one vocabulary first. This is
 * that reading.
 *
 * Pure, React-free and i18n-free: labels come back as keys plus params, so the
 * component decides the language and this stays directly testable. Every
 * number is *remaining* capacity, matching the bars.
 */

import type {
  AntigravityQuotaState,
  AntigravityQuotaSubscription,
  ClaudeQuotaState,
  CodexQuotaState,
  CopilotQuotaState,
  DevinQuotaState,
  GoogleUltraQuotaState,
  KimiQuotaState,
  MetaQuotaState,
  PluginQuotaState,
  XaiBillingSummary,
  XaiQuotaState,
} from '@/types';
import { formatDateTimeValue } from '@/utils/format';
import {
  resolveAntigravityBucketLabelKey,
  resolveAntigravityGroupLabelKey,
} from './antigravityLabels';
import { normalizePlanType } from './parsers';
import { PREMIUM_CODEX_PLAN_TYPES, resolvePlanTier, type CodexPlanTier } from './planTier';
import { parseIsoToMs, resolveResetMs } from './resetInstants';
import { clampPercent, remainingFromUsed } from './tone';

/**
 * The provider families that report a quota. Declared here rather than in the
 * feature so this module stays at the bottom of the import graph;
 * `QuotaProviderType` is an alias of it.
 */
export type QuotaProviderFamily =
  | 'antigravity'
  | 'claude'
  | 'codex'
  | 'copilot'
  | 'devin'
  | 'google-ultra'
  | 'kimi'
  | 'meta'
  | 'plugin'
  | 'xai';

/** Column key for the manual-reset ledger, which is not a usage window. */
export const MANUAL_RESETS_COLUMN_ID = '__manual_resets__';

export interface QuotaWindowCell {
  /**
   * Column identity, shared by the same window across every credential in a
   * family. Derived from the label rather than the row id because Codex mints
   * per-model ids with a positional suffix, which would split one column into
   * several the moment two accounts list their extra limits in a different
   * order.
   */
  columnId: string;
  labelKey?: string;
  labelParams?: Record<string, string | number>;
  label?: string;
  /** Remaining capacity, 0–100. Null when the provider reported none. */
  remainingPercent: number | null;
  /** Absolute reset label baked at fetch time; null when there is none. */
  resetLabel: string | null;
  resetAtMs: number | null;
  /** Free-text countdown for providers that only report a relative hint. */
  resetHint?: string;
  /** Secondary figure beside the percentage (xAI dollar amounts). */
  amountLabel?: string;
  /** Tooltip text — model lists, group names. */
  description?: string;
  /** Window length in hours, used to pick a family's binding window. */
  periodHours?: number | null;
}

export interface QuotaPlanBadge {
  labelKey?: string;
  text?: string;
  /** Drives the badge finish: `elite` platinum, `premium` gold, `plain` text. */
  tier: CodexPlanTier;
}

export interface QuotaRowNote {
  labelKey?: string;
  label?: string;
  value?: string;
  valueKey?: string;
  valueParams?: Record<string, string | number>;
}

export interface QuotaManualResetCredit {
  id: string;
  expiresAtMs: number | null;
  expiresAtLabel: string;
}

export interface QuotaManualResets {
  count: number | null;
  /**
   * Resets OpenAI would apply right now (`applicable_available_count`). A reset
   * only applies when usage needs one; otherwise the consume answers
   * `nothing_to_reset` and spends nothing. Null when the payload omits it.
   */
  applicable: number | null;
  credits: QuotaManualResetCredit[];
  error: string;
}

export interface QuotaCredentialRowModel {
  /** Retained provider data from a loading or failed read; never count it as live capacity. */
  stale?: boolean;
  plan: QuotaPlanBadge | null;
  /** Subscription renewal — a billing date, never a capacity reset. */
  renewal: { labelKey: string; label: string; atMs: number | null } | null;
  notes: QuotaRowNote[];
  manualResets: QuotaManualResets | null;
  windows: QuotaWindowCell[];
  /**
   * Why a column has no cell for this credential, by column id. Pro and Pro 500
   * report a single weekly window, so their 5-hour column reads "No 5-hour
   * limit" rather than "Not reported".
   */
  absentLabelKeys?: Record<string, string>;
  /** Shown in place of the cells when a credential reports nothing usable. */
  messageKey: string | null;
}

const EMPTY_MODEL: QuotaCredentialRowModel = {
  plan: null,
  renewal: null,
  notes: [],
  manualResets: null,
  windows: [],
  messageKey: null,
};

/** Providers bake `'-'` for "no timestamp"; the list wants a real absence. */
const normalizeResetLabel = (value: string | null | undefined): string | null => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed && trimmed !== '-' ? trimmed : null;
};

const slug = (value: string): string =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** Label-derived column key — stable across credentials, unlike the row id. */
const columnIdFrom = (
  labelKey: string | undefined,
  labelParams: Record<string, string | number> | undefined,
  fallback: string
): string => {
  if (!labelKey) return slug(fallback) || fallback;
  const name = labelParams?.name;
  return name === undefined ? labelKey : `${labelKey}|${slug(String(name))}`;
};

/* ---------- plan labels (shared with the provider bodies) ---------- */

/** Codex plan chip. Falls back to the raw payload value when unrecognized. */
export function codexPlanBadge(planType: string | null | undefined): QuotaPlanBadge | null {
  const normalized = normalizePlanType(planType);
  if (!normalized) return null;
  const tier = resolvePlanTier(planType);
  if (normalized === 'promax') return { labelKey: 'codex_quota.plan_promax', tier };
  if (normalized === 'pro') return { labelKey: 'codex_quota.plan_pro', tier };
  if (normalized === 'self_serve_business_prolite') {
    return { labelKey: 'codex_quota.plan_business_premium', tier };
  }
  if (PREMIUM_CODEX_PLAN_TYPES.has(normalized))
    return { labelKey: 'codex_quota.plan_prolite', tier };
  if (normalized === 'plus') return { labelKey: 'codex_quota.plan_plus', tier };
  if (normalized === 'team') return { labelKey: 'codex_quota.plan_team', tier };
  if (normalized === 'free') return { labelKey: 'codex_quota.plan_free', tier };
  return { text: planType || normalized, tier };
}

/** Claude plan chip. Max 20x shares the top finish with Pro 500 and Pro 200; Max 5x the gold one. */
export function claudePlanBadge(planType: string | null | undefined): QuotaPlanBadge | null {
  if (!planType) return null;
  const tier =
    planType === 'plan_max20' ? 'elite' : planType.startsWith('plan_max') ? 'premium' : 'plain';
  return { labelKey: `claude_quota.${planType}`, tier };
}

const XAI_SUPERGROK_LIMIT_CENTS = 15_000;
const XAI_SUPERGROK_HEAVY_LIMIT_CENTS = 150_000;

/** xAI reports no plan name — the monthly allowance is what identifies it. */
export function xaiPlanBadge(monthlyLimitCents: number | null): QuotaPlanBadge | null {
  if (monthlyLimitCents === XAI_SUPERGROK_LIMIT_CENTS) {
    return { labelKey: 'xai_quota.plan_supergrok', tier: 'plain' };
  }
  if (monthlyLimitCents === XAI_SUPERGROK_HEAVY_LIMIT_CENTS) {
    return { labelKey: 'xai_quota.plan_supergrok_heavy', tier: 'premium' };
  }
  return null;
}

export function antigravityPlanBadge(
  subscription: AntigravityQuotaSubscription | null | undefined
): QuotaPlanBadge | null {
  if (!subscription) return null;
  const plan = subscription.plan;
  const premium = plan === 'ultra' || plan === 'ultra-lite';
  const tier: CodexPlanTier = premium ? 'premium' : 'plain';
  if (plan === 'free') return { labelKey: 'antigravity_subscription.plan_free', tier };
  if (plan === 'pro') return { labelKey: 'antigravity_subscription.plan_pro', tier };
  if (plan === 'ultra') return { labelKey: 'antigravity_subscription.plan_ultra', tier };
  if (plan === 'ultra-lite') return { labelKey: 'antigravity_subscription.plan_ultra_lite', tier };
  const fallback = subscription.tierName || subscription.tierId;
  if (fallback) return { text: fallback, tier };
  if (plan === 'unknown') return { labelKey: 'antigravity_subscription.plan_unknown', tier };
  return null;
}

/* ---------- Antigravity label lookup (shared with its body) ---------- */

/** Antigravity sends English display names; map the known ones onto keys. */
export function antigravityLabelKey(
  value: string,
  scope: 'group' | 'bucket',
  window?: string
): string | null {
  const key =
    scope === 'group'
      ? resolveAntigravityGroupLabelKey(value)
      : resolveAntigravityBucketLabelKey(value, window);
  return key ? `antigravity_quota.${key}` : null;
}

/* ---------- xAI money formatting ---------- */

const formatUsdFromCents = (cents: number | null): string =>
  cents === null
    ? '--'
    : new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(cents / 100);

const formatRemainingAmount = (capCents: number | null, usedCents: number | null): string => {
  const remainingCents =
    capCents !== null && usedCents !== null ? Math.max(0, capCents - usedCents) : null;
  const remaining = formatUsdFromCents(remainingCents);
  if (capCents === null) return remaining;
  return `${remaining} / ${formatUsdFromCents(capCents)}`;
};

/* ---------- per-family builders ---------- */

const buildClaudeModel = (quota: ClaudeQuotaState): QuotaCredentialRowModel => {
  const extraUsage = quota.extraUsage ?? null;
  const notes: QuotaRowNote[] = [];
  if (
    extraUsage?.isEnabled &&
    extraUsage.usedCredits !== null &&
    extraUsage.monthlyLimit !== null
  ) {
    notes.push({
      labelKey: 'claude_quota.extra_usage_label',
      value: `$${(extraUsage.usedCredits / 100).toFixed(2)} / $${(extraUsage.monthlyLimit / 100).toFixed(2)}`,
    });
  }
  for (const balance of quota.dollarWindows ?? []) {
    notes.push({
      label: balance.key,
      valueKey: 'claude_quota.dollar_balance_remaining',
      valueParams: {
        amount:
          balance.remainingDollars === null
            ? '--'
            : new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(
                balance.remainingDollars
              ),
      },
    });
  }

  const windows = (quota.windows ?? []).map<QuotaWindowCell>((window) => ({
    columnId: columnIdFrom(window.labelKey, undefined, window.id),
    labelKey: window.labelKey,
    label: window.label,
    remainingPercent: remainingFromUsed(window.usedPercent),
    resetLabel: normalizeResetLabel(window.resetLabel),
    resetAtMs: window.resetAtMs ?? null,
    periodHours: window.periodHours ?? null,
  }));

  return {
    ...EMPTY_MODEL,
    stale: quota.status !== 'success' || quota.stale === true,
    plan: claudePlanBadge(quota.planType),
    notes,
    windows,
    messageKey:
      windows.length === 0 && !extraUsage && !quota.dollarWindows?.length
        ? 'claude_quota.empty_windows'
        : null,
  };
};

const buildCodexModel = (quota: CodexQuotaState): QuotaCredentialRowModel => {
  const activeUntil = quota.subscriptionActiveUntil ?? null;
  const renewalMs = resolveResetMs([activeUntil]);
  const renewal =
    activeUntil === null
      ? null
      : {
          labelKey: 'codex_quota.expires_label',
          label: renewalMs === null ? formatDateTimeValue(activeUntil) : '',
          atMs: renewalMs,
        };

  const credits = (quota.rateLimitResetCredits ?? []).map<QuotaManualResetCredit>(
    (credit, index) => ({
      id: credit.id || `${credit.expiresAt}-${index}`,
      expiresAtMs: parseIsoToMs(credit.expiresAt),
      expiresAtLabel: credit.expiresAt,
    })
  );

  const availableCount = quota.rateLimitResetCreditsAvailableCount ?? null;
  const applicable = quota.rateLimitResetCreditsApplicableAvailableCount ?? null;
  const error = quota.rateLimitResetCreditsError ?? '';
  const manualResets =
    availableCount === null && credits.length === 0 && !error
      ? null
      : { count: availableCount, applicable, credits, error };

  const notes: QuotaRowNote[] = [];
  if (normalizePlanType(quota.planType) === 'promax') {
    notes.push({ labelKey: 'codex_quota.speed_label', valueKey: 'codex_quota.ultrafast' });
  }
  if (quota.creditsUnlimited) {
    notes.push({
      labelKey: 'codex_quota.credit_balance_label',
      valueKey: 'codex_quota.credit_unlimited',
    });
  } else if (quota.creditBalance && Number(quota.creditBalance) > 0) {
    notes.push({
      labelKey: 'codex_quota.credit_balance_label',
      value: new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(
        Number(quota.creditBalance)
      ),
    });
  }

  const windows = (quota.windows ?? []).map<QuotaWindowCell>((window) => ({
    columnId: columnIdFrom(window.labelKey, window.labelParams, window.id),
    labelKey: window.labelKey,
    labelParams: window.labelParams,
    label: window.label,
    remainingPercent: remainingFromUsed(window.usedPercent),
    resetLabel: normalizeResetLabel(window.resetLabel),
    resetAtMs: window.resetAtMs ?? null,
    periodHours: window.periodHours ?? null,
  }));

  // Pro and Pro 500 report one weekly window and no 5-hour window at all.
  const hasWeekly = (quota.windows ?? []).some((w) => w.id === 'weekly' || w.id === 'monthly');
  const hasFiveHour = (quota.windows ?? []).some((w) => w.id === 'five-hour');
  const absentLabelKeys: Record<string, string> =
    hasWeekly && !hasFiveHour
      ? { 'codex_quota.primary_window': 'codex_quota.no_five_hour_limit' }
      : {};

  return {
    ...EMPTY_MODEL,
    plan: codexPlanBadge(quota.planType),
    renewal,
    notes,
    manualResets,
    windows,
    absentLabelKeys,
    messageKey: windows.length === 0 ? 'codex_quota.empty_windows' : null,
  };
};

const buildDevinModel = (quota: DevinQuotaState): QuotaCredentialRowModel => {
  const windows = (quota.windows ?? []).map<QuotaWindowCell>((window) => ({
    columnId: `devin_quota.${window.id}`,
    labelKey: `devin_quota.${window.id}`,
    remainingPercent:
      window.remainingPercent === null ? null : clampPercent(window.remainingPercent),
    resetLabel: null,
    resetAtMs: window.resetAtMs ?? null,
    periodHours: window.periodHours,
  }));

  return {
    ...EMPTY_MODEL,
    plan: quota.plan ? { text: quota.plan, tier: 'plain' } : null,
    renewal:
      quota.planEndMs === null
        ? null
        : {
            labelKey: 'devin_quota.plan_end',
            label: '',
            atMs: quota.planEndMs,
          },
    windows,
    messageKey: windows.length === 0 ? 'devin_quota.empty_data' : null,
  };
};

const buildKimiModel = (quota: KimiQuotaState): QuotaCredentialRowModel => {
  const windows = (quota.rows ?? []).map<QuotaWindowCell>((row) => {
    const remaining =
      row.limit > 0
        ? clampPercent(Math.round(((row.limit - row.used) / row.limit) * 100))
        : row.used > 0
          ? 0
          : null;
    return {
      columnId: columnIdFrom(row.labelKey, row.labelParams, row.label ?? row.id),
      labelKey: row.labelKey,
      labelParams: row.labelParams,
      label: row.label,
      remainingPercent: remaining,
      resetLabel: null,
      resetAtMs: row.resetAtMs ?? null,
      resetHint: row.resetAtMs == null ? row.resetHint : undefined,
      periodHours: row.periodHours ?? null,
    };
  });

  return {
    ...EMPTY_MODEL,
    windows,
    messageKey: windows.length === 0 ? 'kimi_quota.empty_data' : null,
  };
};

const buildMetaModel = (quota: MetaQuotaState): QuotaCredentialRowModel => {
  const windows = (quota.data?.windows ?? []).map<QuotaWindowCell>((window) => ({
    columnId: `meta_quota.${window.id}`,
    labelKey:
      window.id === 'window' && window.durationMinutes
        ? 'meta_quota.window_duration'
        : `meta_quota.${window.id}`,
    labelParams:
      window.id === 'window' && window.durationMinutes
        ? { minutes: window.durationMinutes }
        : undefined,
    remainingPercent: remainingFromUsed(window.usedPercent),
    resetLabel: null,
    resetAtMs: window.resetAt === undefined ? null : window.resetAt * 1000,
    periodHours:
      window.durationMinutes === undefined
        ? window.id === 'weekly'
          ? 24 * 7
          : null
        : window.durationMinutes / 60,
  }));

  const notes: QuotaRowNote[] =
    quota.data?.isSubscriptionActive === undefined
      ? []
      : [
          {
            labelKey: quota.data.isSubscriptionActive ? 'meta_quota.active' : 'meta_quota.inactive',
          },
        ];

  return {
    ...EMPTY_MODEL,
    plan: quota.data?.planName ? { text: quota.data.planName, tier: 'plain' } : null,
    notes,
    windows,
    messageKey: windows.length === 0 ? 'meta_quota.empty_data' : null,
  };
};

const buildXaiModel = (quota: XaiQuotaState): QuotaCredentialRowModel => {
  const billing: XaiBillingSummary | null = quota.billing;
  if (!billing) return { ...EMPTY_MODEL, messageKey: 'xai_quota.empty_data' };

  if (billing.mode === 'paid-health') {
    return {
      ...EMPTY_MODEL,
      plan: { labelKey: 'xai_quota.plan_paid', tier: 'premium' },
      messageKey: 'xai_quota.paid_health',
    };
  }

  const windows: QuotaWindowCell[] = [];
  const notes: QuotaRowNote[] = [];

  const hasWeeklyData =
    billing.periodType === 'weekly' &&
    (billing.usagePercent !== null ||
      Boolean(billing.periodEnd) ||
      billing.productUsage.length > 0);
  if (hasWeeklyData) {
    windows.push({
      columnId: 'xai_quota.weekly_limit',
      labelKey: 'xai_quota.weekly_limit',
      remainingPercent: remainingFromUsed(billing.usagePercent),
      resetLabel: null,
      resetAtMs: billing.resetAtMs ?? null,
      periodHours: billing.periodHours ?? null,
    });
  }

  billing.productUsage.forEach((item) => {
    windows.push({
      columnId: `xai_quota.product_usage|${slug(item.product)}`,
      labelKey: 'xai_quota.product_usage',
      labelParams: { product: item.product },
      remainingPercent: remainingFromUsed(item.usagePercent),
      resetLabel: null,
      resetAtMs: null,
    });
  });

  if ((billing.onDemandCapCents ?? 0) > 0) {
    windows.push({
      columnId: 'xai_quota.pay_as_you_go_label',
      labelKey: 'xai_quota.pay_as_you_go_label',
      remainingPercent: remainingFromUsed(billing.onDemandUsedPercent),
      resetLabel: null,
      resetAtMs: null,
      amountLabel: formatRemainingAmount(billing.onDemandCapCents, billing.onDemandUsedCents),
    });
  } else {
    notes.push({
      labelKey: 'xai_quota.pay_as_you_go_label',
      valueKey: 'xai_quota.pay_as_you_go_disabled',
    });
  }

  const hasMonthlyData =
    billing.monthlyLimitCents !== null ||
    billing.usedCents !== null ||
    Boolean(billing.billingPeriodEnd);
  if (hasMonthlyData) {
    windows.push({
      columnId: 'xai_quota.monthly_credits',
      labelKey: 'xai_quota.monthly_credits',
      remainingPercent: remainingFromUsed(billing.usedPercent),
      // A billing cycle rolling over, not capacity returning — it is shown but
      // never ranked as a recovery.
      resetLabel: null,
      resetAtMs: parseIsoToMs(billing.billingPeriodEnd),
      amountLabel: formatRemainingAmount(billing.monthlyLimitCents, billing.includedUsedCents),
    });
  }

  return {
    ...EMPTY_MODEL,
    plan: xaiPlanBadge(billing.monthlyLimitCents),
    notes,
    windows,
    messageKey: windows.length === 0 ? 'xai_quota.empty_data' : null,
  };
};

const buildAntigravityModel = (quota: AntigravityQuotaState): QuotaCredentialRowModel => {
  const windows: QuotaWindowCell[] = [];
  (quota.groups ?? []).forEach((group) => {
    const groupLabelKey = antigravityLabelKey(group.label, 'group');
    group.buckets.forEach((bucket) => {
      const labelKey = antigravityLabelKey(bucket.label, 'bucket', bucket.window);
      windows.push({
        columnId: columnIdFrom(
          labelKey ?? undefined,
          undefined,
          `${group.id}-${bucket.label || bucket.id}`
        ),
        labelKey: labelKey ?? undefined,
        label: labelKey ? undefined : bucket.label,
        remainingPercent: clampPercent(bucket.remainingFraction * 100),
        resetLabel: null,
        resetAtMs: bucket.resetAtMs ?? null,
        // The group is what the bucket applies to; it rides along as the
        // column's tooltip rather than as a header row the table has no
        // place for.
        description: bucket.description ?? (groupLabelKey ? undefined : group.label),
        periodHours: bucket.periodHours ?? null,
      });
    });
  });

  return {
    ...EMPTY_MODEL,
    plan: antigravityPlanBadge(quota.subscription),
    windows,
    messageKey: windows.length === 0 ? 'antigravity_quota.empty_models' : null,
  };
};

const buildGoogleUltraModel = (quota: GoogleUltraQuotaState): QuotaCredentialRowModel => {
  const windows = quota.groups.flatMap((group) =>
    group.buckets.map<QuotaWindowCell>((bucket) => ({
      columnId: `google-ultra|${bucket.id}`,
      label: `${group.label} · ${bucket.label}`,
      remainingPercent: clampPercent(bucket.remainingFraction * 100),
      resetLabel: null,
      resetAtMs: bucket.resetAtMs ?? null,
    }))
  );
  return {
    ...EMPTY_MODEL,
    windows,
    notes: (quota.modelErrors ?? []).map((message) => ({
      valueKey: 'google_ultra_quota.load_failed',
      valueParams: { message },
    })),
    messageKey: windows.length === 0 ? 'plugin_quota.empty_data' : null,
  };
};

/** Backend-declared quota providers use the same bucket shape as Antigravity. */
const buildPluginModel = (quota: PluginQuotaState): QuotaCredentialRowModel => {
  const plan =
    quota.subscription?.tierName || quota.subscription?.plan || quota.subscription?.tierId;
  const notes: QuotaRowNote[] = quota.summary.map((metric) => {
    const value =
      metric.format === 'currency' && metric.currency
        ? new Intl.NumberFormat(undefined, { style: 'currency', currency: metric.currency }).format(
            metric.value
          )
        : new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(metric.value);
    return { label: metric.label, value: metric.unit ? `${value} ${metric.unit}` : value };
  });
  const windows = quota.groups.flatMap((group) =>
    group.buckets.map<QuotaWindowCell>((bucket) => ({
      columnId: `plugin|${group.id}|${bucket.id}`,
      label: `${group.label} · ${bucket.label}`,
      remainingPercent: clampPercent(bucket.remainingFraction * 100),
      resetLabel: normalizeResetLabel(bucket.resetTime),
      resetAtMs: bucket.resetAtMs ?? null,
      description: bucket.description ?? group.description,
      periodHours: bucket.periodHours ?? null,
    }))
  );
  return {
    ...EMPTY_MODEL,
    plan: plan ? { text: plan, tier: 'plain' } : null,
    notes,
    windows,
    messageKey:
      windows.length === 0 && !plan && notes.length === 0 ? 'plugin_quota.empty_data' : null,
  };
};

const buildCopilotModel = (quota: CopilotQuotaState): QuotaCredentialRowModel => {
  const data = quota.data;
  return {
    ...EMPTY_MODEL,
    windows: data
      ? [
          {
            columnId: 'copilot_quota.premium',
            labelKey: 'copilot_quota.premium',
            remainingPercent: clampPercent(data.percentRemaining),
            resetLabel: null,
            resetAtMs: null,
            amountLabel: `${data.remaining} / ${data.entitlement}`,
          },
        ]
      : [],
    messageKey: data ? null : 'copilot_quota.unavailable',
  };
};

/**
 * Flatten one credential's loaded quota. Claude keeps observed data visible
 * during a refresh or failed read, flagged stale so summaries can exclude it.
 */
export function buildQuotaRowModel(
  family: QuotaProviderFamily,
  quota: unknown
): QuotaCredentialRowModel | null {
  const state = quota as { status?: string } | undefined;
  if (!state) return null;
  if (state.status !== 'success') {
    const claude = quota as ClaudeQuotaState;
    const retainedClaude =
      family === 'claude' &&
      (state.status === 'loading' || state.status === 'error') &&
      Boolean(
        claude.observedAt ||
        claude.windows?.length ||
        claude.extraUsage ||
        claude.dollarWindows?.length
      );
    if (!retainedClaude) return null;
  }

  switch (family) {
    case 'claude':
      return buildClaudeModel(quota as ClaudeQuotaState);
    case 'codex':
      return buildCodexModel(quota as CodexQuotaState);
    case 'copilot':
      return buildCopilotModel(quota as CopilotQuotaState);
    case 'devin':
      return buildDevinModel(quota as DevinQuotaState);
    case 'kimi':
      return buildKimiModel(quota as KimiQuotaState);
    case 'meta':
      return buildMetaModel(quota as MetaQuotaState);
    case 'xai':
      return buildXaiModel(quota as XaiQuotaState);
    case 'antigravity':
      return buildAntigravityModel(quota as AntigravityQuotaState);
    case 'google-ultra':
      return buildGoogleUltraModel(quota as GoogleUltraQuotaState);
    case 'plugin':
      return buildPluginModel(quota as PluginQuotaState);
    default:
      return null;
  }
}
