import type { ApiErrorCode, Cue, Quota, Session } from "../types";
import { t } from "./i18n";
import { BACKEND_URL } from "./config";


export class ApiError extends Error {
  code: ApiErrorCode;
  quota?: Partial<Quota>;

  constructor(code: ApiErrorCode, message: string, quota?: Partial<Quota>) {
    super(message);
    this.code = code;
    this.quota = quota;
  }
}

export async function getSession(): Promise<Session | null> {
  const response = await chrome.runtime.sendMessage({ type: "GET_SESSION" });
  if (response?.error) throw new Error(response.error);
  return response?.session ?? null;
}

// The worker rotates guest credentials or silently refreshes a linked account.
async function silentRefresh(failedToken: string): Promise<Session | null> {
  const response = await chrome.runtime.sendMessage({ type: "SILENT_REFRESH", failedToken });
  if (response?.error) throw new Error(response.error);
  return response?.session ?? null;
}

interface PydanticValidationDetail {
  loc?: Array<string | number>;
  msg?: string;
}

async function parseErrorBody(res: Response): Promise<ApiError> {
  const body = await res.json().catch(() => ({}));

  // Business-logic errors (video_quota, banned, char_cap, ...) come as
  // {error: {code, message}}. But FastAPI's own automatic Pydantic
  // validation (e.g. empty `texts`, too-short `sourceLang`) bypasses that
  // wrapper and returns its default {detail: [{loc, msg, type}, ...]}
  // shape instead — handle both rather than losing the real message.
  if (body?.error?.code) {
    const quota =
      body?.plan !== undefined
        ? {
            plan: body.plan,
            remaining: body.remaining,
            resetAt: body.resetAt,
            billingEnabled: body.billingEnabled,
          }
        : undefined;
    return new ApiError(body.error.code as ApiErrorCode, body.error.message ?? `Request failed (${res.status})`, quota);
  }

  if (Array.isArray(body?.detail)) {
    const details = body.detail as PydanticValidationDetail[];
    const message = details
      .map((d) => (d.loc?.length ? `${d.loc[d.loc.length - 1]}: ${d.msg}` : d.msg))
      .filter(Boolean)
      .join("; ");
    return new ApiError("validation", message || `Request failed (${res.status})`);
  }

  return new ApiError("unknown", `Request failed (${res.status})`);
}

function parseQuota(body: Record<string, unknown>): Quota {
  return {
    isAnonymous: typeof body.isAnonymous === "boolean" ? body.isAnonymous : undefined,
    plan: body.plan as Quota["plan"],
    remaining: body.remaining as number | null,
    resetAt: body.resetAt as string,
    billingEnabled: Boolean(body.billingEnabled),
    charsUsedMonth: body.charsUsedMonth as number,
    charsLimitMonth: body.charsLimitMonth as number,
  };
}

// Every authenticated call goes through here so the 401-refresh-and-retry
// dance only lives in one place.
async function authFetch(path: string, session: Session, init: RequestInit = {}): Promise<Response> {
  const doFetch = (token: string) =>
    fetch(`${BACKEND_URL}${path}`, {
      ...init,
      headers: {
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...init.headers,
        Authorization: `Bearer ${token}`,
      },
    });

  let res = await doFetch(session.token);
  if (res.status === 401) {
    const refreshed = await silentRefresh(session.token);
    if (!refreshed) {
      throw new ApiError("unauthorized", t("sessionExpiredError"));
    }
    res = await doFetch(refreshed.token);
  }
  return res;
}

export async function getMe(session: Session): Promise<Quota> {
  const res = await authFetch("/me", session, { method: "GET" });
  if (!res.ok) throw await parseErrorBody(res);
  return parseQuota(await res.json());
}

// Claims today's daily slot for this video. Must be called before any
// download/copy/translate action — idempotent for repeats on the same
// video within the same UTC day.
export async function claimVideoAccess(videoId: string, session: Session): Promise<Quota> {
  const res = await authFetch(`/v1/videos/${encodeURIComponent(videoId)}/access`, session, {
    method: "PUT",
  });
  if (!res.ok) throw await parseErrorBody(res);
  return parseQuota(await res.json());
}

export interface TranslationProgress {
  original: Cue[];
  translated: Cue[];
  completed: number;
  total: number;
}
interface TranslationJob {
  statusUrl?: string;
  videoId: string;
  sourceLang: string;
  targetLang: string;
  cues: Cue[];
}

