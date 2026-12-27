# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- ConeCode 桌面端用户：从桌面软件发起账号登录/授权，或直接在浏览器访问 `account.agibase.dev` 完成登录后返回桌面端继续工作。（推断项：基于 `electron/main.ts` 与 `teams-server/web/app.js` 的使用场景模拟确认）
- 团队成员：拥有个人隔离空间与团队工作区，任务与分工提示词在桌面端和云端同步；代码仓库保留在用户本地与 GitHub。

## Product Purpose

`account.agibase.dev`（代码位于 `teams-server/`）是 ConeCode 的账号与桌面端授权门户。网页端的核心职责是让用户以最少步骤完成邮箱验证码 + 密码验证、登录/注册、桌面端 PKCE 授权回调，以及已登录状态下的账号状态确认与安全退出。

## Positioning

桌面软件之外的轻量账号通行证：网页端只处理身份认证与授权交接，工作区控制台与 GitHub 代码操作留在桌面端完成。

## Brand Commitments

- 延续 ConeCode 既有应用图标资产 `teams-server/web/app-icon.png`。
- 页面上不显示可见的 “Teams” / “TEAMS” 产品字样或英文眉标（继承提交 `a698e02` 的明确品牌约束）；产品定位文案用中文自然表达。
- 域名 `account.agibase.dev` 为桌面端默认连接的账号服务地址。

## Constraints

- 零外部前端依赖：纯静态 `index.html`、`styles.css`、`app.js`，由 Node 内置 `http` 服务直接输出；必须满足服务端 CSP（`script-src 'self'`、`style-src 'self'`，无内联脚本/样式）。
- 认证流程（服务端 `server.mjs` 强制约束）：
  1. `POST /api/auth/request-code` 发送 6 位邮箱验证码（10 分钟有效，60 秒重发间隔，15 分钟最多 5 次）。
  2. `POST /api/auth/verify-code` 校验验证码，返回 `challengeToken` 与 `passwordSetupRequired`（新用户为 true 需设置密码，老用户为 false 需输入密码）。
  3. `POST /api/auth/password` 校验或设置密码（8–200 位），返回 session token 并写入 HttpOnly SameSite=Lax Cookie。
- 桌面端授权：URL 携带 `authorize=1`、`redirect_uri`（`http://127.0.0.1:<port>/callback` 或 `localhost`）、`state`、`code_challenge`、`code_challenge_method=S256` 时，登录后须将完整参数转发至 `/api/auth/authorize` 完成 302 回调（PKCE 必需参数不可遗漏）。
- 已登录访问者：通过 `/api/auth/me` 校验 Bearer token 并展示真实姓名、邮箱与授权状态；可退出登录（`/api/auth/logout`）。
- 支持浅色/深色主题切换并记忆偏好；必须适配桌面与手机屏幕、键盘操作和中文排版。
- 视觉方向（用户明确指定）：简约，优化布局与信息层级。

## Evidence on Hand

- `teams-server/web/index.html`、`styles.css`、`app.js`：现有账号门户实现。
- `teams-server/server.mjs`：认证、PKCE 授权与静态资源服务。
- `electron/main.ts`：`beginAccountAuth()` 发起带 PKCE 参数的桌面端登录流程。
- `teams-server/web/app-icon.png`：现有品牌图标。
- 无可用作证明的客户案例、评分或商业指标，页面不得虚构。

## Product Principles

- 任务优先：网页只做账号与授权交接，不堆砌营销段落、装饰插画或伪控制台预览。
- 状态诚实：明确展示当前认证步骤、目标邮箱、授权去向与服务连接状态，不用误导性按钮或仅弹 toast 的伪动作。
- 保留既有功能与约定：不恢复已被移除的产品字样，不削弱密码与 PKCE 安全校验。
- 一次只做当前一步：多步认证应收敛当前输入并清晰提供返回/更换邮箱路径，减少全屏重绘带来的迷失。
