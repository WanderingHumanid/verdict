import { useEffect } from "react";

/**
 * Open every collapsed section before the page is printed, and put them back.
 *
 * A closed `<details>` hides its content from the printed page: CSS cannot
 * open it, only the `open` attribute can. The browser's `beforeprint` event
 * fires before the page is laid out for paper, so the sections are opened
 * there and restored afterwards.
 */
export function usePrintableDetails(root?: { current: HTMLElement | null } | null) {
  useEffect(() => {
    const openForPrint = () => {
      const scope = root?.current ?? document;
      const details = Array.from(scope.querySelectorAll("details"));
      for (const detail of details) {
        if (!detail.open) {
          detail.dataset.printWasClosed = "true";
          detail.open = true;
        }
      }
    };
    const restoreAfterPrint = () => {
      const scope = root?.current ?? document;
      const details = Array.from(scope.querySelectorAll("details"));
      for (const detail of details) {
        if (detail.dataset.printWasClosed === "true") {
          delete detail.dataset.printWasClosed;
          detail.open = false;
        }
      }
    };
    window.addEventListener("beforeprint", openForPrint);
    window.addEventListener("afterprint", restoreAfterPrint);
    return () => {
      window.removeEventListener("beforeprint", openForPrint);
      window.removeEventListener("afterprint", restoreAfterPrint);
    };
  }, [root]);
}
