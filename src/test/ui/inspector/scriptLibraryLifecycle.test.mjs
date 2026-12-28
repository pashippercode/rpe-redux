/**
 * Standalone local script lifecycle: rename/delete store transitions, registry
 * recovery, strict local permission projection, tree/header management UI,
 * secondary-language name fallback, and built-in read-only editor protection.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import React from "react";
import { registerBuiltinScripts } from "../../../core/scripts/builtinScripts.ts";
import { scriptRegistry } from "../../../core/scripts/scriptRegistry.ts";
import { shortcutRegistry } from "../../../core/shortcuts/registry.ts";
import { PREFERENCE_SECTIONS, preferences } from "../../../core/state/preferences.ts";
import { getLanguage, setLanguage, tRaw } from "../../../i18n/index.ts";
import { createInteractiveDom, installTsxLoader } from "../../extensions/ui/tsxDomTestHarness.mjs";

installTsxLoader();

const store =
  await import("../../../frontend/screens/editor/inspector/scripts/scriptLibraryTree.ts");
const itemsModel =
  await import("../../../frontend/screens/editor/inspector/scripts/scriptWorkbenchItems.ts");
const selection =
  await import("../../../frontend/screens/editor/inspector/scripts/scriptWorkbenchSelection.ts");
const macroBridge =
  await import("../../../frontend/screens/editor/inspector/scripts/macroScriptBridge.ts");
const { ExtensionScriptList } =
  await import("../../../frontend/screens/editor/inspector/scripts/ExtensionScriptList.tsx");
const { ScriptI18nEditor } =
  await import("../../../frontend/screens/editor/inspector/scripts/ScriptI18nEditor.tsx");

const FLOW_OFFSET_PREFIX = "rpe-redux:script-flow-group-offsets:v1:";
const uniqueName = (prefix = "lifecycle") =>
  `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

/** Snapshot and restore values/shortcuts preferences and local script projections around each test. */
function withIsolatedLibrary(run) {
  const previousValues = structuredClone(preferences.read(PREFERENCE_SECTIONS.values, null));
  const previousShortcuts = structuredClone(preferences.read(PREFERENCE_SECTIONS.shortcuts, null));
  const previousLanguage = getLanguage();
  const previousSelected = selection.workbenchScriptId();
  return Promise.resolve()
    .then(() => run())
    .finally(() => {
      macroBridge.clearMacroScriptInsertionContext();
      selection.selectWorkbenchScript(previousSelected);
      preferences.write(PREFERENCE_SECTIONS.values, previousValues);
      preferences.write(PREFERENCE_SECTIONS.shortcuts, previousShortcuts);
      store.getScriptLibraryTree();
      setLanguage(previousLanguage);
    });
}

/** Temporarily replace `globalThis.localStorage` and restore its original descriptor afterwards. */
function installLocalStorageStub(stub) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  if (stub === undefined) {
    delete globalThis.localStorage;
  } else {
    Object.defineProperty(globalThis, "localStorage", {
      value: stub,
      configurable: true,
      writable: true,
    });
  }
  return () => {
    if (previous) {
      Object.defineProperty(globalThis, "localStorage", previous);
    } else {
      delete globalThis.localStorage;
    }
  };
}

/** Flush React state and Popconfirm enter/exit timers in interactive DOM tests. */
async function flushPopover(dom, delayMs = 60) {
  await dom.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  });
}

