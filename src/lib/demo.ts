/**
 * 演示用客户端：不访问真实站点，用于在没有账号时验证界面与任务编排。
 * 仅在 WLEARN_DEMO=1 时启用，默认完全不会加载。
 */
import type { Chapter, Course, CourseContext, Unit } from "./welearn";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const COURSES: Course[] = [
  { cid: "90001", name: "大学英语综合教程（演示）", progress: 42 },
  { cid: "90002", name: "学术英语视听说（演示）", progress: 78 },
];

const UNIT_NAMES = [
  ["Unit 1", "Freshman Life"],
  ["Unit 2", "Campus Culture"],
  ["Unit 3", "Science & Tech"],
];

function chaptersOf(unitIdx: number, cid: string): Chapter[] {
  const seed = unitIdx * 7 + Number(cid.slice(-1));
  return Array.from({ length: 4 }, (_, index) => {
    const done = (seed + index) % 3 !== 0;
    return {
      id: String(10_000 + unitIdx * 10 + index),
      location: `${unitIdx + 1}.${index + 1} ${["Lead-in", "Reading", "Listening", "Quiz"][index]}`,
      iscomplete: done ? "已完成" : "未完成",
      isvisible: index === 3 ? "true" : "true",
      learntime: String((seed + index) * 30),
    };
  });
}

export class DemoClient {
  account = "";
  readonly http = {
    jar: {
      dump: () => [],
      importHeader: () => 0,
      clear: () => {},
    },
  };

  async login(account: string, _password: string, onProgress: (message: string) => void) {
    onProgress("演示模式：跳过真实登录");
    await sleep(400);
    this.account = account || "demo";
  }

  async importCookies() {
    await sleep(200);
    this.account = "demo";
  }

  async isLoggedIn() {
    return true;
  }

  async getCourses() {
    await sleep(120);
    return COURSES;
  }

  async getCourseContext(cid: string): Promise<CourseContext> {
    await sleep(160);
    const units: Unit[] = UNIT_NAMES.map(([unitname, name], index) => ({
      index,
      unitname,
      name,
      visible: true,
    }));
    return { cid, uid: "10086", classid: "2024", units };
  }

  async getChapters(cid: string, _uid: string, _classid: string, unitIdx: number) {
    await sleep(120);
    return chaptersOf(unitIdx, cid);
  }

  async postAjax(data: Record<string, string>) {
    await sleep(60);
    if (data.action === "getscoinfo_v7") {
      return JSON.stringify({
        comment: JSON.stringify({
          cmi: {
            score: { scaled: "0" },
            completion_status: "not_attempted",
            progress_measure: "0",
            total_time: data.total_time ?? "0",
            session_time: "0",
          },
        }),
      });
    }
    return '{"ret":0}';
  }

  refererStudy() {
    return "https://welearn.sflep.com/demo";
  }
}
