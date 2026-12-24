# ConeCode Teams 服务

启动服务后，桌面端默认连接 `https://account.agibase.dev`。部署时将反向代理把该域名转发到本服务，并在环境文件中设置 `TEAMS_PUBLIC_URL=https://account.agibase.dev`、`TEAMS_DATA_FILE`、`TEAMS_HOST` 和 `TEAMS_PORT`。通过 `TEAMS_ADMIN_EMAIL` 与 `TEAMS_ADMIN_PASSWORD` 可以创建初始管理员。

线上部署模板位于 `account.agibase.env.example` 和 `nginx-account.agibase.dev.conf`。先为域名配置 DNS A/AAAA 记录，再申请 `account.agibase.dev` 的 TLS 证书，将 Nginx 配置启用后重载 Nginx。systemd 服务文件中的监听地址保持为 `127.0.0.1:3012`，公网流量统一经 HTTPS 反向代理进入服务。

在服务器上把 `teams-server` 目录复制完整后，先将 `account.agibase.env.example` 复制为 `/etc/conecode/teams.env` 并设置管理员密码，再以 root 运行 `./deploy-account.sh`。脚本会创建受限服务账号、安装 systemd/Nginx 配置、检查 Node 与 TLS、重启服务并访问 `/api/health`。

团队接口包含以下能力

- 每个注册用户自动拥有隔离的个人空间。
- 登录用户可通过 `POST /api/workspaces` 新建团队工作区。
- 团队成员可以通过 `POST /api/workspaces/invite` 邀请已注册或待注册邮箱。
- `GET/POST /api/sync` 同步工作区、任务和删除标记。
- `GET/POST /api/connectors` 管理 Google Drive 或 GitHub 的连接器元数据。

连接器 API 只记录 provider、目标、作用域和更新时间。第三方凭据由桌面端 Electron 主进程安全保存，服务端不会接受或保存 refresh token、PAT、client secret。

