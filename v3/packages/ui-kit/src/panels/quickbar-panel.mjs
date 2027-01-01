/**
 * Bottom Fixed QuickBar + Floating Quick-Input Snippet Ball panel.
 *
 * Strictly flat neutral chrome (zero shadows/glows) honoring `~/.agents/DESIGN.md`.
 * Sends allowlisted control keys to `POST /v1/sessions/<name>/keys`.
 */

import { makeButton, makeEl, makeInput, makePanelHeader } from "./shared.mjs";

const QUICKBAR_KEYS = Object.freeze([
  ["Esc", "Escape"],
  ["Tab", "Tab"],
  ["↑", "Up"],
  ["↓", "Down"],
  ["←", "Left"],
  ["→", "Right"],
  ["^C", "C-c"],
  ["^D", "C-d"],
  ["^V", "C-v"],
]);

export function createQuickbarPanel(ctx) {
  const bar = makeEl("div", "zt-quickbar");
  bar.id = "terminal-quickbar";
  bar.setAttribute("role", "toolbar");

  let ctrlArmed = false;
  let altArmed = false;

  const ctrlBtn = makeButton("Ctrl", "zt-btn zt-btn-compact zt-btn-toggle", "qb-ctrl-btn", () => {
    ctrlArmed = !ctrlArmed;
    ctrlBtn.setAttribute("aria-pressed", String(ctrlArmed));
  });
  const altBtn = makeButton("Alt", "zt-btn zt-btn-compact zt-btn-toggle", "qb-alt-btn", () => {
    altArmed = !altArmed;
    altBtn.setAttribute("aria-pressed", String(altArmed));
  });

  bar.append(ctrlBtn, altBtn);
  for (const [label, keyCode] of QUICKBAR_KEYS) {
    const btn = makeButton(label, "zt-btn zt-btn-compact", `qb-key-${keyCode.toLowerCase()}`, () => {
      void ctx.sendQuickKey(keyCode);
      ctrlArmed = false;
      altArmed = false;
      ctrlBtn.setAttribute("aria-pressed", "false");
      altBtn.setAttribute("aria-pressed", "false");
    });
    bar.append(btn);
  }
  const pasteImgBtn = makeButton("Img", "zt-btn zt-btn-compact", "qb-paste-img-btn", () => {
    ctx.activateSlot("terminal.file-browser");
  });
  const focusCmdBtn = makeButton("Cmd", "zt-btn zt-btn-compact", "qb-cmd-btn", () => {
    ctx.focusCommandInput();
  });
  bar.append(pasteImgBtn, focusCmdBtn);

  // Floating quick-input ball + snippets drawer
  const ballBtn = makeButton("Snip", "zt-float-ball", "quick-input-ball", () => {
    ctx.state.snippetDrawerOpen = !ctx.state.snippetDrawerOpen;
    render();
  });
  ballBtn.setAttribute("aria-label", "Open saved quick snippets");

  const drawer = makeEl("div", "zt-panel zt-snippet-drawer zt-hidden");
  drawer.id = "quick-snippets-drawer";
  const closeBtn = makeButton("Close", "zt-btn zt-btn-compact", "close-snippets-btn", () => {
    ctx.state.snippetDrawerOpen = false;
    render();
  });
  drawer.append(makePanelHeader("Quick Snippets", closeBtn));

  const addRow = makeEl("div", "zt-row");
  const snippetInput = makeInput("text", "zt-input zt-input-mono", "Add snippet text…", "snippet-add-input");
  const addBtn = makeButton("Add", "zt-btn zt-btn-primary zt-btn-compact", "snippet-add-btn", () => {
    const text = snippetInput.value.trim();
    if (!text) {
      return;
    }
    ctx.addSnippet(text);
    snippetInput.value = "";
  });
  addRow.append(snippetInput, addBtn);
  const listEl = makeEl("div", "zt-list");
  listEl.id = "snippets-list";
  drawer.append(addRow, listEl);

  const wrapper = makeEl("div", "zt-quickbar-shell");
  wrapper.append(drawer, ballBtn, bar);

  function render() {
    const inWorkspace = ctx.state.activeView === "workspace";
    ballBtn.classList.toggle("zt-hidden", !inWorkspace);
    if (!inWorkspace) {
      ctx.state.snippetDrawerOpen = false;
    }
    drawer.classList.toggle("zt-hidden", !inWorkspace || !ctx.state.snippetDrawerOpen);
    const items = ctx.state.snippets.map((snip, idx) => {
      const row = makeEl("div", "zt-host-row");
      const injectBtn = makeButton(snip.text, "zt-list-row zt-mono zt-host-select", "", () => {
        ctx.state.snippetDrawerOpen = false;
        void ctx.sendCommand(snip.text);
        render();
      });
      const ctrls = makeEl("div", "zt-row");
      ctrls.append(
        makeButton("↑", "zt-btn zt-btn-compact", "", () => ctx.moveSnippet(idx, -1)),
        makeButton("↓", "zt-btn zt-btn-compact", "", () => ctx.moveSnippet(idx, 1)),
        makeButton("Edit", "zt-btn zt-btn-compact", "", () => {
          snippetInput.value = snip.text;
          ctx.deleteSnippet(snip.id);
        }),
        makeButton("Del", "zt-btn zt-btn-compact", "", () => ctx.deleteSnippet(snip.id)),
      );
      row.append(injectBtn, ctrls);
      return row;
    });
    listEl.replaceChildren(
      ...(items.length > 0 ? items : [makeEl("div", "zt-meta", "No saved snippets yet.")]),
    );
  }

  return Object.freeze({ element: wrapper, render });
}
