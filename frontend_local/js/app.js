/* NADI Deck — 本地实验前端（原生 JS，无构建）
 *
 * 设计点（与 web_frontend/ 现有控制台的差异）：
 *   - 左侧导航栏布局（rail）而非顶部 tab；深墨蓝 + 琥珀配色；
 *   - hash 路由：#/projects、#/project/<id>/<tab>、#/deploy；
 *   - JWT 存 localStorage，401 自动回登录页；
 *   - 所有用户数据经 esc() 转义后插入 DOM。
 */
"use strict";

const TOKEN_KEY = "***";
const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

const S = { token: "", user: null, project: null };

/* ── 基础工具 ── */

function esc(v) {
  return String(v == null ? "" : v)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function api(path, opts = {}) {
  const headers = Object.assign({ "Content-Type": "application/json" }, opts.headers);
  if (S.token) headers["Authorization"] = "Bearer " + S.token;
  let res;
  try {
    res = await fetch("/api/v1" + path, Object.assign({}, opts, { headers }));
  } catch (e) {
    throw new ApiError(0, "网络错误：无法连接服务端");
  }
  if (res.status === 401) {
    logout(false);
    throw new ApiError(401, "登录已失效，请重新登录");
  }
  const ctype = res.headers.get("content-type") || "";
  if (!res.ok) {
    let msg = "请求失败（HTTP " + res.status + "）";
    try {
      const body = await res.json();
      const d = body.detail;
      if (typeof d === "string") msg = d;
      else if (Array.isArray(d)) msg = d.map(x => x.msg || JSON.stringify(x)).join("；");
    } catch (e) { /* 非 JSON 响应体 */ }
    throw new ApiError(res.status, msg);
  }
  if (ctype.includes("application/json")) return res.json();
  return res.text();
}

let toastTimer = null;
function toast(msg, isErr) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.toggle("err", !!isErr);
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 3600);
}

function fail(e) {
  toast(e && e.message ? e.message : String(e), true);
}

/* ── 会话 ── */

function saveToken(t) { S.token = t; localStorage.setItem(TOKEN_KEY, t); }

function logout(toLogin = true) {
  S.token = ""; S.user = null; S.project = null;
  localStorage.removeItem(TOKEN_KEY);
  if (toLogin) location.hash = "#/login";
}

/* ── 路由 ── */

const ROUTES = ["login", "projects", "project", "deploy"];

