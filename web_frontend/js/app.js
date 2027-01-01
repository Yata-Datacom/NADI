/* NADI Web 控制台 — 原生 JS SPA（无构建链）。
 * 哈希路由：#/projects（默认）、#/project/<id>、#/generate/<id>、#/deploy。
 * JWT 只存内存（刷新需重登），401 一律回登录页。 */
"use strict";

const state = { token: null, user: null, project: null };
const $ = (sel) => document.querySelector(sel);
const content = () => $("#content");

function toast(msg, isErr) {
  const el = $("#toast");
  el.textContent = msg;
  el.className = "toast" + (isErr ? " err" : "");
  el.classList.remove("hidden");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.add("hidden"), 3500);
}

async function api(path, opts = {}) {
  const headers = opts.headers || {};
  if (state.token) headers["Authorization"] = "Bearer " + state.token;
  if (opts.json !== undefined) {
    headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(opts.json);
  }
  const res = await fetch(path, { method: opts.method || "GET", headers, body: opts.body });
  if (res.status === 401 && state.token) {
    logout();
    throw new Error("会话已失效，请重新登录");
  }
  if (!res.ok) {
    let detail = "请求失败 (" + res.status + ")";
    try {
      const data = await res.json();
      const d = data.detail;
      // FastAPI 422 的 detail 是数组：展开成可读文本，避免 [object Object]
      detail = Array.isArray(d)
        ? (d.map((x) => x.msg || JSON.stringify(x)).join("; ") || detail)
        : (d || detail);
    } catch (_) { /* ignore */ }
    throw new Error(detail);
  }
  if (res.headers.get("content-type")?.includes("application/json")) return res.json();
  return res.text();
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function showLogin() {
  $("#view-login").classList.remove("hidden");
  $("#view-main").classList.add("hidden");
}

function showMain() {
  $("#view-login").classList.add("hidden");
  $("#view-main").classList.remove("hidden");
  $("#whoami").textContent = state.user ? state.user.username : "";
}

function logout() {
  state.token = null; state.user = null;
  location.hash = "#/login";
  showLogin();
}

/* ── 登录 ── */
$("#login-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const errEl = $("#login-error");
  errEl.classList.add("hidden");
  try {
    const data = await api("/api/v1/auth/login", {
      method: "POST",
      json: { username: $("#login-user").value, password: $("#login-pass").value },
    });
    state.token = data.access_token;
    state.user = { username: data.username };
    location.hash = "#/projects";
  } catch (e) {
    errEl.textContent = e.message;
    errEl.classList.remove("hidden");
  }
});
$("#btn-logout").addEventListener("click", logout);

/* ── 项目列表 ── */
async function viewProjects() {
  showMain();
  content().innerHTML = `<div class="card"><h2>方案项目</h2>
    <div class="row"><input id="new-name" placeholder="新项目名称（如：办公区接入开局）" style="width:320px">
    <button class="primary" id="btn-create">新建项目</button></div></div>
    <div class="card"><table><thead><tr><th>名称</th><th>设备数</th><th>模板数</th><th>最后修改</th><th></th></tr></thead>
    <tbody id="proj-rows"><tr><td colspan="5" class="muted">加载中…</td></tr></tbody></table></div>`;
  $("#btn-create").onclick = async () => {
    try {
      const p = await api("/api/v1/projects", { method: "POST", json: { name: $("#new-name").value } });
      toast("已创建：" + p.name);
      location.hash = "#/project/" + encodeURIComponent(p.id);
    } catch (e) { toast(e.message, true); }
  };
  try {
    const data = await api("/api/v1/projects");
    const rows = data.projects.map((p) =>
      `<tr class="clickable" data-id="${esc(p.id)}"><td>${esc(p.name)}</td>
       <td>${p.device_count}</td><td>${p.template_count}</td><td>${esc(p.modified)}</td>
       <td><button class="danger" data-del="${esc(p.id)}">删除</button></td></tr>`).join("")
      || `<tr><td colspan="5" class="muted">暂无项目，先新建一个</td></tr>`;
    $("#proj-rows").innerHTML = rows;
    content().querySelectorAll("tr.clickable").forEach((tr) => {
      tr.onclick = (ev) => {
        if (ev.target.dataset.del) return;
        location.hash = "#/project/" + encodeURIComponent(tr.dataset.id);
      };
    });
    content().querySelectorAll("[data-del]").forEach((btn) => {
      btn.onclick = async (ev) => {
        ev.stopPropagation();
        if (!confirm("确认删除项目 " + btn.dataset.del + " ？")) return;
        try { await api("/api/v1/projects/" + encodeURIComponent(btn.dataset.del), { method: "DELETE" }); toast("已删除"); viewProjects(); }
        catch (e) { toast(e.message, true); }
      };
    });
  } catch (e) { toast(e.message, true); }
}

