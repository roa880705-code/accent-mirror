// Task-list gesture guard. This file has no access to accounts, storage or
// sync: it only stops native text selection from competing with app gestures.
(() => {
  "use strict";
  const list = document.getElementById("tasklistUnifiedList");
  if (!list) return;

  const clearListSelection = () => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) return;
    if (list.contains(selection.anchorNode) || list.contains(selection.focusNode)) {
      selection.removeAllRanges();
    }
  };

  // A native iOS callout can begin before the 400ms app drag timer.
  // Cancel the default single-touch action before it starts, but only on
  // handles whose tap, scroll and reorder are already handled by PointerEvents.
  list.addEventListener("touchstart", event => {
    if (!event.target.closest?.("button.tasklist-reorder-handle")) return;
    if (event.touches.length === 1 && event.cancelable) {
      clearListSelection();
      event.preventDefault();
    }
  }, { capture: true, passive: false });
  list.addEventListener("pointerdown", clearListSelection, { capture: true });
  for (const type of ["selectstart", "contextmenu", "dragstart"]) {
    list.addEventListener(type, event => event.preventDefault(), { capture: true });
  }
  // Defensive fallback for WebKit versions that still report a selection.
  // The modal text fields and all calendar memos are outside this list.
  document.addEventListener("selectionchange", clearListSelection);
})();
