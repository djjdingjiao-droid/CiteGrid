import { droppedFiles, hasDropFiles } from "./documentV2.ts";

/** One receiver per window, including drops on nested PDF canvases and file controls. */
export function bindFileDrop(
  target: Window,
  receive: (files: File[]) => void,
  highlight: (active: boolean) => void,
) {
  let depth = 0;
  let active = false;
  function show(visible: boolean) {
    if (active === visible) return;
    active = visible;
    highlight(visible);
  }
  function reset() {
    depth = 0;
    show(false);
  }
  function enter(e: DragEvent) {
    if (!hasDropFiles(e.dataTransfer)) return;
    e.preventDefault();
    depth++;
    show(true);
  }
  function over(e: DragEvent) {
    if (!hasDropFiles(e.dataTransfer)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    show(true);
  }
  function leave() {
    // Some browsers withhold the file list on dragleave.
    depth = Math.max(0, depth - 1);
    if (!depth) show(false);
  }
  function drop(e: DragEvent) {
    const data = e.dataTransfer;
    reset();
    if (!data || !hasDropFiles(data)) return;
    e.preventDefault();
    // DataTransfer becomes inaccessible on the next tick.
    receive(droppedFiles(data));
  }

  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  target.addEventListener("dragenter", enter, options);
  target.addEventListener("dragover", over, options);
  target.addEventListener("dragleave", leave, options);
  target.addEventListener("dragend", reset, options);
  target.addEventListener("drop", drop, options);
  target.addEventListener("blur", reset, { signal: controller.signal });
  return () => {
    controller.abort();
    reset();
  };
}
