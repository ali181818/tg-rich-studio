import { isSupportedModelId, resolveDefaultModelId } from '../ai/models';
import type { DraftRecord, Env, ProcessingMode, UserPreferences } from '../types';

const PREFS_KEY_PREFIX = 'user:prefs:';
const DRAFT_KEY_PREFIX = 'draft:';
const DRAFT_TTL_SECONDS = 60 * 60 * 24; // 24 hours

const VALID_MODES = new Set<ProcessingMode>(['auto', 'fast', 'slow']);

export async function getUserPreferences(
  env: Env,
  userId: number,
): Promise<UserPreferences> {
  const fallbackModel = resolveDefaultModelId(env.DEFAULT_MODEL);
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
    const model =
      typeof parsed.model === 'string' && isSupportedModelId(parsed.model)
        ? parsed.model
        : fallbackModel;
    const mode =
      typeof parsed.mode === 'string' && VALID_MODES.has(parsed.mode as ProcessingMode)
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
): Promise<UserPreferences> {
  const current = await getUserPreferences(env, userId);

  const nextModel =
    patch.model && isSupportedModelId(patch.model) ? patch.model : current.model;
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
