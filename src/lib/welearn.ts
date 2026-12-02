import { HttpClient } from "./http";

export const BASE = "https://welearn.sflep.com";
export const SSO = "https://sso.sflep.com";
export const AJAX_URL = `${BASE}/Ajax/SCO.aspx`;

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";

export const DEFAULT_HEADERS: Record<string, string> = {
  "user-agent": UA,
  "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
  accept: "application/json, text/javascript, */*; q=0.01",
};

export class WelearnError extends Error {
  constructor(
    message: string,
    readonly code: string = "ERROR",
  ) {
    super(message);
    this.name = "WelearnError";
  }
}

export type Hop = {
  method: string;
  url: string;
  status: number;
  location?: string;
  setCookie: string[];
  body?: string;
};

/** 把 HTML 压成一行文本，用于错误提示里显示服务端到底说了什么。 */
function readable(text: string, limit = 220): string {
  return text
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit);
}

export type Course = { cid: string; name: string; progress: number };
export type Unit = { index: number; unitname: string; name: string; visible: boolean };
export type Chapter = {
  id: string;
  location: string;
  iscomplete: string;
  isvisible: string;
  learntime?: string;
};
export type CourseContext = { cid: string; uid: string; classid: string; units: Unit[] };

/** 密码加密：与原版 JS/脚本完全一致（时间戳 + 异或校验位 + base64）。 */
export function generateCipherText(password: string): [string, number] {
  const T0 = Date.now();
  const bytes = new TextEncoder().encode(password);
  let V = (T0 >> 16) & 0xff;
  for (const byte of bytes) V ^= byte;
  const T1 = Math.floor(T0 / 100) * 100 + (V % 100);
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  const encoded = btoa(String.fromCharCode(...new TextEncoder().encode(`${T1}*${hex}`)));
  return [encoded, T1];
}