/* ── 项目详情 ── */
async function viewProject(pid) {
  showMain();
  let p;
  try { p = await api("/api/v1/projects/" + encodeURIComponent(pid)); }
  catch (e) { content().innerHTML = `<div class="card error">${esc(e.message)}</div>`; return; }
  state.project = p;
  const cols = ["hostname", "type", "esn", "note"];
  const devRows = p.devices.map((d, i) =>
    `<tr>${cols.map((c) => `<td><input data-dev="${i}" data-col="${c}" value="${esc(d[c] ?? "")}"></td>`).join("")}
     <td><button class="danger" data-delrow="${i}">删</button></td></tr>`).join("");
  const varRows = Object.entries(p.variables).map(([k, v]) =>
    `<div class="row"><input data-var="${esc(k)}" value="${esc(k)}" style="width:180px">
     <input data-varval="${esc(k)}" value="${esc(v)}" style="width:260px">
     <button class="danger" data-delvar="${esc(k)}">删</button></div>`).join("");
  const credRows = Object.entries(p.credentials).map(([k, c]) =>
    `<div class="row"><span style="width:140px">${esc(k)}</span>
     <input data-cred="${esc(k)}" placeholder="（不修改请留空）" type="password" style="width:260px"></div>`).join("")
    || `<p class="muted">暂无凭据</p>`;
  const tplNames = Object.keys(p.templates);
  content().innerHTML = `
    <div class="card"><div class="row">
      <h2 style="margin:0">${esc(p.name)}</h2>
      <span class="muted">id: ${esc(p.id)} · 修改于 ${esc(p.modified)}</span>
      <span style="flex:1"></span>
      <button id="btn-goto-gen">生成配置 →</button>
      <button id="btn-saveproj">保存</button></div></div>
    <div class="card"><h2>设备清单（${p.devices.length}）</h2>
      <table><thead><tr>${cols.map((c) => `<th>${c}</th>`).join("")}<th></th></tr></thead>
      <tbody id="dev-rows">${devRows || `<tr><td colspan="${cols.length + 1}" class="muted">暂无设备</td></tr>`}</tbody></table>
      <div class="row" style="margin-top:10px"><button id="btn-addrow">＋ 添加设备</button></div></div>
    <div class="grid2">
      <div class="card"><h2>模板</h2>
        <div class="row"><select id="tpl-select">${tplNames.map((n) => `<option${n === p.settings.default_template ? " selected" : ""}>${esc(n)}</option>`).join("")}</select></div>
        <h3>模板内容</h3>
        <textarea id="tpl-text" rows="10">${esc(p.templates[tplNames[0]]?.text || "")}</textarea>
        <div class="row" style="margin-top:8px">
          <input id="tpl-newname" placeholder="新模板名（如 core-switch.cfg）" style="width:240px">
          <button id="btn-addtpl">添加/覆盖当前模板</button></div></div>
      <div class="card"><h2>项目变量</h2><div id="var-list">${varRows || `<p class="muted">暂无变量</p>`}</div>
        <div class="row" style="margin-top:8px"><input id="var-newk" placeholder="变量名" style="width:160px">
        <input id="var-newv" placeholder="值" style="width:200px"><button id="btn-addvar">添加</button></div>
        <h2 style="margin-top:18px">凭据（只写，回显 ******）</h2>${credRows}
        <div class="row" style="margin-top:8px"><input id="cred-newk" placeholder="凭据名（如 radius_pwd）" style="width:220px">
        <input id="cred-newv" type="password" placeholder="值" style="width:200px"><button id="btn-addcred">添加</button></div></div>
    </div>
    <div class="card"><h2>设置</h2><div class="kv">
      <label>文件名规则</label><select id="set-filename_rule">
        ${["hostname", "esn", "__single__"].map((r) => `<option${p.settings.filename_rule === r ? " selected" : ""}>${r}</option>`).join("")}</select>
      <label>扩展名</label><input id="set-extension" value="${esc(p.settings.extension)}" style="width:100px">
      <label>EOL</label><select id="set-eol">${["crlf", "lf"].map((r) => `<option${p.settings.eol === r ? " selected" : ""}>${r}</option>`).join("")}</select>
      <label>范围</label><select id="set-scope">${["all", "type"].map((r) => `<option${p.settings.scope === r ? " selected" : ""}>${r}</option>`).join("")}</select>
      <label>默认模板</label><select id="set-default_template">${tplNames.map((n) => `<option${p.settings.default_template === n ? " selected" : ""}>${esc(n)}</option>`).join("")}</select>
    </div></div>`;
  $("#btn-goto-gen").onclick = () => { location.hash = "#/generate/" + encodeURIComponent(pid); };
  $("#btn-saveproj").onclick = saveProject;
  $("#btn-addrow").onclick = () => { p.devices.push({ hostname: "", type: "", esn: "" }); viewProject(pid); };
  content().querySelectorAll("[data-delrow]").forEach((b) => {
    b.onclick = () => { p.devices.splice(Number(b.dataset.delrow), 1); viewProject(pid); };
  });
  $("#btn-addtpl").onclick = () => {
    const name = $("#tpl-newname").value.trim() || $("#tpl-select").value;
    if (!name) return toast("请输入模板名", true);
    p.templates = p.templates || {};
    p.templates[name] = { text: $("#tpl-text").value, type: "" };
    saveProject();
  };
  $("#tpl-select").onchange = () => { $("#tpl-text").value = p.templates[$("#tpl-select").value]?.text || ""; };
  $("#btn-addvar").onclick = () => {
    const k = $("#var-newk").value.trim();
    if (!k) return;
    p.variables[k] = $("#var-newv").value;
    saveProject();
  };
  content().querySelectorAll("[data-delvar]").forEach((b) => {
    b.onclick = () => { delete p.variables[b.dataset.delvar]; saveProject(); };
  });
  $("#btn-addcred").onclick = () => {
    const k = $("#cred-newk").value.trim();
    if (!k || !$("#cred-newv").value) return toast("凭据名和值必填", true);
    window._credQueue = Object.assign(window._credQueue || {}, { [k]: $("#cred-newv").value });
    saveProject();
  };
}

