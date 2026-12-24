# ConeCode Teams 服务

启动服务后，桌面端默认连接 `https://account.agibase.dev`。部署时将反向代理把该域名转发到本服务，并在环境文件中设置 `TEAMS_PUBLIC_URL=https://account.agibase.dev`、`TEAMS_DATA_FILE`、`TEAMS_HOST` 和 `TEAMS_PORT`。通过 `TEAMS_ADMIN_EMAIL` 与 `TEAMS_ADMIN_PASSWORD` 可以创建初始管理员。

线上部署模板位于 `account.agibase.env.example` 和 `nginx-account.agibase.dev.conf`。先为域名配置 DNS A/AAAA 记录，再申请 `account.agibase.dev` 的 TLS 证书，将 Nginx 配置启用后重载 Nginx。systemd 服务文件中的监听地址保持为 `127.0.0.1:3012`，公网流量统一经 HTTPS 反向代理进入服务。

在服务器上把 `teams-server` 目录复制完整后，先将 `account.agibase.env.example` 复制为 `/etc/conecode/teams.env` 并设置管理员密码，再以 root 运行 `./deploy-account.sh`。脚本会创建受限服务账号、安装 systemd/Nginx 配置、检查 Node 与 TLS、重启服务并访问 `/api/health`。

要启用“使用 GitHub 登录”，需要先创建 GitHub OAuth App，并把回调地址设置为 `https://account.agibase.dev/api/auth/github/callback`。将 `GITHUB_CLIENT_ID`、`GITHUB_CLIENT_SECRET` 和稳定的 `TEAMS_GITHUB_TOKEN_KEY` 写入服务器环境文件后重启服务。GitHub token 只以 AES-GCM 密文保存在服务端数据文件，API 响应不会返回 token。

团队接口包含以下能力

- 每个注册用户自动拥有隔离的个人空间。
- 登录用户可通过 `POST /api/workspaces` 新建团队工作区。
- 团队成员可以通过 `POST /api/workspaces/invite` 邀请已注册或待注册邮箱。
- `GET/POST /api/sync` 同步工作区、任务和删除标记。
- `GET/POST /api/connectors` 管理 Google Drive 或 GitHub 的连接器元数据。
- `GET /api/github/repos`、`GET/POST /api/github/workspace` 让登录用户从自己的 GitHub 仓库拉取或提交工作区 JSON。
- `GET/POST /api/admin/models` 由团队管理员维护模型分发目录，`POST /api/admin/tasks/assign` 由管理员分配待办和分工提示词。

ConeCode 桌面端在用户关闭软件前会等待一次自动保存。已配置 GitHub 仓库时，先提交 Teams 工作区快照，再尝试提交当前本地 Git 工作区的未提交文件。推送失败不会阻止软件退出。

桌面端连接器 API 只记录 provider、目标、作用域和更新时间。网页端 GitHub OAuth 会为每个用户保存加密后的访问令牌，用于该用户明确选择的仓库读写。OAuth client secret 只存在服务器环境文件中，不会进入仓库。