function parseHash() {
  const h = (location.hash || "#/projects").replace(/^#\/?/, "");
  const parts = h.split("/").filter(Boolean);
  const route = ROUTES.includes(parts[0]) ? parts[0] : "projects";
  return { route, id: parts[1] || "", tab: parts[2] || "devices" };
}

async function route() {
  const { route: r, id, tab } = parseHash();
  const loginScreen = $("#login-screen");
  const deck = $("#deck");
  if (!S.token) {
    deck.classList.add("hidden");
    loginScreen.classList.remove("hidden");
    return;
  }
  loginScreen.classList.add("hidden");
  deck.classList.remove("hidden");
  $$(".rail-nav a").forEach(a =>
    a.classList.toggle("active", a.dataset.nav === (r === "project" ? "projects" : r)));
  try {
    if (r === "projects") await viewProjects();
    else if (r === "project") await viewProject(id, tab);
    else if (r === "deploy") await viewDeploy();
    else await viewProjects();
  } catch (e) { fail(e); }
}

function setStrip(title, meta) {
  $("#strip-title").textContent = title;
  $("#strip-meta").textContent = meta || "";
  $("#strip-meta").classList.toggle("hidden", !meta);
}

/* ── 视图：方案库 ── */

async function viewProjects() {
  setStrip("方案库", "");
  const data = await api("/projects");
  const items = data.projects || [];
  const view = $("#view");
  const cards = items.map(p => `
    <article class="proj-card">
      <h2 class="pname">${esc(p.name)}</h2>
      <span class="pid">${esc(p.id)}.nadi</span>
      <div class="pmeta">
        <span class="chip">设备 ${p.device_count}</span>
        <span class="chip">模板 ${p.template_count}</span>
        <span class="chip chip-dim">${esc(p.modified || "—")}</span>
      </div>
      <div class="pactions">
        <a class="btn btn-primary btn-sm" href="#/project/${encodeURIComponent(p.id)}/devices">打开</a>
        <button type="button" class="btn btn-danger btn-sm" data-del="${esc(p.id)}" data-name="${esc(p.name)}">删除</button>
      </div>
    </article>`).join("");
  view.innerHTML = `
    <form id="new-proj" class="card" style="max-width:520px">
      <h3>新建方案</h3>
      <div class="field">
        <label for="np-name">方案名称</label>
        <input id="np-name" name="name" required maxlength="120" placeholder="例如：园区接入开局">
      </div>
      <button type="submit" class="btn btn-primary">创建</button>
    </form>
    ${items.length
      ? `<div class="grid-cards">${cards}</div>`
      : `<div class="empty-note">还没有方案。创建第一个，或让同事分享 .nadi 文件导入数据目录。</div>`}`;

  $("#new-proj").addEventListener("submit", async ev => {
    ev.preventDefault();
    const name = $("#np-name").value.trim();
    if (!name) return;
    try {
      const p = await api("/projects", { method: "POST", body: JSON.stringify({ name }) });
      toast("已创建方案 " + p.name);
      location.hash = "#/project/" + encodeURIComponent(p.id) + "/devices";
    } catch (e) { fail(e); }
  });
  $$("[data-del]", view).forEach(btn => btn.addEventListener("click", async () => {
    if (!confirm("删除方案「" + btn.dataset.name + "」？此操作不可撤销。")) return;
    try {
      await api("/projects/" + encodeURIComponent(btn.dataset.del), { method: "DELETE" });
      toast("已删除 " + btn.dataset.name);
      route();
    } catch (e) { fail(e); }
  }));
}

/* ── 视图：项目详情 ── */

const TABS = [
  ["devices", "设备"], ["templates", "模板"], ["vars", "变量"],
  ["creds", "凭据"], ["settings", "设置"], ["gen", "生成"],
];

async function viewProject(pid, tab) {
  const p = await api("/projects/" + encodeURIComponent(pid));
  S.project = p;
  if (!TABS.some(t => t[0] === tab)) tab = "devices";
  setStrip(p.name, p.id + ".nadi");
  const view = $("#view");
  const subnav = TABS.map(([key, label]) =>
    `<a href="#/project/${encodeURIComponent(pid)}/${key}" class="${key === tab ? "active" : ""}">${label}</a>`).join("");
  view.innerHTML = `<nav class="subnav" aria-label="项目内导航">${subnav}</nav><div id="tab-body"></div>`;
  const body = $("#tab-body");
  if (tab === "devices") renderDevices(body, p);
  else if (tab === "templates") renderTemplates(body, p);
  else if (tab === "vars") renderVars(body, p);
  else if (tab === "creds") renderCreds(body, p);
  else if (tab === "settings") renderSettings(body, p);
  else if (tab === "gen") renderGenerate(body, p);
}

/* 设备表：列由后端 columns 给出，单元格即输入框 */
function renderDevices(body, p) {
  const cols = p.columns || ["hostname", "type", "esn", "note"];
  const rows = (p.devices || []).map((d, i) => `
    <tr data-row="${i}">
      ${cols.map(c => `<td><input data-col="${esc(c)}" value="${esc(d[c] || "")}" aria-label="第${i + 1}行 ${esc(c)}"></td>`).join("")}
      <td><button type="button" class="btn btn-danger btn-sm" data-rm="${i}">删</button></td>
    </tr>`).join("");
  body.innerHTML = `
    <div class="card">
      <h3>设备清单（${(p.devices || []).length} 台）</h3>
      <div class="tablewrap"><table>
        <thead><tr>${cols.map(c => `<th>${esc(c)}</th>`).join("")}<th></th></tr></thead>
        <tbody id="dev-rows">${rows || `<tr><td colspan="${cols.length + 1}" class="muted">暂无设备，点「加一行」开始。</td></tr>`}</tbody>
      </table></div>
      <div class="btn-row">
        <button type="button" class="btn" id="dev-add">＋ 加一行</button>
        <button type="button" class="btn btn-primary" id="dev-save">保存设备清单</button>
      </div>
      <p class="hint">列名来自模板占位符（hostname/type/esn 为保留列）；保存即写盘。</p>
    </div>`;

  $("#dev-add").addEventListener("click", () => {
    const tr = document.createElement("tr");
    tr.dataset.row = String(Date.now());
    tr.innerHTML = cols.map(c =>
      `<td><input data-col="${esc(c)}" value="" aria-label="新行 ${esc(c)}"></td>`).join("") +
      `<td><button type="button" class="btn btn-danger btn-sm" data-rm="-1">删</button></td>`;
    $("#dev-rows").appendChild(tr);
    bindRowDelete(tr);
    tr.querySelector("input").focus();
  });
  function bindRowDelete(tr) {
    const b = tr.querySelector("[data-rm]");
    if (b) b.addEventListener("click", () => tr.remove());
  }
  $$("#dev-rows tr[data-row]").forEach(bindRowDelete);

  $("#dev-save").addEventListener("click", async () => {
    const devices = $$("#dev-rows tr[data-row]").map(tr => {
      const d = {};
      $$("input[data-col]", tr).forEach(inp => { d[inp.dataset.col] = inp.value; });
      return d;
    });
    try {
      const updated = await api("/projects/" + encodeURIComponent(p.id), {
        method: "PUT", body: JSON.stringify({ devices }),
      });
      S.project = updated;
      toast("设备清单已保存（" + devices.length + " 台）");
      viewProject(p.id, "devices");
    } catch (e) { fail(e); }
  });
}

/* 模板：左侧列表 + 右侧编辑；校验 / Diff 预演 */
function renderTemplates(body, p) {
  const names = Object.keys(p.templates || {});
  body.innerHTML = `
    <div class="split">
      <div class="card">
        <h3>模板</h3>
        <ul class="kv-list" id="tpl-list">
          ${names.map(n => `<li data-tpl="${esc(n)}"><button type="button">${esc(n)}
            <span class="chip chip-dim">${esc(p.templates[n].type || "默认")}</span></button></li>`).join("")
            || `<li class="muted">无模板</li>`}
        </ul>
        <button type="button" class="btn btn-sm" id="tpl-new">＋ 新模板</button>
      </div>
      <div class="card" id="tpl-editor">
        <p class="muted">选择或新建一个模板。</p>
      </div>
    </div>`;

  let current = names[0] || null;
  function select(name) {
    current = name;
    $$("#tpl-list li").forEach(li => li.classList.toggle("active", li.dataset.tpl === name));
    const t = p.templates[name];
    $("#tpl-editor").innerHTML = `
      <h3>编辑模板：${esc(name)}</h3>
      <div class="field"><label for="tpl-type">模板类型</label>
        <input id="tpl-type" value="${esc(t.type || "")}" placeholder="例如 access / aggregation"></div>
      <div class="field"><label for="tpl-text">模板正文（{{var}} 占位）</label>
        <textarea id="tpl-text" rows="14">${esc(t.text)}</textarea></div>
      <div class="btn-row">
        <button type="button" class="btn btn-primary" id="tpl-save">保存模板</button>
        <button type="button" class="btn" id="tpl-validate">校验此模板</button>
      </div>
      <div id="tpl-result"></div>`;
    $("#tpl-save").addEventListener("click", async () => {
      const templates = Object.assign({}, p.templates);
      templates[name] = { text: $("#tpl-text").value, type: $("#tpl-type").value };
      try {
        S.project = await api("/projects/" + encodeURIComponent(p.id), {
          method: "PUT", body: JSON.stringify({ templates }),
        });
        toast("模板已保存");
        viewProject(p.id, "templates");
      } catch (e) { fail(e); }
    });
    $("#tpl-validate").addEventListener("click", () => runValidate(p.id, name, "#tpl-result"));
  }
  $$("#tpl-list li[data-tpl]").forEach(li =>
    li.addEventListener("click", () => select(li.dataset.tpl)));
  $("#tpl-new").addEventListener("click", async () => {
    const name = prompt("新模板名称：");
    if (!name) return;
    const templates = Object.assign({}, p.templates);
    templates[name.trim()] = { text: "", type: "" };
    try {
      S.project = await api("/projects/" + encodeURIComponent(p.id), {
        method: "PUT", body: JSON.stringify({ templates }),
      });
      viewProject(p.id, "templates");
    } catch (e) { fail(e); }
  });
  if (current) select(current);
}

function issueHtml(issues) {
  if (!issues.length) return `<p class="chip chip-ok">无问题</p>`;
  return issues.map(i => `
    <div class="issue">
      <span class="chip ${i.severity === "error" ? "chip-err" : "chip-warn"}">${esc(i.severity)}</span>
      <span><strong>[${esc(i.code)}]</strong> ${esc(i.message)}
        ${i.field ? `<span class="muted"> · 字段 ${esc(i.field)}</span>` : ""}
        ${i.device_index != null ? `<span class="muted"> · 第 ${i.device_index + 1} 行</span>` : ""}
        ${i.hint ? `<br><span class="hint">${esc(i.hint)}</span>` : ""}
      </span>
    </div>`).join("");
}

async function runValidate(pid, template, targetSel) {
  const target = $(targetSel);
  target.innerHTML = `<p class="muted">校验中…</p>`;
  try {
    const q = template ? "?template=" + encodeURIComponent(template) : "";
    const r = await api(`/projects/${encodeURIComponent(pid)}/validate${q}`, { method: "POST" });
    target.innerHTML = `<h3>校验结果（error ${r.error_count}）</h3>${issueHtml(r.issues)}`;
  } catch (e) { target.innerHTML = `<p class="form-error">${esc(e.message)}</p>`; }
}

/* 变量 */
function renderVars(body, p) {
  const vars = p.variables || {};
  body.innerHTML = `
    <div class="card" style="max-width:640px">
      <h3>项目变量（模板 {{var}} 取值）</h3>
      <div class="tablewrap"><table>
        <thead><tr><th>变量名</th><th>值</th><th></th></tr></thead>
        <tbody id="var-rows">
          ${Object.entries(vars).map(([k, v]) => varRow(k, v)).join("")
            || `<tr><td colspan="3" class="muted">暂无变量</td></tr>`}
        </tbody>
      </table></div>
      <div class="btn-row">
        <button type="button" class="btn" id="var-add">＋ 加一个</button>
        <button type="button" class="btn btn-primary" id="var-save">保存变量</button>
      </div>
    </div>`;
  function varRow(k, v) {
    return `<tr><td><input class="var-k" value="${esc(k)}" aria-label="变量名"></td>
      <td><input class="var-v" value="${esc(v)}" aria-label="变量值"></td>
      <td><button type="button" class="btn btn-danger btn-sm" data-rm>删</button></td></tr>`;
  }
  $("#var-add").addEventListener("click", () => {
    $("#var-rows").insertAdjacentHTML("beforeend", varRow("", ""));
    bindVarDelete();
  });
  function bindVarDelete() {
    $$("#var-rows [data-rm]").forEach(b => b.onclick = () => b.closest("tr").remove());
  }
  bindVarDelete();
  $("#var-save").addEventListener("click", async () => {
    const variables = {};
    $$("#var-rows tr").forEach(tr => {
      const k = tr.querySelector(".var-k").value.trim();
      if (k) variables[k] = tr.querySelector(".var-v").value;
    });
    try {
      S.project = await api("/projects/" + encodeURIComponent(p.id), {
        method: "PUT", body: JSON.stringify({ variables }),
      });
      toast("变量已保存");
      viewProject(p.id, "vars");
    } catch (e) { fail(e); }
  });
}

/* 凭据：只写脱敏 —— 显示 label + ******，只允许写入新值 */
function renderCreds(body, p) {
  const creds = p.credentials || {};
  body.innerHTML = `
    <div class="card" style="max-width:640px">
      <h3>凭据（write-only）</h3>
      <p class="hint">服务端永不回传明文凭据（显示为 ******）。在下方输入新值即覆盖旧值；
      留空保存则保留旧值。落盘走 secrets 保护。</p>
      <div class="tablewrap"><table>
        <thead><tr><th>键</th><th>标签</th><th>当前值</th><th>新值</th></tr></thead>
        <tbody>
          ${Object.entries(creds).map(([k, c]) => `
            <tr><td class="mono">${esc(k)}</td><td>${esc(c.label || "")}</td>
            <td><span class="chip chip-dim">******</span></td>
            <td><input type="password" data-cred="${esc(k)}" placeholder="不修改请留空" autocomplete="new-password"></td></tr>`).join("")
            || `<tr><td colspan="4" class="muted">暂无凭据。在生成页使用模板时，未提供的变量会进入校验问题。</td></tr>`}
        </tbody>
      </table></div>
      <div class="field" style="margin-top:12px">
        <label for="cred-newkey">新增凭据键（可选）</label>
        <input id="cred-newkey" placeholder="例如 radius_secret">
      </div>
      <div class="field">
        <label for="cred-newval">新凭据值</label>
        <input id="cred-newval" type="password" autocomplete="new-password">
      </div>
      <button type="button" class="btn btn-primary" id="cred-save">保存凭据</button>
    </div>`;
  $("#cred-save").addEventListener("click", async () => {
    const credentials = {};
    $$("[data-cred]", body).forEach(inp => { if (inp.value) credentials[inp.dataset.cred] = inp.value; });
    const nk = $("#cred-newkey").value.trim();
    const nv = $("#cred-newval").value;
    if (nk && nv) credentials[nk] = nv;
    if (!Object.keys(credentials).length) { toast("没有要保存的凭据", true); return; }
    try {
      S.project = await api("/projects/" + encodeURIComponent(p.id), {
        method: "PUT", body: JSON.stringify({ credentials }),
      });
      toast("凭据已保存（服务端脱敏显示）");
      viewProject(p.id, "creds");
    } catch (e) { fail(e); }
  });
}

/* 设置：按后端返回的 settings 键值泛化渲染 */
function renderSettings(body, p) {
  const settings = p.settings || {};
  body.innerHTML = `
    <div class="card" style="max-width:640px">
      <h3>项目设置</h3>
      <div class="form-grid">
        ${Object.entries(settings).map(([k, v]) => `
          <div class="field">
            <label for="set-${esc(k)}">${esc(k)}</label>
            ${typeof v === "boolean"
              ? `<input type="checkbox" id="set-${esc(k)}" data-set="${esc(k)}" data-kind="bool" ${v ? "checked" : ""}>`
              : `<input id="set-${esc(k)}" data-set="${esc(k)}" data-kind="${typeof v}" value="${esc(v)}">`}
          </div>`).join("") || `<p class="muted">无设置项</p>`}
      </div>
      <button type="button" class="btn btn-primary" id="set-save">保存设置</button>
      <p class="hint">仅接受后端已知设置键；未知键会被服务端忽略。</p>
    </div>`;
  $("#set-save").addEventListener("click", async () => {
    const settings = {};
    $$("[data-set]", body).forEach(inp => {
      const k = inp.dataset.set;
      if (inp.dataset.kind === "bool") settings[k] = inp.checked;
      else if (inp.dataset.kind === "number") settings[k] = Number(inp.value);
      else settings[k] = inp.value;
    });
    try {
      S.project = await api("/projects/" + encodeURIComponent(p.id), {
        method: "PUT", body: JSON.stringify({ settings }),
      });
      toast("设置已保存");
      viewProject(p.id, "settings");
    } catch (e) { fail(e); }
  });
}

/* 生成：校验 → plan 预演（diff）→ generate 写盘 → 输出下载 */
function renderGenerate(body, p) {
  const tplNames = Object.keys(p.templates || {});
  const last = p.last_generation || {};
  body.innerHTML = `
    <div class="stack">
      <div class="card">
        <h3>生成流水线</h3>
        <div class="field" style="max-width:320px">
          <label for="gen-tpl">目标模板</label>
          <select id="gen-tpl">
            <option value="">（默认/全部）</option>
            ${tplNames.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join("")}
          </select>
        </div>
        <div class="btn-row">
          <button type="button" class="btn" id="gen-validate">1. 校验</button>
          <button type="button" class="btn" id="gen-plan">2. 预演 Diff</button>
          <button type="button" class="btn btn-primary" id="gen-run">3. 生成写盘</button>
        </div>
        ${last.time ? `<p class="hint">上次生成：${esc(last.time)}</p>` : ""}
      </div>
      <div class="card" id="gen-validate-out"><h3>校验</h3><p class="muted">未执行。</p></div>
      <div class="card" id="gen-plan-out"><h3>预演</h3><p class="muted">未执行。</p></div>
      <div class="card" id="gen-run-out"><h3>写盘结果</h3><p class="muted">未执行。</p></div>
      <div class="card" id="gen-outputs"><h3>输出文件</h3><p class="muted">生成后在此下载。</p></div>
    </div>`;

  const tpl = () => $("#gen-tpl").value;
  const qs = () => tpl() ? "?template=" + encodeURIComponent(tpl()) : "";
  const pid = encodeURIComponent(p.id);

  $("#gen-validate").addEventListener("click", async () => {
    const out = $("#gen-validate-out");
    out.innerHTML = "<h3>校验</h3><p class='muted'>校验中…</p>";
    try {
      const r = await api(`/projects/${pid}/validate${qs()}`, { method: "POST" });
      out.innerHTML = `<h3>校验（error ${r.error_count} / 共 ${r.issues.length}）</h3>${issueHtml(r.issues)}`;
    } catch (e) { out.innerHTML = `<h3>校验</h3><p class="form-error">${esc(e.message)}</p>`; }
  });

  $("#gen-plan").addEventListener("click", async () => {
    const out = $("#gen-plan-out");
    out.innerHTML = "<h3>预演</h3><p class='muted'>预演中…</p>";
    try {
      const r = await api(`/projects/${pid}/plan${qs()}`, { method: "POST" });
      out.innerHTML = `
        <h3>预演：${esc(r.template || "默认")} → ${esc(r.out_dir)}</h3>
        <div class="stat-row">
          <span class="chip">共 ${r.total}</span>
          <span class="chip chip-ok">新增 ${r.added}</span>
          <span class="chip chip-warn">变更 ${r.changed}</span>
          <span class="chip chip-dim">未变 ${r.unchanged}</span>
          ${r.errors.length ? `<span class="chip chip-err">错误 ${r.errors.length}</span>` : ""}
        </div>
        ${r.errors.length ? `<div>${r.errors.map(x => `<p class="form-error">${esc(x)}</p>`).join("")}</div>` : ""}
        ${r.warnings.length ? `<div>${r.warnings.map(x => `<p class="hint">${esc(x)}</p>`).join("")}</div>` : ""}
        <div class="tablewrap"><table>
          <thead><tr><th>文件</th><th>状态</th><th>设备行</th><th>错误</th></tr></thead>
          <tbody>${r.files.map(f => `
            <tr><td class="mono">${esc(f.name)}</td>
            <td class="status-${esc(f.status)}">${esc(f.status)}</td>
            <td>${f.device_index == null ? "—" : f.device_index + 1}</td>
            <td class="status-error">${esc(f.error || "")}</td></tr>`).join("")}
          </tbody>
        </table></div>`;
    } catch (e) { out.innerHTML = `<h3>预演</h3><p class="form-error">${esc(e.message)}</p>`; }
  });

  $("#gen-run").addEventListener("click", async () => {
    const out = $("#gen-run-out");
    if (!confirm("确认生成并写盘到数据目录 output/？")) return;
    out.innerHTML = "<h3>写盘结果</h3><p class='muted'>生成中…</p>";
    try {
      const r = await api(`/projects/${pid}/generate${qs()}`, { method: "POST" });
      out.innerHTML = `
        <h3>写盘完成</h3>
        <div class="stat-row">
          <span class="chip chip-ok">写入 ${r.written}</span>
          <span class="chip ${r.errors.length ? "chip-err" : "chip-dim"}">错误 ${r.errors.length}</span>
        </div>
        ${r.errors.length ? `<div>${r.errors.map(x => `<p class="form-error">${esc(x)}</p>`).join("")}</div>` : ""}
        <p class="hint mono">${esc(r.out_dir || "")}</p>`;
      loadOutputs(p.id);
    } catch (e) { out.innerHTML = `<h3>写盘结果</h3><p class="form-error">${esc(e.message)}</p>`; }
  });

  loadOutputs(p.id);
}

async function loadOutputs(pid) {
  const out = $("#gen-outputs");
  if (!out) return;
  try {
    const r = await api("/projects/" + encodeURIComponent(pid) + "/outputs");
    const files = r.files || [];
    out.innerHTML = `
      <h3>输出文件（${files.length}）</h3>
      ${r.generated_at ? `<p class="hint">生成时间：${esc(r.generated_at)}</p>` : ""}
      ${files.length ? `<div class="tablewrap"><table>
        <thead><tr><th>文件</th><th>大小</th><th></th></tr></thead>
        <tbody>${files.map(f => `
          <tr><td class="mono">${esc(f.name)}</td><td>${f.size} B</td>
          <td><button type="button" class="btn btn-sm" data-dl="${esc(f.name)}">下载</button></td></tr>`).join("")}
        </tbody></table></div>` : `<p class="muted">尚无输出文件。</p>`}`;
    $$("[data-dl]", out).forEach(btn => btn.addEventListener("click", () => downloadOutput(pid, btn.dataset.dl)));
  } catch (e) {
    out.innerHTML = `<h3>输出文件</h3><p class="form-error">${esc(e.message)}</p>`;
  }
}

async function downloadOutput(pid, name) {
  try {
    const res = await fetch("/api/v1/projects/" + encodeURIComponent(pid) + "/outputs/" + encodeURIComponent(name),
      { headers: { Authorization: "Bearer " + S.token } });
    if (!res.ok) throw new ApiError(res.status, "下载失败 HTTP " + res.status);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  } catch (e) { fail(e); }
}

/* ── 视图：部署台（DHCP 片段 + TFTP） ── */

async function viewDeploy() {
  setStrip("部署台", "");
  const view = $("#view");
  view.innerHTML = `
    <div class="stack">
      <div class="card">
        <h3>DHCP 片段（option 66/67 或华为 EasyDeploy 146）</h3>
        <form id="dhcp-form">
          <div class="form-grid">
            <div class="field"><label for="dh-ip">TFTP 服务器 IP</label>
              <input id="dh-ip" required placeholder="192.0.2.10" value="192.0.2.10"></div>
            <div class="field"><label for="dh-boot">Bootfile（可选）</label>
              <input id="dh-boot" placeholder="例如 S5700.cc"></div>
            <div class="field"><label for="dh-vlan">管理 VLAN</label>
              <input id="dh-vlan" value="11"></div>
            <div class="field"><label for="dh-net">网段</label>
              <input id="dh-net" value="192.168.100.0"></div>
            <div class="field"><label for="dh-gw">网关</label>
              <input id="dh-gw" value="192.168.100.254"></div>
            <div class="field"><label for="dh-mode">模式</label>
              <select id="dh-mode"><option value="67">option 67</option><option value="146">华为 146 EasyDeploy</option></select></div>
            <div class="field"><label for="dh-url">fileserver URL（146 模式可选）</label>
              <input id="dh-url" placeholder="ftp://…"></div>
          </div>
          <button type="submit" class="btn btn-primary">生成片段</button>
        </form>
        <div id="dhcp-out" style="margin-top:12px"></div>
      </div>
      <div class="card">
        <h3>内置 TFTP 服务器</h3>
        <div id="tftp-status"><p class="muted">读取状态…</p></div>
        <form id="tftp-form" class="form-grid" style="margin-top:10px">
          <div class="field"><label for="tf-root">根目录（留空 = 数据目录 output/）</label>
            <input id="tf-root" placeholder="必须位于数据目录内"></div>
          <div class="field"><label for="tf-port">端口</label>
            <input id="tf-port" type="number" value="69" min="1" max="65535"></div>
          <div class="field"><label for="tf-max">最大并发</label>
            <input id="tf-max" type="number" value="500" min="1" max="10000"></div>
        </form>
        <div class="btn-row">
          <button type="button" class="btn btn-primary" id="tftp-start">启动</button>
          <button type="button" class="btn btn-danger" id="tftp-stop">停止</button>
        </div>
        <p class="hint">TFTP 无鉴权，仅应在受控开局网段启用；根目录强制限制在数据目录内。</p>
      </div>
    </div>`;

  $("#dhcp-form").addEventListener("submit", async ev => {
    ev.preventDefault();
    const body = {
      tftp_ip: $("#dh-ip").value.trim(),
      bootfile: $("#dh-boot").value.trim(),
      mgmt_vlan: $("#dh-vlan").value.trim() || "11",
      network: $("#dh-net").value.trim(),
      gateway: $("#dh-gw").value.trim(),
      mode: $("#dh-mode").value,
      fileserver_url: $("#dh-url").value.trim(),
    };
    try {
      const r = await api("/dhcp/snippet", { method: "POST", body: JSON.stringify(body) });
      $("#dhcp-out").innerHTML = `
        <pre class="code" id="dhcp-pre">${esc(r.snippet)}</pre>
        <button type="button" class="btn btn-sm" id="dhcp-copy">复制片段</button>`;
      $("#dhcp-copy").addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(r.snippet);
          toast("已复制到剪贴板");
        } catch (e) {
          const range = document.createRange();
          range.selectNodeContents($("#dhcp-pre"));
          const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
          toast("已选中，请手动复制");
        }
      });
    } catch (e) { fail(e); }
  });

  async function refreshTftp() {
    try {
      const st = await api("/tftp/status");
      $("#tftp-status").innerHTML = st.running
        ? `<p><span class="dot dot-on"></span>运行中 · 端口 <span class="mono">${esc(st.port)}</span>
           · 根 <span class="mono">${esc(st.root)}</span> · 已下发 <span class="mono">${st.deployed_count}</span></p>`
        : `<p><span class="dot dot-off"></span>未运行</p>`;
    } catch (e) { $("#tftp-status").innerHTML = `<p class="form-error">${esc(e.message)}</p>`; }
  }
  refreshTftp();

  $("#tftp-start").addEventListener("click", async () => {
    try {
      const r = await api("/tftp/start", { method: "POST", body: JSON.stringify({
        root: $("#tf-root").value.trim(),
        port: Number($("#tf-port").value) || 69,
        max_concurrent: Number($("#tf-max").value) || 500,
      }) });
      toast(r.message || ("TFTP 已启动，端口 " + r.port));
      refreshTftp();
    } catch (e) { fail(e); }
  });
  $("#tftp-stop").addEventListener("click", async () => {
    try {
      await api("/tftp/stop", { method: "POST" });
      toast("TFTP 已停止");
      refreshTftp();
    } catch (e) { fail(e); }
  });
}

