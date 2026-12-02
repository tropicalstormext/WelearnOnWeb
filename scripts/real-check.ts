export {};
import { encryptCredentials } from "../public/credential-crypto.js";
/**
 * 真实环境自检（会登录真实账号，只读 + 一个「刷完成度」任务）。
 * 注意：任务只会处理「未完成」章节，如果所选单元还有未完成章节，会产生真实提交。
 * 用法：WLEARN_USER=... WLEARN_PASS=... bun run scripts/real-check.ts <课程id> <单元序号>
 */
const BASE = process.env.BASE ?? "http://127.0.0.1:3210";
const account = process.env.WLEARN_USER ?? "";
const password = process.env.WLEARN_PASS ?? "";
const cid = process.argv[2] ?? "294";
const unit = Number(process.argv[3] ?? 0);

if (!account || !password) {
  console.error("缺少 WLEARN_USER / WLEARN_PASS");
  process.exit(1);
}

const challenge = await (await fetch(`${BASE}/api/auth/public-key`)).json();
const login = await fetch(`${BASE}/api/auth/login`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(await encryptCredentials(challenge, account, password)),
});
const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
const loginBody = await login.json();
console.log("登录:", login.status, loginBody.ok ? `课程 ${loginBody.courses.length} 门` : loginBody.error);
if (!loginBody.ok) process.exit(1);
console.log(loginBody.courses);

const units = await (
  await fetch(`${BASE}/api/courses/${cid}/units`, { headers: { cookie } })
).json();
console.log(`单元 ${units.units?.length} 个:`, units.units?.slice(0, 3).map((u: any) => u.unitname));

const created = await fetch(`${BASE}/api/tasks`, {
  method: "POST",
  headers: { "content-type": "application/json", cookie },
  body: JSON.stringify({ mode: "accuracy", cid, unit, rate: "100", interval: 1 }),
});
const taskBody = await created.json();
if (!taskBody.ok) {
  console.log("建任务失败:", taskBody);
  process.exit(1);
}
console.log("任务:", taskBody.task.id);

const response = await fetch(`${BASE}/api/tasks/${taskBody.task.id}/events`, {
  headers: { cookie, accept: "text/event-stream" },
});
const reader = response.body!.getReader();
const decoder = new TextDecoder();
let buffer = "";
const deadline = Date.now() + 180_000;

outer: while (Date.now() < deadline) {
  const { value, done } = await reader.read();
  if (done) break;
  buffer += decoder.decode(value, { stream: true });
  let index: number;
  while ((index = buffer.indexOf("\n\n")) >= 0) {
    const chunk = buffer.slice(0, index);
    buffer = buffer.slice(index + 2);
    for (const line of chunk.split("\n")) {
      if (!line.startsWith("data: ")) continue;
      const event = JSON.parse(line.slice(6));
      if (event.kind === "log") console.log(`[${event.level}] ${event.message}`);
      if (event.kind === "status") {
        console.log("状态:", event.status, event.message ?? "");
        break outer;
      }
    }
  }
}
await reader.cancel().catch(() => {});
