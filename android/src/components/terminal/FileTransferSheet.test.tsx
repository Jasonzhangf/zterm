// @vitest-environment jsdom
import { cleanup, fireEvent, render as testingRender, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FILE_HUB_T2S_PHYSICAL_ROOT } from "@zterm/shared";
import { FileTransferSheet as ProductionFileTransferSheet } from "./FileTransferSheet";
import { StoragePermissionPlugin } from "../../plugins/StoragePermissionPlugin";
import { createFileTransferSessionRuntime } from "../../lib/file-transfer-session-runtime";
import { createFileTransferDownloadStore } from "../../lib/file-transfer-native-store-port";
import { LAST_HUB_TARGET_STORAGE_KEY } from "../../lib/quick-hub-client";
import type { ReactElement } from "react";

const FileTransferSheet = ProductionFileTransferSheet as any;

vi.mock("../../plugins/StoragePermissionPlugin", () => ({
  isAndroidNativeDownloadSupported: vi.fn(() => false),
  StoragePermissionPlugin: {
    check: vi.fn().mockResolvedValue({ granted: true, mode: "manage-external-storage" }),
    request: vi.fn().mockResolvedValue({ granted: true, mode: "manage-external-storage" }),
    readdir: vi.fn().mockResolvedValue({ files: [] }),
    stat: vi.fn().mockResolvedValue({ size: 0, modified: 0, uri: "", type: "directory" }),
    mkdir: vi.fn().mockResolvedValue(undefined),
    writeFile: vi.fn().mockResolvedValue(undefined),
    writeFileChunks: vi.fn().mockResolvedValue({ bytesWritten: 0 }),
    publishFile: vi.fn().mockResolvedValue({ bytesPublished: 0 }),
    copyFile: vi.fn().mockResolvedValue({ bytesWritten: 0 }),
    createStableFileSnapshot: vi.fn().mockResolvedValue({ path: "", size: 0, modified: 0 }),
    deleteFile: vi.fn().mockResolvedValue(undefined),
    openFile: vi.fn().mockResolvedValue(undefined),
    saveToDownloads: vi.fn().mockResolvedValue({ path: "/Download/ZTerm/report.pdf" }),
    readFileChunk: vi.fn().mockResolvedValue({ data: "", bytesRead: 0, eof: true }),
    readFile: vi.fn().mockResolvedValue({ data: "" }),
  },
}));

function render(element: ReactElement<any>) {
  let defaultRuntime: ReturnType<typeof createFileTransferSessionRuntime> | undefined;
  const props = element.props;
  const runtime = props.fileTransferRuntime ?? (defaultRuntime ??= createFileTransferSessionRuntime({
    downloadStore: createFileTransferDownloadStore(StoragePermissionPlugin),
  }));
  const listeners = new Set<(msg: any) => void>();
  const subscribe = (handler: (msg: any) => void) => {
    listeners.add(handler);
    return () => listeners.delete(handler);
  };
  const emit = (message: any) => {
    void runtime.applyMessage(message).then(() => runtime.emitStateChange());
    for (const h of listeners) h(message);
  };
  const rendered = testingRender(
    <FileTransferSheet
      {...props}
      fileTransferRuntime={runtime}
      onFileTransferMessage={props.onFileTransferMessage ?? subscribe}
      onFileTransferStateChange={(handler: () => void) => runtime.subscribe(handler)}
    />,
  );
  return { ...rendered, emit };
}

function encodeBase64(text: string): string {
  return btoa(text);
}