/* ── 登录 ── */

async function boot() {
  // 公开健康检查：登录页显示版本
  fetch("/api/v1/health").then(r => r.json()).then(h => {
    $("#health-line").textContent = "API " + (h.version || "?") + " · " + (h.status === "ok" ? "在线" : "异常");
  }).catch(() => { $("#health-line").textContent = "API 不可达"; });

  S.token = localStorage.getItem(TOKEN_KEY) || "";
  if (S.token) {
    try {
      S.user = await api("/auth/me");
    } catch (e) {
      if (e.status !== 401) toast(e.message, true);
      S.token = "";
    }
  }
  if (S.user) $("#whoami").textContent = "@ " + (S.user.username || "admin");

  $("#login-form").addEventListener("submit", async ev => {
    ev.preventDefault();
    const errEl = $("#login-error");
    errEl.classList.add("hidden");
    try {
      const r = await api("/auth/login", { method: "POST", body: JSON.stringify({
        username: $("#login-user").value.trim(),
        password: $("#login-pass").value,
      }) });
      saveToken(r.access_token);
      S.user = { username: r.username };
      $("#whoami").textContent = "@ " + r.username;
      location.hash = "#/projects";
      route();
    } catch (e) {
      errEl.textContent = e.message;
      errEl.classList.remove("hidden");
    }
  });
  $("#btn-logout").addEventListener("click", () => logout(true));

  window.addEventListener("hashchange", route);
  if (!location.hash) location.hash = "#/projects";
  await route();
}

boot();