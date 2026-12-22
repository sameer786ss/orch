import { fetch as expoFetch } from "expo/fetch";
import { createOrchClient, OrchHttpError } from "@orch/api-client";
import { getAuth, getIdToken } from "@react-native-firebase/auth";
import { ENV } from "../config/env";

export async function getValidFirebaseToken(forceRefresh = false): Promise<string> {
  const auth = getAuth();
  const user = auth.currentUser;
  if (!user) {
    throw new OrchHttpError(401, "UNAUTHENTICATED", "Authentication required.");
  }
  const token = await getIdToken(user, forceRefresh);
  if (!token) {
    throw new OrchHttpError(401, "UNAUTHENTICATED", "Authentication required.");
  }
  return token;
}

const fetchWith401Retry: typeof globalThis.fetch = async (input, init) => {
  const doFetch = expoFetch as unknown as typeof globalThis.fetch;
  const response = await doFetch(input, init);
  if (response.status !== 401 || !getAuth().currentUser) {
    return response;
  }
  try {
    const freshToken = await getValidFirebaseToken(true);
    const nextHeaders = new Headers(
      input instanceof Request ? input.headers : init?.headers,
    );
    if (!nextHeaders.has("Authorization")) {
      return response;
    }
    nextHeaders.set("Authorization", `Bearer ${freshToken}`);
    if (input instanceof Request) {
      return await doFetch(new Request(input, { headers: nextHeaders }), init);
    }
    return await doFetch(input, { ...init, headers: nextHeaders });
  } catch {
    return response;
  }
};

export const api = createOrchClient({
  baseUrl: ENV.cloudApiUrl,
  getToken: async () => {
    try {
      return await getValidFirebaseToken(false);
    } catch {
      return null;
    }
  },
  fetch: fetchWith401Retry,
});

export function errorMessage(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  if (typeof e === "object" && e !== null) {
    const obj = e as { error?: unknown; message?: unknown };
    if (typeof obj.error === "string" && obj.error) return obj.error;
    if (typeof obj.error === "object" && obj.error !== null) {
      const nested = (obj.error as { message?: unknown }).message;
      if (typeof nested === "string" && nested) return nested;
    }
    if (typeof obj.message === "string" && obj.message) return obj.message;
  }
  if (typeof e === "string" && e) return e;
  return "Unexpected error";
}
