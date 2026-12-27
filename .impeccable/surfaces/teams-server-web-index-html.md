---
version: 1
slug: "teams-server-web-index-html"
primary_target: "teams-server/web/index.html"
related_targets: ["teams-server/web/styles.css","teams-server/web/app.js"]
---

# Surface Brief — account.agibase.dev 账号门户

- Scope: `teams-server/web/index.html`、`styles.css`、`app.js`（登录/注册、桌面端 PKCE 授权、已登录状态页）。
- Visitor mode: Operate。
- Audience & job: 需要登录或授权 ConeCode 桌面端的用户；在 30 秒内完成身份验证并返回桌面软件，或确认当前网页账号状态。
- Constraints: 不显示可见 “Teams / TEAMS” 字样；纯静态零依赖、CSP `style-src 'self'`（禁止内联样式）；浅色与深色主题；真实后端两步邮箱验证 + 密码流程。

## Direction contract

THESIS: 一张精确的「通行单」：居中单列、一次只聚焦当前认证动作；拒绝左图右卡的营销分屏、巨型宋体口号、空旷图标侧轨与伪「打开桌面端」按钮。

OWN-WORLD: 瑞士信笺网格的现代无衬线版本，配色完全对齐 ConeCode 桌面端品牌色（`src/index.css` 与 `tailwind.config.js`）——浅色暖奶油地面 `#FAF7F2`、暖白面板 `#FFFDF9`、深棕黑文字 `#1A1612`、赤陶棕强调色 `#99442E`（深色主题为暖暗底 `#1B1917`、面板 `#282522`、文字 `#F0EDE8`、赤陶强调 `#E49778` 与深棕文字按钮 `#231912`）；8px 控件圆角与 14px 面板圆角、1px 发丝边框，无边框外投影、无玻璃拟态。

STORY: 用户在 3 秒内理解这是桌面端账号入口：验证邮箱（6 位验证码，60 秒重发冷却）→ 密码步骤（新用户设置密码，老用户输入密码）→ 携带完整 PKCE 参数自动回到桌面端；直接访问且已登录的用户看到真实的头像缩写、姓名、邮箱、授权状态与退出入口。

FIRST VIEWPORT: 顶部细栏左侧仅 28px 应用图标，右侧为真实 `/api/health` 服务状态标识与深浅色切换按钮；主区域在视口垂直中上位置居中一张 400px 白色面板（内边距 28px），卡片内顶部是两段 2px 赤陶棕进度细线（签名动作：细线随步骤推进点亮），其下是 22px 无衬线标题与 13px 说明；邮箱已发送或密码步骤时以简洁回执行显示当前邮箱与「更改/更换」按钮；输入框高 40px、主按钮高 42px 紧随字段全宽排列；面板外下方仅一行 12px 中性安全说明。桌面端 `authorize=1` 请求在表单上方以带桌面图标的暖粉底信息条（`#FDF2EF`）说明「完成后自动返回桌面软件」。

FORM: 瑞士网格信笺（7 个文化候选中第 3 位，concept-seed assigned index 3，已由模拟用户锁定为 assigned）；种子 `seed:c26521811e5eb6db`。

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