async function saveProject() {
  const p = state.project;
  if (!p) return;
  // 收集设备表编辑
  document.querySelectorAll("[data-dev]").forEach((inp) => {
    const dev = p.devices[Number(inp.dataset.dev)];
    if (dev) dev[inp.dataset.col] = inp.value;
  });
  // 模板（当前选中的）
  const tplName = $("#tpl-select")?.value;
  if (tplName && $("#tpl-text")) p.templates[tplName] = { text: $("#tpl-text").value, type: p.templates[tplName]?.type || "" };
  // 变量改名
  const vars = {};
  document.querySelectorAll("[data-var]").forEach((inp) => {
    const val = document.querySelector(`[data-varval="${CSS.escape(inp.dataset.var)}"]`);
    vars[inp.value.trim()] = val ? val.value : "";
  });
  p.variables = vars;
  const settings = {
    filename_rule: $("#set-filename_rule")?.value,
    extension: $("#set-extension")?.value,
    eol: $("#set-eol")?.value,
    scope: $("#set-scope")?.value,
    default_template: $("#set-default_template")?.value,
  };
  const body = { devices: p.devices, templates: p.templates, variables: p.variables, settings };
  if (window._credQueue && Object.keys(window._credQueue).length) {
    body.credentials = window._credQueue;
    window._credQueue = null;
  }
  try {
    const updated = await api("/api/v1/projects/" + encodeURIComponent(p.id), { method: "PUT", json: body });
    state.project = updated;
    toast("已保存");
    viewProject(p.id);
  } catch (e) { toast(e.message, true); }
}

