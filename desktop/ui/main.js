const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;

const list = document.getElementById("hosts");
const localList = document.getElementById("local");
const error = document.getElementById("error");
const LABELS = { idle: "Connect", failed: "Retry", connected: "Disconnect", connecting: "Cancel", reconnecting: "Disconnect" };

function render(all) {
  localList.replaceChildren(...all.filter((h) => h.local).map(row));
  const hosts = all.filter((h) => !h.local);
  list.replaceChildren();
  if (hosts.length === 0) {
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = "No hosts in ~/.ssh/config. Write one below.";
    list.append(li);
    return;
  }
  list.append(...hosts.map(row));
}

function row(h) {
  const li = document.createElement("li");
  li.className = h.status;
  const dot = document.createElement("span");
  dot.className = "dot";
  const info = document.createElement("div");
  info.className = "info";
  const name = document.createElement("div");
  name.className = "name";
  name.textContent = h.name;
  const text = document.createElement("div");
  text.className = "text";
  text.textContent = h.text || (h.local ? "Run jugglr here, without ssh" : "");
  info.append(name, text);
  const live = h.status === "connected" || h.status === "reconnecting";
  if (live || h.server) {
    const actions = document.createElement("div");
    actions.className = "actions";
    if (live) actions.append(action("Restart server", "restart_server", h.name));
    actions.append(action("Stop server", "stop_server", h.name));
    info.append(actions);
  }
  const button = document.createElement("button");
  button.textContent = LABELS[h.status] ?? "Connect";
  if (h.status === "idle" || h.status === "failed") button.className = "primary";
  button.onclick = () => (h.status === "idle" || h.status === "failed" ? connect(h.name) : invoke("disconnect", { host: h.name }));
  li.ondblclick = () => connect(h.name);
  li.append(dot, info);
  if (h.window) {
    const open = document.createElement("button");
    open.textContent = "Open";
    open.className = "primary";
    open.onclick = () => invoke("show", { host: h.name });
    li.append(open);
  }
  li.append(button);
  return li;
}

function action(label, command, host) {
  const b = document.createElement("button");
  b.className = "link";
  b.textContent = label;
  b.title = "Workspaces and agents keep running";
  b.onclick = async () => {
    error.textContent = "";
    b.disabled = true;
    try {
      await invoke(command, { host });
    } catch (e) {
      error.textContent = String(e);
    }
    b.disabled = false;
  };
  return b;
}

async function connect(host) {
  error.textContent = "";
  try {
    await invoke("connect", { host });
  } catch (e) {
    error.textContent = String(e);
  }
}

document.getElementById("other").onsubmit = (e) => {
  e.preventDefault();
  const input = document.getElementById("other-host");
  connect(input.value).then(() => { if (!error.textContent) input.value = ""; });
};

const banner = document.getElementById("hooks");
let hooksHost = null;
document.getElementById("hooks-yes").onclick = async () => {
  banner.hidden = true;
  try {
    await invoke("install_hooks", { host: hooksHost });
  } catch (e) {
    error.textContent = String(e);
  }
};
document.getElementById("hooks-no").onclick = () => { banner.hidden = true; };

listen("hosts", (e) => render(e.payload));
listen("error", (e) => { error.textContent = String(e.payload); });
listen("no-hooks", (e) => {
  hooksHost = e.payload;
  document.getElementById("hooks-host").textContent = hooksHost;
  banner.hidden = false;
});
invoke("hosts").then(render);

const openAtStart = document.getElementById("open-at-start");
invoke("open_at_start").then((on) => { openAtStart.checked = on; });
openAtStart.onchange = () => invoke("set_open_at_start", { on: openAtStart.checked }).catch((e) => { error.textContent = String(e); });