// Scope jobs to the server identity, never to the rotating JWT or guest secret.
function translationOwner(session: Session): string {
  try {
    const payload = JSON.parse(atob(session.token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    if (typeof payload.sub === "string") return payload.sub;
  } catch { /* An invalid JWT will be rejected by the server. */ }
  throw new ApiError("unauthorized", t("sessionExpiredError"));
}
function jobKey(videoId: string, session: Session): string {
  return `translationV2:${translationOwner(session)}:${videoId}`;
}
export async function pendingTranslation(videoId: string, session: Session): Promise<TranslationJob | null> {
  const key = jobKey(videoId, session);
  return (await chrome.storage.local.get(key))[key] ?? null;
}

export async function translateAllCues(
  videoId: string,
  cues: Cue[],
  sourceLang: string,
  targetLang: string,
  session: Session,
  onProgress?: (progress: TranslationProgress) => void,
  isCurrent: () => boolean = () => true,
): Promise<{ cues: Cue[]; quota: Quota | null }> {
  const key = jobKey(videoId, session);
  let job = await pendingTranslation(videoId, session);
  const matches = job && job.sourceLang === sourceLang && job.targetLang === targetLang &&
    JSON.stringify(job.cues) === JSON.stringify(cues);
  if (!matches) {
    job = { videoId, cues, sourceLang, targetLang };
    // Save the intent before POST: if its response is lost, replay is idempotent.
    await chrome.storage.local.set({ [key]: job });
  }
  const activeJob = job!;
  const checkCurrent = async () => {
    if (!isCurrent()) throw new Error("Translation selection changed");
    const current = await getSession();
    if (!current || translationOwner(current) !== translationOwner(session)) {
      throw new ApiError("unauthorized", t("sessionExpiredError"));
    }
  };
  const request = async (path: string, init: RequestInit = {}) => {
    await checkCurrent();
    let res = await authFetch(path, session, init);
    if (res.status === 403) {
      const error = await parseErrorBody(res.clone());
      if (error.code === "access_required") {
        await claimVideoAccess(videoId, session);
        res = await authFetch(path, session, init);
      }
    }
    return res;
  };
  if (!activeJob.statusUrl) {
    let res: Response | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        res = await request(`/v2/videos/${encodeURIComponent(videoId)}/translations`, {
          method: "POST", body: JSON.stringify({ texts: cues.map(cue => cue.text), sourceLang, targetLang }),
        });
        if (res.status < 500 || attempt === 2) break;
      } catch (err) {
        if (err instanceof ApiError || !isCurrent() || attempt === 2) throw err;
      }
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
    if (!res) throw new ApiError("unknown", "Translation submission unavailable");
    if (!res.ok) throw await parseErrorBody(res);
    const body = await res.json();
    if (typeof body.statusUrl !== "string" || !/^\/v2\/translations\/[a-zA-Z0-9-]+$/.test(body.statusUrl) || body.total !== cues.length) {
      throw new ApiError("unknown", "Invalid translation job response");
    }
    activeJob.statusUrl = body.statusUrl;
    await chrome.storage.local.set({ [key]: activeJob });
  }
  const lines = new Map<number, string>();
  let cursor = 0;
  let retries = 0;
  while (true) {
    await checkCurrent();
    let res: Response;
    try {
      res = await request(`${activeJob.statusUrl}?cursor=${cursor}`);
      if (res.status >= 500) throw new Error(`Translation service (${res.status})`);
    } catch (err) {
      if (err instanceof ApiError || !isCurrent() || ++retries > 5) throw err;
      await new Promise(resolve => setTimeout(resolve, Math.min(1500 * retries, 10000)));
      continue;
    }
    if (!res.ok) {
      if (res.status === 404) await chrome.storage.local.remove(key);
      throw await parseErrorBody(res);
    }
    const body = await res.json() as {
      status: "running" | "done" | "failed"; total: number;
      translations: Array<{ index: number; text: string }>; nextCursor: number; errorCode: ApiErrorCode | null;
    };
    if (body.total !== cues.length || !Array.isArray(body.translations) ||
        !Number.isInteger(body.nextCursor) || body.nextCursor < cursor ||
        !["running", "done", "failed"].includes(body.status) ||
        body.translations.some(line => !Number.isInteger(line.index) || line.index < 0 || line.index >= cues.length || typeof line.text !== "string")) {
      throw new ApiError("unknown", "Invalid translation progress response");
    }
    await checkCurrent();
    for (const line of body.translations) lines.set(line.index, line.text);
    // Unfinished lines stay visible as originals, never shift the remaining cues.
    const translated = cues.map((cue, index) => ({ ...cue, text: lines.get(index) ?? "" }));
    onProgress?.({ original: cues, translated, completed: lines.size, total: cues.length });
    cursor = body.nextCursor;
    retries = 0;
    if (body.status !== "running") {
      if (body.status === "failed") throw new ApiError(body.errorCode ?? "llm_failed", t("llmFailedError"));
      if (lines.size !== cues.length) throw new ApiError("unknown", "Incomplete translation result");
      // Quota reporting is secondary: never turn a completed translation into
      // a failure merely because the counters endpoint is temporarily down.
      const quota = await getMe(session).catch(() => null);
      await chrome.storage.local.remove(key);
      return { cues: translated, quota };
    }
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
}

export function describeApiError(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case "unauthorized":
        return t("sessionExpiredError");
      case "auth_failed":
        return t("authFailedError");
      case "banned":
        return t("bannedError");
      case "access_required":
        return t("error");
      case "email_conflict":
        return t("emailConflictError");
      case "conflict":
        return t("authFailedError");
      case "validation":
        return err.message;
      case "video_quota": {
        const resetAt = err.quota?.resetAt;
        const time = resetAt ? new Date(resetAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
        return t("videoQuotaError", time);
      }
      case "char_cap":
        return t("charCapError");
      case "rate_limited":
        return t("rateLimitedError");
      case "llm_failed":
        return t("llmFailedError");
      case "not_ready":
        return t("notReadyError");
      case "translation_in_progress":
        return t("translationBusyError");
      default:
        return err.message || t("error");
    }
  }
  return err instanceof Error ? err.message : t("error");
}