/* ── 生成 ── */
async function viewGenerate(pid) {
  showMain();
  let p;
  try { p = await api("/api/v1/projects/" + encodeURIComponent(pid)); }
  catch (e) { content().innerHTML = `<div class="card error">${esc(e.message)}</div>`; return; }
  const tplNames = Object.keys(p.templates);
  content().innerHTML = `
    <div class="card"><div class="row"><h2 style="margin:0">生成配置 · ${esc(p.name)}</h2>
      <span style="flex:1"></span>
      <select id="gen-tpl">${tplNames.map((n) => `<option${n === p.settings.default_template ? " selected" : ""}>${esc(n)}</option>`).join("")}</select>
      <button id="btn-validate">校验</button><button id="btn-plan">预演（不写盘）</button>
      <button class="primary" id="btn-generate">确认生成</button></div></div>
    <div class="card"><h2>校验问题</h2><div id="issues" class="muted">尚未校验</div></div>
    <div class="card"><h2>生成预演</h2><div id="plan-out" class="muted">尚未预演</div></div>
    <div class="card"><h2>输出文件</h2><div id="outputs" class="muted">尚未生成</div></div>`;
  const tpl = () => $("#gen-tpl").value;
  $("#btn-validate").onclick = async () => {
    try {
      const r = await api(`/api/v1/projects/${encodeURIComponent(pid)}/validate?template=${encodeURIComponent(tpl())}`, { method: "POST" });
      $("#issues").innerHTML = r.issues.length
        ? `<table><thead><tr><th>级别</th><th>位置</th><th>问题</th><th>建议</th></tr></thead><tbody>${r.issues.map((i) =>
            `<tr><td>${i.severity === "error" ? "❌ error" : "⚠️ warn"}</td><td>${esc(i.device_label)}</td>
             <td>${esc(i.message)}</td><td>${esc(i.hint)}</td></tr>`).join("")}</tbody></table>`
        : `<span class="ok">✔ 无问题</span>`;
    } catch (e) { toast(e.message, true); }
  };
  $("#btn-plan").onclick = async () => {
    try {
      const r = await api(`/api/v1/projects/${encodeURIComponent(pid)}/plan?template=${encodeURIComponent(tpl())}`, { method: "POST" });
      $("#plan-out").innerHTML = `<p>新增 <b class="ok">${r.added}</b> · 变更 <b style="color:var(--amber)">${r.changed}</b> ·
        无变化 ${r.unchanged} · 输出目录 <code>${esc(r.out_dir)}</code></p>
        ${r.errors.length ? `<p class="error">${r.errors.map(esc).join("<br>")}</p>` : ""}
        <table><thead><tr><th>文件</th><th>状态</th></tr></thead><tbody>${r.files.map((f) =>
          `<tr><td>${esc(f.name)}</td><td><span class="badge ${esc(f.status)}">${esc(f.status)}</span>${f.error ? ` <span class="error">${esc(f.error)}</span>` : ""}</td></tr>`).join("")}</tbody></table>`;
    } catch (e) { toast(e.message, true); }
  };
  $("#btn-generate").onclick = async () => {
    if (!confirm("确认将配置写入输出目录？")) return;
    try {
      const r = await api(`/api/v1/projects/${encodeURIComponent(pid)}/generate?template=${encodeURIComponent(tpl())}`, { method: "POST" });
      $("#plan-out").innerHTML = `<p class="ok">已写入 ${r.written} 个文件</p>${r.errors.length ? `<p class="error">${r.errors.map(esc).join("<br>")}</p>` : ""}`;
      loadOutputs(pid);
      toast("生成完成");
    } catch (e) { toast(e.message, true); }
  };
  loadOutputs(pid);
}

async function loadOutputs(pid) {
  try {
    const r = await api(`/api/v1/projects/${encodeURIComponent(pid)}/outputs`);
    $("#outputs").innerHTML = r.files.length
      ? `<p class="muted">${esc(r.out_dir)} · ${esc(r.generated_at)}</p><table><thead><tr><th>文件</th><th>大小</th><th></th></tr></thead><tbody>${r.files.map((f) =>
          `<tr><td>${esc(f.name)}</td><td>${f.size} B</td>
           <td><button data-dl="${esc(f.name)}">下载</button></td></tr>`).join("")}</tbody></table>`
      : `<span class="muted">尚无输出文件</span>`;
    content().querySelectorAll("[data-dl]").forEach((btn) => {
      btn.onclick = async () => {
        try {
          // 带 JWT 取回内容再触发下载（直接 <a href> 不会带 Authorization 头）
          const text = await api(`/api/v1/projects/${encodeURIComponent(pid)}/outputs/${encodeURIComponent(btn.dataset.dl)}`);
          const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
          const a = document.createElement("a");
          a.href = URL.createObjectURL(blob);
          a.download = btn.dataset.dl;
          a.click();
          URL.revokeObjectURL(a.href);
        } catch (e) { toast(e.message, true); }
      };
    });
  } catch (e) { /* 输出加载失败不阻塞 */ }
}

