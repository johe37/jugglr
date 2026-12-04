import { render } from "solid-js/web";
import "./index.css";
import { App } from "./App";
import { installKeymap } from "./keymap";
import { errorText } from "./util";

// Before the app: its key handlers must come after the keymap's.
installKeymap();

// An error outside a view's error boundary can leave Solid's graph half updated: the page stops
// reacting to clicks. Plain DOM, since Solid may no longer render.
function showFatal(e: unknown) {
  if (document.getElementById("fatal")) return;
  const box = document.createElement("div");
  box.id = "fatal";
  box.style.cssText =
    "position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:9999;max-width:min(640px,calc(100vw - 32px));" +
    "padding:12px;border-radius:10px;background:#7f1d1d;color:#fff;font:13px system-ui;box-shadow:0 8px 24px rgba(0,0,0,.3)";
  const text = document.createElement("pre");
  text.style.cssText = "margin:0 0 8px;max-height:200px;overflow:auto;white-space:pre-wrap;font:11px ui-monospace,monospace";
  text.textContent = `jugglr hit an error and may not update until it reloads.\n\n${errorText(e)}`;
  const reload = document.createElement("button");
  reload.textContent = "Reload";
  reload.style.cssText = "padding:4px 12px;border-radius:6px;border:0;background:#fff;color:#7f1d1d;font-weight:600;cursor:pointer";
  reload.onclick = () => location.reload();
  box.append(text, reload);
  document.body.append(box);
}
window.addEventListener("error", (e) => {
  // Not errors in jugglr: a resize that spills into the next frame, or a script from another origin.
  if (/^ResizeObserver loop|^Script error/.test(e.message)) return;
  showFatal(e.error ?? e.message);
});

render(() => <App />, document.getElementById("root")!);
