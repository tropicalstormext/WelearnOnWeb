import { encryptCredentials } from "/credential-crypto.js";

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

const state = {
  loggedIn: false,
  authBusy: false,
  courses: [],
  cid: null,
  units: [],
  unit: -1,
  mode: "accuracy",
  taskId: null,
  source: null,
  running: new Map(),
};

/* ---------------- 基础工具 ---------------- */

async function api(path, options = {}) {
  const init = { method: options.method ?? "GET", headers: {} };
  if (options.body !== undefined) {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(options.body);
  }
  const response = await fetch(path, init);
  let data = {};
  try {
    data = await response.json();
  } catch {
    /* 非 JSON 响应 */
  }
  if (!response.ok || data.ok === false) {
    const error = new Error(data.error || `请求失败（HTTP ${response.status}）`);
    error.payload = data;
    throw error;
  }
  return data;
}

function stamp() {
  return new Date().toLocaleTimeString("zh-CN", { hour12: false });
}

function log(level, message) {
  const box = $("#logs");
  const line = document.createElement("div");
  line.className = `log-line ${level}`;
  const ts = document.createElement("span");
  ts.className = "ts";
  ts.textContent = stamp();
  const msg = document.createElement("span");
  msg.className = "msg";
  msg.textContent = message;
  line.append(ts, msg);
  box.append(line);
  while (box.childElementCount > 600) box.firstElementChild.remove();
  box.scrollTop = box.scrollHeight;
}

function setHint(text, kind = "") {
  const hint = $("#loginHint");
  hint.textContent = text;
  hint.className = `hint ${kind}`;
}

/* ---------------- 登录 ---------------- */

function syncAuthPanel() {
  const locked = state.loggedIn || state.authBusy;
  $$("#loginCard input, #loginCard textarea, #loginTabs .tab").forEach((control) => {
    control.disabled = locked;
  });
  $("#loginBtn").disabled = state.authBusy;
  $("#loginBtn").textContent = state.authBusy
    ? (state.loggedIn ? "退出中…" : "登录中…")
    : (state.loggedIn ? "退出登录" : "登录");
  $("#cookieBtn").disabled = locked;
  $("#cookieBtn").textContent = state.authBusy && !state.loggedIn ? "处理中…" : "导入 Cookie";
  $("#logoutBtn").disabled = state.authBusy;
  $("#logoutBtn").hidden = !state.loggedIn;

  if (state.loggedIn) {
    $$("#loginTabs .tab").forEach((tab) => tab.classList.toggle("active", tab.dataset.tab === "account"));
    $$("#loginCard [data-pane]").forEach((pane) => pane.classList.toggle("active", pane.dataset.pane === "account"));
  }
}

async function logout() {
  if (!state.loggedIn || state.authBusy) return;
  state.authBusy = true;
  syncAuthPanel();
  try {
    await api("/api/auth/logout", { method: "POST" });
    closeStream();
    location.reload();
  } catch (error) {
    setHint(`退出失败：${error.message}`, "error");
    log("error", `退出失败：${error.message}`);
  } finally {
    state.authBusy = false;
    syncAuthPanel();
  }
}

async function afterLogin(courses, account = "") {
  state.loggedIn = true;
  $("#account").value = account;
  $("#password").value = "";
  $("#cookieInput").value = "";
  syncAuthPanel();
  state.courses = courses ?? [];
  state.cid = null;
  state.units = [];
  state.unit = -1;

  $("#authPill").textContent = "已登录";
  $("#authPill").className = "pill ok";
  $("#courseCard").dataset.disabled = "false";
  $("#unitCard").dataset.disabled = "true";
  $("#taskCard").dataset.disabled = "true";
  $("#startBtn").disabled = true;
  $("#refreshCourses").hidden = false;

  renderCourses();
  renderUnits();
  updateTaskHint();
  setHint("登录成功，选择课程后即可开始。", "success");
  log("sys", `登录成功，共 ${state.courses.length} 门课程`);
}