/* ── 部署 ── */
async function viewDeploy() {
  showMain();
  content().innerHTML = `
    <div class="card"><h2>DHCP 配置片段（option 66/67 或华为 66/146 EasyDeploy）</h2>
      <div class="row">
        <label>TFTP 服务器 IP <input id="dhcp-ip" value="192.0.2.10" style="width:140px"></label>
        <label>引导文件名 <input id="dhcp-boot" placeholder="空=默认" style="width:160px"></label>
        <label>模式 <select id="dhcp-mode"><option value="67">67（通用 PXE）</option><option value="146">146（华为 EasyDeploy）</option></select></label>
        <label>管理 VLAN <input id="dhcp-vlan" value="11" style="width:70px"></label>
        <label>网段 <input id="dhcp-net" value="192.168.100.0" style="width:150px"></label>
        <label>网关 <input id="dhcp-gw" value="192.168.100.254" style="width:150px"></label>
        <button class="primary" id="btn-dhcp">生成片段</button></div>
      <textarea id="dhcp-out" rows="10" readonly style="margin-top:10px" class="hidden"></textarea>
      <div class="row" style="margin-top:8px"><button id="btn-dhcp-copy" class="hidden">复制到剪贴板</button></div></div>
    <div class="card"><h2>内置 TFTP 服务器</h2>
      <div class="row"><label>根目录（留空=输出目录） <input id="tftp-root" style="width:300px"></label>
        <label>端口 <input id="tftp-port" type="number" value="69" style="width:90px"></label>
        <button id="btn-tftp-start" class="primary">启动</button>
        <button id="btn-tftp-stop">停止</button>
        <span id="tftp-state" class="muted">状态未知</span></div>
      <p class="muted">TFTP 协议无鉴权，仅在受控开局网段启用。</p></div>`;
  $("#btn-dhcp").onclick = async () => {
    try {
      const r = await api("/api/v1/dhcp/snippet", { method: "POST", json: {
        tftp_ip: $("#dhcp-ip").value, bootfile: $("#dhcp-boot").value,
        mode: $("#dhcp-mode").value, mgmt_vlan: $("#dhcp-vlan").value,
        network: $("#dhcp-net").value, gateway: $("#dhcp-gw").value } });
      const out = $("#dhcp-out");
      out.value = r.snippet; out.classList.remove("hidden");
      $("#btn-dhcp-copy").classList.remove("hidden");
    } catch (e) { toast(e.message, true); }
  };
  $("#btn-dhcp-copy").onclick = async () => {
    try { await navigator.clipboard.writeText($("#dhcp-out").value); toast("已复制"); }
    catch (_) { toast("复制失败，请手动选择", true); }
  };
  const refreshTftp = async () => {
    try {
      const s = await api("/api/v1/tftp/status");
      $("#tftp-state").innerHTML = s.running
        ? `<span class="ok">● 运行中 · :${s.port} · root=${esc(s.root)} · 已下发 ${s.deployed_count}</span>`
        : "○ 已停止";
    } catch (e) { $("#tftp-state").textContent = e.message; }
  };
  $("#btn-tftp-start").onclick = async () => {
    try {
      await api("/api/v1/tftp/start", { method: "POST", json: {
        root: $("#tftp-root").value, port: Number($("#tftp-port").value) || 69 } });
      toast("TFTP 已启动"); refreshTftp();
    } catch (e) { toast(e.message, true); }
  };
  $("#btn-tftp-stop").onclick = async () => {
    try { await api("/api/v1/tftp/stop", { method: "POST" }); toast("TFTP 已停止"); refreshTftp(); }
    catch (e) { toast(e.message, true); }
  };
  refreshTftp();
}

/* ── 路由 ── */
function route() {
  const hash = location.hash || "#/projects";
  document.querySelectorAll("[data-nav]").forEach((a) =>
    a.classList.toggle("active", hash.startsWith("#/" + a.dataset.nav)));
  if (!state.token && hash !== "#/login") { showLogin(); return; }
  const m = hash.match(/^#\/project\/(.+)$/) || hash.match(/^#\/generate\/(.+)$/);
  if (hash.startsWith("#/project/")) return viewProject(decodeURIComponent(hash.slice(10)));
  if (hash.startsWith("#/generate/")) return viewGenerate(decodeURIComponent(hash.slice(11)));
  if (hash.startsWith("#/deploy")) return viewDeploy();
  return viewProjects();
}
window.addEventListener("hashchange", route);

(async function boot() {
  if (state.token) { showMain(); route(); } else { showLogin(); }
})();
