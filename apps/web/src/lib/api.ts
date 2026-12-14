import type { AuthUserDTO, JobDetailDTO, JobSummaryDTO } from "@codetask/shared";

const TOKEN_STORAGE_KEY = "codetask_auth_token";
const API_BASE = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "") || "";

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export function isBackendConfigured(): boolean {
  return Boolean(API_BASE) || import.meta.env.DEV;
}

export function getAuthToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setAuthToken(token: string | null): void {
  try {
    if (token) {
      localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors in restricted private browsing modes
  }
}

export async function checkBackendHealth(): Promise<boolean> {
  if (!isBackendConfigured()) {
    return false;
  }

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 15000);

  try {
    const response = await fetch(`${API_BASE}/api/health`, {
      method: "GET",
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    const contentType = response.headers.get("content-type") || "";
    if (!contentType.includes("application/json")) {
      return false;
    }
    const data = (await response.json()) as { service?: string };
    return data?.service === "codetask-api";
  } catch {
    // If VITE_API_URL is explicitly configured (e.g. Render Free waking up), keep API enabled
    return Boolean(API_BASE);
  } finally {
    window.clearTimeout(timeout);
  }
}

async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!isBackendConfigured()) {
    throw new ApiError(
      "El backend de CodeTask todavía no está desplegado. Configura VITE_API_URL cuando despliegues la API y el worker.",
      503,
      "BACKEND_UNAVAILABLE"
    );
  }

  const token = getAuthToken();
  const headers = new Headers(init.headers);

  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  if (!(init.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...init,
      headers,
    });
  } catch {
    throw new ApiError(
      "No se pudo conectar con el servidor backend de CodeTask. Comprueba que la API esté activa.",
      503,
      "BACKEND_UNAVAILABLE"
    );
  }

  const contentType = response.headers.get("content-type") || "";
  if (!contentType.includes("application/json")) {
    throw new ApiError(
      "El backend de CodeTask todavía no está conectado en esta URL. Despliega la API y configura VITE_API_URL.",
      503,
      "BACKEND_UNAVAILABLE"
    );
  }

  let payload: Record<string, unknown> | null = null;
  try {
    payload = (await response.json()) as Record<string, unknown>;
  } catch {
    payload = null;
  }

  if (!response.ok || !payload) {
    const message =
      (typeof payload?.error === "string" && payload.error) ||
      (typeof payload?.message === "string" && payload.message) ||
      `Error de servidor (${response.status})`;
    const code = typeof payload?.code === "string" ? payload.code : undefined;
    throw new ApiError(message, response.status, code);
  }

  return payload as T;
}

export async function login(email: string, password: string): Promise<{ token: string; user: AuthUserDTO }> {
  const data = await apiRequest<{ token: string; user: AuthUserDTO }>("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  setAuthToken(data.token);
  return data;
}

export async function register(
  name: string,
  email: string,
  password: string
): Promise<{ token: string; user: AuthUserDTO }> {
  const data = await apiRequest<{ token: string; user: AuthUserDTO }>("/api/auth/register", {
    method: "POST",
    body: JSON.stringify({ name, email, password }),
  });
  setAuthToken(data.token);
  return data;
}

export async function fetchMe(): Promise<{ user: AuthUserDTO }> {
  return apiRequest<{ user: AuthUserDTO }>("/api/auth/me");
}

export async function submitJob(
  files: File[],
  options?: { skipGitHub?: boolean }
): Promise<{ id: string; status: string; createdAt: string; message: string }> {
  const formData = new FormData();
  for (const file of files) {
    formData.append("images", file, file.name);
  }
  if (options?.skipGitHub) {
    formData.append("skipGitHub", "true");
  }

  return apiRequest<{ id: string; status: string; createdAt: string; message: string }>("/api/jobs", {
    method: "POST",
    body: formData,
  });
}

export async function fetchJobs(): Promise<{ jobs: JobSummaryDTO[] }> {
  return apiRequest<{ jobs: JobSummaryDTO[] }>("/api/jobs");
}

export async function fetchJobDetail(id: string): Promise<{ job: JobDetailDTO }> {
  return apiRequest<{ job: JobDetailDTO }>(`/api/jobs/${encodeURIComponent(id)}`);
}

export async function linkTelegramAccount(code: string): Promise<{ linked: boolean; message: string }> {
  return apiRequest<{ linked: boolean; message: string }>("/api/telegram/link", {
    method: "POST",
    body: JSON.stringify({ code: code.trim().toUpperCase() }),
  });
}

export async function fetchTelegramStatus(): Promise<{ linked: boolean; linkedAt: string | null }> {
  return apiRequest<{ linked: boolean; linkedAt: string | null }>("/api/telegram/status");
}
