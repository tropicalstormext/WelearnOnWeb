export {};
/**
 * 开发辅助：用 Chrome DevTools Protocol 截图，验证登录后的完整交互界面。
 * 用法：先启动 chrome --headless=new --remote-debugging-port=9222 about:blank
 *      然后 bun run scripts/screenshot.ts <url> <输出文件>
 */
const url = process.argv[2] ?? "http://127.0.0.1:3211/";
const out = process.argv[3] ?? "preview-app.png";

const targets = (await (await fetch("http://127.0.0.1:9222/json/list")).json()) as Array<{
  type: string;
  webSocketDebuggerUrl: string;
}>;
const page = targets.find((target) => target.type === "page" && target.webSocketDebuggerUrl);
if (!page) {
  console.error("没有找到可用的页面 target");
  process.exit(1);
}

const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.onopen = resolve;
  socket.onerror = reject;
});

let seq = 0;
const pending = new Map<number, (value: any) => void>();
socket.onmessage = (event) => {
  const message = JSON.parse(String(event.data));
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  }
};

function send(method: string, params: Record<string, unknown> = {}): Promise<any> {
  return new Promise((resolve) => {
    const id = ++seq;
    pending.set(id, resolve);
    socket.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression: string): Promise<any> {
  const result = await send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  return result.result?.result?.value;
}

async function waitFor(expression: string, timeoutMs = 40_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await evaluate(expression)) return true;
    await Bun.sleep(250);
  }
  return false;
}

await send("Page.enable");
await send("Emulation.setDeviceMetricsOverride", {
  width: 1440,
  height: 1180,
  deviceScaleFactor: 1,
  mobile: false,
});
await send("Page.navigate", { url });
await Bun.sleep(1200);

// 演示模式下用任意账号登录
await evaluate(`
  (() => {
    document.querySelector('#account').value = '2024001';
    document.querySelector('#password').value = 'demo-password';
    document.querySelector('#loginForm').requestSubmit();
  })()
`);

if (!(await waitFor("document.querySelectorAll('#courseList .item').length > 0"))) {
  console.error("课程列表没有加载出来");
}
await Bun.sleep(500);

await evaluate("document.querySelector('#courseList .item').click()");
await waitFor("document.querySelectorAll('#unitList .item').length > 1");
await Bun.sleep(500);

// 选中第一个真实单元
await evaluate("document.querySelectorAll('#unitList .item')[1].click()");
await Bun.sleep(300);
await evaluate("document.querySelector('#startBtn').click()");

await Bun.sleep(6000);

const shot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
await Bun.write(out, Buffer.from(shot.result.data, "base64"));
console.log("截图已保存:", out);

socket.close();
process.exit(0);
