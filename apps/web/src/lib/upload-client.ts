import type { SignedUpload } from './signed-uploads';
import type { UploadChip, UploadKind } from './uploads';

// The browser side of a resumable upload (S7-W3 W4, PRD F-2): ask to upload, PUT each part straight to storage by its
// presigned URL, report progress, then complete (the server validates the file again). An unfinished upload is
// remembered per file (name, size, last change) in localStorage, so sending the same file again — after a dropped
// connection or a reload — resumes from the parts storage already holds. Pure apart from the injected fetch and storage.

/** An upload that stopped part-way; sending the same file again resumes it. */
export class UploadInterrupted extends Error {
  override readonly name = 'UploadInterrupted';
  readonly sent: number;
  readonly total: number;

  constructor(message: string, sent: number, total: number) {
    super(message);
    this.sent = sent;
    this.total = total;
  }
}

export interface UploadClientDeps {
  readonly fetch?: typeof fetch;
  /** Where unfinished uploads are remembered (localStorage); absent: not remembered. */
  readonly storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined;
  readonly onProgress?: (sent: number, total: number) => void;
}

const TYPES: Readonly<Record<string, string>> = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
};

/** The file's content type; some browsers leave `type` empty (a .mov on Windows). */
export function contentTypeOf(file: Pick<File, 'name' | 'type'>): string {
  if (file.type !== '') {
    return file.type;
  }
  const ext = /\.[^.]+$/.exec(file.name.toLowerCase())?.[0] ?? '';
  return TYPES[ext] ?? 'application/octet-stream';
}

const keyOf = (file: Pick<File, 'name' | 'size' | 'lastModified'>, kind: UploadKind): string =>
  `shipreel.upload.${kind}.${file.name}:${String(file.size)}:${String(file.lastModified)}`;

function safely<T>(run: () => T): T | undefined {
  try {
    return run();
  } catch {
    // Storage blocked (private window): the upload still works, it just cannot resume after a reload.
    return undefined;
  }
}

async function errorOf(response: Response): Promise<string> {
  const data = (await response.json().catch(() => ({}))) as { error?: string };
  return data.error ?? response.statusText;
}

/** Uploads (or resumes) one file and returns its chip once the server has validated it. */
export async function uploadFile(
  file: File,
  kind: UploadKind,
  deps: UploadClientDeps = {},
): Promise<UploadChip> {
  const send = deps.fetch ?? fetch;
  const key = keyOf(file, kind);
  const remembered = safely(() => deps.storage?.getItem(key)) ?? null;
  let session: SignedUpload | undefined;
  if (remembered !== null) {
    const response = await send(`/api/uploads/signed/${encodeURIComponent(remembered)}`);
    if (response.ok) {
      session = (await response.json()) as SignedUpload;
    } else {
      safely(() => {
        deps.storage?.removeItem(key);
      });
    }
  }
  if (session === undefined) {
    const response = await send('/api/uploads/signed', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        kind,
        name: file.name,
        contentType: contentTypeOf(file),
        bytes: file.size,
      }),
    });
    if (!response.ok) {
      throw new Error(await errorOf(response));
    }
    session = (await response.json()) as SignedUpload;
    const id = session.id;
    safely(() => {
      deps.storage?.setItem(key, id);
    });
  }
  const { id, partSize } = session;
  const sizeOf = (n: number): number => Math.min(partSize, file.size - (n - 1) * partSize);
  let sent = session.done.reduce((sum, n) => sum + sizeOf(n), 0);
  deps.onProgress?.(sent, file.size);
  for (const part of session.parts) {
    const start = (part.partNumber - 1) * partSize;
    const body = file.slice(start, start + partSize);
    let response: Response | undefined;
    try {
      response = await send(part.url, { method: 'PUT', body });
    } catch {
      response = undefined;
    }
    if (response?.ok !== true) {
      throw new UploadInterrupted(`${file.name} stopped uploading.`, sent, file.size);
    }
    sent += body.size;
    deps.onProgress?.(sent, file.size);
  }
  const response = await send(`/api/uploads/signed/${encodeURIComponent(id)}/complete`, {
    method: 'POST',
  });
  if (response.status === 409) {
    throw new UploadInterrupted(await errorOf(response), sent, file.size);
  }
  safely(() => {
    deps.storage?.removeItem(key);
  });
  if (!response.ok) {
    throw new Error(await errorOf(response));
  }
  return ((await response.json()) as { chip: UploadChip }).chip;
}

/** localStorage when the browser allows it (a private window may not). */
export function browserStorage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}