describe("FileTransferSheet (Pure Remote File Browser)", () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    delete (window as Window & { ZTermHarmonyFileBridge?: unknown }).ZTermHarmonyFileBridge;
    vi.clearAllMocks();
  });

  it("renders ONLY the remote directory view with host switcher, hub dir shortcut, and upload button", async () => {
    const sendJson = vi.fn();
    const onSwitchHost = vi.fn();
    const { emit } = render(
      <FileTransferSheet
        open
        remoteCwd="/Users/dev"
        terminalShellSkin="blue"
        hosts={[
          { id: "h1", name: "MacStudio", bridgeHost: "100.77.11.2", bridgePort: 3333, sessionName: "main", authToken: "t", lastConnected: 0, createdAt: 0, authType: "password", tags: [], pinned: false },
          { id: "h2", name: "coder2", bridgeHost: "100.77.11.3", bridgePort: 3333, sessionName: "main", authToken: "t", lastConnected: 0, createdAt: 0, authType: "password", tags: [], pinned: false },
        ]}
        activeHostId="h1"
        onSwitchHost={onSwitchHost}
        onClose={vi.fn()}
        sendJson={sendJson}
      />,
    );

    expect(screen.getByTestId("file-transfer-overlay").getAttribute("data-terminal-shell-skin")).toBe("blue");
    expect(screen.queryByText(/本地:/)).toBeNull();
    expect(StoragePermissionPlugin.readdir).not.toHaveBeenCalled();

    const listReq = sendJson.mock.calls[0][0];
    expect(listReq.type).toBe("file-list-request");
    emit({
      type: "file-list-response",
      payload: {
        requestId: listReq.payload.requestId,
        path: "/Users/dev",
        parentPath: "/Users",
        entries: [
          { name: "docs", type: "directory", size: 0, modified: 10 },
          { name: "report.pdf", type: "file", size: 1200, modified: 20 },
        ],
      },
    });

    await waitFor(() => {
      expect(screen.getByText("docs")).toBeTruthy();
      expect(screen.getByText("report.pdf")).toBeTruthy();
    });

    fireEvent.change(screen.getByTestId("file-transfer-host-select"), { target: { value: "h2" } });
    expect(onSwitchHost).toHaveBeenCalledWith(expect.objectContaining({ id: "h2", name: "coder2" }));

    fireEvent.click(screen.getByTestId("file-transfer-hub-dir-btn"));
    expect(sendJson.mock.calls.at(-1)?.[0]).toMatchObject({
      type: "file-list-request",
      payload: { path: `${FILE_HUB_T2S_PHYSICAL_ROOT}/share` },
    });
  });

  it("downloads silently with non-blocking open/share toast and pushes remote file directly via daemon", async () => {
    const saveFileBase64 = vi.fn(() => JSON.stringify({
      ok: true,
      path: "/files/downloads/report (2).pdf",
      fileName: "report (2).pdf",
    }));
    const openOrShareFile = vi.fn(() => JSON.stringify({ ok: true }));
    (window as Window & { ZTermHarmonyFileBridge?: unknown }).ZTermHarmonyFileBridge = {
      saveFileBase64,
      openOrShareFile,
    };

    const sendJson = vi.fn();
    let emitRef: ((msg: any) => void) | null = null;
    const { emit } = render(
      <FileTransferSheet
        open
        remoteCwd="/Users/dev"
        hosts={[
          { id: "h1", name: "MacStudio", bridgeHost: "100.77.11.2", bridgePort: 3333, sessionName: "main", authToken: "t", lastConnected: 0, createdAt: 0, authType: "password", tags: [], pinned: false },
        ]}
        onClose={vi.fn()}
        sendJson={(msg: any) => {
          sendJson(msg);
          const reqId = msg?.payload?.requestId;
          if (msg.type === "file-list-request") {
            queueMicrotask(() => emitRef?.({
              type: "file-list-response",
              payload: {
                requestId: reqId,
                path: "/Users/dev",
                parentPath: "/Users",
                entries: [{ name: "report.pdf", type: "file", size: 5, modified: 20 }],
              },
            }));
          } else if (msg.type === "file-download-request") {
            queueMicrotask(() => {
              emitRef?.({
                type: "file-download-chunk",
                payload: { requestId: reqId, chunkIndex: 0, totalChunks: 1, fileName: "report.pdf", dataBase64: encodeBase64("hello") },
              });
              emitRef?.({
                type: "file-download-complete",
                payload: { requestId: reqId, fileName: "report.pdf", totalBytes: 5 },
              });
            });
          } else if (msg.type === "file-hub-push-remote-request") {
            queueMicrotask(() => emitRef?.({
              type: "file-hub-push-remote-response",
              payload: { requestId: reqId, ok: true, item: { itemId: "hub-1" } },
            }));
          }
        }}
      />,
    );
    emitRef = emit;

    await waitFor(() => expect(screen.getByText("report.pdf")).toBeTruthy());

    // Silent download -> does NOT auto-open until user clicks toast action.
    fireEvent.click(screen.getByTestId("file-transfer-download-report.pdf"));
    await waitFor(() => {
      expect(screen.getByTestId("file-transfer-toast").textContent).toContain("report (2).pdf");
    });
    expect(saveFileBase64).toHaveBeenCalledTimes(1);
    expect(openOrShareFile).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("file-transfer-toast-open"));
    await waitFor(() => {
      expect(openOrShareFile).toHaveBeenCalledWith("/files/downloads/report (2).pdf", "application/pdf", "open");
    });
    fireEvent.click(screen.getByTestId("file-transfer-toast-share"));
    await waitFor(() => {
      expect(openOrShareFile).toHaveBeenCalledWith("/files/downloads/report (2).pdf", "application/pdf", "share");
    });

    // Daemon-side「转存中转站」pops target capsule bar and sends file-hub-push-remote-request.
    fireEvent.click(screen.getByTestId("file-transfer-push-hub-report.pdf"));
    expect(screen.getByTestId("file-transfer-push-hub-bar")).toBeTruthy();
    fireEvent.click(screen.getByTestId("hub-target-capsule-MacStudio"));

    await waitFor(() => {
      const pushMsg = sendJson.mock.calls.find((c) => c[0]?.type === "file-hub-push-remote-request")?.[0];
      expect(pushMsg).toMatchObject({
        type: "file-hub-push-remote-request",
        payload: {
          path: "/Users/dev/report.pdf",
          targets: ["MacStudio"],
        },
      });
    });
    expect(window.localStorage.getItem(LAST_HUB_TARGET_STORAGE_KEY)).toBe("MacStudio");
  });

  it("uploads via OS file picker with avoidOverwrite=true", async () => {
    const sendJson = vi.fn();
    let emitRef: ((msg: any) => void) | null = null;
    const { emit } = render(
      <FileTransferSheet
        open
        remoteCwd="/Users/dev"
        onClose={vi.fn()}
        sendJson={(msg: any) => {
          sendJson(msg);
          const reqId = msg?.payload?.requestId;
          if (msg.type === "file-list-request") {
            queueMicrotask(() => emitRef?.({
              type: "file-list-response",
              payload: { requestId: reqId, path: "/Users/dev", parentPath: "/Users", entries: [] },
            }));
          } else if (msg.type === "file-upload-end") {
            queueMicrotask(() => emitRef?.({
              type: "file-upload-complete",
              payload: { requestId: reqId, filePath: "/Users/dev/notes.txt", bytes: 4 },
            }));
          }
        }}
      />,
    );
    emitRef = emit;

    await waitFor(() => expect(screen.getByText("空目录")).toBeTruthy());
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(["test"], "notes.txt", { type: "text/plain" });
    Object.defineProperty(file, "slice", {
      value: () => ({ arrayBuffer: async () => new TextEncoder().encode("test").buffer }),
    });
    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => {
      const startMsg = sendJson.mock.calls.find((c) => c[0]?.type === "file-upload-start")?.[0];
      expect(startMsg?.payload).toMatchObject({
        targetDir: "/Users/dev",
        fileName: "notes.txt",
        avoidOverwrite: true,
      });
    });
  });

  it("still shows explicit unavailable notice when transport is missing", () => {
    render(
      <FileTransferSheet
        open
        remoteCwd="/Users/dev"
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId("file-transfer-unavailable")).toBeTruthy();
  });

  it("shows explicit remote list error without fabricating empty dir", async () => {
    const sendJson = vi.fn();
    const { emit } = render(
      <FileTransferSheet
        open
        remoteCwd="/nope"
        onClose={vi.fn()}
        sendJson={sendJson}
      />,
    );
    emit({
      type: "file-list-error",
      payload: { requestId: sendJson.mock.calls[0][0].payload.requestId, path: "/nope", error: "Permission denied" },
    });
    await waitFor(() => {
      expect(screen.getByTestId("file-transfer-remote-error").textContent).toContain("Permission denied");
    });
  });

  it("downloads folders recursively preserving structure", async () => {
    const savedCalls: Array<{ fileName: string; b64: string }> = [];
    (window as Window & { ZTermHarmonyFileBridge?: unknown }).ZTermHarmonyFileBridge = {
      saveFileBase64: (fileName: string, b64: string) => {
        savedCalls.push({ fileName, b64 });
        return JSON.stringify({ ok: true, path: `/files/downloads/${fileName}`, fileName });
      },
      openOrShareFile: () => JSON.stringify({ ok: true }),
    };
    const sendJson = vi.fn();
    let emitRef: ((msg: any) => void) | null = null;
    const { emit } = render(
      <FileTransferSheet
        open
        remoteCwd="/Users/dev"
        onClose={vi.fn()}
        sendJson={(msg: any) => {
          sendJson(msg);
          const reqId = msg?.payload?.requestId;
          if (msg.type === "file-list-request") {
            const p = msg.payload.path;
            queueMicrotask(() => emitRef?.({
              type: "file-list-response",
              payload: {
                requestId: reqId,
                path: p,
                parentPath: "/Users",
                entries: p === "/Users/dev"
                  ? [{ name: "proj", type: "directory", size: 0, modified: 1 }]
                  : p === "/Users/dev/proj"
                    ? [{ name: "sub", type: "directory", size: 0, modified: 1 }, { name: "a.txt", type: "file", size: 1, modified: 1 }]
                    : [{ name: "b.txt", type: "file", size: 1, modified: 1 }],
              },
            }));
          } else if (msg.type === "file-download-request") {
            queueMicrotask(() => {
              emitRef?.({
                type: "file-download-chunk",
                payload: { requestId: reqId, chunkIndex: 0, totalChunks: 1, fileName: msg.payload.fileName, dataBase64: encodeBase64("x") },
              });
              emitRef?.({
                type: "file-download-complete",
                payload: { requestId: reqId, fileName: msg.payload.fileName, totalBytes: 1 },
              });
            });
          }
        }}
      />,
    );
    emitRef = emit;

    await waitFor(() => expect(screen.getByText("proj")).toBeTruthy());
    fireEvent.click(screen.getByTestId("file-transfer-download-proj"));

    await waitFor(() => {
      expect(screen.getByTestId("file-transfer-toast").textContent).toContain("共 2 个文件");
    });
    expect(savedCalls.map((c) => c.fileName)).toEqual(["a.txt", "b.txt"]);
  });
});
