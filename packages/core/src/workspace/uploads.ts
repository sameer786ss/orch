import type { AttachmentRefDto } from "@orch/protocol";
import { MAX_ATTACHMENT_SOURCE_BYTES } from "@orch/protocol";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { OrchError } from "../errors.ts";
import { detectMimeType, sanitizeUploadName } from "./shared.ts";

export interface UploadStoreSaveInput {
  bytes: Buffer;
  name?: string | null;
  mime: string;
  width?: number | null;
  height?: number | null;
}

export interface UploadStoreReadResult {
  bytes: Buffer;
  mime: string;
  name?: string | null;
}

export interface OrchUploadStore {
  save(
    userId: string,
    workspaceUri: string,
    sessionId: string,
    input: UploadStoreSaveInput,
  ): Promise<AttachmentRefDto>;
  read(
    userId: string,
    workspaceUri: string,
    key: string,
  ): Promise<UploadStoreReadResult>;
  resolveAgentPath(
    userId: string,
    workspaceUri: string,
    key: string,
  ): Promise<string>;
  deleteSession?(
    userId: string,
    workspaceUri: string,
    sessionId: string,
  ): Promise<void>;
}

const SESSION_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;

function assertSafeSessionId(sessionId: string): string {
  if (!SESSION_ID_RE.test(sessionId) || sessionId === "." || sessionId === "..") {
    throw OrchError.badRequest("Invalid sessionId for upload storage");
  }
  return sessionId;
}

/** Confined disk store keeping session uploads in `<uploadsDir>/<sessionId>/<uuid>-<name>` outside workspaces. */
export class LocalFsUploadStore implements OrchUploadStore {
  private readonly root: string;

  constructor(uploadsDir: string) {
    this.root = path.resolve(uploadsDir);
  }

  private resolveKeyPath(key: string): { fullPath: string; fileName: string } {
    const normalized = key.replace(/\\/g, "/").replace(/^\/+/, "");
    const parts = normalized.split("/");
    if (parts.length !== 2) {
      throw OrchError.badRequest("Invalid upload key");
    }
    const [sessionPart, filePart] = parts;
    assertSafeSessionId(sessionPart!);
    if (!filePart || filePart === "." || filePart === "..") {
      throw OrchError.badRequest("Invalid upload filename");
    }
    const fullPath = path.resolve(this.root, sessionPart!, filePart);
    if (!fullPath.startsWith(this.root + path.sep)) {
      throw OrchError.badRequest("Upload key escapes uploads directory");
    }
    return { fullPath, fileName: filePart };
  }

  async save(
    _userId: string,
    _workspaceUri: string,
    sessionId: string,
    input: UploadStoreSaveInput,
  ): Promise<AttachmentRefDto> {
    if (input.bytes.byteLength > MAX_ATTACHMENT_SOURCE_BYTES) {
      throw OrchError.payloadTooLarge(
        `Upload exceeds max size of ${MAX_ATTACHMENT_SOURCE_BYTES} bytes`,
      );
    }
    const safeSession = assertSafeSessionId(sessionId);
    const safeName = sanitizeUploadName(input.name || "attachment");
    const uploadKey = `${safeSession}/${randomUUID()}-${safeName}`;
    const { fullPath } = this.resolveKeyPath(uploadKey);

    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, input.bytes);

    return {
      uploadKey,
      name: input.name?.trim() || safeName,
      mime: input.mime || detectMimeType(safeName, input.bytes),
      sizeBytes: input.bytes.byteLength,
      width: input.width ?? null,
      height: input.height ?? null,
    };
  }

  async read(
    _userId: string,
    _workspaceUri: string,
    key: string,
  ): Promise<UploadStoreReadResult> {
    const { fullPath, fileName } = this.resolveKeyPath(key);
    const st = await fs.stat(fullPath).catch(() => null);
    if (!st || !st.isFile()) {
      throw OrchError.notFound(`Upload not found: ${key}`);
    }
    if (st.size > MAX_ATTACHMENT_SOURCE_BYTES) {
      throw OrchError.payloadTooLarge("Uploaded file exceeds max allowed size");
    }
    const bytes = await fs.readFile(fullPath);
    const displayName = fileName.replace(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-/i,
      "",
    );
    return {
      bytes,
      mime: detectMimeType(fullPath, bytes),
      name: displayName || fileName,
    };
  }

  async resolveAgentPath(
    _userId: string,
    _workspaceUri: string,
    key: string,
  ): Promise<string> {
    const { fullPath } = this.resolveKeyPath(key);
    const st = await fs.stat(fullPath).catch(() => null);
    if (!st || !st.isFile()) {
      throw OrchError.notFound(`Upload not found: ${key}`);
    }
    return fullPath;
  }

  async deleteSession(
    _userId: string,
    _workspaceUri: string,
    sessionId: string,
  ): Promise<void> {
    const safeSession = assertSafeSessionId(sessionId);
    await fs.rm(path.join(this.root, safeSession), {
      recursive: true,
      force: true,
    });
  }
}
