export {};
import { encryptCredentials } from "../public/credential-crypto.js";
/**
 * 端到端测试（演示模式，不触达真实站点）：
 * 登录 → 课程 → 单元 → 建任务 → SSE 事件流 → 取消。
 * 在一个进程里直接启动 Elysia（端口 3211），跑完自动退出。
 */
process.env.WLEARN_DEMO = "1";
process.env.PORT = "3211";

const BASE = "http://127.0.0.1:3211";
let failed = 0;

function check(name: string, ok: boolean, detail?: unknown) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  <- ${JSON.stringify(detail)}`}`);
  if (!ok) failed += 1;
}

await import("../src/index");
await Bun.sleep(300);

const config = await (await fetch(`${BASE}/api/config`)).json();
check("演示模式开启", config.demo === true, config);

const publicKeyRes = await fetch(`${BASE}/api/auth/public-key`);
check("公钥响应禁止缓存", publicKeyRes.headers.get("cache-control") === "no-store");
const challenge = await publicKeyRes.json();
check("公钥不含私钥", challenge.publicKey?.kty === "RSA" && !challenge.publicKey?.d);
const encrypted = await encryptCredentials(challenge, "demo", "demo");
const loginRes = await fetch(`${BASE}/api/auth/login`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(encrypted),
});
const cookie = (loginRes.headers.get("set-cookie") ?? "").split(";")[0];
const loginBody = await loginRes.json();
check("登录并返回课程", loginRes.ok && loginBody.courses?.length === 2, loginBody);
check("下发了会话 Cookie", cookie.startsWith("wl_sid="), cookie);
for (const [name, body] of [
  ["重复密文", encrypted],
  ["明文凭据", { account: "demo", password: "demo" }],
  ["非法字段类型", { account: 123, password: [] }],
] as const) {
  const response = await fetch(`${BASE}/api/auth/login`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  check(`${name}被拒绝`, response.status === 400, await response.json());
}
const cryptoAsset = await fetch(`${BASE}/credential-crypto.js`);
check("浏览器加密模块可加载", cryptoAsset.ok && (cryptoAsset.headers.get("content-type") ?? "").includes("javascript"));

const units = await (
  await fetch(`${BASE}/api/courses/90001/units`, { headers: { cookie } })
).json();
check("拿到单元列表", units.units?.length === 3, units);

/* ---------- 完成度任务 ---------- */
const created = await fetch(`${BASE}/api/tasks`, {
  method: "POST",
  headers: { "content-type": "application/json", cookie },
  body: JSON.stringify({ mode: "accuracy", cid: "90001", unit: 0, interval: 0.2 }),
});
const createdBody = await created.json();
check("创建完成度任务", created.ok && !!createdBody.task?.id, createdBody);
check("正确率默认 90～95", JSON.stringify(createdBody.task?.options.rate) === "[90,95]", createdBody.task?.options);

const accEvents = await collect(`${BASE}/api/tasks/${createdBody.task.id}/events`, cookie);
const accStatus = accEvents.find((event) => event.kind === "status");
const accStats = accEvents.filter((event) => event.kind === "stats").at(-1)?.stats;
check("完成度任务正常结束", accStatus?.status === "done", accStatus);
check(
  "完成度任务处理了章节且无失败",
  accStats?.total === 4 && accStats.ok + accStats.skipped === 4,
  accStats,
);
check(
  "完成度日志含正确率",
  accEvents.some((event) => event.kind === "log" && String(event.message).includes("正确率")),
  accEvents.filter((event) => event.kind === "log").slice(0, 3),
);
const rates = accEvents.flatMap((event) => {
  const match = event.kind === "log" && String(event.message).match(/正确率 (\d+)%/);
  return match ? [Number(match[1])] : [];
});
check("实际正确率在默认区间内", rates.length > 0 && rates.every((rate) => rate >= 90 && rate <= 95), rates);

/* ---------- 时长任务 ---------- */
const timeTask = await fetch(`${BASE}/api/tasks`, {
  method: "POST",
  headers: { "content-type": "application/json", cookie },
  body: JSON.stringify({
    mode: "time",
    cid: "90001",
    unit: 1,
    seconds: "2,2",
    concurrency: 2,
    interval: 0.2,
  }),
});
const timeBody = await timeTask.json();
check("相同端点保留为固定时长区间", JSON.stringify(timeBody.task?.options.seconds) === "[2,2]", timeBody);
const timeEvents = await collect(`${BASE}/api/tasks/${timeBody.task.id}/events`, cookie);
const timeStatus = timeEvents.find((event) => event.kind === "status");
const timeStats = timeEvents.filter((event) => event.kind === "stats").at(-1)?.stats;
check("时长任务正常结束", timeStatus?.status === "done", timeStatus);
check("时长任务统计正确", timeStats?.total === 4 && timeStats.done === 4, timeStats);
check(
  "时长任务有 tick 进度事件",
  timeEvents.filter((event) => event.kind === "chapter" && event.action === "tick").length > 0,
  timeEvents.filter((event) => event.kind === "chapter").length,
);

const zeroTask = await (await fetch(`${BASE}/api/tasks`, {
  method: "POST", headers: { "content-type": "application/json", cookie },
  body: JSON.stringify({ mode: "time", cid: "90001", unit: 1, concurrency: 4, interval: 0.5 }),
})).json();
check("额外时长默认 0～0", JSON.stringify(zeroTask.task?.options.seconds) === "[0,0]", zeroTask);
const zeroEvents = await collect(`${BASE}/api/tasks/${zeroTask.task.id}/events`, cookie);
check("零额外时长任务正常结束", zeroEvents.some((event) => event.kind === "status" && event.status === "done"));
check("零额外时长按 0 秒执行", zeroEvents.some((event) => event.kind === "chapter" && event.action === "ok" && event.planned === 0));
for (const seconds of ["-1,0", "5,2", ",0", "0,"]) {
  const response = await fetch(`${BASE}/api/tasks`, {
    method: "POST", headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ mode: "time", cid: "90001", unit: 1, seconds }),
  });
  check(`非法时长区间 ${seconds} 被拒绝`, response.status === 400);
}

/* ---------- 取消 ---------- */
const longTask = await (
  await fetch(`${BASE}/api/tasks`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ mode: "time", cid: "90001", unit: 2, seconds: "60", concurrency: 1 }),
  })
).json();
await Bun.sleep(900);
await fetch(`${BASE}/api/tasks/${longTask.task.id}/cancel`, { method: "POST", headers: { cookie } });
const cancelEvents = await collect(`${BASE}/api/tasks/${longTask.task.id}/events`, cookie);
const cancelStatus = cancelEvents.find((event) => event.kind === "status");
check("取消后任务状态为 cancelled", cancelStatus?.status === "cancelled", cancelStatus);

console.log(failed === 0 ? "\n全部通过" : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);

/** 读取 SSE 直到收到 status 事件。 */
async function collect(url: string, cookie: string): Promise<any[]> {
  const response = await fetch(url, { headers: { cookie, accept: "text/event-stream" } });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const events: any[] = [];

  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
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
        events.push(event);
        if (event.kind === "status") {
          await reader.cancel().catch(() => {});
          return events;
        }
      }
    }
  }
  await reader.cancel().catch(() => {});
  return events;
}
