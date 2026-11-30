const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;

const list = document.getElementById("hosts");
const error = document.getElementById("error");
const LABELS = { idle: "Connect", failed: "Retry", connected: "Disconnect", connecting: "Cancel", reconnecting: "Disconnect" };

function render(hosts) {
  list.replaceChildren();
  if (hosts.length === 0) {
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = "No hosts in ~/.ssh/config. Write one below.";
    list.append(li);
    return;
  }
  for (const h of hosts) {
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
    text.textContent = h.text;
    info.append(name, text);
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
    list.append(li);
  }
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
listen("no-hooks", (e) => {
  hooksHost = e.payload;
  document.getElementById("hooks-host").textContent = hooksHost;
  banner.hidden = false;
});
invoke("hosts").then(render);
