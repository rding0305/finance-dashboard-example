/**
 * Save a file the API streams (the JSON export and the encrypted backup). Fetched rather than
 * linked, so a signed-out session or a failed download shows a message instead of saving an
 * error page as the file. Returns the saved file's name.
 */
import { ApiError, reportUnauthorized } from './api';

export async function downloadFile(path: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(path, { credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, "Can't reach the app. Check your connection and try again.");
  }
  if (res.status === 401) {
    reportUnauthorized();
    throw new ApiError(401, 'Sign in to continue.');
  }
  if (!res.ok) throw new ApiError(res.status, 'The download failed. Try again.');

  let blob: Blob;
  try {
    blob = await res.blob();
  } catch {
    // The server aborts the stream when something goes wrong part-way.
    throw new ApiError(res.status, 'The download stopped part-way. Try again.');
  }
  const name =
    /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'download';
  saveBlob(blob, name);
  return name;
}

/** Hand the browser a file to save (a download made here, like a CSV, or one fetched above). */
export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  // Give the browser a moment to start saving before the object URL goes away.
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 10_000);
}
