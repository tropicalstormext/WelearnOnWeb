import { CookieJar } from "./cookies";

const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);

export type FetchOptions = {
  method?: string;
  body?: BodyInit | null;
  headers?: Record<string, string>;
  /** 最多跟随几次跳转，0 表示只看第一跳。 */
  maxRedirects?: number;
  signal?: AbortSignal;
};

/**
 * 带 Cookie 自动管理与手动跳转跟踪的 HTTP 客户端。
 * 手动跟踪的原因是登录链路每一跳都可能 Set-Cookie，交给 fetch 自动跟随会丢 Cookie。
 */
export class HttpClient {
  readonly jar = new CookieJar();

  async fetch(url: string, options: FetchOptions = {}): Promise<Response> {
    const maxRedirects = options.maxRedirects ?? 8;
    let current = new URL(url);
    let method = options.method ?? "GET";
    let body = options.body;

    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const headers = new Headers(options.headers);
      const cookie = this.jar.headerFor(current);
      if (cookie) headers.set("cookie", cookie);

      const response = await fetch(current, {
        method,
        body,
        headers,
        redirect: "manual",
        signal: options.signal,
      });

      this.jar.ingest(current, response.headers);

      if (!REDIRECT_CODES.has(response.status)) return response;

      // 到达跟随上限时，把最后一跳原样返回（fetchOnce 依赖这一点读取 Location）
      if (hop >= maxRedirects) return response;

      const location = response.headers.get("location");
      if (!location) return response;

      // 先把响应体丢掉，避免连接堆积
      await response.body?.cancel().catch(() => {});

      current = new URL(location, current);
      if (
        response.status === 303 ||
        ((response.status === 301 || response.status === 302) && method === "POST")
      ) {
        method = "GET";
        body = undefined;
      }
    }

    throw new Error("重定向次数过多");
  }

  /** 只发一次请求、不跟随跳转，用于读取 302 的 Location。 */
  async fetchOnce(url: string, options: FetchOptions = {}): Promise<Response> {
    return this.fetch(url, { ...options, maxRedirects: 0 });
  }

  async get(url: string, options: FetchOptions = {}): Promise<Response> {
    return this.fetch(url, { ...options, method: "GET" });
  }

  async post(url: string, data: Record<string, string>, options: FetchOptions = {}): Promise<Response> {
    const body = new URLSearchParams(data).toString();
    return this.fetch(url, {
      ...options,
      method: "POST",
      body,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        ...options.headers,
      },
    });
  }
}
