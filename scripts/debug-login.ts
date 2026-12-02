export {};
// 真实账号登录链路追踪：账号密码从环境变量读取，不写入磁盘
import { WelearnClient } from "../src/lib/welearn";

const account = process.env.WLEARN_USER ?? "";
const password = process.env.WLEARN_PASS ?? "";
if (!account || !password) {
  console.error("缺少 WLEARN_USER / WLEARN_PASS 环境变量");
  process.exit(1);
}

const client = new WelearnClient();

try {
  await client.login(account, password, (message) => console.log("  »", message));
  console.log("登录成功");
} catch (error) {
  console.log("登录失败：", (error as Error).message);
}

console.log("\n=== 跳转轨迹 ===");
for (const [index, hop] of client.trace.entries()) {
  console.log(`${index + 1}. ${hop.method} ${hop.status} ${hop.url.slice(0, 150)}`);
  if (hop.location) console.log(`     → ${hop.location.slice(0, 150)}`);
  if (hop.setCookie.length) console.log(`     set-cookie: ${hop.setCookie.join(", ")}`);
  if (hop.body) console.log(`     body: ${hop.body.slice(0, 160)}`);
}

console.log("\n=== Cookie ===");
console.log(client.http.jar.dump());

console.log("\n=== 课程 ===");
try {
  console.log(await client.getCourses());
} catch (error) {
  console.log("课程失败：", (error as Error).message);
}
