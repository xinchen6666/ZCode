# R4 · 自定义供应商模型发现（M3，取代 M1 官方专属范围）

确认范围：普通无模板与模板创建的个人 API Key 实例；优先验收新供应商 + Responses。仅改展示、候选来源、草稿校验与确认添加，不改配置格式、会话协议、默认选择、模型执行、登录或升级。历史路径和模块 ID 保留。参考 [DeepSeek 列表](https://api-docs.deepseek.com/zh-cn/api/list-models/)、[回归目录](../model-provider-regression-case-catalog.md)、[重启边界](../testing/model-provider-restart-connection-e2e-cases.md)。

## 影响与唯一所有者

| 入口 / 关系 | 草稿与权威来源 | 准入和效果 |
| --- | --- | --- |
| 必查：设置 → 添加供应商 → 新供应商，及现有自定义卡片（Desktop、Web/手机） | `ProviderTemplatePicker → ModelProviderSection → createPersonalProvider` 创建真实实例；`Detail → InlineEditableProviderCard` 按实例隔离当前连接草稿，继承和字段自动保存仍由现有流程管理 | `standard-personal` + `api-key` + 可添加模型，不要求模板、已有模型或可执行状态。`ProviderModelsSection` 标题内依次「获取模型」「+ 添加模型」。缺地址、Key、协议未适配或危险换源时获取按钮可见、禁用并说明；手动入口独立。 |
| 必查：候选弹窗 | `ModelDiscovery → useModelDiscovery → 当前 ServiceProvider`；只保存临时选择、查询结果和代次，不写全局 Store | 点击前展示请求目标，弹窗显示名称、域名、协议；仅点击或刷新查询，支持加载、取消、空、错误、按 ID/名称搜索、单/多选、全选筛选内可选项、清空、已选总数与已添加标记。缺少服务提示手动添加。 |
| 必查：确认所选 | `useModelProviders → IProviderSettingsService → ProviderSettingsFacade → ProviderConfigService` | 复用 `addPersonalModel` 及现有队列，按 providerId + 原样 modelId 检查成员，逐项串行；成功不撤销，单项失败继续，列出各项结果并仅重试余项。不得覆盖已有手工配置、隐藏字段、顺序或启用状态。 |
| 应查：聊天选择器 | 个人配置 → Registry → 当前 Host 的 ModelSelection 视图 | 完整启用的成员可选，重启保留，未选候选不落盘；不自动切换当前任务，发现不代替连接测试。 |
| 不变量 | 账号、Coding Plan、自动化、子代理和执行中模型不消费候选 | 保留 `desktop-continuous` / `web-remote-replayable`，按既有 Environment、workspaceIdentity、remoteSessionId、owner/lease 隔离；无新会话重放、迁移或缓存。 |

图谱沿用 `capability.deepseek-model-discovery`，更新别名、种子及 `surface.provider-settings` 条件，保留 `capability.provider-registry` 写入边。无本地 codegraph 索引，按上述真实调用点向上下游追踪两跳；测试仅作为证据。

## 时序与安全契约

```text
用户点击 → Hook(实例、当前未保存草稿、requestId) → 当前 ProviderRuntime 的发现服务
  ├─ 读取真实实例 → 重算合法协议/端点并检查凭据绑定 → 同范围共享在途查询或新建
  │    └─ Host 网络 → GET → 限流/限长解析 → 临时候选 DTO 或稳定错误码 → 只显示当前代
  ├─ 关闭/换实例、服务、地址、协议、Key 或准入状态 → 立即隐藏、取消订阅，末位离开即中止
  └─ 确认添加 → 现有个人模型写入 → 更新 Registry → 设置/聊天选择器
```

- RPC `discoverModels` 只接收当前草稿、实例与请求标识，不接收任意请求方法、最终 URL、认证头或响应链接；`cancelModelDiscovery` 幂等，销毁不暴露。Host 按真实个人实例而非 UI 传入的模板判定。新地址需显式绑定当前草稿目标，禁止转用保存的旧 Key 或隐藏头；校验到 API 根路径而不仅是 origin，尾斜线等价。失焦、闲时、切换、启用和测试均不可绕过。查询本身不 flush 连接，不改设置 revision，原输入自动保存与之独立。
- 公网 HTTPS；拒绝 URL 用户信息、查询串、片段、非法或歧义路径、明文 HTTP、本机和私网地址。直连在实际连接时约束 DNS，显式代理沿用 Host 代理/CA，代理负责其远端 DNS 策略。只发 Accept 和指定认证，不走账号中间件，不附用户头、Cookie，不跟随跳转、不探测别的地址。日志、遥测、错误、快照不得记录密钥、请求体或上游原文。非法输入、401/403、404、429、5xx、网络、超时和非法响应有可操作的本地化提示。
- OpenAI Chat Completions 与 Responses 共用 Bearer：去尾斜线、完整 `/responses` 或 `/chat/completions` 后缀后接 `/models`，保留 `/v1` 和任意合法前缀；已有 `/models` 不重复；裸域名请求 `/models`，404 提示检查 `/v1`，不自动回退。Messages 去 `/messages`，保留或补 `/v1`，请求 `/v1/models`，用 `x-api-key` 与 `anthropic-version: 2023-06-01`。仅 `deepseek` 模板 + 官方 `https://api.deepseek.com/anthropic` + Messages 走官方 `/models` 和 Bearer；第三方地址永不改投官方。
- 同环境、实例、协议、标准化目标与凭据才可合并；凭据不作为明文缓存键。最多 4 个查询、每个 8 个订阅；拒绝重复 requestId，5 秒总截止（含配置和读流），1 MiB、512 行。刷新失败可显示同作用域过期目录但禁加，成功刷新重选。保存防重入，切换范围停止后续提交，已发单项以服务结果为准。
- 接受 `data: [{id,...}]`，可选 `object: "list"`。允许分段 ID 如 `vendor/model:free`，按原 ID 去重，过滤非法、危险属性名及凭据回显；名称等只作纯文本。逐字段校验上下文、最大输出、模态、推理及协议能力；容量为正安全整数、输出小于窗口。缺元数据或只有 ID 可选，明确不支持当前协议或文本才禁选；不从 Messages 推断 Responses、工具或图片支持。只给新模型应用可安全映射的事实，未知项沿用智能匹配和默认，允许后续编辑。

## 已接受场景（不是通过记录）

| M3 / 原回归 | 准备 → 操作 → 断言 | 证据入口 |
| --- | --- | --- |
| C01、08、09、15 / D01、06 | Electron 真正点击添加供应商 → 无模板 → 假 `/v1`、Responses、假 Key → 标题按钮，点击前零请求 → 代理内存核验 GET、精确域名、路径和当前 Bearer → 返回 ID 列表 → 搜索、多选、确认 → 聊天可选 → 保留配置重启仍可选；切换第二实例不串 Key | Windows 隔离 Electron + Host 重启 |
| C02–04、07、10 / D01 | Chat、Messages、官方及改址网关、斜线和前缀 → 切换目标/密钥 → 验证认证方式、旧凭据/隐藏头拒发和无回退 | 模拟传输、官方 Electron 回归 |
| C05、06、12、13 / D02 | ID-only、斜线、重复、无效字段、已有手动覆盖 → 列出并确认 → 原 ID 往返、参数不被覆盖，未知可选 | Host、浏览器、Electron |
| C11、14、16 / D05、07 | 搜索、多选、取消、手动添加、模拟中间项失败 → 取消不写，后项仍保存，重试仅失败项；桌面/窄屏、深浅色、键盘和第三语言回退 | 浏览器、Electron |
| C17–18 / D03、04 | 认证失败、404、限流、服务异常、畸形/超长响应、重定向、超时、并发、取消读流、改草稿后晚到 → 可解释且脱敏、旧目录不污染、不改模型 | 模拟传输、浏览器 |

仅假凭据、拦截未命中请求的代理、隔离目录及回放。Google、明文/内网发现、自动查询、跨地址重试、任意分页链接、真实聊天与费用不在此次范围。候选门禁必须同时验证官方与无模板两条指定 Electron 用例，不得缺失/重复/跳过。回退只撤销 M3 变更，已确认添加的仍为标准个人成员，不删配置、不改会话。
