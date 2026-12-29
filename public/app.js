const $ = (id) => document.getElementById(id);
let config;

/** Build an element. Text is always set as text, so model output can never run as HTML. */
function el(tag, options = {}, ...children) {
  const node = Object.assign(document.createElement(tag), options);
  node.append(...children.filter((c) => c !== null));
  return node;
}

async function api(path, body) {
  const response = await fetch(path, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

/** Run a task from a button: show progress on it and any error above the page. */
async function run(button, label, task) {
  const before = button.textContent;
  button.disabled = true;
  button.textContent = label;
  $("message").hidden = true;
  try {
    await task();
  } catch (error) {
    $("message").textContent = error.message;
    $("message").hidden = false;
  } finally {
    button.disabled = false;
    button.textContent = before;
  }
}

function showTab(id) {
  for (const tab of document.querySelectorAll("[role=tab]")) {
    const selected = tab.getAttribute("aria-controls") === id;
    tab.setAttribute("aria-selected", String(selected));
    $(tab.getAttribute("aria-controls")).hidden = !selected;
  }
  $("message").hidden = true;
}
for (const tab of document.querySelectorAll("[role=tab]")) tab.addEventListener("click", () => showTab(tab.getAttribute("aria-controls")));

async function refresh() {
  const status = await api("/api/status");
  config = status.config;
  $("repo").textContent = status.root;
  $("privacy").textContent = config.provider === "ollama" ? "Local: code stays on this computer."
    : status.hasGeminiKey ? `Gemini: ${config.useEmbeddings ? "all indexed code" : "code found for each question"} is sent to Google.` : "Gemini is selected, but GEMINI_API_KEY is not set.";
  $("stats").textContent = `${status.stats.files} files and ${status.stats.chunks} pieces of code indexed.`;
  const form = $("settings-form");
  for (const name of ["provider", "geminiModel", "ollamaModel", "ollamaUrl"]) form.elements[name].value = config[name];
  form.elements.useEmbeddings.checked = config.useEmbeddings;
}

function sourceList(sources) {
  return el("ul", {}, ...sources.map((s) => el("li", {}, el("code", { textContent: `${s.path}:${s.start}-${s.end}` }), s.name === s.path ? "" : ` ${s.name}`)));
}

$("ask-form").addEventListener("submit", (event) => {
  event.preventDefault();
  run(event.submitter, "Asking...", async () => {
    $("answer").replaceChildren();
    const result = await api("/api/ask", { question: $("question").value });
    $("answer").append(el("p", { textContent: result.text }));
    if (result.sources.length) $("answer").append(el("h2", { textContent: "Code that was searched" }), sourceList(result.sources));
  });
});

$("design-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const request = $("request").value;
  const url = $("url").value;
  run(event.submitter, "Designing...", async () => {
    $("design").replaceChildren();
    $("patch").replaceChildren();
    const { design } = await api("/api/design", { request, url });
    const approve = el("button", { className: "primary", type: "button", textContent: "Write the code" });
    approve.addEventListener("click", () => run(approve, "Writing...", async () => {
      $("patch").replaceChildren();
      showPatch(await api("/api/suggest", { request, url, design }));
    }));
    $("design").append(
      el("h2", { textContent: "Proposed design" }), el("p", { textContent: design.summary }),
      el("ul", {}, ...design.decisions.map((d) => el("li", {}, el("strong", { textContent: d.decision }), el("br"), d.reason))),
      el("h2", { textContent: "Files" }),
      el("ul", {}, ...design.files.map((f) => el("li", {}, el("code", { textContent: f.path }), f.isNew ? " (new)" : "", `: ${f.change}`))),
      ...(design.risks.length ? [el("h2", { textContent: "Risks" }), el("ul", {}, ...design.risks.map((r) => el("li", { textContent: r })))] : []),
      approve,
    );
  });
});

function showPatch(result) {
  if (result.status === "withheld") {
    $("patch").append(el("h2", { textContent: "No patch was written" }), el("ul", {}, ...result.problems.map((p) => el("li", { textContent: p }))));
    return;
  }
  const lines = result.patch.trimEnd().split("\n").map((line) => {
    const className = /^\+(?!\+\+ )/.test(line) ? "add" : /^-(?!-- )/.test(line) ? "del" : "";
    return el("span", { className, textContent: line });
  });
  $("patch").append(el("h2", { textContent: "Suggested change" }), el("pre", { tabIndex: 0 }, ...lines),
    el("p", {}, "Your files are unchanged. Check the patch, then run: ", el("code", { textContent: `git apply "${result.patchFile}"` })));
}

$("settings-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const data = new FormData(event.target);
  run(event.submitter, "Saving...", async () => {
    await api("/api/config", { ...Object.fromEntries(data), useEmbeddings: data.has("useEmbeddings") });
    await refresh();
  });
});

$("reindex").addEventListener("click", (event) => run(event.target, "Updating...", async () => {
  await api("/api/index", {});
  await refresh();
}));

refresh().catch((error) => {
  $("message").textContent = error.message;
  $("message").hidden = false;
});