test("scriptLibraryNameIssue excludes self by id and renameScriptLibraryScript updates catalog cleanly", async () => {
  await withIsolatedLibrary(() => {
    setLanguage("zh");
    const folderA = store.createScriptLibraryFolder(uniqueName("FolderA"));
    const folderB = store.createScriptLibraryFolder(uniqueName("FolderB"));
    const first = store.createScriptLibraryScript("Alpha", folderA.id, "zh");
    const second = store.createScriptLibraryScript("Beta", folderA.id, "zh");
    const otherFolder = store.createScriptLibraryScript("Alpha", folderB.id, "zh");

    const tree = store.getScriptLibraryTree();
    assert.equal(store.scriptLibraryNameIssue("folder", folderA.name, "", tree), "duplicate");
    assert.equal(
      store.scriptLibraryNameIssue("folder", folderA.name, "", tree, folderA.id),
      null,
      "excluding the folder itself permits keeping or recasing its name",
    );
    assert.equal(store.scriptLibraryNameIssue("script", "alpha", folderA.id, tree), "duplicate");
    assert.equal(store.scriptLibraryNameIssue("script", "ALPHA", folderA.id, tree, first.id), null);
    assert.equal(
      store.scriptLibraryNameIssue("script", "beta", folderA.id, tree, first.id),
      "duplicate",
    );
    assert.equal(
      store.scriptLibraryNameIssue("script", "   ", folderA.id, tree, first.id),
      "empty",
    );

    store.updateScriptLibraryScriptProgram(first.id, {
      steps: [{ op: "notice", message: "保留步骤" }],
      source: "export function run() {}",
      parameters: { parameters: { count: { kind: "number" } } },
      defaultShortcuts: [{ key: "F6" }],
      shortcutScope: "editor",
      translations: {
        zh: { "meta.name": "Alpha", "meta.description": "中文说明" },
        en: { "meta.name": "English Alpha" },
      },
    });
    const recased = store.renameScriptLibraryScript(first.id, "ALPHA");
    assert.equal(recased.name, "ALPHA");
    assert.equal(recased.translations.zh["meta.name"], "ALPHA");
    assert.equal(
      recased.translations.en["meta.name"],
      "English Alpha",
      "renaming source name preserves secondary language overrides",
    );
    assert.equal(recased.description, "中文说明");
    assert.equal(recased.steps.length, 1);
    assert.equal(recased.source, "export function run() {}");
    assert.equal(recased.parameters.parameters.count.kind, "number");
    assert.equal(recased.defaultShortcuts[0].key, "F6");
    assert.equal(recased.shortcutScope, "editor");

    const same = store.renameScriptLibraryScript(first.id, "  ALPHA  ");
    assert.equal(same, recased, "unchanged name skips unnecessary writes");

    const renamed = store.renameScriptLibraryScript(first.id, "Gamma");
    assert.equal(renamed.name, "Gamma");
    assert.equal(renamed.folderId, folderA.id);
    const snapshot = scriptRegistry.list().find((entry) => entry.id === first.id);
    assert.ok(snapshot);
    assert.equal(tRaw(snapshot.label), "Gamma");

    assert.throws(
      () => store.renameScriptLibraryScript(first.id, "  "),
      /Script name is required/u,
    );
    assert.throws(
      () => store.renameScriptLibraryScript(first.id, "beta"),
      /already exists in the folder/u,
    );
    assert.throws(
      () => store.renameScriptLibraryScript("script-missing", "Delta"),
      /was not found/u,
    );
    // Same name in another folder remains allowed.
    const sameInOther = store.renameScriptLibraryScript(otherFolder.id, "Gamma");
    assert.equal(sameInOther.name, "Gamma");
    assert.equal(second.name, "Beta");
  });
});

