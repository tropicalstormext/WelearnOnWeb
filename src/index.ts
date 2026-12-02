import { Elysia } from "elysia";
import { join } from "node:path";
import { DEMO_MODE } from "./lib/factory";
import { WelearnError } from "./lib/welearn";
import { Task, type TaskOptions } from "./lib/tasks";
import { sessions } from "./sessions";
import { LoginCrypto, LoginCryptoError } from "./lib/login-crypto";

const PORT = Number(process.env.PORT ?? 3210);
// 默认只监听本机：登录密码会经过这个监听端口，不应暴露到局域网
const HOST = process.env.HOST ?? "127.0.0.1";
const PUBLIC_DIR = join(import.meta.dir, "..", "public");
const SID_COOKIE = "wl_sid";
const loginCrypto = new LoginCrypto();
const AUTH_HEADERS = { "cache-control": "no-store" };

const tasks = new Map<string, Task>();
const taskOwners = new Map<string, string>();

// 不让单个请求的异常把整个进程带走
process.on("uncaughtException", (error) => {
  console.error("[uncaught]", error);
});
process.on("unhandledRejection", (error) => {
  console.error("[unhandled]", error);
});

function readCookie(header: string | null | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return null;
}

function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...extraHeaders },
  });
}

function fail(error: unknown, fallbackStatus = 400): Response {
  if (error instanceof WelearnError) {
    const status = error.code === "NOT_LOGGED_IN" ? 401 : fallbackStatus;
    return json({ ok: false, code: error.code, error: error.message }, status);
  }
  const message = error instanceof Error ? error.message : String(error);
  return json({ ok: false, code: "INTERNAL", error: message }, 500);
}

/** 把 "100" / "70,100" 解析成数字或区间。 */
function parseRange(raw: unknown, min: number, max: number, label: string) {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < min || raw > max) {
      throw new Error(`${label} 必须在 ${min}～${max} 之间`);
    }
    return raw;
  }
  const text = String(raw ?? "").trim();
  if (text.split(",").some((part) => !part.trim())) {
    throw new Error(`${label} 不能为空`);
  }
  const parts = text.split(",").map((part) => Number(part.trim()));
  if (parts.length === 1) {
    const value = parts[0];
    if (!Number.isFinite(value) || value < min || value > max) {
      throw new Error(`${label} 必须在 ${min}～${max} 之间`);
    }
    return value;
  }
  if (parts.length === 2) {
    const [low, high] = parts;
    if (
      !Number.isFinite(low) ||
      !Number.isFinite(high) ||
      low < min ||
      high > max ||
      low > high
    ) {
      throw new Error(`${label} 区间格式有误，应形如 ${min},${max}`);
    }
    return [Math.floor(low), Math.floor(high)] as [number, number];
  }
  throw new Error(`${label} 格式有误，应为单个数字或 "min,max"`);
}