function renderCourses() {
  const box = $("#courseList");
  box.innerHTML = "";
  if (state.courses.length === 0) {
    box.innerHTML = '<p class="empty">没有可用课程</p>';
    return;
  }
  for (const course of state.courses) {
    const item = document.createElement("button");
    item.className = "item";
    item.type = "button";
    item.dataset.cid = course.cid;
    if (course.cid === state.cid) item.classList.add("active");

    const main = document.createElement("div");
    main.className = "item-main";
    main.innerHTML = `<div class="item-title"></div><div class="item-sub"></div>`;
    main.querySelector(".item-title").textContent = course.name;
    main.querySelector(".item-sub").textContent = `课程 ID ${course.cid}`;

    const badge = document.createElement("span");
    badge.className = "badge" + (course.progress >= 100 ? " good" : "");
    badge.textContent = `${course.progress}%`;

    item.append(main, badge);
    item.addEventListener("click", () => selectCourse(course.cid));
    box.append(item);
  }
}

async function selectCourse(cid) {
  state.cid = cid;
  state.unit = -1;
  renderCourses();
  $$("#courseList .item").forEach((item) => {
    item.classList.toggle("active", item.dataset.cid === cid);
  });

  $("#unitCard").dataset.disabled = "false";
  $("#unitList").innerHTML = '<p class="empty">加载单元…</p>';
  $("#unitCard").querySelector(".card-head h2").textContent = "选择单元";

  try {
    const data = await api(`/api/courses/${cid}/units`);
    state.units = data.units ?? [];
    renderUnits();
    $("#taskCard").dataset.disabled = "false";
    updateStartState();
    log("info", `已加载 ${state.units.length} 个单元`);
  } catch (error) {
    $("#unitList").innerHTML = `<p class="empty">加载失败：${error.message}</p>`;
    log("error", `加载单元失败：${error.message}`);
  }
}

function renderUnits() {
  const box = $("#unitList");
  box.innerHTML = "";
  if (state.units.length === 0) {
    box.innerHTML = '<p class="empty">先选择课程</p>';
    return;
  }

  const all = document.createElement("button");
  all.type = "button";
  all.className = "item" + (state.unit === -1 ? " active" : "");
  all.innerHTML = `<div class="item-main"><div class="item-title">全部单元</div><div class="item-sub">按顺序处理该课程下所有单元</div></div>`;
  all.addEventListener("click", () => {
    state.unit = -1;
    renderUnits();
    updateTaskHint();
  });
  box.append(all);

  for (const unit of state.units) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "item" + (state.unit === unit.index ? " active" : "");

    const main = document.createElement("div");
    main.className = "item-main";
    main.innerHTML = `<div class="item-title"></div><div class="item-sub"></div>`;
    main.querySelector(".item-title").textContent = `${unit.unitname} ${unit.name}`.trim();
    main.querySelector(".item-sub").textContent = `单元 ${unit.index + 1}`;

    const badge = document.createElement("span");
    badge.className = "badge" + (unit.visible ? " good" : " warn");
    badge.textContent = unit.visible ? "已开放" : "未开放";

    item.append(main, badge);
    item.addEventListener("click", () => {
      state.unit = unit.index;
      renderUnits();
      updateTaskHint();
    });
    box.append(item);
  }
}

function updateTaskHint() {
  if (!state.cid) {
    $("#taskHint").textContent = "先选择课程与单元";
    return;
  }
  const unit = state.units.find((item) => item.index === state.unit);
  const unitLabel = unit ? `${unit.unitname} ${unit.name}`.trim() : "全部单元";
  const course = state.courses.find((item) => item.cid === state.cid);
  $("#taskHint").textContent = `${course ? course.name : state.cid} · ${unitLabel}`;
  updateStartState();
}

function updateStartState() {
  const ready = state.loggedIn && state.cid && !state.taskId;
  $("#startBtn").disabled = !ready;
}

/* ---------------- 任务 ---------------- */

function setTaskPill(text, kind = "") {
  const pill = $("#taskPill");
  pill.textContent = text;
  pill.className = `pill ${kind}`.trim();
}

function resetStats() {
  $("#statTotal").textContent = "0";
  $("#statDone").textContent = "0";
  $("#statOk").textContent = "0";
  $("#statFail").textContent = "0";
  $("#barFill").style.width = "0%";
  $("#runningList").innerHTML = "";
  state.running.clear();
}

function handleStats(stats) {
  $("#statTotal").textContent = stats.total ?? 0;
  $("#statDone").textContent = stats.done ?? 0;
  $("#statOk").textContent = stats.ok ?? 0;
  $("#statFail").textContent = stats.fail ?? 0;
  const total = stats.total || 0;
  const percent = total > 0 ? Math.min(100, (stats.done / total) * 100) : 0;
  $("#barFill").style.width = `${percent}%`;
}

