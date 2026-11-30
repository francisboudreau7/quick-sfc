/**
 * Files on disk: the File System Access API where the browser has it (Edge / Chrome: open, save
 * in place, watch), else a file input to open and a download to save.
 */

// File System Access API: minimal types, not in every lib.dom.
interface Writable {
  write(data: string): Promise<void>;
  close(): Promise<void>;
}
export interface FileHandle {
  kind: "file";
  name: string;
  getFile(): Promise<File>;
  createWritable?: () => Promise<Writable>;
}
type OpenFilePicker = (options?: unknown) => Promise<FileHandle[]>;
type SaveFilePicker = (options?: unknown) => Promise<FileHandle>;

export const fsWindow = window as unknown as { showOpenFilePicker?: OpenFilePicker; showSaveFilePicker?: SaveFilePicker };
export const canPickOpen = typeof fsWindow.showOpenFilePicker === "function";
/** Checked at each save (the API can be missing or removed, e.g. by a test). */
export const canPickSave = (): boolean => typeof fsWindow.showSaveFilePicker === "function";
export const PICKER_TYPES = [{ description: "qSFC chart", accept: { "text/plain": [".qsfc"] } }];
export const L5X_TYPES = [{ description: "Studio 5000 L5X", accept: { "application/xml": [".L5X"] } }];

export async function writeHandle(handle: FileHandle, text: string): Promise<void> {
  if (!handle.createWritable) throw new Error("this file can't be written");
  const w = await handle.createWritable();
  await w.write(text);
  await w.close();
}

/** Saves `text` as a download (the fallback when the file can't be written in place). */
export function download(fileName: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.style.display = "none";
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Asks for an L5X file: the browser's picker, else the file `input` (its change handler takes
 * over). Calls `open` with the picked file; nothing when the user cancels.
 */
export async function pickL5X(input: HTMLInputElement, open: (file: File) => Promise<void>): Promise<void> {
  if (canPickOpen) {
    try {
      const [handle] = await fsWindow.showOpenFilePicker!({ types: L5X_TYPES, excludeAcceptAllOption: false, multiple: false });
      if (handle) await open(await handle.getFile());
      return;
    } catch (e) {
      if ((e as DOMException).name === "AbortError") return;
      // SecurityError and friends: plain input
    }
  }
  input.value = "";
  input.click();
}

/** Saves an L5X: the browser's picker, else a download. Resolves the name saved, or undefined when cancelled. */
export async function saveL5X(name: string, text: string): Promise<{ name: string; downloaded: boolean } | undefined> {
  if (canPickSave()) {
    try {
      const handle = await fsWindow.showSaveFilePicker!({ suggestedName: name, types: L5X_TYPES });
      await writeHandle(handle, text);
      return { name: handle.name, downloaded: false };
    } catch (e) {
      if ((e as DOMException).name === "AbortError") return undefined;
      // writing refused or not available: download instead
    }
  }
  download(name, text, "application/xml");
  return { name, downloaded: true };
}
