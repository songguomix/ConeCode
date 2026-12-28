# ConeCode 政策链接审计记录

> **状态：DRAFT / NOT PUBLISHED**
> **范围：本地仓库和公开页面只读核查**

## 结论

仓库中没有发现可直接作为 ConeCode 隐私政策或服务条款的正式法律页面。README 有技术性的隐私边界说明，但没有数据控制者、地址、联系渠道、保留期、删除流程、法域或法律承诺。

## 本地核查

- `README.md` 包含 Safety model and privacy boundaries，说明本地应用数据、API key、云端 token、Google Drive refresh token、模型提供商请求、远程访问和高权限功能。
- `README.zh-CN.md` 包含 Google Drive 技术说明。
- `teams-server/README.md` 说明账号服务、OAuth 提供商、工作区/任务同步和 GitHub CLI 边界。
- `teams-server/web` 当前只有登录页面资源，没有 `/privacy` 或 `/terms` 页面。
- 源码没有发现正式政策文本、已验证联系邮箱或法律主体信息。

## 已核实的公开链接

- [Google 隐私权政策](https://policies.google.com/privacy)
- [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy)
- [GitHub 隐私声明](https://docs.github.com/en/site-policy/privacy-policies/github-privacy-statement)
- [仓库许可证](../../LICENSE)

这些是第三方或开源许可页面，不能替代 ConeCode 自身的隐私政策和服务条款。

## 已发现但不采用的 Agibase 页面

[agibase.com/terms.html](https://agibase.com/terms.html) 的公开页面将合同主体写为 Upfront Software (Pty) Ltd，并针对其网站和订阅服务。当前仓库没有证据证明该主体运营 ConeCode，因此不能直接采用。

[agibase.com/privacy.html](https://agibase.com/privacy.html) 未能作为已核实的 ConeCode 政策使用。公开抓取无法稳定取得其内容，且主体和用途仍未核实。

## 推荐的待部署地址

若 `account.agibase.dev` 被确认是 ConeCode 账号服务的正式网站，可在法律审核和主体核实后部署：

- `https://account.agibase.dev/privacy`
- `https://account.agibase.dev/terms`

这两个地址当前不存在已核实的公开政策页面。本审计没有创建路由、部署页面、修改 OAuth 发布模式、提交验证或配置凭据。

## 必须补齐的事实

- 运营主体、注册地、地址和隐私联系人
- 产品主页和账号服务的关系
- 实际部署的日志、遥测、崩溃报告、备份和子处理者
- 数据保留、删除、导出、撤回授权和注销流程
- 法域、消费者权利、跨境传输和安全事件通知方式
- Google OAuth 同意屏幕要显示的主页、隐私政策和服务条款链接
