export {};
import { encryptCredentials } from "../public/credential-crypto.js";
// 端到端冒烟测试：不依赖真实账号，覆盖服务启动、静态资源、错误分支与 SSE 契约。
// 运行：bun run scripts/smoke.ts   （需要服务已在 3210 端口启动）

const BASE = process.env.BASE ?? "http://127.0.0.1:3210";
let failed = 0;

function check(name: string, ok: boolean, detail?: unknown) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  <- ${JSON.stringify(detail)}`}`);
  if (!ok) failed += 1;
}

// 1. 静态资源
for (const [path, type] of [
  ["/", "text/html"],
  ["/styles.css", "text/css"],
  ["/app.js", "text/javascript"],
  ["/credential-crypto.js", "text/javascript"],
] as const) {
  const res = await fetch(BASE + path);
  const text = await res.text();
  check(`静态 ${path}`, res.ok && (res.headers.get("content-type") ?? "").includes(type) && text.length > 100, {
    status: res.status,
    type: res.headers.get("content-type"),
  });
}

// 2. 未登录
const me = await (await fetch(`${BASE}/api/auth/me`)).json();
check("未登录 /api/auth/me", me.loggedIn === false, me);

const unauth = await fetch(`${BASE}/api/tasks`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ mode: "accuracy", cid: "1", unit: -1 }),
});
check("未登录不能建任务", unauth.status === 401, unauth.status);

// 3. 错误登录（真实打一次 SSO，验证错误文案链路）
const challenge = await (await fetch(`${BASE}/api/auth/public-key`)).json();
const bad = await fetch(`${BASE}/api/auth/login`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(await encryptCredentials(challenge, "no_such_user_probe", "wrong-password")),
});
const badBody = await bad.json();
check(
  "错误账号返回明确提示",
  bad.status === 400 && /帐号或密码错误|登录/.test(badBody.error ?? ""),
  { status: bad.status, body: badBody },
);
console.log("      提示文案：", badBody.error);

// 4. 非法 Cookie
const badCookie = await fetch(`${BASE}/api/auth/import`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ cookie: "foo=bar" }),
});
const badCookieBody = await badCookie.json();
check(
  "非法 Cookie 被拒",
  (badCookie.status === 400 || badCookie.status === 401) && badCookieBody.ok === false,
  badCookieBody,
);

// 5. SSE 路由存在性（未登录应 404 而不是挂起）
const sse = await fetch(`${BASE}/api/tasks/none/events`);
check("未知任务 SSE 返回 404", sse.status === 404, sse.status);

console.log(failed === 0 ? "\n全部通过" : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