function extract(text: string, pattern: RegExp): string {
  const match = text.match(pattern);
  if (!match) throw new WelearnError("页面结构变化，无法解析课程信息", "PARSE_ERROR");
  return match[1];
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * SSO 返回的 data 是相对路径，且必须挂在 /idsvr 下。
 * 原脚本写作 "https://sso.sflep.com/idsvr" + data，这里等价实现。
 */
function callbackUrl(data: string): string {
  if (/^https?:\/\//i.test(data)) return data;
  return new URL(`/idsvr${data.startsWith("/") ? "" : "/"}${data}`, SSO).toString();
}

export class WelearnClient {
  readonly http = new HttpClient();
  account = "";

  private async getText(
    url: string,
    referer?: string,
    timeoutMs = 20_000,
  ): Promise<string> {
    const response = await this.http.get(url, {
      headers: { ...DEFAULT_HEADERS, ...(referer ? { referer } : {}) },
      signal: AbortSignal.timeout(timeoutMs),
    });
    return response.text();
  }

  /** 最近一次登录的跳转轨迹，失败时一并返回给前端，便于定位。 */
  readonly trace: Hop[] = [];

  private recordHop(method: string, url: string, response: Response, text: string): Hop {
    const hop: Hop = {
      method,
      url,
      status: response.status,
      location: response.headers.get("location") ?? undefined,
      setCookie: (response.headers.getSetCookie?.() ?? []).map(
        (line) => line.split("=")[0].trim(),
      ),
      body: text ? readable(text) : undefined,
    };
    this.trace.push(hop);
    return hop;
  }

  /** 走完整的 SSO 登录链路，成功后 Cookie 会落在 jar 里。 */
  async login(
    account: string,
    password: string,
    onProgress: (message: string) => void = () => {},
  ): Promise<void> {
    this.trace.length = 0;
    onProgress("正在获取登录页面…");

    const loginPage = `${BASE}/user/prelogin.aspx?loginret=http://welearn.sflep.com/user/loginredirect.aspx`;
    const prelogin = await this.http.fetchOnce(loginPage, {
      headers: { ...DEFAULT_HEADERS, accept: "text/html,application/xhtml+xml" },
    });
    const preHop = this.recordHop("GET", loginPage, prelogin, await prelogin.text().catch(() => ""));

    const location = preHop.location;
    if (!location) {
      // 没有跳转说明当前 Cookie 可能已经处于登录态
      if (await this.isLoggedIn()) return;
      throw new WelearnError("登录入口异常：未返回 SSO 跳转地址", "PRELOGIN_ERROR");
    }

    const authUrl = new URL(location, BASE);
    const codeChallenge = authUrl.searchParams.get("code_challenge");
    const state = authUrl.searchParams.get("state");
    if (!codeChallenge || !state) {
      throw new WelearnError("登录入口异常：缺少 code_challenge / state", "PRELOGIN_ERROR");
    }

    const redirectUri = authUrl.searchParams.get("redirect_uri") ?? "https://welearn.sflep.com/signin-sflep";

    const rturl =
      `/connect/authorize/callback?client_id=welearn_web` +
      `&redirect_uri=${encodeURIComponent(redirectUri)}` +
      `&response_type=code&scope=${encodeURIComponent("openid profile email phone address")}` +
      `&code_challenge=${codeChallenge}&code_challenge_method=S256&state=${state}` +
      `&x-client-SKU=ID_NET472&x-client-ver=6.32.1.0`;

    onProgress("正在提交账号密码…");

    for (let attempt = 0; attempt < 8; attempt += 1) {
      const [encrypted, ts] = generateCipherText(password);
      const loginUrl = `${SSO}/idsvr/account/login`;
      const response = await this.http.post(
        loginUrl,
        { rturl, account, pwd: encrypted, ts: String(ts) },
        {
          headers: {
            ...DEFAULT_HEADERS,
            origin: SSO,
            referer: `${SSO}/idsvr/login`,
            accept: "application/json, text/plain, */*",
          },
          maxRedirects: 0,
          signal: AbortSignal.timeout(20_000),
        },
      );

      const text = await response.text();
      this.recordHop("POST", loginUrl, response, text);

      let payload: { code?: number; data?: string | null; msg?: string };
      try {
        payload = JSON.parse(text);
      } catch {
        throw new WelearnError(`登录接口返回了非 JSON 内容：${text.slice(0, 120)}`, "LOGIN_ERROR");
      }

      const code = payload.code ?? -1;
      if (code === -1) {
        // 服务端偶发拒绝，重试（原版同样处理）
        await sleep(400);
        continue;
      }
      if (code === 1) {
        throw new WelearnError(payload.msg || "帐号或密码错误", "BAD_CREDENTIALS");
      }
      if (code === 0) {
        if (!payload.data) throw new WelearnError("登录成功但缺少跳转地址", "LOGIN_ERROR");
        onProgress("正在建立会话…");

        const lastHop = await this.followCallback(callbackUrl(payload.data));

        if (await this.waitForSession()) {
          this.account = account;
          onProgress("登录成功");
          return;
        }

        const hint = lastHop?.body ? `｜最后返回：${lastHop.body}` : "";
        throw new WelearnError(`登录已完成但会话未建立${hint}`, "LOGIN_ERROR");
      }
      throw new WelearnError(payload.msg || `登录失败（code=${code}）`, "LOGIN_ERROR");
    }

    throw new WelearnError("登录重试次数过多，请稍后再试", "LOGIN_RETRY");
  }

  /** 逐跳跟随 SSO 回调，返回最后一跳。 */
  private async followCallback(absoluteUrl: string): Promise<Hop | undefined> {
    let current = new URL(absoluteUrl);
    let last: Hop | undefined;

    for (let hop = 0; hop < 12; hop += 1) {
      const response = await this.http.fetchOnce(current.toString(), {
        headers: DEFAULT_HEADERS,
        signal: AbortSignal.timeout(25_000),
      });
      const text = await response.text().catch(() => "");
      last = this.recordHop("GET", current.toString(), response, text);

      if (!last.location) break;
      current = new URL(last.location, current);
    }

    return last;
  }

  /** 会话可能需要一次首页访问才会落盘，因此多试几次。 */
  private async waitForSession(): Promise<boolean> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (await this.isLoggedIn()) return true;
      if (attempt === 2) break;
      try {
        await this.http.get(`${BASE}/index.aspx`, {
          headers: DEFAULT_HEADERS,
          signal: AbortSignal.timeout(15_000),
        });
      } catch {
        /* 忽略 */
      }
      await sleep(700);
    }
    return false;
  }

  /** 手动登录场景：导入浏览器里的 Cookie 字符串。 */
  async importCookies(raw: string): Promise<void> {
    const count = this.http.jar.importHeader(raw);
    if (count === 0) throw new WelearnError("没有解析到任何 Cookie", "BAD_COOKIE");
    if (!(await this.isLoggedIn())) {
      this.http.jar.clear();
      throw new WelearnError("Cookie 无效或已过期，请重新从浏览器复制", "NOT_LOGGED_IN");
    }
  }

  async isLoggedIn(): Promise<boolean> {
    try {
      await this.getCourses();
      return true;
    } catch {
      return false;
    }
  }

  async getCourses(): Promise<Course[]> {
    const text = await this.getText(
      `${BASE}/ajax/authCourse.aspx?action=gmc`,
      `${BASE}/2019/student/index.aspx`,
    );

    const trimmed = text.trim();
    if (!trimmed.startsWith("{")) {
      throw new WelearnError("尚未登录或登录已失效", "NOT_LOGGED_IN");
    }

    let payload: { clist?: Array<{ cid: string | number; name: string; per: number }> };
    try {
      payload = JSON.parse(trimmed);
    } catch {
      throw new WelearnError("课程列表返回格式异常", "PARSE_ERROR");
    }

    return (payload.clist ?? []).map((course) => ({
      cid: String(course.cid),
      name: course.name,
      progress: Number(course.per) || 0,
    }));
  }

  /** 拿到 uid / classid / 单元列表。 */
  async getCourseContext(cid: string): Promise<CourseContext> {
    const html = await this.getText(
      `${BASE}/student/course_info.aspx?cid=${cid}`,
      `${BASE}/2019/student/index.aspx`,
    );

    const uid = extract(html, /"uid"\s*:\s*"?(\d+)"?/);
    const classid = extract(html, /"classid"\s*:\s*"(\d+)"/);

    const unitsText = await this.getText(
      `${BASE}/ajax/StudyStat.aspx?action=courseunits&cid=${cid}&uid=${uid}`,
      `${BASE}/2019/student/course_info.aspx`,
    );

    let info: Array<{ unitname: string; name: string; visible?: string }>;
    try {
      info = (JSON.parse(unitsText) as { info?: typeof info }).info ?? [];
    } catch {
      throw new WelearnError("单元列表返回格式异常", "PARSE_ERROR");
    }

    return {
      cid,
      uid,
      classid,
      units: info.map((unit, index) => ({
        index,
        unitname: unit.unitname ?? "",
        name: unit.name ?? "",
        visible: unit.visible !== "false",
      })),
    };
  }

  async getChapters(cid: string, uid: string, classid: string, unitIdx: number): Promise<Chapter[]> {
    const url =
      `${BASE}/ajax/StudyStat.aspx?action=scoLeaves&cid=${cid}&uid=${uid}` +
      `&unitidx=${unitIdx}&classid=${classid}`;
    const text = await this.getText(url, `${BASE}/2019/student/course_info.aspx?cid=${cid}`);

    if (text.includes("异常") || text.includes("出错了")) {
      throw new WelearnError("服务端返回异常，可能单元已失效", "SERVER_ERROR");
    }

    try {
      const payload = JSON.parse(text) as {
        info?: Array<{
          id: string | number;
          location: string;
          iscomplete: string;
          isvisible: string;
          learntime?: string;
        }>;
      };
      return (payload.info ?? []).map((chapter) => ({
        id: String(chapter.id),
        location: chapter.location ?? "",
        iscomplete: chapter.iscomplete ?? "",
        isvisible: chapter.isvisible ?? "true",
        learntime: chapter.learntime,
      }));
    } catch {
      throw new WelearnError("章节列表返回格式异常", "PARSE_ERROR");
    }
  }

  /** 对 SCO.aspx 发一次表单请求，返回原始响应文本。 */
  async postAjax(
    data: Record<string, string>,
    referer: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const response = await this.http.post(AJAX_URL, data, {
      headers: { ...DEFAULT_HEADERS, referer },
      signal,
    });
    return response.text();
  }

  refererStudy(cid: string, classid: string, scoid: string): string {
    return `${BASE}/Student/StudyCourse.aspx?cid=${cid}&classid=${classid}&sco=${scoid}`;
  }
}
