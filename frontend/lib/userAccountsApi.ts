import "server-only";

import { backendHeaders } from "@/lib/backendHeaders";

const API_BASE_URL = process.env.BACKEND_API_BASE_URL || "http://localhost:8080";
const API_KEY = process.env.BACKEND_API_KEY;
const configuredTimeout = Number(process.env.BACKEND_API_TIMEOUT_MS);
const TIMEOUT_MS =
  Number.isFinite(configuredTimeout) && configuredTimeout > 0 ? configuredTimeout : 10_000;

type Envelope<T> = {
  ok: true;
  data: T;
};

type ErrorEnvelope = {
  ok: false;
  error?: {
    code?: string;
    message?: string;
  };
};

type DetailEnvelope = {
  detail?: {
    code?: string;
    message?: string;
  };
};

export type UserAccountRecord = {
  auth_user_id: string;
  email: string;
  name: string | null;
  username: string | null;
};

export type ApiError = Error & {
  status?: number;
};

const readErrorMessage = (payload: unknown): string => {
  if (!payload || typeof payload !== "object") {
    return "Account request failed.";
  }

  const record = payload as ErrorEnvelope & DetailEnvelope;
  return record.error?.message || record.detail?.message || "Account request failed.";
};

const buildApiError = (message: string, status?: number): ApiError => {
  const error = new Error(message) as ApiError;
  error.status = status;
  return error;
};

async function accountApiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  if (!API_KEY) {
    throw buildApiError("BACKEND_API_KEY must be set to manage account records.");
  }

  const requestHeaders = await backendHeaders(init?.headers);
  if (init?.body) requestHeaders.set("Content-Type", "application/json");
  const controller = new AbortController();
  const abortFromCaller = () => controller.abort();
  if (init?.signal?.aborted) controller.abort();
  else init?.signal?.addEventListener("abort", abortFromCaller, { once: true });
  let didTimeout = false;
  const timeout = setTimeout(() => {
    didTimeout = true;
    controller.abort();
  }, TIMEOUT_MS);

  try {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      signal: controller.signal,
      cache: "no-store",
      headers: requestHeaders,
    });

    const payload = await response.json().catch((error: unknown) => {
      if (controller.signal.aborted) throw error;
      return null;
    });
    if (!response.ok) {
      throw buildApiError(readErrorMessage(payload), response.status);
    }

    if (payload && typeof payload === "object" && "ok" in payload) {
      return (payload as Envelope<T>).data;
    }

    return payload as T;
  } catch (error) {
    if (didTimeout) throw buildApiError("Account request timed out. Please try again.");
    throw error;
  } finally {
    clearTimeout(timeout);
    init?.signal?.removeEventListener("abort", abortFromCaller);
  }
}

export async function findUserAccountByUsername(username: string): Promise<UserAccountRecord | null> {
  try {
    return await accountApiRequest<UserAccountRecord>(
      `/v1/user-accounts/lookup?username=${encodeURIComponent(username.trim().toLowerCase())}`,
    );
  } catch (error) {
    if ((error as ApiError).status === 404) {
      return null;
    }
    throw error;
  }
}

export async function findUserAccountByAuthUserId(authUserId: string): Promise<UserAccountRecord | null> {
  try {
    return await accountApiRequest<UserAccountRecord>(
      `/v1/user-accounts/by-auth-user/${encodeURIComponent(authUserId.trim())}`,
    );
  } catch (error) {
    if ((error as ApiError).status === 404) {
      return null;
    }
    throw error;
  }
}

export async function syncUserAccount(input: {
  auth_user_id: string;
  email: string;
  email_verified: boolean;
  name?: string | null;
}): Promise<UserAccountRecord> {
  return accountApiRequest<UserAccountRecord>("/v1/user-accounts/sync", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function updateUserAccountProfile(
  authUserId: string,
  input: { name: string; username: string | null },
): Promise<UserAccountRecord | null> {
  try {
    return await accountApiRequest<UserAccountRecord>(
      `/v1/user-accounts/by-auth-user/${encodeURIComponent(authUserId.trim())}`,
      {
        method: "PATCH",
        body: JSON.stringify(input),
      },
    );
  } catch (error) {
    if ((error as ApiError).status === 404) {
      return null;
    }
    throw error;
  }
}
