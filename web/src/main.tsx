import { render } from "solid-js/web";
import "./index.css";
import { App } from "./App";
import { installKeymap } from "./keymap";

// Before the app: its key handlers must come after the keymap's.
installKeymap();

render(() => <App />, document.getElementById("root")!);
