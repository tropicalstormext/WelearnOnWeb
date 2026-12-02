# welearn · web

服务器端构建的welearn刷课脚本，适合用于开放给大量用户便捷地访问

后端用 **Bun + Elysia**，前端是零构建的原生 HTML/CSS/JS。所有网络请求都发生在后端。

![界面截图](docs/screenshot-app.png)

---

## 快速开始

```bash
cd welearn-web
bun install
bun run start          # 或 bun run dev（带热重载）
```

打开 <http://localhost:3210>。

端口可用环境变量覆盖：

```powershell
$env:PORT=8080; bun run start
```

### 演示模式（不需要账号）

```bash
bun run demo
```

`WLEARN_DEMO=1` 时后端会换成一个假客户端：登录随便填、课程与章节是假的、**不会向 welearn 发出任何真实请求**。适合先看界面、或验证前后端链路。

---

## 两种登录方式

1. **账号密码**（默认）：后端完整复刻原版链路 —— `prelogin.aspx` 取 `code_challenge` / `state` → 生成 `T1*hex` 加密密码 → `sso.sflep.com/idsvr/account/login` → 逐跳跟随回调并收集 Cookie。密码只在内存中用于换 Cookie，不落盘。
2. **粘贴 Cookie**：先在浏览器正常登录 welearn，F12 → Network 复制请求头里的 `Cookie:` 整行贴进来。SSO 改版导致自动登录失效时，可以使用，当然更推荐修改服务端相关代码。

会话保存在后端内存（`wl_sid` Cookie，3 小时无操作过期），服务重启即失效，需要重新登录。

---

## 功能对照

| 原脚本 | 网页版 |
| --- | --- |
| 菜单选 1/2 | 顶部「刷完成度 / 刷时长」切换 |
| 终端打印课程列表 | 课程卡片，显示完成度百分比 |
| 选择单元 | 单元列表，标注「已开放 / 未开放」 |
| 输入正确率 `100` 或 `70,100` | 最小值、最大值两个框，默认 90～95%；固定值两项填相同数字 |
| 输入时长 `30` 或 `10,30` | 额外时长最小值、最大值两个框，默认 0～0 秒；固定值两项填相同数字 |
| `asyncio.gather` 全并发 | 可调并发数（默认 3，1～10） |
| `REQUEST_INTERVAL = 2` | 「请求间隔」可调（默认 2 秒） |
| `print` 输出 | SSE 实时日志 + 统计 + 进度条 + 单章节进度 |
| — | 随时「停止」任务，任务级取消 |
| — | 未开放/已完成章节自动跳过并标记 |

刷完成度的两步 `setscoinfo` / `savescoinfo160928`、刷时长的心跳 `keepsco_with_getticket_with_updatecmitime`（每 60 秒补一次）均与原脚本一致。

---

## 目录结构

```
welearn-web/
├── src/
│   ├── index.ts            # Elysia 路由、SSE、静态页面
│   ├── sessions.ts         # 内存会话表（wl_sid → 客户端实例）
│   └── lib/
│       ├── cookies.ts      # Cookie Jar（domain/path/expires）
│       ├── http.ts         # 手动逐跳跟随的重定向 + Cookie 注入
│       ├── welearn.ts      # 登录 / 课程 / 单元 / 章节 / AJAX
│       ├── tasks.ts        # 任务编排、事件流、取消
│       ├── demo.ts         # 演示模式假客户端
│       └── factory.ts      # 按 WLEARN_DEMO 选择客户端
├── public/                 # 前端（无需构建）
│   ├── index.html
│   ├── styles.css
│   └── app.js
├── scripts/
│   ├── smoke.ts            # 接口冒烟测试（真实站点，仅错误分支）
│   ├── e2e.ts              # 演示模式全链路测试
│   ├── real-check.ts       # 真实账号自检（只读 + 一个刷完成度任务）
│   ├── inspect.ts          # 只读查看单元/章节状态
│   ├── debug-login.ts      # 登录链路逐跳追踪
│   └── screenshot.ts       # CDP 截图（开发辅助）
└── docs/                   # 截图
```

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/auth/public-key` | 获取 RSA 公钥（JWK）、一次性挑战和过期时间，禁止缓存 |
| POST | `/api/auth/login` | `{algorithm, challenge, encryptedKey, iv, ciphertext}`，解密登录后返回课程列表；拒绝明文 |
| POST | `/api/auth/import` | `{cookie}`，导入浏览器 Cookie |
| GET | `/api/auth/me` | 恢复会话 |
| POST | `/api/auth/logout` | 退出 |
| GET | `/api/courses` | 课程列表 |
| GET | `/api/courses/:cid/units` | `uid` / `classid` / 单元列表 |
| POST | `/api/tasks` | `{mode, cid, unit, rate?, seconds?, concurrency?, interval?}` |
| GET | `/api/tasks/:id/events` | SSE：`log` / `stats` / `chapter` / `progress` / `status` |
| POST | `/api/tasks/:id/cancel` | 停止任务 |
| GET | `/api/config` | `{demo}` |

## 登录传输加密

浏览器用原生 Web Crypto 为每次提交生成 AES-256-GCM 密钥和随机 12 字节 IV，加密整个 `{account, password}` JSON，再使用 RSA-OAEP（2048 位 / SHA-256）公钥加密 AES 密钥。挑战同时作为 OAEP label 和 GCM additionalData，2 分钟内有效且只能使用一次。服务每次启动生成不可导出的内存私钥，不落盘；重启后须重新获取公钥。凭据 JSON 上限为 4096 个 UTF-8 字节。

前端只在 HTTPS 或 localhost 等安全上下文中启用加密，失败时不会回退为明文。远程部署必须配置 HTTPS：应用层加密无法防止 HTTP 页面或公钥被替换，也不保护后续会话 Cookie、Cookie 导入接口等流量。

脚本调用登录接口也须先获取公钥，再用 `public/credential-crypto.js` 的 `encryptCredentials` 生成请求体；旧的明文登录调用不再兼容。

## 测试

```bash
bun test        # 加密协议、重放/过期/篡改/非法请求验证
bun run smoke   # 需要服务已在 3210 运行；只覆盖错误分支，不会登录真实账号
bun run e2e     # 自带演示模式，无需账号，覆盖 登录→选课→选单元→任务→SSE→取消
```

## 注意

- 本项目为AI辅助开发，玩具项目性质，已经排查不存在威胁服务器安全的漏洞，但是无法保证登录的账号密码的绝对安全（话说真的有人想盗welearn账号吗）
- 并发过高会给站点带来压力，默认 3 已经够用，不建议超过 10。
- 登录失败时会返回逐跳轨迹（`trace`），前端日志里可以直接看到每一跳的状态码、Cookie 名与服务端返回的提示，便于判断是账号问题、SSO 改版还是网络问题。
- 仅用于学习交流，请遵守学校规定；参考了项目 `github.com/Avenshy/WELearnToSleep`。
