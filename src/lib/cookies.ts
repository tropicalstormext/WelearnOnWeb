/**
 * 极简 Cookie Jar：按域名/路径保存，支持 domain 属性与过期时间。
 * Bun 的 fetch 不会自动持久化 Cookie，所以登录态必须自己维护。
 */

export type Cookie = {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number | null;
  secure: boolean;
  hostOnly: boolean;
};

/** 把一条 set-cookie header 拆成多条（Bun 可能把多个 Set-Cookie 合并成一行）。 */
export function splitSetCookieHeader(raw: string | null): string[] {
  if (!raw) return [];
  const parts: string[] = [];
  let start = 0;
  const re = /,(?=\s*[!#$%&'*+.^_`|~0-9A-Za-z-]+=)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw)) !== null) {
    parts.push(raw.slice(start, match.index));
    start = match.index + 1;
  }
  parts.push(raw.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

function defaultPath(url: URL): string {
  const path = url.pathname;
  if (!path || path === "/") return "/";
  const end = path.lastIndexOf("/");
  return end <= 0 ? "/" : path.slice(0, end);
}

function parseCookieLine(line: string, url: URL): Cookie | null {
  const segments = line.split(";");
  const pair = segments.shift() ?? "";
  const eq = pair.indexOf("=");
  if (eq <= 0) return null;

  const name = pair.slice(0, eq).trim();
  const value = pair.slice(eq + 1).trim();
  if (!name) return null;

  let domain = url.hostname.toLowerCase();
  let hostOnly = true;
  let path = defaultPath(url);
  let expires: number | null = null;
  let secure = false;

  for (const segment of segments) {
    const kv = segment.split("=");
    const key = (kv.shift() ?? "").trim().toLowerCase();
    const val = kv.join("=").trim();

    if (key === "domain" && val) {
      domain = val.replace(/^\./, "").toLowerCase();
      hostOnly = false;
    } else if (key === "path" && val.startsWith("/")) {
      path = val;
    } else if (key === "secure") {
      secure = true;
    } else if (key === "max-age" && val) {
      const seconds = Number(val);
      if (Number.isFinite(seconds)) expires = Date.now() + seconds * 1000;
    } else if (key === "expires" && val) {
      const at = Date.parse(val);
      if (!Number.isNaN(at)) expires = at;
    }
  }

  return { name, value, domain, path, expires, secure, hostOnly };
}

function domainMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith("." + domain);
}

export class CookieJar {
  private cookies: Cookie[] = [];

  ingest(url: URL, headers: Headers): void {
    let lines: string[] = [];
    const getSetCookie = (headers as unknown as { getSetCookie?: () => string[] })
      .getSetCookie;
    if (typeof getSetCookie === "function") {
      try {
        lines = getSetCookie.call(headers) ?? [];
      } catch {
        lines = [];
      }
    }
    if (lines.length === 0) lines = splitSetCookieHeader(headers.get("set-cookie"));

    for (const line of lines) {
      const cookie = parseCookieLine(line, url);
      if (!cookie) continue;
      this.put(cookie);
    }
  }

  put(cookie: Cookie): void {
    if (cookie.expires !== null && cookie.expires <= Date.now()) {
      this.cookies = this.cookies.filter(
        (item) =>
          !(
            item.name === cookie.name &&
            item.domain === cookie.domain &&
            item.path === cookie.path
          ),
      );
      return;
    }
    this.cookies = this.cookies.filter(
      (item) =>
        !(
          item.name === cookie.name &&
          item.domain === cookie.domain &&
          item.path === cookie.path
        ),
    );
    this.cookies.push(cookie);
  }

  headerFor(url: URL): string {
    const host = url.hostname.toLowerCase();
    const now = Date.now();
    this.cookies = this.cookies.filter((c) => c.expires === null || c.expires > now);

    const matched = this.cookies.filter((cookie) => {
      if (!domainMatches(host, cookie.domain)) return false;
      if (cookie.hostOnly && host !== cookie.domain) return false;
      if (cookie.secure && url.protocol !== "https:") return false;
      return url.pathname.startsWith(cookie.path);
    });

    // 路径更具体的排前面，去重同名
    matched.sort((a, b) => b.path.length - a.path.length);
    const seen = new Set<string>();
    const pairs: string[] = [];
    for (const cookie of matched) {
      if (seen.has(cookie.name)) continue;
      seen.add(cookie.name);
      pairs.push(`${cookie.name}=${cookie.value}`);
    }
    return pairs.join("; ");
  }

  /** 直接导入浏览器里复制出来的 cookie 字符串（形如 a=1; b=2）。 */
  importHeader(raw: string, host = "welearn.sflep.com"): number {
    let count = 0;
    for (const part of raw.split(";")) {
      const eq = part.indexOf("=");
      if (eq <= 0) continue;
      const name = part.slice(0, eq).trim();
      const value = part.slice(eq + 1).trim();
      if (!name) continue;
      this.put({
        name,
        value,
        domain: host,
        path: "/",
        expires: null,
        secure: true,
        hostOnly: true,
      });
      count += 1;
    }
    return count;
  }

  dump(): Array<Pick<Cookie, "name" | "domain" | "path" | "expires">> {
    return this.cookies.map(({ name, domain, path, expires }) => ({ name, domain, path, expires }));
  }

  clear(): void {
    this.cookies = [];
  }
}
