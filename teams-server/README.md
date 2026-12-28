# ConeCode Teams 服务

启动服务后，桌面端默认连接 `https://account.agibase.dev`。部署时将反向代理把该域名转发到本服务，并在环境文件中设置 `TEAMS_PUBLIC_URL=https://account.agibase.dev`、`TEAMS_DATA_FILE`、`TEAMS_HOST` 和 `TEAMS_PORT`。通过 `TEAMS_ADMIN_EMAIL` 与 `TEAMS_ADMIN_PASSWORD` 可以创建初始管理员。

Teams 服务只负责账号、待办、分工提示词、团队成员和管理员模型分发。代码工作区不会上传到此服务器。每个用户在 ConeCode 桌面端连接自己的 GitHub CLI，当前本地 Git 工作区直接提交、推送和拉取用户自己的 GitHub 仓库。

账号网页提供邮箱验证码、密码登录、Google/GitHub OAuth 登录、注册和桌面端授权。未注册邮箱尝试登录时会明确引导注册，注册完成后会继续处理待注册邀请。邮箱验证码需要在环境文件中配置 `TEAMS_EMAIL_WEBHOOK_URL` 或 `TEAMS_RESEND_API_KEY`，并设置发件人地址。Google 和 GitHub 登录分别配置 `TEAMS_GOOGLE_CLIENT_ID`、`TEAMS_GOOGLE_CLIENT_SECRET`、`TEAMS_GITHUB_CLIENT_ID` 和 `TEAMS_GITHUB_CLIENT_SECRET`，回调地址使用 `/api/auth/oauth/google/callback` 与 `/api/auth/oauth/github/callback`。未配置的提供商会在登录页保持不可用，不影响邮箱登录。

每个账号记录 `registrationSource`、`registrationAt`、关联的 OAuth 提供商和最近登录历史。账号设置页会显示这些信息，管理员可以通过 `GET /api/admin/users` 追溯账号注册来源、最后登录方式和登录次数。

线上部署模板位于 `account.agibase.env.example` 和 `nginx-account.agibase.dev.conf`。先为域名配置 DNS A/AAAA 记录，再申请 `account.agibase.dev` 的 TLS 证书，将 Nginx 配置启用后重载 Nginx。systemd 服务文件中的监听地址保持为 `127.0.0.1:3012`，公网流量统一经 HTTPS 反向代理进入服务。

在服务器上把 `teams-server` 目录复制完整后，先将 `account.agibase.env.example` 复制为 `/etc/conecode/teams.env` 并设置管理员密码，再以 root 运行 `./deploy-account.sh`。脚本会创建受限服务账号、安装 systemd/Nginx 配置、检查 Node 与 TLS、重启服务并访问 `/api/health`。

团队接口包含以下能力

- 每个注册用户自动拥有隔离的个人空间。
- 登录用户可通过 `POST /api/workspaces` 新建团队工作区。
- 注册账号时由服务端自动分配唯一的纯数字随机账号 ID（10 位数字）。账号 ID 与邮箱账号绑定，后续登录不会被新用户覆盖。历史账号 ID 会保持不变，避免已有邀请链接失效。新账号提交的自定义 ID 也必须是未占用的 10 位数字。
- 团队成员可以通过 `POST /api/workspaces/invite` 传入 `identifier`（账号 ID 或邮箱，兼容原 `email` 字段）邀请已注册或待注册的账号 ID / 邮箱。
- `GET/POST /api/sync` 同步工作区、任务和删除标记。
- `GET/POST /api/connectors` 管理 Google Drive 或 GitHub 的连接器元数据。
- `GET /api/team/models` 返回当前用户可用的模型，管理员通过 `GET/POST /api/admin/models` 维护模型分发，通过 `POST /api/admin/tasks/assign` 分配待办和分工提示词。

连接器 API 只记录 provider、目标、作用域和更新时间。GitHub CLI 凭据只由桌面端 Electron 主进程读取，服务端不会接受或保存 GitHub token、代码文件或仓库内容。

