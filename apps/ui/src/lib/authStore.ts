import type { AuthUserDto } from "@orch/api-client";

export interface StoredAuthSession {
  refreshToken: string;
  user: AuthUserDto;
}

export interface PendingPkce {
  codeVerifier: string;
  state: string;
}

const DB_NAME = "orch_auth_db";
const STORE_NAME = "kv";
const SESSION_KEY = "session";
const PKCE_SESSION_KEY = "orch:auth:pkce";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB open failed"));
  });
}

export async function loadStoredAuth(): Promise<StoredAuthSession | null> {
  try {
    const db = await openDb();
    return await new Promise<StoredAuthSession | null>((resolve) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(SESSION_KEY);
      req.onsuccess = () => resolve((req.result as StoredAuthSession | undefined) ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function saveStoredAuth(session: StoredAuthSession): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put(session, SESSION_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB write failed"));
  });
}

export async function clearStoredAuth(): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(SESSION_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
  }
}

export function savePendingPkce(pkce: PendingPkce): void {
  sessionStorage.setItem(PKCE_SESSION_KEY, JSON.stringify(pkce));
}

export function consumePendingPkce(): PendingPkce | null {
  try {
    const raw = sessionStorage.getItem(PKCE_SESSION_KEY);
    sessionStorage.removeItem(PKCE_SESSION_KEY);
    return raw ? (JSON.parse(raw) as PendingPkce) : null;
  } catch {
    return null;
  }
}