test("deleteScriptLibraryScript removes tree entry, unregisters shortcut, and clears canvas offsets", async () => {
  await withIsolatedLibrary(() => {
    const backing = new Map();
    const restoreStorage = installLocalStorageStub({
      getItem: (key) => backing.get(key) ?? null,
      setItem: (key, value) => backing.set(key, String(value)),
      removeItem: (key) => backing.delete(key),
    });
    try {
      const target = store.createScriptLibraryScript(uniqueName("DeleteMe"), "");
      const keeper = store.createScriptLibraryScript(uniqueName("KeepMe"), "");
      store.updateScriptLibraryScriptProgram(target.id, {
        steps: [{ op: "notice", message: "bye" }],
        defaultShortcuts: [{ key: "F7" }],
      });
      const beforeValues = preferences.read(PREFERENCE_SECTIONS.values, null) ?? {};
      preferences.write(PREFERENCE_SECTIONS.values, {
        ...beforeValues,
        "scripts.expandedFolders": ["local-root"],
      });
      backing.set(`${FLOW_OFFSET_PREFIX}${target.id}`, JSON.stringify({ root: { x: 10, y: 20 } }));
      backing.set(`${FLOW_OFFSET_PREFIX}${keeper.id}`, JSON.stringify({ root: { x: 5, y: 6 } }));

      const snapshot = scriptRegistry.list().find((entry) => entry.id === target.id);
      assert.ok(snapshot);
      assert.ok(shortcutRegistry.definition(snapshot.shortcutId));

      assert.equal(store.deleteScriptLibraryScript("nonexistent-script"), false);
      assert.equal(store.deleteScriptLibraryScript(target.id), true);
      assert.equal(store.deleteScriptLibraryScript(target.id), false);

      assert.equal(
        store.getScriptLibraryTree().scripts.some((script) => script.id === target.id),
        false,
      );
      assert.equal(
        store.getScriptLibraryTree().scripts.some((script) => script.id === keeper.id),
        true,
      );
      assert.equal(
        scriptRegistry.list().some((entry) => entry.id === target.id),
        false,
        "deleted local script is removed from scriptRegistry",
      );
      assert.equal(
        shortcutRegistry.definition(snapshot.shortcutId),
        undefined,
        "deleted local script unregisters its shortcut definition",
      );
      assert.equal(backing.has(`${FLOW_OFFSET_PREFIX}${target.id}`), false);
      assert.equal(backing.has(`${FLOW_OFFSET_PREFIX}${keeper.id}`), true);
      assert.deepEqual(
        preferences.read(PREFERENCE_SECTIONS.values, null)["scripts.expandedFolders"],
        ["local-root"],
      );
    } finally {
      restoreStorage();
    }

    // Deleting remains safe when localStorage is absent or throws.
    const noStorageScript = store.createScriptLibraryScript(uniqueName("NoStorage"), "");
    const restoreAbsent = installLocalStorageStub(undefined);
    try {
      assert.equal(store.deleteScriptLibraryScript(noStorageScript.id), true);
    } finally {
      restoreAbsent();
    }

    const throwingScript = store.createScriptLibraryScript(uniqueName("ThrowingStorage"), "");
    const restoreThrowing = installLocalStorageStub({
      removeItem: () => {
        throw new Error("Quota/security restricted");
      },
    });
    try {
      assert.equal(store.deleteScriptLibraryScript(throwingScript.id), true);
    } finally {
      restoreThrowing();
    }
  });
});

test("syncRegisteredScripts drops failed registration state so a colliding id can recover", async () => {
  await withIsolatedLibrary(() => {
    const collidingId = `script-collide-${Date.now()}`;
    const disposeExternal = scriptRegistry.register({
      id: collidingId,
      label: "External blocker",
      steps: [],
      builtin: false,
    });
    const originalWarn = console.warn;
    console.warn = () => {};
    try {
      const currentValues = preferences.read(PREFERENCE_SECTIONS.values, null) ?? {};
      const existingTree = currentValues["scripts.libraryTree"] ?? { folders: [], scripts: [] };
      const writeColliding = (extraTag) => {
        preferences.write(PREFERENCE_SECTIONS.values, {
          ...currentValues,
          "scripts.libraryTree": {
            ...existingTree,
            scripts: [
              ...(Array.isArray(existingTree.scripts) ? existingTree.scripts : []),
              {
                id: collidingId,
                folderId: "",
                name: { key: "meta.name" },
                sourceLanguage: "en",
                translations: { en: { "meta.name": extraTag } },
                steps: [],
              },
            ],
          },
        });
      };

      writeColliding("Blocked local");
      store.getScriptLibraryTree();
      // While the external script holds the id, the local registration fails cleanly.
      assert.equal(
        scriptRegistry.list().find((entry) => entry.id === collidingId)?.label,
        "External blocker",
      );

      disposeExternal();
      // Trigger a fresh preference write; if a dead signature had stayed cached, retry would be skipped.
      writeColliding("Recovered local");
      store.getScriptLibraryTree();
      const recovered = scriptRegistry.list().find((entry) => entry.id === collidingId);
      assert.ok(recovered, "local script registers after collision clears");
      assert.equal(tRaw(recovered.label), "Recovered local");
    } finally {
      console.warn = originalWarn;
      disposeExternal();
    }
  });
});

