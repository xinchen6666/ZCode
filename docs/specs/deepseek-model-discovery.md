# R4 · DeepSeek 官方模型发现（M1）

状态：已确认范围，以当前提交的 Windows 验证步骤为验收依据。不改会话协议、默认选择、模型执行或配置格式。参考 [官方列表](https://api-docs.deepseek.com/zh-cn/api/list-models/)、[现有输入框](../settings-model-provider-api-key-input.md)、[Provider 用例](../model-provider-regression-case-catalog.md) 和 [重启边界](../testing/model-provider-restart-connection-e2e-cases.md)。

## 影响与决定

交接 §5、§7.1 和本轮 M1 决定：改变设置的展示、候选来源、草稿校验及确认添加行为，不改变文件存储、自动化或会话选择。新仓库无此功能；从同源旧 M1 按文件复用。没有待确认的首版交互语义。多协议、网关探测、后台刷新、缓存、隐藏模型和真实对话均不进入此次验收。

| 入口与范围 | 数据与草稿所有者 | 准入、命令、结果与隔离 |
| --- | --- | --- |
| 必查：设置 → 个人 DeepSeek 卡片（桌面、Web/窄屏） | `Detail` → `InlineEditableProviderCard` 从当前实例加载地址、协议、Key，既有字段仍独立自动保存 | 只有 `deepseek` 模板、`standard-personal`、`api-key` 及模型添加入口才挂载。输入、失焦、挂载不触发列表请求。换源时旧 Key、隐藏头不得跟随保存或测试；切换实例不复用旧草稿。 |
| 必查：获取模型弹窗 | `ModelDiscovery` → `useModelDiscovery` 临时保存选择、结果、代次；活跃 ServiceProvider 提供当前环境服务 | 没有有效 Key、非官方地址或协议、危险换源时禁用并给出原因；加载、取消、刷新、空列表、错误、过期结果、单选/全选与部分失败有独立状态。缺少服务时提示手动添加。 |
| 必查：手工添加与确认所选 | `ModelProviderSection` → `useModelProviders` → `IProviderSettingsService` → `ProviderSettingsFacade` → `ProviderConfigService` | 复用 `addPersonalModel` 及既有队列，按 providerId + modelId 校验当前成员关系，串行等待；失败不撤销成功项，重试仅余项。个人层为唯一写入，既有模型和隐藏字段不被远端替换。 |
| 应查：对话选择器 | 有效配置 → Registry → 目标 Host 的 ModelSelection 视图 | 重新打开、切换会话、重启后完整且启用的已加模型可选；不自动切换当前任务，不用发现成功代替连接测试。 |
| 不变量：其他入口与交付 | 账号、Coding Plan、自动化、子代理、执行中模型不读发现结果 | 不自行复制到远端，不建立第二条持久化或会话重放路径。保留 `desktop-continuous` / `web-remote-replayable`、workspaceIdentity、owner/lease。 |

图谱增量：`capability.deepseek-model-discovery` 关联 `surface.provider-settings` 和 `capability.provider-registry`。本地没有 codegraph CLI/索引；以上由当前树的直接调用点和二跳上下游手工追踪，不声称已执行图索引分析。旧图未描述该新增功能，不把静态可达当作其他入口需改动的理由。

## 只读请求与写入时序

```text
用户点击 → Hook(当前草稿、独立 requestId) → 当前 ProviderRuntime 的发现适配器
   ├─ 校验真实实例 + 草稿 → 复用同作用域在途请求或新建 → Host 网络 → 官方 /models
   │     └─ 响应大小限制 → 纯解析/过滤 → 候选 DTO 或稳定错误码 → 仅本代显示
   ├─ 关闭/改草稿/切换环境 → 立即隐藏并取消订阅，最后一个离开即中止；销毁全部中止
   └─ 用户确认添加 → 既有个人模型写路径 → Registry → 配置视图/对话选择器
```

- 服务公开可选 `discoverModels({requestId, providerId, apiFormat, baseUrl, apiKey})` 与 `cancelModelDiscovery(requestId)`；销毁不暴露为 RPC。服务仅读取真实实例检查资格，不能把网关的已保存 Key 当官方 Key。仅 `anthropic-messages`、`https://api.deepseek.com/anthropic`（允许末尾单斜线）。固定 `GET https://api.deepseek.com/models`，只送当前 Bearer 和 Accept；沿用 Host 网络，不走账号登录封装，不跟重定向、带 Cookie、用户头或持久化列表。错误不含原始响应/异常；日志、遥测及快照不得记录凭据。
- 每环境同实例、固定协议及目标、同凭据共享查询，不使用明文凭据缓存键。最多 4 个查询、每个 8 个订阅；requestId 不重复，取消幂等。5 秒总截止（包括配置和流读取），1 MiB 上限，最多 512 行。变更服务、实例、地址、协议、密钥或准入状态使旧结果失效；同作用域失败可显示过期结果但禁加，成功刷新重新选。保存时防重入，换作用域停止后续写，已发出的单项按真实服务结果处理。
- 模型 ID 是主键，首个有效项优先，非法、危险属性名和凭据回显过滤；远端文本只作纯文本。正安全整数容量且输出小于窗口，模态与推理强度按白名单或受限文本解析。Messages 声明需有合法系统提示与工具更新策略才算已知；缺少能力显示未知，ID-only 可添加，明确不支持文本或 Messages 时禁选。仅对协议匹配的新成员写可表示的上下文、图片输入、系统提示更新和最大输出上限；推理档位、名称、工具更新等只展示。不把最大输出当每次请求预留，不生成执行表达式。已有个人覆盖优先，随后使用可信元数据、内置规则、原有默认值。

## 已接受用例与证据入口（不是已通过）

| ID | 准备 → 操作 → 断言 | 证据入口 |
| --- | --- | --- |
| D01 | 个人实例 + 未保存假 Key → 点击 → 仅正确 GET、认证头、地址及协议不变；无 Key、错协议、错模板、错源或隐藏头换源不发送旧凭据 | transport smoke、Electron 代理、浏览器 |
| D02 | ID-only、重复、非法字段、能力冲突、空、超限、恶意文字 → 标准化 → 无越权推断、无回显、兼容提示、过期禁加 | transport smoke、浏览器 |
| D03 | 401/403、404、429、5xx、重定向、断网、超时、畸形流 → 脱敏且可重试 → 不修改原有列表 | transport smoke、浏览器 |
| D04 | 多订阅、重复 ID、不同 Key、晚到响应、退出/切环境 → 只取消己方、过期不展示、最后离开中止、超限拒绝 | transport smoke、浏览器 |
| D05 | 已有、未选、明确不兼容和两项新增 → 全选、部分失败、重试 → 仅余项提交，手动参数保留，取消不新增 | 浏览器、临时 Host 配置 |
| D06 | 隔离个人配置 → 保存、重建 Host、检查选择视图 → 成员唯一、原手工覆盖不变、未选项缺席、无后台查询 | Host restart；桌面冷启动和会话切换另验 |
| D07 | 桌面英文深色、窄屏中文浅色和第三语言 → 键盘打开、Esc 退出、查看长字段和错误 → 无截断泄密、不露翻译 key | 浏览器场景；实机另验 |

测试仅用假密钥、代理假列表、隔离目录和回放。D01 还需在两张个人卡片间切换，检查无 Key 实例不继承上一张卡的 Key；本用例代理拒绝未匹配请求，错误路径不能穿透代理访问真实上游。D04 需覆盖读流中途取消以及服务取消无效时的迟到成功。真实调用、账户内容、Windows 产品构建不在本地执行。回退：仅撤销 M1 对应变更，恢复原手动入口；已添加项仍为标准个人模型，不删配置、不改原始会话。
