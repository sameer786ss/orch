import * as Linking from 'expo-linking';

export interface TextHighlightRange {
  start: number;
  end: number;
}

export function highlightMatches(text: string, query: string): TextHighlightRange[] {
  const trimmed = query.trim();
  if (!trimmed || !text) return [];
  const lower = text.toLowerCase();
  const needle = trimmed.toLowerCase();
  const ranges: TextHighlightRange[] = [];
  let cursor = 0;
  while (cursor < lower.length) {
    const idx = lower.indexOf(needle, cursor);
    if (idx < 0) break;
    ranges.push({ start: idx, end: idx + needle.length });
    cursor = idx + Math.max(1, needle.length);
  }
  return ranges;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(1)} GB`;
}

export function base64ToUint8Array(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, '');
  const binary = globalThis.atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function decodeDataUrlToBytes(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) {
    throw new Error('Malformed data URI');
  }
  const meta = dataUrl.slice(0, comma).toLowerCase();
  const body = dataUrl.slice(comma + 1);
  if (meta.includes(';base64')) {
    return base64ToUint8Array(body);
  }
  return new TextEncoder().encode(decodeURIComponent(body));
}

const ALLOWED_EXTERNAL_SCHEMES = new Set(['https:', 'http:', 'mailto:', 'tel:']);

export async function openExternalUri(rawUri: string): Promise<boolean> {
  const uri = rawUri.trim();
  if (!uri) return false;
  let protocol = '';
  try {
    protocol = new URL(uri).protocol.toLowerCase();
  } catch {
    const colon = uri.indexOf(':');
    protocol = colon > 0 ? uri.slice(0, colon + 1).toLowerCase() : '';
  }
  if (!ALLOWED_EXTERNAL_SCHEMES.has(protocol)) {
    return false;
  }
  try {
    await Linking.openURL(uri);
    return true;
  } catch {
    return false;
  }
}
