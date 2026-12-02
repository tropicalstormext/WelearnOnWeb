export {};
// 只读检查：列出单元与章节状态，不做任何写操作
import { WelearnClient } from "../src/lib/welearn";

const client = new WelearnClient();
const account = process.env.WLEARN_USER ?? "";
const password = process.env.WLEARN_PASS ?? "";
if (!account || !password) {
  console.error("缺少 WLEARN_USER / WLEARN_PASS");
  process.exit(1);
}

await client.login(account, password, () => {});
console.log("登录成功\n");

const cid = process.argv[2] ?? "294";
const context = await client.getCourseContext(cid);
console.log(`课程 ${cid}: uid=${context.uid} classid=${context.classid}`);
for (const unit of context.units) {
  console.log(`  [${unit.index}] ${unit.unitname} ${unit.name} visible=${unit.visible}`);
}

const unitIdx = Number(process.argv[3] ?? 0);
const chapters = await client.getChapters(cid, context.uid, context.classid, unitIdx);
console.log(`\n单元 ${unitIdx} 的章节：`);
for (const chapter of chapters) {
  console.log(
    `  id=${chapter.id} ${chapter.location} 完成=${chapter.iscomplete} 可见=${chapter.isvisible} 已学=${chapter.learntime ?? "?"}`,
  );
}