test("scriptWorkbenchItem marks only persisted non-builtin scripts as local", async () => {
  await withIsolatedLibrary(() => {
    const local = store.createScriptLibraryScript(uniqueName("LocalScript"), "");
    const tempId = `mcp-temp-${Date.now()}`;
    const builtinId = `builtin-check-${Date.now()}`;
    const disposeTemp = scriptRegistry.register({
      id: tempId,
      label: "MCP Temp Script",
      steps: [],
      builtin: false,
    });
    const disposeBuiltin = registerBuiltinScripts([
      {
        manifest: {
          id: builtinId,
          label: { key: "script.Check.label" },
          steps: [],
        },
        translations: { en: { "script.Check.label": "Built-in Check" } },
      },
    ]);
    try {
      const tree = store.getScriptLibraryTree();
      const projected = itemsModel.listScriptWorkbenchItems(
        scriptRegistry.list(),
        tRaw,
        "My scripts",
        "Built-in scripts",
        tree,
      );
      const localItem = projected.find((entry) => entry.id === local.id);
      const tempItem = projected.find((entry) => entry.id === tempId);
      const builtinItem = projected.find((entry) => entry.id === builtinId);

      assert.ok(localItem && tempItem && builtinItem);
      assert.equal(localItem.local, true);
      assert.equal(localItem.builtin, false);
      assert.equal(localItem.ownerLabel, "My scripts");

      assert.equal(
        tempItem.local,
        false,
        "MCP/temporary non-builtin script outside localTree must not be flagged as local",
      );
      assert.equal(tempItem.builtin, false);
      assert.equal(tempItem.ownerLabel, "Built-in scripts");

      assert.equal(builtinItem.local, false);
      assert.equal(builtinItem.builtin, true);
      assert.equal(builtinItem.ownerLabel, "Built-in scripts");

      // Without a localTree argument, projection fails closed (`local: false`).
      const snapshot = scriptRegistry.list().find((entry) => entry.id === local.id);
      assert.equal(
        itemsModel.scriptWorkbenchItem(snapshot, tRaw, "My scripts", "Built-in scripts").local,
        false,
      );
    } finally {
      disposeTemp();
      disposeBuiltin();
    }
  });
});