function handleChapter(event) {
  const { action, location, elapsed, planned, note } = event;

  if (action === "start") {
    const row = document.createElement("div");
    row.className = "run-row";
    row.innerHTML = `<span class="name"></span><span class="mini-bar"><span class="mini-fill"></span></span><span class="time"></span>`;
    row.querySelector(".name").textContent = location;
    row.querySelector(".time").textContent = planned !== undefined ? `0 / ${planned}s` : "进行中";
    $("#runningList").append(row);
    state.running.set(location, { row, elapsed: 0, planned: planned ?? 0 });
    return;
  }

  const entry = state.running.get(location);
  if (!entry) return;

  if (action === "tick") {
    entry.elapsed = elapsed ?? 0;
    const percent = planned ? Math.min(100, (entry.elapsed / planned) * 100) : 0;
    entry.row.querySelector(".mini-fill").style.width = `${percent}%`;
    entry.row.querySelector(".time").textContent = `${entry.elapsed} / ${planned ?? "?"}s`;
    return;
  }

  if (action === "ok" || action === "fail" || action === "skip") {
    entry.row.querySelector(".mini-fill").style.width = action === "ok" ? "100%" : "100%";
    entry.row.querySelector(".mini-fill").style.background =
      action === "fail" ? "var(--bad)" : action === "skip" ? "var(--muted)" : "var(--good)";
    entry.row.querySelector(".time").textContent = action === "fail" ? "失败" : action === "skip" ? "跳过" : "完成";
    if (note) entry.row.querySelector(".name").textContent = `${location}`;
    state.running.delete(location);
    setTimeout(() => entry.row.remove(), 4000);
  }
}

function closeStream() {
  if (state.source) {
    state.source.close();
    state.source = null;
  }
}

async function startTask() {
  if (!state.cid || state.taskId) return;

  const mode = state.mode;
  const payload = {
    mode,
    cid: state.cid,
    unit: state.unit,
    concurrency: Number($("#concurrencyInput").value) || 1,
    interval: Number($("#intervalInput").value) || 2,
  };

  const prefix = mode === "accuracy" ? "rate" : "seconds";
  const minInput = $(`#${prefix}MinInput`);
  const maxInput = $(`#${prefix}MaxInput`);
  if (!minInput.reportValidity() || !maxInput.reportValidity()) return;
  if (Number(minInput.value) > Number(maxInput.value)) {
    return setHint(`${mode === "accuracy" ? "正确率" : "额外时长"}最小值不能大于最大值`, "error");
  }
  payload[mode === "accuracy" ? "rate" : "seconds"] = `${minInput.value},${maxInput.value}`;

  $("#startBtn").disabled = true;
  resetStats();
  setTaskPill("启动中", "busy");
  log("sys", `创建任务：${mode === "accuracy" ? "刷完成度" : "刷时长"}`);

  try {
    const data = await api("/api/tasks", { method: "POST", body: payload });
    state.taskId = data.task.id;
    $("#cancelBtn").disabled = false;
    setTaskPill("运行中", "busy");

    const source = new EventSource(`/api/tasks/${state.taskId}/events`);
    state.source = source;

    source.onmessage = (message) => {
      let event;
      try {
        event = JSON.parse(message.data);
      } catch {
        return;
      }
      switch (event.kind) {
        case "log":
          log(event.level, event.message);
          break;
        case "stats":
          handleStats(event.stats);
          break;
        case "chapter":
          handleChapter(event);
          break;
        case "progress": {
          const total = event.total || 0;
          $("#barFill").style.width = `${total ? (event.done / total) * 100 : 0}%`;
          break;
        }
        case "status":
          finishTask(event.status, event.message);
          break;
      }
    };

    source.onerror = () => {
      // 连接断开：任务可能仍在跑，允许用户手动忽略
      if (state.taskId) log("warn", "日志流连接中断，任务状态请以统计为准");
    };
  } catch (error) {
    log("error", error.message);
    setTaskPill("启动失败", "err");
    $("#startBtn").disabled = false;
    setHint(error.message, "error");
  }
}

function finishTask(status, message) {
  closeStream();
  state.taskId = null;
  $("#cancelBtn").disabled = true;
  $("#startBtn").disabled = false;

  if (status === "done") {
    setTaskPill("已完成", "ok");
    log("ok", message || "任务完成");
  } else if (status === "cancelled") {
    setTaskPill("已停止", "err");
    log("warn", message || "任务已停止");
  } else {
    setTaskPill("失败", "err");
    log("error", message || "任务失败");
  }
}

