/**
 * File Browser & Image Paste Sheet (`terminal.file-browser` slot).
 *
 * Implements directory browse, 16 KiB chunked upload (`/v1/files/upload/{start,chunk,finish}`),
 * download preview, and one-tap image paste (`/v1/files/paste-image`).
 */

import {
  base64ToText,
  formatBytes,
  makeButton,
  makeEl,
  makeInput,
  makePanelHeader,
  uint8ToBase64,
} from "./shared.mjs";

export const WIRE_CHUNK_BYTES = 16_384;
export const DEFAULT_FILES_ROOT = "uploads";

export function createFilesPanel(ctx) {
  const root = makeEl("div", "zt-panel");
  root.id = "files-panel";

  const refreshBtn = makeButton("Refresh", "zt-btn zt-btn-compact", "refresh-files-btn", () => {
    void ctx.listFiles(pathInput.value.trim() || DEFAULT_FILES_ROOT);
  });
  root.append(makePanelHeader("File Browser & Image Paste", refreshBtn));

  const pathRow = makeEl("div", "zt-row");
  const pathInput = makeInput("text", "zt-input zt-input-mono", "Relative path (e.g. uploads)", "files-path-input", DEFAULT_FILES_ROOT);
  const goBtn = makeButton("Browse", "zt-btn", "files-browse-btn", () => {
    void ctx.listFiles(pathInput.value.trim() || DEFAULT_FILES_ROOT);
  });
  const upBtn = makeButton("Up", "zt-btn zt-btn-compact", "files-up-btn", () => {
    const parts = (pathInput.value.trim() || DEFAULT_FILES_ROOT).split("/").filter((p) => p && p !== ".");
    if (parts.length > 1) {
      parts.pop();
    }
    const next = parts.length > 0 ? parts.join("/") : DEFAULT_FILES_ROOT;
    pathInput.value = next;
    void ctx.listFiles(next);
  });
  pathRow.append(pathInput, goBtn, upBtn);

  // 16 KiB chunked upload & one-tap image paste controls
  const uploadRow = makeEl("div", "zt-row zt-row-wrap");
  const filePicker = makeEl("input", "zt-file-input");
  filePicker.type = "file";
  filePicker.id = "files-upload-input";
  const uploadBtn = makeButton("Upload 16KiB", "zt-btn zt-btn-primary zt-btn-compact", "files-upload-btn", () => {
    const file = filePicker.files?.[0];
    if (!file) {
      ctx.setBanner("Select a file first.", true);
      return;
    }
    void runChunkedUpload(file);
  });
  const pasteBtn = makeButton("Paste Image", "zt-btn zt-btn-compact", "files-paste-img-btn", () => {
    const file = filePicker.files?.[0];
    if (!file) {
      ctx.setBanner("Select an image file first.", true);
      return;
    }
    void runPasteImage(file);
  });
  uploadRow.append(filePicker, uploadBtn, pasteBtn);

  const progressEl = makeEl("div", "zt-meta zt-mono", "chunk=16384B window=8 idle");
  progressEl.id = "files-upload-progress";

  const listEl = makeEl("div", "zt-list");
  listEl.id = "files-list";

  const previewEl = makeEl("pre", "zt-terminal-screen zt-hidden", "");
  previewEl.id = "files-preview-box";

  root.append(pathRow, uploadRow, progressEl, listEl, previewEl);

  async function runChunkedUpload(file) {
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      const totalChunks = Math.max(1, Math.ceil(bytes.length / WIRE_CHUNK_BYTES));
      const baseDir = pathInput.value.trim() && pathInput.value.trim() !== "."
        ? pathInput.value.trim().replace(/\/+$/, "")
        : DEFAULT_FILES_ROOT;
      const relPath = `${baseDir}/${file.name}`;
      const startRes = await ctx.api("/v1/files/upload/start", {
        method: "POST",
        body: { path: relPath, totalBytes: bytes.length, totalChunks },
      });
      const uploadId = startRes.uploadId ?? startRes.transferId ?? file.name;
      for (let i = 0; i < totalChunks; i += 1) {
        const start = i * WIRE_CHUNK_BYTES;
        const slice = bytes.subarray(start, Math.min(start + WIRE_CHUNK_BYTES, bytes.length));
        await ctx.api("/v1/files/upload/chunk", {
          method: "POST",
          body: {
            uploadId,
            chunkIndex: i,
            contentBase64: uint8ToBase64(slice),
          },
        });
        progressEl.textContent = `uploading ${i + 1}/${totalChunks} (${formatBytes(Math.min(start + WIRE_CHUNK_BYTES, bytes.length))}/${formatBytes(bytes.length)})`;
      }
      await ctx.api("/v1/files/upload/finish", {
        method: "POST",
        body: { uploadId },
      });
      progressEl.textContent = `uploaded ${relPath} (${totalChunks} chunk(s), ${formatBytes(bytes.length)})`;
      await ctx.listFiles(pathInput.value.trim() || DEFAULT_FILES_ROOT);
      ctx.setBanner(`Uploaded ${relPath}.`, false);
    } catch (err) {
      progressEl.textContent = `upload failed: ${err instanceof Error ? err.message : String(err)}`;
      ctx.setBanner(progressEl.textContent, true);
    }
  }

  async function runPasteImage(file) {
    try {
      const buf = await file.arrayBuffer();
      const b64 = uint8ToBase64(new Uint8Array(buf));
      await ctx.api("/v1/files/paste-image", {
        method: "POST",
        body: {
          sessionName: ctx.state.selectedSession,
          filename: file.name,
          contentBase64: b64,
        },
      });
      progressEl.textContent = `pasted image ${file.name} (${formatBytes(file.size)})`;
      ctx.setBanner(`Image "${file.name}" pasted to session.`, false);
    } catch (err) {
      ctx.setBanner(`Paste image failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  function render() {
    if (ctx.state.filesPath && pathInput.value !== ctx.state.filesPath) {
      pathInput.value = ctx.state.filesPath;
    }
    const items = ctx.state.fileEntries.map((entry) => {
      const name = String(entry.name ?? entry.path ?? "");
      const isDir = Boolean(entry.isDir ?? entry.kind === "dir");
      const fullPath = String(entry.path ?? name);
      const row = makeButton("", "zt-list-row", "", () => {
        if (isDir) {
          pathInput.value = fullPath;
          void ctx.listFiles(fullPath);
          return;
        }
        void ctx.downloadFilePreview(fullPath).then((res) => {
          previewEl.classList.remove("zt-hidden");
          previewEl.textContent = res.text ?? base64ToText(res.contentBase64);
        });
      });
      row.append(
        makeEl("span", "zt-mono", isDir ? `${name}/` : name),
        makeEl("span", "zt-micro zt-mono", isDir ? "dir" : formatBytes(entry.size ?? 0)),
      );
      return row;
    });
    listEl.replaceChildren(
      ...(items.length > 0 ? items : [makeEl("div", "zt-meta", "Directory empty or not yet fetched.")]),
    );
  }

  return Object.freeze({ element: root, render });
}