const app = new Elysia()
  .onError(({ error, code }) => {
    if (code === "VALIDATION" || code === "PARSE") {
      return json({ ok: false, error: "请求参数不合法" }, 400);
    }
    const message = error instanceof Error ? error.message : String(error);
    console.error("[error]", message);
    return json({ ok: false, error: message }, 500);
  })

  // ---------- 会话 / 登录 ----------
  .get("/api/auth/public-key", async () => {
    try {
      return json({ ok: true, ...await loginCrypto.challenge() }, 200, AUTH_HEADERS);
    } catch (error) {
      if (error instanceof LoginCryptoError) return json({ ok: false, error: error.message }, 429, AUTH_HEADERS);
      throw error;
    }
  })
  .post("/api/auth/login", async ({ body, headers }) => {
    let account: string, password: string;
    try {
      ({ account, password } = await loginCrypto.decrypt(body));
    } catch (error) {
      if (error instanceof LoginCryptoError) return json({ ok: false, error: error.message }, 400, AUTH_HEADERS);
      throw error;
    }

    const session = sessions.get(readCookie(headers.cookie, SID_COOKIE)) ?? sessions.create();
    const logs: string[] = [];

    try {
      await session.client.login(account, password, (message) => logs.push(message));
      const courses = await session.client.getCourses();
      return json(
        { ok: true, courses, account },
        200,
        {
          ...AUTH_HEADERS,
          "set-cookie": `${SID_COOKIE}=${session.id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=10800`,
        },
      );
    } catch (error) {
      if (error instanceof WelearnError && error.code === "LOGIN_ERROR") {
        return json(
          { ok: false, code: error.code, error: error.message, trace: session.client.trace },
          400,
        );
      }
      return fail(error);
    }
  })

  .post("/api/auth/import", async ({ body, headers }) => {
    const payload = (body ?? {}) as { cookie?: string };
    const cookie = (payload.cookie ?? "").trim();
    if (!cookie) return json({ ok: false, error: "请粘贴 Cookie" }, 400);

    const session = sessions.get(readCookie(headers.cookie, SID_COOKIE)) ?? sessions.create();
    try {
      await session.client.importCookies(cookie);
      const courses = await session.client.getCourses();
      return json(
        { ok: true, courses, account: "" },
        200,
        {
          "set-cookie": `${SID_COOKIE}=${session.id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=10800`,
        },
      );
    } catch (error) {
      return fail(error);
    }
  })

  .get("/api/auth/me", async ({ headers }) => {
    const session = sessions.get(readCookie(headers.cookie, SID_COOKIE));
    if (!session) return json({ loggedIn: false });
    try {
      const courses = await session.client.getCourses();
      return json({ loggedIn: true, courses, account: session.client.account });
    } catch {
      return json({ loggedIn: false });
    }
  })

  .post("/api/auth/logout", async ({ headers }) => {
    const id = readCookie(headers.cookie, SID_COOKIE);
    if (id) sessions.destroy(id);
    return json({ ok: true }, 200, { "set-cookie": `${SID_COOKIE}=; Path=/; Max-Age=0` });
  })

  // ---------- 课程 ----------
  .get("/api/courses", async ({ headers }) => {
    const session = sessions.get(readCookie(headers.cookie, SID_COOKIE));
    if (!session) return json({ ok: false, error: "请先登录" }, 401);
    try {
      return json({ ok: true, courses: await session.client.getCourses() });
    } catch (error) {
      return fail(error);
    }
  })

  .get("/api/courses/:cid/units", async ({ params, headers }) => {
    const session = sessions.get(readCookie(headers.cookie, SID_COOKIE));
    if (!session) return json({ ok: false, error: "请先登录" }, 401);
    try {
      const context = await session.client.getCourseContext(params.cid);
      return json({ ok: true, ...context });
    } catch (error) {
      return fail(error);
    }
  })

  // ---------- 任务 ----------
  .post("/api/tasks", async ({ body, headers }) => {
    const session = sessions.get(readCookie(headers.cookie, SID_COOKIE));
    if (!session) return json({ ok: false, error: "请先登录" }, 401);

    const payload = (body ?? {}) as {
      mode?: string;
      cid?: string;
      unit?: number | string;
      rate?: string | number;
      seconds?: string | number;
      concurrency?: number;
      interval?: number;
    };

    const mode = payload.mode;
    if (mode !== "accuracy" && mode !== "time") {
      return json({ ok: false, error: "mode 只能是 accuracy 或 time" }, 400);
    }
    const cid = String(payload.cid ?? "").trim();
    if (!cid) return json({ ok: false, error: "缺少课程 cid" }, 400);

    const unitRaw = Number(payload.unit ?? -1);
    const unit = Number.isFinite(unitRaw) ? Math.trunc(unitRaw) : -1;

    let options: TaskOptions;
    try {
      options = {
        mode,
        cid,
        unit,
        concurrency: Math.min(10, Math.max(1, Number(payload.concurrency ?? 3))),
        requestInterval: Math.min(10, Math.max(0.5, Number(payload.interval ?? 2))),
        ...(mode === "accuracy"
          ? { rate: parseRange(payload.rate ?? "90,95", 0, 100, "正确率") }
          : { seconds: parseRange(payload.seconds ?? "0,0", 0, 3600, "额外时长") }),
      };
    } catch (error) {
      return json({ ok: false, error: (error as Error).message }, 400);
    }

    const task = new Task(session.client, options);
    tasks.set(task.id, task);
    taskOwners.set(task.id, session.id);
    void task.run();

    // 后台清理已结束的任务
    setTimeout(
      () => {
        if (task.status !== "running") {
          tasks.delete(task.id);
          taskOwners.delete(task.id);
        }
      },
      30 * 60 * 1000,
    ).unref?.();

    return json({ ok: true, task: task.snapshot() });
  })

  .get("/api/tasks/:id", async ({ params, headers }) => {
    const task = tasks.get(params.id);
    const sessionId = readCookie(headers.cookie, SID_COOKIE);
    if (!task || taskOwners.get(params.id) !== sessionId) {
      return json({ ok: false, error: "任务不存在" }, 404);
    }
    return json({ ok: true, task: task.snapshot() });
  })

  .post("/api/tasks/:id/cancel", async ({ params, headers }) => {
    const task = tasks.get(params.id);
    const sessionId = readCookie(headers.cookie, SID_COOKIE);
    if (!task || taskOwners.get(params.id) !== sessionId) {
      return json({ ok: false, error: "任务不存在" }, 404);
    }
    task.cancel();
    return json({ ok: true });
  })

  .get("/api/tasks/:id/events", async ({ params, headers }) => {
    const task = tasks.get(params.id);
    const sessionId = readCookie(headers.cookie, SID_COOKIE);
    if (!task || taskOwners.get(params.id) !== sessionId) {
      return json({ ok: false, error: "任务不存在" }, 404);
    }

    const encoder = new TextEncoder();
    let closed = false;
    let unsubscribe: () => void = () => {};
    let pingTimer: ReturnType<typeof setInterval> | undefined;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const stop = () => {
          closed = true;
          if (pingTimer) clearInterval(pingTimer);
          unsubscribe();
        };

        const push = (event: unknown) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
          } catch {
            stop();
            return;
          }
          if ((event as { kind?: string }).kind === "status") {
            stop();
            setTimeout(() => {
              try {
                controller.close();
              } catch {
                /* 已关闭 */
              }
            }, 30);
          }
        };

        pingTimer = setInterval(() => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(": ping\n\n"));
          } catch {
            stop();
          }
        }, 15_000);

        // 先补发历史事件，再订阅实时事件（中间没有 await，不会漏事件）
        for (const event of task.backlog()) push(event);
        if (!closed) unsubscribe = task.subscribe(push);
      },
      cancel() {
        closed = true;
        if (pingTimer) clearInterval(pingTimer);
        unsubscribe();
      },
    });

    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      },
    });
  })

  // ---------- 静态页面 ----------
  .get("/", () => new Response(Bun.file(join(PUBLIC_DIR, "index.html")), {
    headers: { "content-type": "text/html; charset=utf-8" },
  }))
  .get("/app.js", () => new Response(Bun.file(join(PUBLIC_DIR, "app.js")), {
    headers: { "content-type": "text/javascript; charset=utf-8" },
  }))
  .get("/credential-crypto.js", () => new Response(Bun.file(join(PUBLIC_DIR, "credential-crypto.js")), {
    headers: { "content-type": "text/javascript; charset=utf-8" },
  }))
  .get("/styles.css", () => new Response(Bun.file(join(PUBLIC_DIR, "styles.css")), {
    headers: { "content-type": "text/css; charset=utf-8" },
  }))
  .get("/favicon.svg", () => new Response(Bun.file(join(PUBLIC_DIR, "favicon.svg")), {
    headers: { "content-type": "image/svg+xml" },
  }))

  .get("/api/health", () => json({ ok: true, uptime: process.uptime() }))
  .get("/api/config", () => json({ demo: DEMO_MODE }))
  .listen({ port: PORT, hostname: HOST });

console.log(`\n  welearn-web 已启动 →  http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}\n`);

export type App = typeof app;
