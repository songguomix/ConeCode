# 企业数据连接器

`account.agibase.dev` 是团队协作主库，负责账号、个人空间、团队工作区、成员邀请和任务同步。Google Drive 与 GitHub 是可选的数据连接器，用来保存和恢复当前用户的工作台快照。

## 数据边界

- Google Drive 使用桌面端现有的 OAuth/PKCE 连接，并把快照写入当前 Google 账号的 `appDataFolder`。它适合个人备份。该位置不会被团队成员自动共享。
- GitHub 使用桌面端的 GitHub CLI 登录状态，通过主进程调用 Contents API，把快照写入用户指定的私有仓库文件。写入会读取现有文件 SHA，避免无条件覆盖。
- `localStorage` 只保存 GitHub 仓库、分支和文件路径等偏好。OAuth refresh token、GitHub token 和 client secret 不经过 renderer，也不会写入 teams JSON 数据库。
- Teams 服务只保存连接器元数据，包括 provider、目标、作用域和更新时间。`POST /api/connectors` 不接受 token 字段。

## 快照结构

工作台快照包含任务、云端工作区、成员、当前用户资料和共享模型开关。模型 API key、远端登录密码和任何 OAuth 凭据都不在快照中。

## 服务端连接器元数据 API

- `GET /api/connectors` 返回当前账号的连接器记录。
- `POST /api/connectors` 创建或更新连接器。`provider` 可为 `google-drive` 或 `github`，`scope` 可为 `user` 或 `team`。
- `POST /api/connectors/disconnect` 删除当前账号拥有的连接器记录。

团队连接器必须绑定当前用户有权限的非个人工作区。真正的数据写入仍由桌面端连接器执行，服务端不会代持第三方 token。

