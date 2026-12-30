import {
  PREFERRED_DEFAULT_MODEL_ID,
  resolveDefaultModelFromCatalog,
  type AiModelConfig,
} from '../ai/models';
import type { DraftRecord, Env, ProcessingMode, UserPreferences } from '../types';

const PREFS_KEY_PREFIX = 'user:prefs:';
const DRAFT_KEY_PREFIX = 'draft:';
const DRAFT_TTL_SECONDS = 60 * 60 * 24; // 24 hours

const VALID_MODES = new Set<ProcessingMode>(['auto', 'fast', 'slow']);

function isValidModelSlug(
  modelId: string,
  activeModels?: readonly AiModelConfig[],
): boolean {
  const trimmed = modelId.trim();
  if (!trimmed || !trimmed.startsWith('@')) return false;
  if (activeModels && activeModels.length > 0) {
    return activeModels.some((m) => m.id === trimmed);
  }
  return /^@(?:cf|hf)\/[a-z0-9._-]+\/[a-z0-9._-]+$/i.test(trimmed);
}

export async function getUserPreferences(
  env: Env,
  userId: number,
  activeModels?: readonly AiModelConfig[],
): Promise<UserPreferences> {
  const fallbackModel =
    activeModels && activeModels.length > 0
      ? resolveDefaultModelFromCatalog(activeModels, env.DEFAULT_MODEL).id
      : env.DEFAULT_MODEL?.trim() || PREFERRED_DEFAULT_MODEL_ID;

  const fallback: UserPreferences = {
    model: fallbackModel,
    mode: 'auto',
    updatedAt: new Date().toISOString(),
  };

  try {
    const raw = await env.KV.get(`${PREFS_KEY_PREFIX}${userId}`, 'json');
    if (!raw || typeof raw !== 'object') {
      return fallback;
    }

    const parsed = raw as Partial<UserPreferences>;
    const savedModel = typeof parsed.model === 'string' ? parsed.model.trim() : '';

    // Automatically heal saved preferences if the previously chosen model was deprecated by Cloudflare
    const model = isValidModelSlug(savedModel, activeModels)
      ? savedModel
      : fallbackModel;

    const mode =
      typeof parsed.mode === 'string' &&
      VALID_MODES.has(parsed.mode as ProcessingMode)
        ? (parsed.mode as ProcessingMode)
        : 'auto';

    return {
      model,
      mode,
      updatedAt:
        typeof parsed.updatedAt === 'string'
          ? parsed.updatedAt
          : fallback.updatedAt,
    };
  } catch {
    return fallback;
  }
}

export async function updateUserPreferences(
  env: Env,
  userId: number,
  patch: Partial<Pick<UserPreferences, 'model' | 'mode'>>,
  activeModels?: readonly AiModelConfig[],
): Promise<UserPreferences> {
  const current = await getUserPreferences(env, userId, activeModels);

  const nextModel =
    patch.model && isValidModelSlug(patch.model, activeModels)
      ? patch.model.trim()
      : current.model;
  const nextMode =
    patch.mode && VALID_MODES.has(patch.mode) ? patch.mode : current.mode;

  const updated: UserPreferences = {
    model: nextModel,
    mode: nextMode,
    updatedAt: new Date().toISOString(),
  };

  await env.KV.put(`${PREFS_KEY_PREFIX}${userId}`, JSON.stringify(updated));
  return updated;
}

function generateShortId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let out = '';
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  for (const b of bytes) {
    out += alphabet[b % alphabet.length];
  }
  return out;
}

export async function saveDraft(
  env: Env,
  draft: Omit<DraftRecord, 'id' | 'createdAt'>,
): Promise<DraftRecord> {
  const record: DraftRecord = {
    ...draft,
    id: generateShortId(),
    createdAt: new Date().toISOString(),
  };

  await env.KV.put(`${DRAFT_KEY_PREFIX}${record.id}`, JSON.stringify(record), {
    expirationTtl: DRAFT_TTL_SECONDS,
  });

  return record;
}

export async function getDraft(
  env: Env,
  draftId: string,
  expectedUserId?: number,
): Promise<DraftRecord | null> {
  if (!draftId || !/^[a-z0-9]{4,32}$/i.test(draftId)) {
    return null;
  }

  try {
    const raw = await env.KV.get(`${DRAFT_KEY_PREFIX}${draftId}`, 'json');
    if (!raw || typeof raw !== 'object') return null;

    const record = raw as DraftRecord;
    if (expectedUserId !== undefined && record.userId !== expectedUserId) {
      return null;
    }
    return record;
  } catch {
    return null;
  }
}
