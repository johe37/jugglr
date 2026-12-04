const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;

const listEl = document.getElementById("list");
const query = document.getElementById("q");
const error = document.getElementById("error");
const STATUS = { connected: "Connected", reconnecting: "Reconnecting", connecting: "Connecting", failed: "Failed" };
const ICONS = {
  local: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  remote: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
  add: '<path d="M12 5v14M5 12h14"/>',
};
const RECENT_KEY = "jugglr-recent-hosts";

let hosts = [];
let selected = null;
let rows = [];
const expanded = new Set();

function readRecent() {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function remember(name) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([name, ...readRecent().filter((n) => n !== name)].slice(0, 5)));
  } catch {
    /* A full or blocked storage only loses the order. */
  }
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function icon(kind) {
  const span = el("span", "icon");
  span.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[kind]}</svg>`;
  return span;
}

/** The one thing a click on the row does, by its state. */
function primary(h) {
  if (h.window) return { label: "Open", run: () => invoke("show", { host: h.name }), main: true };
  if (h.status === "idle") return { label: "Connect", run: () => connect(h.name), main: true };
  if (h.status === "failed") return { label: "Retry", run: () => connect(h.name), main: true };
  if (h.status === "connecting") return { label: "Cancel", run: () => invoke("disconnect", { host: h.name }) };
  return { label: "Disconnect", run: () => invoke("disconnect", { host: h.name }) };
}

function menuItems(h) {
  const live = h.status === "connected" || h.status === "reconnecting";
  const items = [];
  if (h.window && (live || h.status === "connecting")) items.push(["Disconnect", () => invoke("disconnect", { host: h.name })]);
  if (live) items.push(["Restart server", () => run("restart_server", h.name)]);
  if (live || h.server) items.push(["Stop server", () => run("stop_server", h.name), "danger"]);
  return items;
}

async function run(command, host) {
  error.textContent = "";
  try {
    await invoke(command, { host });
  } catch (e) {
    error.textContent = String(e);
  }
}

async function connect(host) {
  error.textContent = "";
  try {
    await invoke("connect", { host });
    remember(host.trim());
    return true;
  } catch (e) {
    error.textContent = String(e);
    return false;
  }
}

function openMenu(button, items) {
  closeMenu();
  const menu = el("div", "menu");
  menu.id = "menu";
  for (const [label, act, tone] of items) {
    const b = el("button", tone ?? "", label);
    b.onclick = () => (closeMenu(), act());
    menu.append(b);
  }
  menu.append(el("div", "note", "Workspaces and agents keep running."));
  document.body.append(menu);
  const r = button.getBoundingClientRect();
  menu.style.top = `${Math.min(r.bottom + 4, innerHeight - menu.offsetHeight - 8)}px`;
  menu.style.left = `${Math.max(8, r.right - menu.offsetWidth)}px`;
}

function closeMenu() {
  document.getElementById("menu")?.remove();
}

function hostRow(h) {
  const p = primary(h);
  const li = el("div", `host ${h.status}`);
  li.dataset.key = h.name;
  const info = el("div", "info");
  const top = el("div", "top");
  top.append(el("span", "name", h.name));
  if (STATUS[h.status]) top.append(el("span", `pill ${h.status}`, STATUS[h.status]));
  else if (h.server) top.append(el("span", "pill server", "Server running"));
  info.append(top);
  const text = h.text || (h.local ? "Run jugglr here, without ssh" : "");
  if (text) info.append(el("div", "text", h.status === "failed" ? text.split("\n")[0] : text));
  if (h.status === "failed" && h.text) {
    const links = el("div", "links");
    const toggle = el("button", "link", expanded.has(h.name) ? "Hide details" : "Show details");
    toggle.onclick = (e) => (e.stopPropagation(), expanded.has(h.name) ? expanded.delete(h.name) : expanded.add(h.name), render());
    const copy = el("button", "link", "Copy");
    copy.onclick = (e) => (e.stopPropagation(), navigator.clipboard?.writeText(h.text), (copy.textContent = "Copied"));
    links.append(toggle, copy);
    info.append(links);
    if (expanded.has(h.name)) info.append(el("div", "details", h.text));
  }
  li.append(icon(h.local ? "local" : "remote"), info);
  const items = menuItems(h);
  if (items.length) {
    const more = el("button", "btn more");
    more.title = "More";
    more.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>';
    more.onclick = (e) => (e.stopPropagation(), document.getElementById("menu") ? closeMenu() : openMenu(more, items));
    li.append(more);
  }
  const b = el("button", p.main ? "btn primary" : "btn", p.label);
  b.onclick = (e) => (e.stopPropagation(), p.run());
  li.append(b);
  li.onclick = () => select(h.name);
  li.ondblclick = () => p.run();
  return { el: li, key: h.name, run: p.run };
}

function typedRow(name) {
  const li = el("div", "host");
  const info = el("div", "info");
  info.append(el("div", "name", name), el("div", "text", "Connect with ssh"));
  const b = el("button", "btn primary", "Connect");
  const go = () => connect(name).then((ok) => ok && ((query.value = ""), render()));
  b.onclick = (e) => (e.stopPropagation(), go());
  li.append(icon("add"), info, b);
  li.onclick = () => select("\0typed");
  return { el: li, key: "\0typed", run: go };
}

function render() {
  const q = query.value.trim();
  const match = (h) => !q || h.name.toLowerCase().includes(q.toLowerCase());
  const local = hosts.filter((h) => h.local && match(h));
  const remote = hosts.filter((h) => !h.local);
  const recentNames = readRecent().filter((n) => remote.some((h) => h.name === n)).slice(0, 3);
  const recent = recentNames.map((n) => remote.find((h) => h.name === n)).filter(match);
  const rest = remote.filter((h) => !recentNames.includes(h.name) && match(h));
  const typed = q && !/\s/.test(q) && !q.startsWith("-") && !hosts.some((h) => h.name === q);

  rows = [];
  listEl.replaceChildren();
  const section = (title, items) => {
    if (!items.length) return;
    listEl.append(el("h2", "", title));
    const list = el("div", "list");
    for (const r of items) {
      rows.push(r);
      list.append(r.el);
    }
    listEl.append(list);
  };
  if (typed) section("New host", [typedRow(q)]);
  section("This computer", local.map(hostRow));
  section("Recent", recent.map(hostRow));
  section(recent.length ? "Other hosts" : "Hosts", rest.map(hostRow));
  if (!rows.length) {
    listEl.append(el("div", "empty", q ? "No host matches." : "No hosts in ~/.ssh/config. Type user@host above."));
  }
  if (!rows.some((r) => r.key === selected)) selected = rows[0]?.key ?? null;
  for (const r of rows) r.el.classList.toggle("selected", r.key === selected);
}

function select(key) {
  selected = key;
  for (const r of rows) r.el.classList.toggle("selected", r.key === key);
  rows.find((r) => r.key === key)?.el.scrollIntoView({ block: "nearest" });
}

query.oninput = () => {
  selected = null;
  render();
};

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (document.getElementById("menu")) return closeMenu();
    query.value = "";
    return render();
  }
  if (e.target !== query && e.target !== document.body) return;
  const i = rows.findIndex((r) => r.key === selected);
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const next = rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
    if (next) select(next.key);
  } else if (e.key === "Enter" && rows[i]) {
    e.preventDefault();
    rows[i].run();
  }
});
document.addEventListener("mousedown", (e) => {
  if (!e.target.closest?.("#menu, .more")) closeMenu();
});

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
document.getElementById("hooks-no").onclick = () => {
  banner.hidden = true;
};

listen("hosts", (e) => {
  hosts = e.payload;
  render();
});
listen("error", (e) => {
  error.textContent = String(e.payload);
});
listen("no-hooks", (e) => {
  hooksHost = e.payload;
  document.getElementById("hooks-host").textContent = hooksHost;
  banner.hidden = false;
});
listEl.append(el("div", "empty", "Reading ~/.ssh/config…"));
invoke("hosts").then((all) => {
  hosts = all;
  render();
});

const openAtStart = document.getElementById("open-at-start");
invoke("open_at_start").then((on) => {
  openAtStart.checked = on;
});
openAtStart.onchange = () => invoke("set_open_at_start", { on: openAtStart.checked }).catch((e) => {
  error.textContent = String(e);
});