async function cancelTask() {
  if (!state.taskId) return;
  const id = state.taskId;
  $("#cancelBtn").disabled = true;
  log("warn", "正在停止…");
  try {
    await api(`/api/tasks/${id}/cancel`, { method: "POST" });
  } catch (error) {
    log("error", error.message);
  }
}

/* ---------------- 事件绑定 ---------------- */

$("#loginTabs").addEventListener("click", (event) => {
  if (state.loggedIn || state.authBusy) return;
  const tab = event.target.closest(".tab");
  if (!tab) return;
  $$("#loginTabs .tab").forEach((item) => item.classList.toggle("active", item === tab));
  $$("[data-pane]").forEach((pane) => {
    if (pane.closest("#loginCard")) pane.classList.toggle("active", pane.dataset.pane === tab.dataset.tab);
  });
});

$("#loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (state.loggedIn) return logout();
  if (state.authBusy) return;
  const account = $("#account").value.trim();
  const password = $("#password").value;
  if (!account || !password) {
    setHint("请输入账号和密码", "error");
    return;
  }

  state.authBusy = true;
  syncAuthPanel();
  setHint("正在登录，首次可能需要几秒…");
  log("sys", `登录 ${account} …`);

  try {
    const publicKey = await api("/api/auth/public-key");
    const encrypted = await encryptCredentials(publicKey, account, password);
    const data = await api("/api/auth/login", { method: "POST", body: encrypted });
    await afterLogin(data.courses, data.account);
  } catch (error) {
    setHint(error.message, "error");
    log("error", `登录失败：${error.message}`);
    for (const hop of error.payload?.trace ?? []) {
      const suffix = hop.location ? ` → ${hop.location}` : hop.body ? ` ${hop.body}` : "";
      log("muted", `  ${hop.method} ${hop.status} ${hop.url.split("?")[0]}${suffix}`);
    }
  } finally {
    state.authBusy = false;
    syncAuthPanel();
  }
});

$("#cookieForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (state.loggedIn || state.authBusy) return;
  const cookie = $("#cookieInput").value.trim();
  if (!cookie) return setHint("请粘贴 Cookie", "error");

  state.authBusy = true;
  syncAuthPanel();
  try {
    const data = await api("/api/auth/import", { method: "POST", body: { cookie } });
    await afterLogin(data.courses, data.account);
  } catch (error) {
    setHint(error.message, "error");
    log("error", `Cookie 导入失败：${error.message}`);
  } finally {
    state.authBusy = false;
    syncAuthPanel();
  }
});

$("#modeSwitch").addEventListener("click", (event) => {
  const button = event.target.closest(".seg");
  if (!button) return;
  state.mode = button.dataset.mode;
  $$("#modeSwitch .seg").forEach((item) => item.classList.toggle("active", item === button));
  $$("[data-param]").forEach((pane) => {
    pane.classList.toggle("active", pane.dataset.param === state.mode);
  });
});

$("#startBtn").addEventListener("click", startTask);
$("#cancelBtn").addEventListener("click", cancelTask);
$("#clearBtn").addEventListener("click", () => {
  $("#logs").innerHTML = "";
});

$("#logoutBtn").addEventListener("click", logout);

$("#refreshCourses").addEventListener("click", async () => {
  try {
    const data = await api("/api/courses");
    state.courses = data.courses ?? [];
    renderCourses();
  } catch (error) {
    log("error", error.message);
  }
});

/* ---------------- 启动 ---------------- */

(async () => {
  log("sys", "控制台已就绪");
  try {
    const config = await api("/api/config");
    if (config.demo) {
      document.body.dataset.demo = "true";
      const pill = $("#authPill");
      pill.textContent = "演示模式";
      pill.className = "pill busy";
      log("warn", "当前为演示模式（WLEARN_DEMO=1）：不会向 welearn 发送任何真实请求");
    }
  } catch {
    /* 忽略 */
  }
  try {
    const data = await api("/api/auth/me");
    if (data.loggedIn) {
      await afterLogin(data.courses, data.account);
      log("sys", "已恢复上次的登录会话");
    }
  } catch {
    /* 未登录 */
  }
})();