test("ExtensionScriptList exposes menu/F2/Delete only for local scripts and cleans open workbench state", async () => {
  await withIsolatedLibrary(async () => {
    setLanguage("en");
    const dom = await createInteractiveDom();
    const tempId = `mcp-row-${Date.now()}`;
    const builtinId = `builtin-row-${Date.now()}`;
    const disposeTemp = scriptRegistry.register({
      id: tempId,
      label: "Temporary Fixture",
      steps: [],
      builtin: false,
    });
    const disposeBuiltin = registerBuiltinScripts([
      {
        manifest: { id: builtinId, label: { key: "script.Row.label" }, steps: [] },
        translations: { en: { "script.Row.label": "ReadOnly Builtin" } },
      },
    ]);
    try {
      dom.window.innerWidth = 1280;
      dom.window.innerHeight = 800;
      const local = store.createScriptLibraryScript(uniqueName("RowLocal"), "");
      const currentValues = preferences.read(PREFERENCE_SECTIONS.values, null) ?? {};
      preferences.write(PREFERENCE_SECTIONS.values, {
        ...currentValues,
        "scripts.expandedFolders": ["local-root", "builtin-scripts"],
      });

      const opened = [];
      await dom.render(
        React.createElement(ExtensionScriptList, {
          selectedId: local.id,
          onOpen: (script) => opened.push(script.id),
        }),
      );

      const localRow = dom.container.querySelector(`[data-script-id="${local.id}"]`);
      const tempRow = dom.container.querySelector(`[data-script-id="${tempId}"]`);
      const builtinRow = dom.container.querySelector(`[data-script-id="${builtinId}"]`);
      assert.ok(localRow && tempRow && builtinRow);

      assert.equal(localRow.getAttribute("data-local-script-id"), local.id);
      assert.ok(localRow.querySelector('[data-script-action="row-menu"]'));

      assert.equal(tempRow.getAttribute("data-local-script-id"), null);
      assert.equal(tempRow.querySelector('[data-script-action="row-menu"]'), null);
      assert.equal(builtinRow.getAttribute("data-local-script-id"), null);
      assert.equal(builtinRow.querySelector('[data-script-action="row-menu"]'), null);

      // Right-click and F2/Delete on non-local rows must not open management popups.
      await dom.act(async () => {
        tempRow.dispatchEvent(
          new dom.TestEvent("contextmenu", { bubbles: true, cancelable: true }),
        );
        tempRow.dispatchEvent(
          new dom.window.KeyboardEvent("keydown", {
            key: "Delete",
            bubbles: true,
            cancelable: true,
          }),
        );
        builtinRow.dispatchEvent(
          new dom.window.KeyboardEvent("keydown", { key: "F2", bubbles: true, cancelable: true }),
        );
      });
      await flushPopover(dom);
      assert.equal(dom.document.querySelector("[data-script-row-menu]"), null);
      assert.equal(dom.document.querySelector(".redux-popconfirm"), null);

      // Right-click on a local row opens MenuSurface with Rename & Delete items; left-clicking row closes it.
      const contextEvent = new dom.TestEvent("contextmenu", { bubbles: true, cancelable: true });
      contextEvent.clientX = 120;
      contextEvent.clientY = 160;
      await dom.act(async () => {
        localRow.dispatchEvent(contextEvent);
      });
      const menu = dom.document.querySelector(`[data-script-row-menu="${local.id}"]`);
      assert.ok(menu, "contextmenu opens MenuSurface for local script");
      assert.equal(menu.querySelectorAll('[role="menuitem"]').length, 2);
      await dom.act(async () => {
        localRow.dispatchEvent(new dom.TestEvent("click", { bubbles: true, cancelable: true }));
      });
      assert.equal(
        dom.document.querySelector(`[data-script-row-menu="${local.id}"]`),
        null,
        "left-clicking the row closes an open context menu",
      );

      // Clicking the hover "more" button and selecting Rename anchors Popconfirm to the persistent row
      // and restores focus to the row on Escape.
      const moreButton = localRow.querySelector('[data-script-action="row-menu"]');
      assert.ok(moreButton);
      await dom.act(async () => {
        moreButton.dispatchEvent(new dom.TestEvent("click", { bubbles: true, cancelable: true }));
      });
      const menuFromButton = dom.document.querySelector(`[data-script-row-menu="${local.id}"]`);
      assert.ok(menuFromButton, "more button opens row action MenuSurface");
      const renameMenuItem = menuFromButton.querySelectorAll('[role="menuitem"]')[0];
      assert.ok(renameMenuItem);
      await dom.act(async () => {
        renameMenuItem.dispatchEvent(
          new dom.TestEvent("click", { bubbles: true, cancelable: true }),
        );
      });
      await flushPopover(dom);
      const renamePopconfirm = dom.document.querySelector('.redux-popconfirm[data-state="open"]');
      assert.ok(renamePopconfirm, "clicking Rename in row menu keeps Popconfirm open");
      const renameFromMenuInput = renamePopconfirm.querySelector(
        '[data-script-rename-input="true"]',
      );
      assert.ok(renameFromMenuInput, "clicking Rename in row menu opens rename Popconfirm");
      await dom.act(async () => {
        renameFromMenuInput.dispatchEvent(
          new dom.window.KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      await flushPopover(dom, 200);
      assert.equal(dom.document.querySelector(".redux-popconfirm"), null);
      assert.equal(
        dom.document.activeElement,
        localRow,
        "dismissing Popconfirm returns focus to the persistent script row",
      );

      // F2 opens rename Popconfirm and commits the new name.
      await dom.act(async () => {
        localRow.dispatchEvent(
          new dom.window.KeyboardEvent("keydown", { key: "F2", bubbles: true, cancelable: true }),
        );
      });
      await flushPopover(dom);
      const renameInput = await (async () => {
        const deadline = Date.now() + 600;
        for (;;) {
          const found = dom.document.querySelector(
            '.redux-popconfirm[data-state="open"] [data-script-rename-input="true"]',
          );
          if (found || Date.now() >= deadline) {
            return found;
          }
          await flushPopover(dom, 30);
        }
      })();
      assert.ok(renameInput, "F2 opens rename popconfirm");
      await dom.setInputValue(renameInput, "Renamed Via F2");
      await dom.act(async () => {
        renameInput.dispatchEvent(
          new dom.window.KeyboardEvent("keydown", {
            key: "Enter",
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      await flushPopover(dom, 200);
      assert.equal(
        store.getScriptLibraryTree().scripts.find((entry) => entry.id === local.id)?.name,
        "Renamed Via F2",
      );

      // Simulate open workbench + active macro insertion cursor + saved canvas offsets targeting the local script.
      selection.selectWorkbenchScript(local.id);
      macroBridge.setMacroScriptInsertionContext({
        scriptId: local.id,
        insert: (_steps, current = []) => ({ steps: current, insertedCount: 0, skippedCount: 0 }),
      });
      dom.window.localStorage.setItem(
        `${FLOW_OFFSET_PREFIX}${local.id}`,
        JSON.stringify({ root: { x: 12, y: 34 } }),
      );

      // Delete key opens destructive confirmation Popconfirm; confirming deletes & cleans state.
      await dom.act(async () => {
        localRow.dispatchEvent(
          new dom.window.KeyboardEvent("keydown", {
            key: "Delete",
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      await flushPopover(dom);
      const popconfirm = dom.document.querySelector('.redux-popconfirm[data-state="open"]');
      assert.ok(popconfirm, "Delete opens confirmDelete popconfirm");
      assert.ok(popconfirm.textContent.includes("Renamed Via F2"));
      const confirmDeleteButton = popconfirm.querySelector(".redux-button-danger");
      assert.ok(confirmDeleteButton);
      await dom.act(async () => {
        confirmDeleteButton.dispatchEvent(
          new dom.TestEvent("click", { bubbles: true, cancelable: true }),
        );
      });
      await flushPopover(dom, 200);

      assert.equal(
        store.getScriptLibraryTree().scripts.some((entry) => entry.id === local.id),
        false,
      );
      assert.equal(selection.workbenchScriptId(), null);
      assert.equal(macroBridge.getMacroScriptInsertionContext(), null);
      assert.equal(dom.window.localStorage.getItem(`${FLOW_OFFSET_PREFIX}${local.id}`), null);
    } finally {
      await dom.cleanup();
      disposeTemp();
      disposeBuiltin();
    }
  });
});

test("ScriptI18nEditor allows clearing secondary language name and preserves lifted addedLanguages across remounts", async () => {
  await withIsolatedLibrary(async () => {
    setLanguage("en");
    const dom = await createInteractiveDom();
    try {
      const scriptId = `i18n-fallback-${Date.now()}`;
      let latestTranslations = {
        zh: { "meta.name": "源语言名称" },
        en: { "meta.name": "Override Name" },
      };

      function Harness() {
        const [view, setView] = React.useState("i18n");
        const [translations, setTranslations] = React.useState(latestTranslations);
        const [addedLanguages, setAddedLanguages] = React.useState([]);
        return React.createElement(
          "div",
          null,
          React.createElement(
            "button",
            {
              type: "button",
              "data-test-toggle-view": "true",
              onClick: () => setView((current) => (current === "i18n" ? "flow" : "i18n")),
            },
            view,
          ),
          view === "i18n"
            ? React.createElement(ScriptI18nEditor, {
                scriptId,
                nameKey: "meta.name",
                sourceLanguage: "zh",
                translations,
                steps: [],
                editable: true,
                addedLanguages,
                onAddLanguage: (lang) =>
                  setAddedLanguages((current) =>
                    current.includes(lang) ? current : [...current, lang],
                  ),
                onChangeTranslations: (next) => {
                  latestTranslations = next;
                  setTranslations(next);
                },
              })
            : React.createElement("div", { "data-test-flow-view": "true" }),
        );
      }

      await dom.render(React.createElement(Harness));

      // Source language name remains required and refuses empty commits.
      const zhName = dom.container.querySelector(`#${scriptId}-i18n-name`);
      assert.ok(zhName);
      await dom.act(async () => {
        zhName.focus();
      });
      await dom.setInputValue(zhName, "   ");
      await dom.act(async () => {
        zhName.blur();
      });
      assert.ok(dom.container.querySelector('[role="alert"]'));
      assert.equal(latestTranslations.zh["meta.name"], "源语言名称");

      // Switch to secondary language (en) and clear its name to fall back to source language.
      const enTab = dom.container.querySelector('[data-script-i18n-language="en"]');
      assert.ok(enTab);
      await dom.act(async () => {
        enTab.dispatchEvent(new dom.TestEvent("click", { bubbles: true, cancelable: true }));
      });
      const enName = dom.container.querySelector(`#${scriptId}-i18n-name`);
      assert.ok(enName);
      assert.equal(enName.value, "Override Name");
      await dom.act(async () => {
        enName.focus();
      });
      await dom.setInputValue(enName, "");
      await dom.act(async () => {
        enName.blur();
      });
      assert.equal(dom.container.querySelector('[role="alert"]'), null);
      assert.equal(latestTranslations.en, undefined, "empty secondary language catalog falls back");
      assert.ok(
        dom.container.querySelector('[data-script-i18n-language="en"]'),
        "cleared secondary language tab remains visible for editing",
      );

      // Toggle Flow -> Text: parent-lifted addedLanguages retains the empty secondary language tab.
      const toggle = dom.container.querySelector('[data-test-toggle-view="true"]');
      await dom.act(async () => {
        toggle.dispatchEvent(new dom.TestEvent("click", { bubbles: true, cancelable: true }));
      });
      assert.ok(dom.container.querySelector('[data-test-flow-view="true"]'));
      await dom.act(async () => {
        toggle.dispatchEvent(new dom.TestEvent("click", { bubbles: true, cancelable: true }));
      });
      assert.ok(
        dom.container.querySelector('[data-script-i18n-language="en"]'),
        "empty secondary language survives Flow <-> Text view toggle",
      );
    } finally {
      await dom.cleanup();
    }
  });
});

test("ScriptWorkbenchPanel protects non-local scripts with readOnly and lifts addedLanguages and header actions", () => {
  const source = readFileSync(
    new URL(
      "../../../frontend/screens/editor/inspector/scripts/ScriptWorkbenchPanel.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(source, /<ScriptBlockEditor[\s\S]*?readOnly=\{localId === null\}/u);
  assert.equal(source.includes("setDraftSteps"), false, "non-local fake draft editing is removed");
  assert.match(source, /const \[addedLanguages, setAddedLanguages\] = useState/u);
  assert.match(source, /<ScriptI18nEditor[\s\S]*?addedLanguages=\{addedLanguages\}/u);
  assert.match(source, /<ScriptI18nEditor[\s\S]*?onAddLanguage=\{handleAddLanguage\}/u);
  assert.match(source, /data-script-action="rename-script"/u);
  assert.match(source, /data-script-action="delete-script"/u);
  assert.match(source, /deleteScriptLibraryScript\(/u);
  assert.match(source, /renameScriptLibraryScript\(/u);
  assert.match(source, /closeScriptWorkbench\(runtime\)/u);
});
