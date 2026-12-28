# 设计规范与组件规范

> 项目：授权码分发平台（AuthCode Platform）· 管理后台
> 分册：02 /《规范与改造清单》设计规范分册
> 视觉论点：**Porcelain & Pine（瓷白 × 松墨）**
> 技术栈：Vue 3 + Element Plus + Vue Router（Web，桌面优先、移动适配；无 Electron、无原生外壳）
> 规范基线：`web/styles/*`、`web/components/*`、`web/layouts/AppLayout.vue`、`shared/record-config.ts`；**终稿快照 2026-12-24 00:27（Asia/Shanghai）**（代码/对比度复审 23:59；QA 终轮 build 00:19:37/00:19:39、报告 00:26:57；见 §11 复审记录）
> 证据边界：本稿数值均取自仓库代码与 Design Tokens；对比度由 Node 按 WCAG 2.x 相对亮度公式计算并保留两位小数。**截图/E2E/axe 已由 QA 终轮产出**：`artifacts/e2e-report.json`（79/79）、`artifacts/screenshots/`（90 张：desktop 39 / mobile 10 / states 41）、`artifacts/a11y/*.json`（5 页 violations 0）；详见 §11 与 `04`。本稿不替代 QA 报告。
> 引用规则：只引用本次实际打开的 `apple-design` 技能文件（见附录 A）；没有 HIG 依据的规则明确标注「设计判断」或「取舍」。
> **后续变更（2026-12-28）**：登录页按用户明确需求新增“记住账号和密码”复选框；勾选且成功登录后，账号与密码保存在当前浏览器 `localStorage` 并下次自动填入，取消勾选立即清除。下文密码控件“永不预填密码”对操作密码等场景仍有效，但不再约束该显式勾选的登录便利选项；当前规则见 [../../.agents/frontend.md](../../.agents/frontend.md)，验证见 E2E `AUTH-09`/`A11Y-02`。

## 目录

1. [概述：产品、论点与 Apple HIG 映射](#1-概述产品论点与-apple-hig-映射)
2. [设计原则与文案规范](#2-设计原则与文案规范)
3. [Design Tokens 与对比度审计](#3-design-tokens-与对比度审计)
4. [字体与数字规范](#4-字体与数字规范)
5. [布局规范](#5-布局规范)
6. [组件规范](#6-组件规范)
7. [交互设计规范](#7-交互设计规范)
8. [可访问性规范](#8-可访问性规范)
9. [图标规范](#9-图标规范)
10. [响应式与国际化](#10-响应式与国际化)
11. [设计审查（Design review）](#11-设计审查design-review)
12. [变更与扩展指南](#12-变更与扩展指南)
- [附录 A：已打开的 HIG 参考文件](#附录-a已打开的-hig-参考文件)
- [附录 B：文件地图与审查快照](#附录-b文件地图与审查快照)

---

## 1. 概述：产品、论点与 Apple HIG 映射

### 1.1 产品、受众与场景

AuthCode Platform 是内部使用的**授权码分发与库存台账**管理后台。唯一管理员在桌面浏览器中完成库存查看、授权码维护、批量导入、ADB / Telnet 写入、生产计数、分配与操作审计；偶发地在窄屏或平板上查看记录。典型任务具有三个特征：

- **高频、低容错**：删除、解除绑定、取消计数、重启设备都不可逆；编辑/删除/解除绑定必须二次输入独立的授权码操作密码（`../../.agents/business-rules.md`）。
- **数据密集**：记录表字段多、编码长（PID、DID、MAC、License、JSON 载荷），需要排序、筛选、分页、选择、导出与详情。
- **长时间盯着看**：桌面端会停留数十分钟到数小时，需要低刺激背景、稳定对比与清晰焦点，而不是营销式动效。

因此目标不是“漂亮的官网”，而是**安静、可信的工作台**：先看清数据，再找到操作，最后得到与影响相称的反馈。

### 1.2 单一设计论点：Porcelain & Pine

> **暖灰纸感画布 + 瓷白表面 + 松墨强调色；像一张被认真维护的账本，而不是一页仪表盘海报。**

| 设计决定 | 具体表现 | 为什么属于这个产品 |
|---|---|---|
| Porcelain 纸面 | `--canvas #f3f4f0`、`--surface #ffffff`、`--surface-secondary #f7f8f4`；卡片 18px 圆角、1px 发丝线、极轻阴影 | 授权码是“凭证/库存”的纸质隐喻；暖灰底降低大面积纯白眩光，让数据行与卡片边界自然分层 |
| Pine 松墨 | 单一松墨色系：`--accent`（浅 `#1f594b` / 深 `#2f816c`）用于当前导航、激活分页、链接与图形；主按钮用独立 `--button-primary-*`（深色 `#286f5d`，白字 **5.85:1**；hover `#2c7c68` 4.92:1；active `#225f50` 7.31:1） | 工具界面不需要多品牌色；一个可信的深绿足以标记“主要/当前”，其余交给墨色与留白。深色按钮不再复用较亮的 `--accent`，以换取更稳的文字对比 |
| Ledger 账本表 | 首列“序号”、跨页连续编号、13px 表体、12.5px 等宽编码、`tabular-nums`、发丝线行分隔、行 hover 与选中底色 | 这是用户停留最久的地方；序号便于口头/截图核对，等宽与不跳动数字便于逐位比对授权码 |
| Graphite 导航 | 244px 固定侧栏，三组中文动线（工作台 / 分发 / 记录），半透明磨砂纸底、松墨软底激活态 | 导航是“目录页”，应退到背景；分组让 9 个目的地一眼可扫，不靠图标猜 |
| 克制的信号色 | 绿/黄/红/蓝只用于真实状态（已分配、部分完成、失败、可分配）；统一 soft 底 + ink 字 + 文字标签/圆点 | 风险色必须稀缺才有效；所有状态同时有文字，不以颜色单独传意 |
| 微动效 | 120/180/280ms、hover 上浮 0.5px、press 0.985、页面淡入 5px；`prefers-reduced-motion` 下归零 | 工具不需要表演；动效只确认“我按到了/页面变了”，不干扰读数 |

**设计判断**：品牌感来自配色比例、账本排版与空间节奏，而不来自 Logo 重复、插画或大字 slogan（`color.md › Liquid Glass color` 同样主张把颜色留给真正需要强调的状态或主操作；本项目不实现 Liquid Glass，只借用“克制用色”的原则）。视觉上应能一眼认出是“这个台账工具”，而不是可替换的通用后台模板。

**签名元素**：带连续序号的发丝线记录表 + 松墨主按钮 + 石墨分组侧栏。其余组件（卡片、徽标、弹层）保持安静，不抢签名元素。

### 1.3 平台、框架与跨平台映射

本项目是浏览器内运行的 Web 应用，不是原生 macOS / iOS 应用。按技能要求，Apple HIG 的**原则与基础规范**适用；原生平台约定只迁移可落地部分，其余明确标为不适用。

| Apple / 原生概念 | 本项目落点 | 说明与引用 |
|---|---|---|
| System / semantic colors | CSS custom properties（`web/styles/tokens.css`） | `cross-platform.md › Vocabulary`：把 “System colors, semantic colors” 译为 “CSS custom properties”，即“按角色命名、随浅/深色自适应的颜色” |
| Size classes（compact / regular） | CSS 媒体查询 + `useMediaQuery`（`web/composables/useMediaQuery.ts`） | `cross-platform.md › Vocabulary` 指向 “CSS media and container queries”；`layout.md › Size classes`：**“Determine layout based on size classes, not device type or orientation.”** 我们按可用宽度（1024/768/760/480）而非设备名切换布局 |
| Sidebar + detail pane | `AppLayout.vue` 的 `.app-sidebar` + `.app-main-wrap` | 244px 固定目录 + 单一内容区；移动端侧栏转离屏抽屉 |
| SF Pro / SF Mono | 系统字体栈（`-apple-system`、`Segoe UI Variable`、`PingFang SC`、`Microsoft YaHei UI`、`Noto Sans SC`；等宽 `SF Mono`/`Cascadia`/`Consolas`） | `typography.md › Using system fonts` 推荐系统字体以保证可读性与本地感；Windows 是主要部署环境，故 Segoe/Cascadia 与 SF 同等权重。**设计判断**：不打包 UI Web Font，用系统渲染换取启动速度与中文覆盖 |
| Dynamic Type / 大字号 | 仅浏览器缩放（Ctrl/⌘ +），无应用内字号档位 | `typography.md › Supporting Dynamic Type` 是 iOS 能力；Web 端不能自动跟随系统字号。我们以 px 令牌保持精确密度，但把“200% 缩放不裁切”列为人工验收项（见 §8.7 / §11） |
| VoiceOver | ARIA、语义标签、可见焦点、skip link | `cross-platform.md › Vocabulary` 的 “VoiceOver → ARIA, screen reader”；语言保持中文 |
| Menu bar / 窗口控制 / 右键菜单 | **不适用**：由浏览器提供标签页、地址栏、窗口与原生菜单 | `cross-platform.md › Conventions to check`（Desktop）要求原生菜单栏与窗口控制；Web 应用无此能力，不模拟系统菜单栏，改为保证键盘快捷键、hover/pointer 反馈与可缩放布局。**取舍**：这是平台边界，不是设计遗漏 |
| 桌面输入方式 | 键盘优先、悬停反馈、38px 控件、点击列头排序、`/` 搜索、Esc 关闭弹层 | `designing-for-macos.md › Best practices`：“**Handle keyboard shortcuts to help people accelerate actions and use keyboard-only work styles.**”；`designing-for-macos.md` 同时指出 Mac 用户会混用键盘、指针等输入方式 |
| 桌面密度 | 内容最大 1460px、侧栏常驻、高密度表格 | `designing-for-macos.md › Best practices`：“**Leverage large displays to present more content in fewer nested levels and with less need for modality, while maintaining a comfortable information density…**” |

### 1.4 Apple 八项原则映射

> 来源：`apple-design SKILL.md › Apple's design principles`（技能说明中 2026-06 重新引入的八项原则；引文为表中 Apple 原句）。

| 原则 | Apple 原句 | 在本项目中的落地 | 自检问题 |
|---|---|---|---|
| **Purpose** 目的 | “Make something meaningful” | 每个页面只服务一个台账任务：看数据 / 维护记录 / 写入设备；PageHeader 只有一级标题与至多一行 meta；不写百科式说明 | 这个屏幕唯一的任务是什么？删掉它会损失什么？ |
| **Agency** 自主 | “Let people do things their own way” | 所有弹层有取消/关闭；筛选可重置；编辑可恢复原值并清空密码；可关闭自动刷新；不强制向导；可撤销操作给“撤销”入口，不可逆操作给明确确认 | 用户能不能反悔、跳过、退出？ |
| **Responsibility** 责任 | “Act in people's best interest” | 编辑/删除/解除绑定二次校验授权码操作密码；删除/取消计数/解除绑定明确写后果；重启设备写明“不写审计日志”；密码不预填、不进 toast/审计 | 数据与权限边界是否透明？ |
| **Familiarity** 熟悉 | “Build on what people know” | 保留 Element Plus 的表格/表单/弹层行为；原生按钮/链接/输入；中文动词按钮；图标 + 文字主操作；一致的 toast 与确认框 | 用户能否凭经验预测点击结果？ |
| **Flexibility** 适应 | “Adapt to diverse contexts and needs” | 1024 抽屉导航、768 单列与表格→卡片、480 紧凑；浅/深色跟随系统；reduced-motion；键盘与指针都可用 | 窄屏、暗色、键盘、放大后还能完成核心任务吗？ |
| **Simplicity** 简洁 | “Be clear and direct” | 一屏 1–2 个主按钮；卡片只留必要 description；表格只展示可扫描字段，长内容进详情抽屉；空态只给一个下一步 | 每个元素都挣得了自己的位置吗？ |
| **Craft** 工艺 | “Care about every detail” | 4/8 节奏；等宽数字不跳动；统一圆角与描边；2px 焦点环 + 4px 软光晕；三态按钮；空/错/载状态；暗色 soft 底色按 surface 合成验证 | 对齐、文案、状态、边界是否收尾？ |
| **Delight** 愉悦 | “Make it human” | 安静、有纸感的台账气质；松墨色与账本排版的识别度；不靠彩带/渐变/动画取悦。技能同时提醒 **“don't mistake delight for decoration”**，故禁止为“好看”牺牲可读性 | 去掉装饰后还剩下性格吗？ |

---

## 2. 设计原则与文案规范

### 2.1 五条可执行原则

1. **数据先于容器。** 先决定“用户要核对哪几个数、做什么动作”，再选卡片/表格；不为了对称把 5 个指标做成 5 张等权卡片。
   `layout.md › Visual hierarchy`：“**Order content by relative importance.**” ；同节：“**Use progressive disclosure to make layouts cleaner and easier to interact with.**” → 长载荷进详情抽屉、批次明细按需加载、JSON 默认单行预览。
2. **一种颜色只表达一种含义。** 松墨绿 = 主操作/当前/可交互强调；绿 = 已完成/成功；黄 = 需要留意/部分完成/已跳过；红 = 失败/危险/不可逆；蓝 = 信息/可分配/焦点；中性 = 未知/关闭/历史。
   `color.md › Best practices`：“**Avoid using the same color to mean different things.**” 焦点环用独立蓝（`#2a6eb5` / `#7fb8f5`），避免与松墨选中态相混。
3. **控件要可预测。** 每个可点击元素有 hover、press、focus-visible；按钮有 loading 与 disabled；危险动作不用主色实底“诱导”点击。
   `buttons.md › Best practices`：“**Always include a press state for a custom button.**”；`buttons.md › Role`：“**Don’t assign the primary role to a button that performs a destructive action…**”
4. **反馈贴着发生地，强度与影响匹配。** 字段错误写在字段下；操作结果用 toast；页面级失败用 StatePanel/banner；只有不可逆或需要二次确认时才打断为对话框。
   `feedback.md › Best practices`：“**Make sure all feedback is accessible.**”“**Use alerts to deliver critical — and ideally actionable — information.**”
5. **每个字都要有用。** 删除“欢迎使用”“请填写以下信息”等填充句；按钮写动作，错误写原因与恢复办法，空态写下一步。
   `writing.md › Getting started`：“**Be clear.** … **Check each word to be sure it needs to be there. If you can use fewer words, do so.**”

### 2.2 标题与信息层级：一级标题，最多一行 meta

- **每页恰好一个 `<h1>`**（`PageHeader`）。`ContentCard` 的标题是 `<h2>`；弹层/抽屉标题是 `<h2>`；`StatePanel` 的标题是 `<strong>`，不是标题层级。
- PageHeader 允许三段：可选 `eyebrow`（≤ 4 字，如分组名）、必填 `title`、可选**一行** `description`（`.page-header__meta`）。禁止 `标题 + 副标题 + 长描述 + 提示条` 四层堆叠。
- 若 eyebrow 只是重复导航分组、且不增加定位信息，**直接省略**（设计判断；`layout.md › Visual hierarchy` 的 progressive disclosure 与“保留重要项”同样要求减少噪声）。
- 卡片 description 只在“不看说明就会做错”时保留，最多一行；长规则改放 placeholder、inline banner 或空态。
- 页面标题与路由 `meta.title`、浏览器标题 `{title} · 授权码平台` 保持一致；导航短标签允许更短，但必须在术语表中固定。

**正例 / 反例**

| 反例 | 正例 | 原因 |
|---|---|---|
| 授权码管理 / 管理平台中所有授权码的库存与分配状态，支持编辑、删除、解除绑定与批量导入 | `授权码管理` + 一行 meta：`按 PID、状态或关键词定位记录` | 标题说“是什么”，meta 说“能做什么”，不重复 |
| PageHeader 标题“批量导入”，卡片标题再写“批量导入授权码”，空态再写“暂无批量导入数据” | 页面标题 `批量导入`；卡片 `选择文件` / `检查预览` / `导入结果` | 同一语义只出现一次，步骤标题承担结构 |
| “运行总览”页顶部 5 个等宽大数字 + 说明段落 + 端点说明长段 | 关键数字优先，说明压到一行；端点复制放在次级区域（端点、状态、时间） | `layout.md › Visual hierarchy`：按相对重要性排序，相关项分组 |

### 2.3 动作命名：动词开头，全程同名

- 按钮用**动词 + 对象**，中文不加句号；英文缩写保持官方大小写（PID、DID、MAC、ADB；Telnet 仅首字母大写；字段名 License 保留产品叫法）。
- 同一动作在按钮、弹窗标题、确认按钮、loading 文案、toast、审计动作名中保持**同一个词根**。
  `writing.md › Best practices`：“**Be action oriented.**”“**Build language patterns.**”“**Give clear guidance and use consistent language throughout processes with multiple steps.**”
- `ConfirmDialog` 的 `confirmText` 默认是兜底值 `确认`；**所有调用必须覆盖为具体动作**，避免“确认/确定”这类无信息量按钮。

| 场景 | 触发按钮 | 确认/提交按钮 | 成功反馈（toast） | 说明 |
|---|---|---|---|---|
| 新增授权码 | `新增授权码` | `保存授权码` | `已新增授权码` | 新增不需要操作密码 |
| 编辑授权码 | `编辑` | `保存修改` | `已保存修改` | 需操作密码；无变更时不可提交；可重置 |
| 删除授权码 | `删除` / 批量 `删除所选` | `确认删除` | `已删除 N 条授权码` | 需操作密码；弹窗打开时锁定 ID 快照 |
| 解除绑定 | `解除绑定` | `确认解除绑定` | `已解除绑定` | 需操作密码；已分配记录不可直接编辑 |
| 启动计数 | `启动计数` | `确认启动` | `已启动计数` | 目标数量与备注必填 |
| 取消计数 | `取消计数` | `确认取消` | `已取消计数` | 删除任务及全部进度，需明确后果 |
| 批量导入 | 先 `检查文件`，再 `导入剩余 N 条` | 同按钮（loading 态） | `导入完成：新增 N、跳过 M、失败 K` | 无重复也需确认；`runKey` 幂等 |
| ADB / Telnet 写入 | `写入授权文件` | 同按钮（loading 态） | 按实际结果：`授权文件已写入并同步` / 失败原因 | 写入失败不退码，必须说明“授权码保持已分配” |
| 重启设备 | `重启设备` | `确认重启` | `已发送重启指令` | 不要求密码，不写审计；确认框说明会断开连接 |
| 详情/批次 | `查看详情` / 批次名链接 | — | — | 用 `AppDrawer`，不加“确定”按钮 |

**禁用词与替换**：

| 禁用 | 替换为 | 依据 |
|---|---|---|
| `确定`、`提交`、`保存`（单独使用） | 具体动词：`确认删除`、`保存修改`、`保存授权码` | `writing.md › Best practices`：“Be action oriented.” |
| `操作成功`、`处理成功` | 结果名词：`已保存修改`、`已解除绑定` | 用户需要知道“什么成功了” |
| `操作失败`、`出错了`、`请求失败` | `无法加载分配记录，请检查网络后重试`；`授权码操作密码不正确，请重新输入` | `writing.md › Best practices`：“**Write clear error messages.** … be clear about what someone can do to fix it.” |
| `Oops!`、`哎呀`、`请稍候`（单独出现） | 删除感叹词；状态/进度写清对象与已完成部分 | `writing.md › Best practices`：“avoid blame”；`accessibility.md › Cognitive` 要求可理解、少时间压力 |
| `点击这里`、`更多`（无对象） | `查看分配记录`、`查看完整载荷` | `writing.md › Best practices`：链接用描述性文字，利于读屏 |
| `您的授权码`、`我们的系统` | `授权码`、`服务` | `writing.md › Best practices`：“**Use possessive pronouns sparingly.**”“Avoid using *we* altogether” |

### 2.4 错误、空态与关键提示

**规则**

- 错误三要素：**发生了什么 + 为什么 + 怎么恢复**；放在问题附近（字段下 / 弹层内 / 页面区域），不把字段错误丢进 toast。
  `writing.md › Best practices`：“**Show errors right next to the field**, and instruct people how to enter the information correctly, rather than scolding them…”; `writing.md › Best practices`：“**Write clear error messages.** … avoid blame, and be clear about what someone can do to fix it.”
  `accessibility.md › Speech`：“**Let people use the keyboard alone to navigate and interact with your app.**” → 错误可被键盘焦点到达、可被读屏读到（`role="alert"`）。
- 空态不是“没数据”三个字：说明**为什么空**（没有记录 / 筛选太窄 / 还没有导入）并给**下一步**（主按钮或清除筛选）。
  `writing.md › Best practices`：“**Provide clear next steps on any blank screens.** … give them a button or link to do so if possible.”
- 不把异常堆栈、HTTP 状态码、SQL 细节暴露给用户；保留可行动的服务端业务文案。
  `feedback.md › Best practices`：“**Show people when a command can’t be carried out and help them understand why.**”
- 不可逆操作：标题写动作，正文写后果与恢复方式；必须同时有取消与确认；确认按钮使用具体动词。
  `feedback.md › Best practices`：“**Warn people when they initiate a task that can cause data loss that’s unexpected and irreversible.**”

| 场景 | 反例 | 正例 | 位置 / 形式 |
|---|---|---|---|
| 操作密码错误 | `操作失败` | `授权码操作密码不正确，请重新输入` | 弹窗密码字段下 `.field-error`（`role="alert"`） |
| 列表首次加载失败 | 空白表格 + `请求失败` | StatePanel（error）：`无法加载分配记录` / `请检查网络或稍后重试。` / 主按钮 `重试` | 列表区域 |
| 后台刷新失败 | 清空旧数据并弹 toast | 保留旧数据；右上 `同步中` 消失；显示 inline banner `同步失败，当前显示上次结果` + `重试` | 列表上方 inline banner |
| 导入校验失败 | `导入失败` | `第 12 行 pid 为空；请填写默认 PID 或补充该行后重新检查` / 或校验错误明细列表 | 导入页“检查预览”区域 |
| 文件类型错误 | `文件错误` | `仅支持 .xlsx 文件，最大 50 MB；请重新选择` | FileDropzone 下方 / inline |
| 未选设备就写入 | 按钮可用但无反应 | 按钮禁用；提示 `请先选择已连接的设备` | 表单 inline / 按钮旁 hint |
| 授权码为空 | `暂无数据` | `暂无符合条件的分配记录` + `清除筛选`；无筛选时 `还没有分配记录` + `查看导入` / `前往授权码` | RecordTable `emptyTitle/Description/ActionLabel` |
| 归档只读尝试导出 | 导出后报错 | 前置禁用导出按钮 + banner：`归档数据只读，不可导出或修改` | 页面顶部 inline banner |
| 删除确认 | 标题 `确认删除？` | 标题 `删除授权码`；正文 `将删除选中的 N 条授权码，已分配关系一并删除且无法恢复；操作会写入审计日志。`；按钮 `取消` / `确认删除`（已分配记录可直接删除，仅编辑要求先解绑） | `ConfirmDialog`（tone=danger） |

### 2.5 中文文案与术语

- **语气**（设计判断）：冷静、直接、工具化；陈述句，少用感叹号；不卖萌、不训斥、不写“我们”。`writing.md › Getting started`：“**Determine your app’s voice.**”“**Match your tone to the context.**”
- **术语表**（页面、弹窗、toast、导出必须统一）：

| 概念 | 统一用词 | 不要写成 |
|---|---|---|
| 授权码库存/管理页 | `授权码管理`（导航、页面标题、浏览器标题统一） | 卡密、许可证管理、授权码库存 |
| 操作确认密码 | `授权码操作密码` | 操作密码（首次出现需写全）、管理员密码、二级密码 |
| 管理员登录密码 | `管理员登录密码`（仅登录页；不要与操作密码混用） | 登录密码（在授权码编辑语境中易混） |
| 绑定到 MAC 的记录 | `已分配`；可用的记录 `可分配` | 已使用、未使用、空闲 |
| 来源批次 | `批次` / `来源批次` | 批次号（字段是名称）、导入批次号 |
| 导入批次状态 | `已完成` / `部分完成` / `失败` / `历史导入` | 成功、部分成功 |
| 逐行结果 | `已导入` / `已跳过` / `失败` | 成功、忽略 |
| 写入 | `ADB 授权写入` / `Telnet 授权写入`（导航、页面标题、浏览器标题统一） | ADB 推送、Telnet 写入授权（混用） |
| 操作与请求记录页 | `操作记录`（页面标题统一用词，见 `../../README.md`） | 操作日志、审计记录、操作与请求记录（页面标题层） |
| 记录详情 | `查看详情` / `批次明细` | 弹窗查看、详情页 |

> **命名现状（23:49 已修复）**：`web/navigation.ts` 已统一为 `授权码管理` / `ADB 授权写入` / `Telnet 授权写入`，与 `web/router.ts` 的 `meta.title` 及页面标题一致；「导航短标签 vs 页面全称」的双轨已取消。`01` 已更新为统一名称（00:24 版）。命名一致性是 `writing.md › Best practices` “Adopt capitalization rules … apply them consistently” 与 “Build language patterns”的直接要求。

**中文排版约定**（设计判断）：

- 中文句子使用全角标点 `，。：；（）`；并列用 `、`；不要中英标点混用。英文/数字与中文之间留一个半角空格：`共 12 条`、`已选 3 项`、`PID 清单`、`导入剩余 5 条`、`5 秒`、`50 MB`。
- 按钮、标签、表头、短 toast **不加句号**；说明、错误与空态正文是完整句子时**加句号**。
- 省略号用 `…`（不是 `...`）；范围用 `–` 或 `至`（如 `1–10`）；引号用 `“”`；代码/字段用反引号或等宽样式（`pid`、`did`、`license`）。
- 数量词统一：记录用 `条`，已选项用 `项`，设备用 `台`，批次用 `个`，文件用 `个`；不写 `N 个授权码` 与 `N 条授权码` 混用。
- 日期时间只用 `web/utils/time.ts` 的 `formatDateTime` / `formatDate` / `formatTimeOfDay`，由服务端下发显示时区；不得直接展示后端 UTC 字符串（`../../.agents/frontend.md`）。格式：`YYYY-MM-DD HH:mm:ss`（24 小时制）。
- 错误文案用第二人称隐含主语（`请填写…`、`请检查…`），不用“用户”“您”。
- 不要把一句话拆成可拼接的片段；含数量与单位时写完整模板（便于以后 i18n）。
- 图标不承担唯一语义：icon-only 按钮必须有 `aria-label`（指针场景加 `title`）；状态徽标必须带文字。

---

## 3. Design Tokens 与对比度审计

**唯一来源**：`web/styles/tokens.css`（`:root` 浅色 + `@media (prefers-color-scheme: dark)` 深色 + `@media (prefers-reduced-motion: reduce)` 动效归零）。所有页面与组件只消费语义 token；Element Plus 变量在 `web/styles/element.css` 中映射到同一组 token。

> `color.md › System colors`：“**Avoid hard-coding system color values in your app.**”；“**Avoid redefining the semantic meanings of dynamic system colors.**”
> 本项目翻译（设计判断）：原始色值只能出现在 `tokens.css`；组件与页面按角色使用（如 `--ink-secondary` 只作次级文字，不作背景）。`color.md › Best practices` 要求自定义颜色同时提供浅/深变体：“**If you define a custom color, make sure to supply light and dark variants, and an increased contrast option…**” — 当前已提供浅/深与 `prefers-contrast: more` / `prefers-reduced-transparency: reduce`（`element.css:1098-1126`）；但 `prefers-contrast: more` 已按浅/深分支提供（23:56 复核通过，实算见 §3.4；`--line-subtle` 深色 2.55 为装饰性分隔，不作用控件边界）。

### 3.1 基础语义色（`tokens.css:69-114`，深色覆盖 `:191-281`）

| 角色 | Token | Light | Dark | 用途 |
|---|---|---|---|---|
| 画布 | `--canvas` | `#f3f4f0` | `#101613` | 页面底色（`html`/`body`） |
| 抬升画布 | `--canvas-elevated` | `#f9faf7` | `#131b17` | 大面积分组底、可能的次级区域 |
| 瓷白表面 | `--surface` | `#ffffff` | `#18211d` | 卡片、弹层、输入框、表格行 |
| 次表面 | `--surface-secondary` | `#f7f8f4` | `#1d2823` | 表头、hover、次级按钮底 |
| 第三表面 | `--surface-tertiary` | `#eef0eb` | `#24312b` | 选中/计数胶囊、禁用底、中性徽标底 |
| 反色表面 | `--surface-inverse` | `#17231f` | `#edf2ef` | skip link、反色提示（tooltip） |
| 主文字 | `--ink` | `#1b2420` | `#edf2ef` | 正文、数据、标题 |
| 次级文字 | `--ink-secondary` | `#4f5a55` | `#b7c1bc` | 表头、标签、辅助说明、行内次要数据 |
| 三级文字 | `--ink-tertiary` | `#5f6a64` | `#96a29c` | 元信息、placeholder、分组标题、弱化图标 |
| 弱化文字 | `--ink-muted` | `#66716b` | `#909c96` | 极少使用；**语义上比 `--ink-tertiary` 更浅**，不要当作“更深的次级文字” |
| 主色上文字 | `--ink-on-accent` | `#ffffff` | `#f6fffb` | 主按钮（经 `--button-primary-ink`）、激活分页上的文字 |
| 反色上文字 | `--ink-on-inverse` | `#f2f7f4` | `#17231f` | `--surface-inverse` 上的文字 |
| 发丝线 | `--line` | `#e3e6e0` | `#2b3832` | 卡片描边、表格外框、分隔；分页每页选择框仍是 `--line`（残留，见 §3.4） |
| 强线 | `--line-strong` | `#ced3cc` | `#3c4b44` | 排序箭头、输入 hover 边框的起点等装饰性线；**不再用作输入框/次按钮静止边框** |
| 控件边界 | `--control-border` | `#858f89` | `#68766f` | 输入、选择、文本域、次按钮、复选框的 1px 边界；对白 **3.34:1** / 对深 surface **3.46:1**（`--input-border`、`--button-secondary-border` 均指向它） |
| 弱线 | `--line-subtle` | `#eceee9` | `#222d28` | 行分隔、卡片内部分隔 |
| 主色 | `--accent` | `#1f594b` | `#2f816c` | 浅色主按钮底色（经 `--button-primary-bg`）、输入 focus 边、激活页码、排序激活；深色主要用于图形/强调/激活分页（4.60:1），**不再用于按钮实底** |
| 主色 hover | `--accent-hover` | `#184a3f` | `#39937c` | 浅色主按钮 hover；深色仅用于登录页背景渐变等非文字强调（按钮改用 `--button-primary-hover #2c7c68`） |
| 主色 active | `--accent-active` | `#123c33` | `#276e5c` | 浅色主按钮按下；深色按钮使用 `--button-primary-active #225f50` |
| 主色软底 | `--accent-soft` | `#e6f0ec` | `rgba(81,167,143,.16)` | 当前导航、选中行、soft 按钮、`badge--accent` |
| 主色文字 | `--accent-ink` | `#184537` | `#a7ddce` | 链接、激活导航文字、soft 文本、accent 徽标文字 |
| 文本选区 | `--selection` | `rgba(31,89,75,.16)` | `rgba(129,211,188,.24)` | `::selection` 背景（文字仍用 `--ink`） |
| 焦点环 | `--focus-ring` | `#2a6eb5` | `#7fb8f5` | `:focus-visible` 2px 外环、输入 focus 内边 |
| 焦点光晕 | `--focus-ring-soft` | `rgba(42,110,181,.24)` | `rgba(127,184,245,.28)` | 按钮 focus 的 4px 外扩光晕 |
| 遮罩 | `--overlay` | `rgba(16,26,22,.44)` | `rgba(2,8,6,.66)` | 模态/抽屉遮罩、移动导航遮罩 |
| 轻遮罩 | `--scrim` | `rgba(16,26,22,.18)` | `rgba(2,8,6,.34)` | 次级遮罩/预留 |
| 侧栏玻璃 | `--sidebar-bg` | `rgba(249,250,247,.86)` | `rgba(16,22,19,.9)` | 桌面侧栏；`backdrop-filter: blur(24px) saturate(1.25)` |
| 顶栏玻璃 | `--topbar-bg` | `rgba(243,244,240,.86)` | `rgba(16,22,19,.86)` | 移动粘性顶栏（blur 20px） |
| Toast 玻璃 | `--glass-bg` | `rgba(255,255,255,.78)` | `rgba(24,33,29,.82)` | Toast 底（blur 20px）；同步中胶囊 |
| 代码底/字 | `--code-bg` / `--code-ink` | `#f2f4f0` / `#29463b` | `#111a16` / `#b9d8cd` | 行内 `code`、JSON 块、代码文本域 |

### 3.2 状态语义色（Light / Dark）

| 语义 | 实色（图标/边） | 软底（badge 背景） | 软底文字（badge ink） | 用途 |
|---|---|---|---|---|
| success | `#237a55` / `#5fb88f` | `#e7f3ec` / `rgba(95,184,143,.16)` | `#185c40` / `#a9e2c8` | 已分配、已完成、插入成功、分发运行中、计数成功 |
| warning | `#9a6614` / `#e0b363` | `#faf0de` / `rgba(224,179,99,.16)` | `#7a4f0c` / `#f2d49a` | 部分完成、已跳过、库存不足、分发已停止、解除绑定、历史“是”标记、字段已修改 |
| danger | `#b23b35` / `#e07670` | `#f9e9e7` / `rgba(224,118,112,.16)` | `#8f2a25` / `#f4b3af` | 失败、错误、删除、写入失败、取消计数。**实底按钮**使用独立 `--button-danger-*`：Light `#b23b35`（5.88）/ hover `#98302b`（7.52）/ active = hover；Dark `#b2463f`（5.47）/ hover `#b84a43`（5.12）/ active `#a53c36`（6.36）。深色 `--danger-hover #ec8983` 不再用于按钮（残留未消费值） |
| info | `#2d628d` / `#7eb5e0` | `#e9f1f8` / `rgba(126,181,224,.16)` | `#234e70` / `#b7d8f1` | 可分配、重复返回、已编辑、导入批次、提示信息 |

**深色 soft 底色为半透明**，实际观感是它与所在表面的合成色。按 `--surface #18211d` 合成：accent-soft ≈ `#21362f`，success-soft ≈ `#23392f`，warning-soft ≈ `#383828`，danger-soft ≈ `#382f2a`，info-soft ≈ `#28393c`。对比度按合成后颜色计算（§3.4）。

**实底按钮 token（23:49 新增）**：实底状态色与“图形/soft 色”已解耦——`--success-solid*`、`--button-warning-*`、`--button-danger-*`、`--button-primary-*` 分别承担按钮底/悬停/按下；`--success` / `--warning` / `--danger` / `--accent` 继续供徽标、图标、图形、激活分页等使用。这样可以在不移动强调色的前提下把按钮文字对比提到 AA 以上。

### 3.3 控件、布局与动效 token

| 类别 | Token 与值 | 用途 / 落点 |
|---|---|---|
| 控件高度 | `--control-h-sm: 32px`、`--control-h: 38px`、`--control-h-lg: 44px` | 输入/选择：38；小号 32；大号 44。**按钮已对齐：small 32 / 默认 38 / large 44（§6.2）**；移动端另见 §8.3 |
| 控件圆角/内边距 | `--control-pad-x: 14px`（当前仅定义、未消费）、`--control-radius: var(--radius-sm)`（10px） | 按钮（small/default/large）、输入/选择默认 10px |
| 按钮语义 token | 浅色：primary = `--accent #1f594b` / hover `#184a3f` / active `#123c33`；深色：`--button-primary-bg #286f5d` / hover `#2c7c68` / active `#225f50`；danger 见 §3.2；`--success-solid` 浅 `#237a55`（hover `#1d6848` / active `#185a3e`）、深 `#26775a`（hover `#1f6b4b` / active `#185a3e`）；`--button-warning-bg/hover/active` 浅 `#96651c/#875714/#7a4f0c`、深 `#875714/#7a4f0c/#6c4509`；warning ink 浅/深均 `#f6fffb` | 实底按钮的所有默认/hover/active 文字对比均 ≥4.5（实算见 §3.4）；`--accent` 深色仍供图形/激活分页（4.60:1） |
| 间距 | `--space-0..10` = `0, 4, 8, 12, 16, 20, 24, 32, 40, 48, 64px` | 4px 基数、8px 节奏；宏布局用 token，微调用 2–6px 字面量（如 6/10/14/18px） |
| 圆角 | `--radius-xs..2xl` = `6 / 10 / 14 / 18 / 24 / 28 / 999px` | 6 小标签/代码、10 控件、14 表格/记录卡/弹层内块、18 卡片、24 弹窗、999 胶囊 |
| 阴影 | `--shadow-xs` `0 1px 2px rgba(21,35,30,.04)`；`--shadow-sm` `0 1px 2px .04 + 0 6px 18px .045`；`--shadow-md` `0 12px 32px .09 + 0 2px 6px .04`；`--shadow-lg` `0 28px 72px .18 + 0 4px 14px .06` | 按钮/徽标/记录卡 xs；卡片 sm；下拉/Toast sm–md；弹窗/抽屉 lg；深色阴影更深（`.2–.5`） |
| 内阴影/描边 | `--shadow-inset`、`--ring-card` | 保留用于抬升/高光；组件中少量使用 |
| 布局 | `--sidebar-width: 244px`、`--content-max: 1460px`；`--page-pad-x: clamp(18px, 2.5vw, 32px)`；`--page-pad-y: clamp(20px, 2.6vw, 34px)`；`--page-gap: 20px`；`--card-pad: clamp(18px, 1.8vw, 24px)`；`--topbar-h: 60px`（当前未使用，移动顶栏实为 54px） | `.app-sidebar`、`.page-container`、`.content-card`、`.content-card + .content-card` |
| 层级 | `--z-sidebar: 40`、`--z-topbar: 50`、`--z-drawer: 70`、`--z-overlay: 80`、`--z-dialog: 100`、`--z-toast: 4000` | 侧栏 < 顶栏 < 移动抽屉 < 弹层遮罩 < 弹窗 < Toast；`.el-overlay` 通过 `!important` 使用 `--z-overlay` |
| 动效 | `--duration-fast: 120ms`、`--duration: 180ms`、`--duration-slow: 280ms`；`--ease-out: cubic-bezier(.22,.8,.28,1)`；`--ease-spring: cubic-bezier(.34,1.35,.64,1)`（预留未用） | 控件 hover/press 120ms；页面/Toast 180ms；移动侧栏 280ms；`--transition-control` 组合 background/border/color/box-shadow/transform |
| 减少动态 | `@media (prefers-reduced-motion: reduce)`：三档 duration 归 0；`base.css:204-217` 再强制 `animation-duration/transition-duration: .01ms`、`scroll-behavior: auto`；FontAwesome 动画在 `fontawesome.css` 内置关闭 | 加载 spinner 变静态、skeleton 停止扫光；加载信息仍由 `aria-busy`/文案/骨架形状传达 |

**Token 使用示例（只取角色，不写色值）**

```css
/* 正确：页面/组件消费语义角色 */
.record-card { border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--surface); box-shadow: var(--shadow-xs); }
.record-actions .danger { color: var(--danger-ink); background: var(--danger-soft); }

/* 错误：在页面里写死颜色、字号、圆角 */
.record-card { border: 1px solid #e3e6e0; border-radius: 14px; font-size: 13px; }
```

**当前 token 卫生问题（不修改代码，仅登记）**：`element.css` 的 warning 按钮与 success 按钮已改用 `--button-warning-*` / `--success-solid*`，不再硬编码；仍有一处 `color-mix(in srgb, #fff 74%, transparent)`（danger disabled，`element.css:154`）与若干 `color-mix(... transparent)` 属允许的透明混合。未消费/低效项：`--topbar-h: 60px`（实际顶栏 54px）、`--ease-spring`、`--text-hero`、`--text-2xs: 11px`（仅登录页版本胶囊使用，见 §4.3）、`--control-pad-x`、`--space-7..10`、`--shadow-inset`、`--ring-card`、`--z-dialog`、深色 `--danger-hover #ec8983`；`--ink-muted`（`#66716b`）比 `--ink-tertiary`（`#5f6a64`）更浅、命名易误解。`fontawesome.css` 头部注释仍写 “only Solid/Regular…”（实际仅 Solid，Low，见 §9.1）。新增代码不得继续扩大这些例外（详见 §11）。

### 3.4 对比度审计（WCAG 2.x 相对亮度，实算）

**方法**：读取 `tokens.css` 当前值，按 sRGB 通道线性化后求相对亮度 `L = 0.2126R + 0.7152G + 0.0722B`，对比度 `(L高 + 0.05) / (L低 + 0.05)`，保留两位小数。深色半透明 soft 底先按 `--surface #18211d` 合成再算。阈值：正文（< 18pt，即 < 24px）≥ **4.5:1**；大字（≥ 18pt / 24px）或粗体 ≥ **3:1**。这正是 `accessibility.md › Vision` 的 WCAG AA 表（“Up to 17 pts → 4.5:1；18 pts → 3:1；All Bold → 3:1”），并要求浅/深两种外观都检查：“**If your app supports Dark Mode, make sure to check the minimum contrast in both light and dark appearances.**”
非文字边界（输入框/控件辨识）无 HIG 数值；本稿另按 **WCAG 1.4.11 Non-text Contrast 的 3:1** 评估，并明确标注（不是 HIG 引文）。

**浅色模式（Porcelain）**

| 前景 / 背景 | 色值 | 实测 | 门槛 | 结论 |
|---|---|---|---|---|
| 主按钮文字 / `--accent`（浅色 primary 仍用 accent） | `#ffffff` / `#1f594b` | **8.11:1** | 4.5 | 通过 |
| `--ink` / `--canvas` | `#1b2420` / `#f3f4f0` | **14.40:1** | 4.5 | 通过 |
| `--ink` / `--surface` | `#1b2420` / `#ffffff` | **15.91:1** | 4.5 | 通过 |
| `--ink-secondary` / `--surface` | `#4f5a55` / `#ffffff` | **7.18:1** | 4.5 | 通过 |
| `--ink-secondary` / `--canvas` | `#4f5a55` / `#f3f4f0` | **6.50:1** | 4.5 | 通过 |
| `--ink-tertiary` / `--surface` | `#5f6a64` / `#ffffff` | **5.63:1** | 4.5 | 通过 |
| `--ink-tertiary` / `--canvas` | `#5f6a64` / `#f3f4f0` | **5.09:1** | 4.5 | 通过 |
| placeholder（`--ink-muted` 同值）/ `--surface` | `#66716b` / `#ffffff` | **5.07:1** | 4.5 | 通过 |
| `--accent-ink` / `--accent-soft`（链接、激活导航、soft 按钮） | `#184537` / `#e6f0ec` | **9.27:1** | 4.5 | 通过 |
| `--success-ink` / `--success-soft` | `#185c40` / `#e7f3ec` | **6.97:1** | 4.5 | 通过 |
| `--warning-ink` / `--warning-soft` | `#7a4f0c` / `#faf0de` | **6.30:1** | 4.5 | 通过 |
| `--danger-ink` / `--danger-soft` | `#8f2a25` / `#f9e9e7` | **7.06:1** | 4.5 | 通过 |
| `--info-ink` / `--info-soft` | `#234e70` / `#e9f1f8` | **7.68:1** | 4.5 | 通过 |
| `--ink-secondary` / `--surface-tertiary`（中性徽标） | `#4f5a55` / `#eef0eb` | **6.25:1** | 4.5 | 通过 |
| 危险实底按钮文字 / `--button-danger-bg` | `#ffffff` / `#b23b35` | **5.88:1** | 4.5 | 通过 |
| 成功实底按钮文字 / `--success-solid` | `#ffffff` / `#237a55` | **5.27:1** | 4.5 | 通过 |
| 警告实底按钮文字 / `--button-warning-bg` | `#f6fffb` / `#96651c` | **4.94:1** | 4.5 | 通过（低余量 0.44） |
| 禁用按钮（`--button-disabled-ink` / `--button-disabled-bg`） | `#75817b` / `#eef0eb` | **3.53:1** | 4.5（禁用控件 WCAG 豁免） | 低于 4.5；不阻断 AA，可读性弱（保留） |
| 焦点环 / `--surface`（非文字 3:1） | `#2a6eb5` / `#ffffff` | **5.26:1** | 3 | 通过 |
| 控件边界 `--control-border` / `--surface`（非文字 3:1） | `#858f89` / `#ffffff` | **3.34:1** | 3 | 通过（23:49 修复；对 canvas 3.02、对次表面 3.13） |

**深色模式（Midnight Pine）**

| 前景 / 背景 | 色值 | 实测 | 门槛 | 结论 |
|---|---|---|---|---|
| 主按钮文字 / `--button-primary-bg`（独立按钮 token） | `#f6fffb` / `#286f5d` | **5.85:1** | 4.5 | 通过（23:49 修复；原 #2f816c 为 4.60） |
| 激活页码 / `--accent` | `#f6fffb` / `#2f816c` | **4.60:1** | 4.5 | 通过（余量仅 0.10；`--accent` 仍用于图形/激活分页） |
| `--ink` / `--canvas` | `#edf2ef` / `#101613` | **16.18:1** | 4.5 | 通过 |
| `--ink` / `--surface` | `#edf2ef` / `#18211d` | **14.56:1** | 4.5 | 通过 |
| `--ink-secondary` / `--surface` | `#b7c1bc` / `#18211d` | **8.92:1** | 4.5 | 通过 |
| `--ink-secondary` / `--canvas` | `#b7c1bc` / `#101613` | **9.92:1** | 4.5 | 通过 |
| `--ink-tertiary` / `--surface` | `#96a29c` / `#18211d` | **6.24:1** | 4.5 | 通过 |
| `--ink-tertiary` / `--canvas` | `#96a29c` / `#101613` | **6.93:1** | 4.5 | 通过 |
| placeholder / `--surface` | `#96a29c` / `#18211d` | **6.24:1** | 4.5 | 通过 |
| `--accent-ink` / 合成 accent-soft（`#21362f`） | `#a7ddce` / `#21362f` | **8.45:1** | 4.5 | 通过 |
| `--success-ink` / 合成 success-soft（`#23392f`） | `#a9e2c8` / `#23392f` | **8.46:1** | 4.5 | 通过 |
| `--warning-ink` / 合成 warning-soft（`#383828`） | `#f2d49a` / `#383828` | **8.27:1** | 4.5 | 通过 |
| `--danger-ink` / 合成 danger-soft（`#382f2a`） | `#f4b3af` / `#382f2a` | **7.44:1** | 4.5 | 通过 |
| `--info-ink` / 合成 info-soft（`#28393c`） | `#b7d8f1` / `#28393c` | **8.12:1** | 4.5 | 通过 |
| `--ink-secondary` / `--surface-tertiary`（中性徽标） | `#b7c1bc` / `#24312b` | **7.34:1** | 4.5 | 通过 |
| 危险实底按钮文字 / `--button-danger-bg` | `#ffffff` / `#b2463f` | **5.47:1** | 4.5 | 通过 |
| 成功实底按钮文字 / `--success-solid` | `#f6fffb` / `#26775a` | **5.33:1** | 4.5 | 通过（23:49 修复；原 #5fb88f 为 2.36） |
| 禁用按钮（`--button-disabled-ink` / `--button-disabled-bg`） | `#7e8c86` / `#24312b` | **3.86:1** | 4.5（禁用豁免） | 低于 4.5；不阻断 AA |
| 焦点环 / `--surface`（非文字 3:1） | `#7fb8f5` / `#18211d` | **7.91:1** | 3 | 通过 |
| 控件边界 `--control-border` / `--surface`（非文字 3:1） | `#68766f` / `#18211d` | **3.46:1** | 3 | 通过（23:49 修复；对次表面 3.20、对 canvas 3.85） |

**交互态复核（修复后实算）**

| 状态组 | Light 实测 | Dark 实测 | 结论 |
|---|---|---|---|
| 主按钮 default / hover / active | 8.11 / 10.05 / 12.21 | **5.85 / 4.92 / 7.31** | 通过（原 Dark hover 3.66 已修复） |
| 危险按钮 default / hover / active | 5.88 / 7.52 / 7.52 | **5.47 / 5.12 / 6.36** | 通过（原 Dark hover 4.37 已修复） |
| 成功实底 default / hover / active | 5.27 / 6.72 / 8.17 | **5.33 / 6.32 / 8.02** | 通过（原 Dark 2.36 已修复） |
| 警告实底 default / hover / active | 4.94 / 6.06 / 6.99 | **6.06 / 6.99 / 8.27** | 通过；Light 基色 4.94 为最低值（余量 0.44） |
| `--control-border` 静止 / hover | 3.34 / 4.65（canvas 3.02） | 3.46 / 5.07（次表面 3.20） | 静止与 hover 均 ≥3；`--input-border`/`--button-secondary-border`/checkbox 已接入 |
| 禁用按钮 | 3.53（浅 primary 合成约 2.14） | 3.86 | WCAG 对 inactive 控件豁免；作为可读性取舍保留 |
| 深色激活页码 / `--accent` | — | 4.60 | 通过但余量 0.10；不要提亮 `--accent` 用于文字 |

**残留项（本轮未覆盖，需后续处理）**

| 残留 | 实测 | 判断 / 建议 |
|---|---|---|
| 次按钮 hover / active 边框回到 `--line-strong`（`element.css:82,85`） | 浅 **1.52:1** / 深 **1.79:1** | 静止边框已是 `--control-border`（3.34/3.46），hover/active 反而回落；虽背景与文字仍可辨，低于 1.4.11 的 3:1。建议 hover/active 边框改 `--control-border` 或更深一档（如 `--input-border-hover`） |
| 分页“每页条数”选择框边框 `--line`（`element.css:895`） | 浅 **1.26:1** / 深 **1.35:1** | 应改用 `--control-border`（其余输入/选择已满足 3:1） |
| FileDropzone 虚线边界（`pages-records.css` 的 `color-mix(line-strong 82%, ink-tertiary)`） | 浅 ≈ **1.74:1**（对次表面）/ 深 ≈ **2.12:1** | 大区域 + 图标/文案仍可识别，hover/focus 变 accent；建议同样接入 `--control-border` 或加深 |

**`prefers-contrast: more` 复核（23:56 已拆分浅/深分支；`element.css:1098-1139`）**

- **浅色**（`@media (prefers-contrast: more) and (prefers-color-scheme: light)`）：`--ink-tertiary #44504a` on white **8.43:1**（原 5.63）；`--control-border #4f5a55` **7.18:1**（原 3.34）；`--line #8a948e` **3.13:1**（原 1.26）；`--line-strong #5f6a64` **5.63:1**（原 1.52）→ 加强有效。
- **深色**（`@media (prefers-contrast: more) and (prefers-color-scheme: dark)`，23:56 补）：`--ink-tertiary #b7c1bc` on `#18211d` = **8.92:1**（默认 6.24；对次表面 8.24、对 canvas 9.92）；`--control-border #84928a` = **5.07:1**（默认 3.46；对次表面 4.68、对 canvas 5.64）；`--line-strong #8a9b92` = **5.64:1**（默认 1.79）；`--line #6b7c73` = **3.73:1**（默认 1.35）；`--line-subtle #51625a` = 2.55（装饰性行分隔，<3；若需当边界使用应再加深）。→ **深色 + more 组合现已通过文字/控件边界 AA**。
- 另：`@media (prefers-contrast: more)` 同时把 `.app-sidebar` / `.mobile-topbar` / `.toast-item` 去模糊并改 `--surface` 实底（`element.css:1122-1130`）。
- **验证备注**：23:49 首版曾把浅色覆盖无差别应用到深色（三级文字 1.96、边框 2.30），23:56 已按 `prefers-color-scheme` 拆分修复并复算通过；**QA 终轮未单列 `prefers-contrast: more` / `prefers-reduced-transparency` / 200% 缩放**（终轮覆盖浅/深、reduced-motion、运行时切换、键盘与 axe），这三项保留为人工/后续复测，不宣称已由自动化验证。

> **与 `01-规范与改造清单.md` 的对齐状态（00:24 更新后）**：`01` 已同步全部关键数字——深色主按钮 default/hover/active **5.85 / 4.92 / 7.31**、危险 **5.47 / 5.12 / 6.36**、`--control-border` 3.34 / 3.46、按钮 32/10、`--page-pad-x` `clamp(18px,2.5vw,32px)`、`--card-pad` `clamp(18px,1.8vw,24px)`、**100 键 = 82 主注册 + 18 别名 / 83 glyph**、`RecordTable` **≤768** 切卡片、深色按钮独立 `--button-primary-*` 与 `--control-border`。此前 00:01 版的 17 别名、≤760、`--line-strong` 标为控件边框等偏差已在 00:24 校订；**本稿与 `01` 现无已知口径差异**（本稿仍以代码与实算为准）。

---

## 4. 字体与数字规范

### 4.1 字体栈（`tokens.css:14-20`）

| Token | 栈（按回退顺序） | 用途 |
|---|---|---|
| `--font-sans` | `-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "Segoe UI Variable Text", "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans SC", sans-serif` | 正文、控件、表格文字、数字（`--font-numeric` 指向它） |
| `--font-display` | `-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI Variable Display", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif` | `h1`–`h4`、品牌名、弹层/抽屉标题 |
| `--font-mono` | `"SF Mono", "Cascadia Code", "Cascadia Mono", "JetBrains Mono", "Consolas", "Liberation Mono", monospace` | PID/DID/MAC/License、JSON、代码输入域、`.mono` |
| `--font-numeric` | `var(--font-sans)` | `.numeric`：序号、数量、时间、分页 meta、统计数字（保持与正文同面，开启 `tabular-nums`） |
| 图标字体 | `"Font Awesome 7 Pro"`（`fontawesome.css` 本地 woff2） | 仅 `AppIcon` 与 Element 内部图标桥接 |

**依据**：`typography.md › Using system fonts`：“**San Francisco (SF) is a sans serif typeface family** …”；`typography.md › Conveying hierarchy`：“**Minimize the number of typefaces you use, even in a highly customized interface.**” 我们只保留“系统无衬线 / 系统等宽 / FontAwesome”三类；不引入 Inter/Roboto 等额外 Web Font。中文由 PingFang SC（macOS/iOS）、Microsoft YaHei UI（Windows）、Noto Sans SC（Linux/Android）承接。Windows 与 macOS 的字形、字重与度量不同，**必须在两平台各看一次**（见 §11 Platform notes）。

### 4.2 字号阶梯与真实用法

`tokens.css:22-45` 定义：`--text-2xs: 11px`（保留；当前仅登录品牌版本胶囊使用，见 §4.3）、`--text-xs: 12px`、`--text-sm: 13px`、`--text-base: 14px`、`--text-md: 15px`、`--text-lg: 17px`、`--text-xl: 20px`、`--text-2xl: 24px`、`--text-3xl: 30px`、`--text-metric: 32px`、`--text-hero: 40px`；行高 `1.18 / 1.35 / 1.55 / 1.7`，字重 `400 / 500 / 600 / 700`，字距 `-0.035em / -0.02em / 0 / 0.08em`。

| 角色 | 实际样式（代码位置） | 字号 / 行高 / 字重 / 字距 | 用途 |
|---|---|---|---|
| 页面标题 | `.page-header h1`（`components.css:316-322`） | `clamp(24px, 2.2vw, 30px)` / 1.16 / 700 / -0.035em；`--font-display` | 每页唯一 `h1`；≤768 仍为 24px 起 |
| 页面眉题 | `.page-header__eyebrow`（`:304-314`） | 12 / 1.4 / 600 / 0.08em，大写；`--ink-tertiary` | 可选分组定位；可省略 |
| 页面 meta | `.page-header__meta`（`:324-329`） | 13 / 1.35 / 400 / 0；`--ink-secondary` | 至多一行；距标题 6px |
| 卡片标题 | `.card-head h2`（`:391-397`）、`.section-heading h2`（`:352-356`） | 17 / 1.35 / 600 / -0.02em；`--ink` | 卡片/区块二级标题 |
| 卡片说明 | `.card-head p`（`:399-404`） | 12 / 1.35 / 400；`--ink-secondary` | 仅必要时一行 |
| 弹窗标题 | `.app-dialog__titles h2`（`:1418-1425`） | 18 / 1.35 / 600 / -0.02em | 一个弹窗一个任务 |
| 抽屉标题 | `.drawer-head h2`（`:1556-1565`） | 19 / 1.35 / 600 / -0.02em，单行省略 | 详情/表单抽屉 |
| 状态标题 | `.state-panel__copy strong`（`:1241-1247`） | 15 / 1.4 / 600；`--ink` | 空/错/载的短标题（strong，非标题） |
| 正文/默认 | `body`（`base.css:16-31`） | 14 / 1.55 / 400 / 0；`--ink` | 页面说明、表单内容、长文本 |
| 控件与表格 | `element.css`：按钮/输入/选择/表格 13px；标签 13px/500；表头 **12px**/600/0.025em；表体 11px 上下 padding | 13 或 12；表头 12（23:49 由 11.5 提升） | 数据密集区；行高 1.5 |
| 辅助/元信息 | `.field-hint`、`.detail-section__title`、`.record-detail__label`、`.pagination-meta`、`.card-head p` 等 | 12（23:49 起；唯一文本例外是登录品牌版本胶囊 11px，见 §4.3） | 说明、标签、计数、时间 |
| 指标数字 | `.metric-card__value`（`pages-workbench.css`） | 32px（`--text-metric`）/ `--font-display` / 700 / `tabular-nums`；窄屏逐级降为 24px、20px；配套 `.metric-card__label` 13/500 `--ink-secondary` | 运行总览指标；不用于普通列表/正文 |
| 等宽数据 | `.mono`（`base.css:159-163`）、`.cell-mono`（`components.css:792-797`） | 12.5px（单元格）/ 12px（JSON/代码域）/ `--font-mono`；`tabular-nums` | License、MAC、DID、JSON、IP |
| 行内 `code` | `base.css:89-103` | `0.92em` 等宽、`padding .14em .4em`、`--radius-xs`、`--code-bg/--code-ink` | 标识符、模板槽位（`{{pid}}`） |

**依据**：`typography.md › Ensuring legibility` 的 macOS 表为默认 13 pt、最小 10 pt（另有 iOS 17/11 pt）；`typography.md › Specifications › macOS built-in text styles` 给出 Body 13/16、Headline 13/16 bold、Title 3 15/20、Title 2 17/22、Large Title 26/32。我们取 **14px 正文、17px 卡片标题、24–30px 页面标题**，与 macOS 的层级节奏对齐但略提高正文（Web 以 px 表达）；字重只用 400/500/600/700，`typography.md › Ensuring legibility`：“**In general, avoid light font weights.**”

### 4.3 最小字号与层级规则

- **正文**：14px（≈10.5 pt）；**表格正文**：13px（≈9.75 pt）；**辅助/元信息**：≥12px（≈9 pt）。按 `typography.md` 的 macOS 最小 10 pt（≈13.3px）换算，**12px、13px 低于原生最小字号**；这是 Web 高密度后台的跨平台取舍。结论：**不得宣称字号满足 macOS 原生最小值**；可执行的底线是“正文 14 / 数据 13 / 辅助 12；新增代码不得新增 <12px 的文本字号”。
- **字号收敛结果（23:49 复核）**：原 10.5/11/11.5px 文本已全部提升为 12px——`.brand-version`、`.nav-section__label`、`.segmented__count`、`.record-card__index`、`.record-card__label`、`.cell-pid span`、`.batch-summary__stats`、`.record-detail__label`、`.drawer-head__eyebrow`、`.row-index`、`element.css` 表头、`pages-common.css` 的 `.field-changed::after` / `.detail-section__title` / `.detail-code__label` 等。**复核字面量 `font-size` <12px 的文本：0 处**；`--text-2xs: 11px` 仍在 `pages-workbench.css:203-212` 的 `.login-brand__version`（登录品牌面板版本胶囊）上使用，是**唯一残留文本**（Low，见 §11）；其余 <12px 声明均为图标/箭头/加载符号（`.app-icon--xs` 10、caret 10、分页箭头 10、小按钮图标 11、消息图标 11 等），属预期。
- **新代码不得**再写 10/10.5/11/11.5px 文本字面量，也不得用 `--text-2xs` 承载新文本；图标尺寸可继续使用 10–13px。
- **不要**用 18px 以下 + light 字重；不要用 `font-size` 缩小来塞内容（改信息架构/进详情）；不要把 `h2` 视觉大小设到接近 `h1`（当前 17 vs 24–30 有清晰差）。
- **层级控制**：一屏最多 `h1` → 卡片 `h2` → 字段标签/正文；`StatePanel`、空态、区块小标题不占用标题层级；对话框标题 18/19 不抢页面 `h1`。
- **大字号/放大**：`typography.md › Supporting Dynamic Type`：“**Make sure your app’s layout adapts to all font sizes.**”“**Keep text truncation to a minimum as font size increases.**” 本项目没有 Dynamic Type；验收按 **浏览器 200% 缩放** 检查标题、按钮、表单标签、表头、分页、弹层是否截断/重叠；固定高度控件（38px）在 200% 时需实测是否可读（见 §8.7）。

### 4.4 数字、等宽与截断

- **`tabular-nums` 场景**（`.numeric` / `.mono`）：序号（`.row-index`、`.record-card__index`）、分页 meta、数字列（`renderer: number`）、时长（`duration`）、批次统计（`.batch-stat strong`）、时间（`datetime`，12px）、PID/DID/MAC/License（`.mono`）、JSON、IP、指标数字。目标是**列内数字与翻页不横向跳动**；`--font-numeric` 保持与正文同面，字号/字重按层级变化。
  `typography.md › Using system fonts` 说明 SF 提供 Text/Display 光学尺寸与等宽变体；Web 端以系统栈 + `font-variant-numeric` 实现（设计判断）。
- **License 截断**：表格中超过 22 个字符显示前 22 字符 + `…`，并用 `title` 提供全值（`RecordCell.vue:34-37,129-135`）；详情抽屉显示全值（`context="detail"`）。`title` 只是指针便捷提示，**不能作为唯一出口**；所有记录必须有可打开的详情。
- **JSON 截断**：表格显示压缩后的单行预览 + `title`；详情用 `.json-block`（`max-height: 380px`、`overflow: auto`、`pre-wrap`、`word-break: break-word`、12px 等宽）完整展示。
  `lists-and-tables.md › Content`：“**Consider ways to preserve readability of text that might otherwise get clipped or truncated.**” `entering-data.md › Platform considerations › Desktop (macOS)` 也建议截断字段用 expansion tooltip 显示全值（对应 `title` / 详情）。
- **长文本**：表内说明列单行省略 + `title`；详情/卡片内 `overflow-wrap: anywhere` / `word-break: break-word`；`record-card__grid` 对 JSON/操作摘要跨两列；不要把长 License 或 JSON 强行单行挤进移动卡片（`hideOnMobile` + 详情兜底）。
- **不可换行**：表头与数字单元格 `white-space: nowrap`；中文正文避免 `word-break: break-all`（会破坏中文阅读），仅在编码/URL 等长 token 上使用 `break-all`/`anywhere`。`typography.md › Ensuring legibility`：“**Test legibility in different contexts.**”

---

## 5. 布局规范

### 5.1 AppShell 桌面线框（≥1025px，参考 1440×1000）

```text
┌────────────────────┬──────────────────────────────────────────────────────────────────────┐
│ [shield] 授权码平台 v2.0.x │ 工作台 ▸ 运行总览（可选 eyebrow）                                │
│                    │ 运行总览（唯一 h1）                     [次要操作] [主操作]          │
│ 工作台             │ 一行 meta（可选；不堆叠）                                            │
│   运行总览  ●      │ ┌── ContentCard（h2 + 可选一行说明） ────────────────────────────┐  │
│   生产计数         │ │ [搜索 360px............] [PID ▾] [批次 ▾] [重置]                 │  │
│                    │ │ ┌────────────────────────────────────────────────────────────┐  │  │
│ 分发               │ │ │ 序号 │ PID + 备注 │ DID │ 状态 │ 绑定 MAC │ 操作（右固定）  │  │  │
│   PID 清单         │ │ │  1   │ ...        │ ... │ [●]  │ ...      │ 编辑 删除       │  │  │
│   授权码管理       │ │ │  2   │ ...        │ ... │ [●]  │ ...      │ ...             │  │  │
│   批量导入         │ │ └────────────────────────────────────────────────────────────┘  │  │
│   ADB 授权写入     │ │  共 N 条                                  [每页 20▾] ‹ 1 2 3 ›    │  │
│   Telnet 授权写入  │ └──────────────────────────────────────────────────────────────────┘  │
│                    │ ┌── ContentCard（下一区块，间距 20px） ──────────────────────────┐  │
│ 记录               │ │ ...                                                              │  │
│   分配记录         │ └──────────────────────────────────────────────────────────────────┘  │
│   操作记录         │                                                                      │
│ ─────────────────  │                                                                      │
│ (A) 管理员    [⏻]  │  z-index：侧栏 40 · 顶栏 50 · 抽屉 70 · 遮罩 80 · 弹窗 100 · toast 4000 │
└────────────────────┴──────────────────────────────────────────────────────────────────────┘
  244px fixed           margin-left: 244px；.page-container max-width 1460px + 左右 padding
```

### 5.2 桌面布局数值（`components.css:39-286`、`tokens.css:164-177`）

| 元素 | 规格 | 代码位置 |
|---|---|---|
| 侧栏 | `position: fixed; inset: 0 auto 0 0; width: 244px; padding: 22px 14px 14px; border-right: 1px solid var(--line); background: var(--sidebar-bg); backdrop-filter: blur(24px) saturate(1.25)` | `.app-sidebar`（`:43-55`） |
| 品牌 | 38×38 松墨盾形 `.brand-mark`（圆角 12、`--accent` 底、`--ink-on-accent`）；品牌名 17/700；版本胶囊 **12px**、pill、`--line` 描边；底部 `.brand-copy` 基线对齐 | `.sidebar-brand`（`:57-115`） |
| 分组导航 | 3 组：工作台（运行总览、生产计数）/ 分发（PID 清单、授权码管理、批量导入、ADB 授权写入、Telnet 授权写入）/ 记录（分配记录、操作记录）；组间距 18px；组标题 **12px**/600/0.08em；`.nav-link` 最小高 40px、padding 0 12px、13.5/500、gap 11px、图标 18px 槽；hover `--button-ghost-hover`；active `--accent-soft` + `--accent-ink` + 内描边；active 图标变 accent-ink | `.sidebar-nav`、`.nav-section`、`.nav-link`（`:122-187`） |
| 侧栏底部 | 上分隔线；34px 头像圆（accent-soft / accent-ink）；账号 13/600；角色 **13px**；退出 `.icon-button` 34×34，`aria-label="退出登录"` + `title` | `.sidebar-footer`、`.sidebar-account`（`:189-241`） |
| 主区域 | `.app-main-wrap { margin-left: 244px; min-height: 100vh; display:flex; flex-direction:column }`；`.page-container { max-width: calc(1460px + pad*2); padding: clamp(20px,2.6vw,34px) clamp(18px,2.5vw,32px) 56px; margin: 0 auto }` | `:247-272` |
| 页面头 | `.page-header` flex，gap 20，`margin-bottom: 22px`；左 copy（min-width 0），右 `.page-actions`（gap 8，右对齐，可换行）；标题 `h1`；meta 6px 上边距 | `:292-338` |
| 区块节奏 | `.page-section { margin-top: 20px }`；`.content-card + .content-card { margin-top: 20px }`；`.section-heading { margin-bottom: 12px }`；工具栏 `margin-bottom: 14px`；分页 `margin-top: 16px`；表单 item `margin-bottom: 16px` | `:340-361, 375-377, 525-531, 582-584, 1162-1169` |
| 卡片 | 18px 圆角、1px `--line`、`--surface`、`--shadow-sm`；head padding `18px var(--card-pad) 0`；body padding `var(--card-pad)`（`18–24px`）；flush body `14px var(--card-pad) 0`；footer `14px var(--card-pad) 18px` + 顶部分隔 | `.content-card`、`.card-head`、`.card-body*`、`.card-foot`（`:367-435`） |
| 宽图表/指标 | 页面级网格在 `pages-workbench.css`（如 5 指标 → 窄屏 2/1 列）；遵守 20px 区块间距与 `--card-pad` | 由页面样式文件负责 |
| 滚动 | 桌面内容自然滚动；`body { overflow-x: clip }`；表格用 `.table-scroll { overflow-x: auto }`；侧栏 `.sidebar-nav { overflow-y: auto }` | `base.css:16-21`、`components.css:760-763,122-127` |

### 5.3 导航与移动端 AppShell（≤1024px）

- **断点 1024**：`.app-sidebar` 离开文档流：`position: fixed; width: min(286px, 86vw); transform: translateX(-104%)`；`z-index: var(--z-drawer)`；实底 `--surface`（不再模糊）；`.app-main-wrap { margin-left: 0 }`；`.mobile-topbar` 显示：sticky 顶栏高 **54px**、`--topbar-bg` + blur 20px、菜单按钮 34px、品牌 30px mark + 15px 名称；`.sidebar-close` 显示；`.sidebar-scrim` 覆盖全屏 `--overlay`；`.nav-open .app-sidebar` 滑入。
- **交互与焦点**（`AppLayout.vue:36-76`）：打开导航后 `nextTick` 聚焦第一个 `.nav-link` 或关闭按钮；`inert` + `aria-hidden` 在移动端关闭时屏蔽侧栏、打开时屏蔽主区；Esc 关闭并返回焦点到菜单按钮；路由变化自动关闭；遮罩点击关闭并返回焦点；打开时 `document.body.style.overflow = 'hidden'`；`aria-controls="app-sidebar"` + `:aria-expanded`。**QA 终轮已验证**：移动端键盘打开抽屉、焦点入内、Esc 关闭回菜单、Tab 循环（A11Y 套件）。
- **内容内边距**：≤1024 顶部 padding 22px；≤768 页面头纵向、卡片头换行、筛选换行、表单/详情单列；≤480 `padding-left/right: 14px`、底 40px、页头操作按钮拉伸、记录卡一对一一列。
- 入口 `/login` 在 AppShell 之外（全屏居中登录卡），`NotFoundView` 在 AppShell 内用 `StatePanel` 呈现（`web/views/NotFoundView.vue`、`router.ts`）。

**移动线框（≤768px，参考 390×844）**

```text
┌────────────────────────────────┐
│ ☰   授权码平台                  │ 54px sticky，blur；菜单按钮 aria-expanded
├────────────────────────────────┤
│ 页面标题（h1，24–30px）          │
│ 一行 meta                       │
│ [主操作（可拉伸）] [次要操作]     │  ≤480 按钮 flex:1 1 auto
│ ┌ 记录卡 #1 ─────────────────┐  │
│ │ ① PID / 备注            ☑  │  │  序号 chip 22px + 首列 + 选择；≤768 卡片化
│ │ 状态        分配时间        │  │  2 列字段网格；≤480 单列
│ │ 说明（宽字段）              │  │  operationSummary/json 占满行
│ │                [查看] [编辑]│  │  操作在卡片底部；不用 hover 才出现
│ └────────────────────────────┘  │
│ 共 N 条      [每页 20▾] ‹ 1 2 ›  │  total 换行占满；分页按钮 31px（见 §11 触控）
└────────────────────────────────┘
  打开导航时：左侧 86vw 抽屉 + --overlay 遮罩 + 关闭按钮 + Esc；焦点进入抽屉、关闭回退
```

### 5.4 页面头、卡片与表单的分区规则

- **PageHeader**：左标题区 + 右动作区。主操作放在最右、最多 1–2 个；次要/批量操作在左。页头不放筛选器、不放大段说明，不放统计数字（数字属于内容区）。
- **卡片**：页面由 1–3 个 ContentCard 组成（如“指标区 + 进行中计数 / 列表区”）；一个卡片只解决一件事；**禁止卡片套卡片**；表格卡用 `padded=false`（`.card-body--flush`）让表格贴边、工具栏留白；卡片头右侧只放与整块相关的操作（刷新、导出、新增等），行级操作留在表格/卡片 actions。
- **表单**：`SchemaForm` 两栏网格（`grid-template-columns: repeat(2, minmax(0,1fr)); gap: 0 16px`），`textarea` / `json` / `span:2` 跨两栏；`form-grid--three` 三栏仅用于短字段场景，≤1180 降两栏；≤768 一律单栏。标签在上（`label-position="top"`），必填星号在标签前（`--danger`），帮助文字在字段下 6px，错误在字段下 5px。登录、确认弹窗、密码确认、MAC 申请等窄表单用单栏。
- **列表页**：PageHeader（标题 + 页级主操作，如 `新增授权码` / `批量导入`）→ ContentCard[工具栏（RecordFilters + 操作按钮）→ RecordTable → AppPagination]。空/错/载状态在表格区域内部替换表格（保留页头与工具栏，避免整页闪空）；后台刷新保留旧数据。
- **详情**：列表行操作“查看详情/查看载荷”打开 `AppDrawer`，内用 `RecordDetail`；批次用 `BatchDetailDrawer`（若已落地）；不在列表里展开大 JSON。
- **页面级样式集中化**：页面专属样式写入 `web/styles/pages-records.css`（授权码/导入/分配/操作记录/批次）、`pages-workbench.css`（登录/总览/PID/计数）、`pages-writers.css`（ADB/Telnet）；共享辅助放 `pages-common.css`；公共组件样式放 `components.css`。**页面禁止 `<style scoped>`、禁止 `style="color:…"` 之类静态内联样式**（唯一例外是 `AppIcon` 为数字尺寸写 `font-size`）。`tests/design-system.test.ts` 会检查这些约束。

### 5.5 间距节奏速查

| 场景 | 值 | 说明 |
|---|---|---|
| 页面四周 | x `clamp(18,2.5vw,32)` / y `clamp(20,2.6vw,34)` / 底 56（≤480 底 40、x 14） | `.page-container` |
| 页头 ↔ 内容 | 22px（≤768 16px） | `.page-header` margin-bottom |
| 卡片 ↔ 卡片 / 区块 | 20px | `--page-gap` |
| 卡片内边距 | `clamp(18px, 1.8vw, 24px)` | `--card-pad`；卡片头 18px 顶 |
| 卡片头 ↔ 内容 | 由 `.card-body` 的 padding 决定（flush 时 14px 顶） | `.card-body--flush` |
| 工具栏 ↔ 表格 | 14px | `.toolbar` margin-bottom |
| 工具项间距 | 10px（组内 8px） | `.toolbar` gap |
| 表单 | 字段行距 16px（`.el-form-item`）、列距 16px、标签↔控件 6px | `element.css:597-608`、`.form-grid` |
| 表格 | 表头高 42px（12px/600）、单元格上下 11px、左右 14px（≤768 左右 10px） | `element.css:725-750,1062-1068` |
| 记录卡 | padding 14px；内部 grid 10×14；上下分隔 11/12px | `.record-card`（`components.css:952-1056`） |
| 弹窗 | 头部 20/22、body 16 22 8、footer 14 22 20；≤768 18/16 等 | `.app-dialog*` |
| 抽屉 | 头部 20 22 16、body 20 22 24、footer 12 22 + safe-area；≤768 16/16 | `.drawer-*` |

> 宏观间距使用 4/8 节奏（4、8、12、16、20、24、32…）；组件内部存在 2px 步进的微调（5/6/10/14/18/22px）。**设计判断**：微调是可接受的工艺细节，但不得因此新增全局 token 或随意发明 7/9/13/17px 级布局间距；新增宏布局一律用 `--space-*` / `--page-gap` / `--card-pad`。

---

## 6. 组件规范

> 统一约束：组件只消费 `--*` token；不写 `<style scoped>`；可交互元素必须有 `:focus-visible` 焦点与 hover/press 反馈；状态必须“文字 + 形状/圆点”，不以颜色单独传意（`accessibility.md › Vision`：“**Convey information with more than color alone.**”）；危险动作不与主操作同形（`buttons.md › Role`：“**Don’t assign the primary role to a button that performs a destructive action…**”）。

### 6.1 AppIcon（`web/components/AppIcon.vue`、`icons.ts`，样式 `components.css:7-33`）

**用途**：应用中唯一的图标出口。语义名 → FontAwesome class 的映射只在 `icons.ts`；页面与组件不写 `fa-*`、不引其他图标库（完整策略见 §9）。

| 项 | 规则 |
|---|---|
| Props | `name: AppIconName`；`size?: 'xs'\|'sm'\|'md'\|'lg'\|'xl'\|number`（默认 `md`）；`label?: string`；`spin?: boolean`；`fixed?: boolean` |
| 尺寸 | `xs 10` / `sm 12` / `md 15` / `lg 19` / `xl 24`（px）；数字则内联 `font-size`；`fixed` 加 `fa-fw` 等宽槽；按钮内默认 12.5px、小按钮 11px；表格内 `vertical-align: -0.08em`（其余 -0.125em） |
| 可访问性 | 无 `label` 时 `aria-hidden="true"`；有 `label` 时 `role="img"` + `aria-label`。**装饰图标必须无 label**；独立信息图标才传 label；icon-only 按钮的 `aria-label` 写在按钮上，不由图标承担 |
| Do | 用语义名（`success`、`edit`、`warning`）；加载用 `spin`（`spinner`）；列表序号/箭头等固定宽度用 `fixed`；图标 + 短文字表达主要动作 |
| Don’t | 在页面写 `<i class="fa-solid …">` 或直接 import 字体类；用图标替代不熟悉的动作且无文字；用 emoji 充当图标；给纯装饰图标加 label 造成读屏噪声 |

### 6.2 按钮（`web/styles/element.css:71-317`，辅助类 `components.css:437-519,893-945`）

> HIG：`buttons.md › Style`：“**In general, use a button that has a prominent visual style for the most likely action in a view.**”“**Keep the number of prominent buttons to one or two per view.**”“**Use style — not size — to visually distinguish the preferred choice among multiple options.**”
> `buttons.md › Content`：“**Ensure that each button clearly communicates its purpose.**”“**Consider using text when a short label communicates more clearly than an icon.**”
> `buttons.md › Role`：“**Assign the primary role to the button people are most likely to choose.**”
> `buttons.md › Best practices`：“**Always include a press state for a custom button.**”

| 变体 | 类 / 调用 | 实际尺寸（当前代码） | 规则 / 场景 |
|---|---|---|---|
| 主按钮 | `<el-button type="primary">`；`.el-button--primary` | 高 38 / 圆角 10 / 13px / 600 / padding 0 14；浅色 `--accent #1f594b` 底（8.11:1），深色 `--button-primary-bg #286f5d` 底（5.85:1）、hover `#2c7c68`（4.92）、active `#225f50`（7.31）；字 `--ink-on-accent` | 页面唯一主任务（新增、保存、导入、写入、重试）；每屏 1–2 个，放右侧最后一位；带 `:loading` 防重提 |
| 次按钮 | `<el-button>`（无 type） | 38 / 10 / 13 / 600；`--surface` 底、**`--control-border`** 边（3.34 / 3.46）、`--ink` 字 | 取消、返回、次要动作；与主按钮同高（`buttons.md › Style`：不要用大小区分主次）。hover/active 边框仍回落 `--line-strong`（残留，见 §3.4） |
| 文字/链接 | `.is-text`（`<el-button text>`）、`.is-link` | `min-height: 30px`、padding 0 7、无阴影；text 用 `--ink-secondary`，link 用 `--accent-ink` | 工具栏“重置”、行内“查看详情”类轻动作；不要用 text 代替需要强调的主操作 |
| 危险 | `<el-button type="danger">`；`.el-button--danger` | 38 / 10；浅色 `--danger #b23b35`（5.88）/ hover `#98302b`；深色 `#b2463f`（5.47）/ hover `#b84a43`（5.12）/ active `#a53c36`（6.36）；白字 | 不可逆确认（删除/取消计数）；**不用于普通提交**；不在页面里放多个危险实底 |
| 软色 | `type="primary\|danger\|success\|warning\|info" plain`（`--button-*-soft-*`） | 38 / 10；soft 底 + ink 字 + 细边（如 primary plain：`--accent-soft` + `--accent-ink`） | 行内低风险操作：编辑、解除绑定、查看、导出、刷新；视觉权重低于实底主按钮 |
| 小号 | `<el-button size="small">`；`.el-button--small` | **高 32 / 圆角 10 / 12px / padding 0 10 / gap 5**（`element.css:272-278`）；≤768 高 40 | 紧凑表格行内操作、次要工具；已与 `--control-h-sm`、圆角 10 对齐 |
| 大号 | `<el-button size="large">`；`.el-button--large` | 高 44 / **圆角 10** / 14px / padding 0 18（`element.css:284-289`）；≤768 保持 44 | 登录提交等单任务页、移动端主操作 |
| 图标按钮 | `.icon-button`（34×34，内建 `--radius-sm`；≤768 为 40）；`.row-action`（min-height 30、圆角 8、12.5px；记录页/抽屉 ≤768 为 40、PID 卡片操作 44）；`.quiet-button`（32） | 见左 | 仅图标按钮必须 `aria-label`；有指针交互的加 `title`（如侧栏退出、总览刷新、复制端点）；行内动作可图标+短字（`编辑`、`解除绑定`） |
| 禁用 | `:disabled`；`.is-disabled` | 默认：`--button-disabled-bg/ink`；主按钮：accent 54% 混底 + 74% 白字；无 hover/active 位移、`cursor: not-allowed` | 未满足前置条件时禁用，并在字段旁/按钮附近说明“为什么禁用”；不要把“校验失败”变成静默禁用而无可行动提示 |
| 加载 | `:loading`（Element 内建） | 按钮内出现 **FA spinner**：`element.css:291-304` 隐藏 EP loading SVG，用 `\f110` + `fa-spin` 桥接（reduced-motion 下冻结）；保持原文字或改“保存中…”；与 `:disabled` 同时用 | 提交/写入/重启/删除必须 loading；`ConfirmDialog` 在 `loading` 时同时禁用取消、Esc、遮罩（`AppDialog.vue:15-18,24-28,41-42`） |

**通用规则**

- **状态反馈**：`.el-button` 有 hover `translateY(-0.5px)`、active `translateY(0) scale(.985)`、`focus-visible` 2px `--focus-ring` + 4px `--focus-ring-soft` 光晕、`transition: var(--transition-control)`（120ms `--ease-out`）。`icon-button` 有 `:active scale(.95)`、`:disabled opacity .45`。
- **主 vs 次**：靠填充/描边/soft 区分，不靠字号或高度；同一组按钮同高（`buttons.md › Style`）。删除按钮放弹窗右侧但用 `danger`，**不**使用 primary 造型。
- **文案**：动词开头、带对象（`新增授权码` 而非 `新增`；`确认解除绑定` 而非 `确定`）；按钮内图标 + 短文字是最稳形式；纯图标仅用于全局约定俗成且带 `aria-label`/`title` 的动作（关闭、刷新、复制、退出、菜单）。
- **防重提**：提交函数入口判 `loading`；按钮 `:loading` + `:disabled`；弹窗 loading 时禁止关闭（`AppDialog`/`ConfirmDialog` 已实现；见 §6.12）。
- **Do**：登录用 `size="large"` 主按钮 + 表单 `@submit.prevent`；总览页主操作 `批量导入`；导出/查看等用 soft 或 text；行内危险动作用 `row-action--danger` + 二次确认；`type="success"` / `type="warning"` 实底仅在语义确为成功/警告时使用（对比已达标：success 浅 5.27 / 深 5.33；warning 浅 4.94 / 深 6.06）。
- **Don’t**：一个页面出现多个实底主按钮；把 success / warning 实底按钮当装饰或普通操作；在按钮文案里写“点击这里”“提交”；给 loading 按钮允许再次点击；用纯图标按钮执行删除等不可逆动作。
- **移动端（≤768）**：默认按钮 44、small 40、icon-button 40、输入/选择 42（`element.css:1011-1069`）；记录页/抽屉 `.row-action` 40（`pages-records.css:923-961`）；PID 卡片操作 44（`pages-workbench.css:1450-1456`）。工作台部分内联 `.row-action`（总览/计数 banner 重试、ADB/Telnet 拉取 PID）仍为 30px（残留，见 §8.3）。

```vue
<!-- 主操作：页面级唯一主按钮，带图标 + 动词 + loading -->
<el-button type="primary" :loading="saving" :disabled="saving" @click="save">
  <AppIcon v-if="!saving" name="save" size="sm" />保存修改
</el-button>

<!-- 行内低风险操作：soft 小按钮 -->
<el-button size="small" type="primary" plain @click="openEdit(row)">
  <AppIcon name="edit" size="sm" />编辑
</el-button>
```

### 6.3 输入、选择与文本域（`web/styles/element.css:319-596`、`web/components/SchemaForm.vue`）

> HIG：`entering-data.md › Best practices`：“**Be clear about the data you need.**”“**Never prepopulate a password field.**”“**When possible, offer choices instead of requiring text entry.**”“**Dynamically validate field values.**”“**When data entry is necessary, make sure people understand that they must provide the required data before they can proceed.**”
> `writing.md › Best practices`：“**Show hints in text fields.** … Show errors right next to the field…”

| 控件 | 规格（当前代码） | 状态与规则 |
|---|---|---|
| 单行输入 `el-input` | 高 38（min-height）/ 圆角 10 / padding 1px 11px / 13px / `--input-bg` `--surface`；**`--input-border` → `--control-border`**（浅 `#858f89` 3.34:1 / 深 `#68766f` 3.46:1）；大号 44（内部 40px）、小号 32（内部 28px）；≤768 高 42（`element.css:1030-1033`） | hover 描边 `--input-border-hover`（浅 `#6c7771` 4.65 / 深 `#84928a` 5.07）；focus：内 1.5px `--accent` + 外 3px 16% accent 光晕（`.is-focus`）；placeholder 用 `--input-placeholder`（浅 `#66716b` 5.07:1 / 深 `#96a29c` 6.24:1）；清除/密码显隐图标由 FA bridge 替换 |
| 选择 `el-select` | `min-height: 38`（≤768 高 42）、padding 2px 11px、gap 6、圆角 10；下拉项高 34、圆角 8、13px；选中项 `--accent-soft` + `--accent-ink` + 600；多选 tag 为 accent-soft、最多折叠 2 个；边框同 `--control-border` | 下拉 popper 圆角 14、`--line` 边、`--shadow-md`、`--surface`；`clearable` 清空即 `change`；不要用下拉承载超过一屏的选项（PID/批次用服务端数据源）；无选项时给 `el-select-dropdown__empty` 文案；筛选 select 宽度由 `element.css:1071-1095` 守卫（172/220/238，≤768 `flex:1 1 140px`） |
| 文本域 `el-textarea` | padding 9px 11px、行高 1.65、`resize: vertical`、圆角 10；JSON 域 `.is-code-input` 用 12px 等宽、`tab-size: 2`、`rows: 8`（普通 `rows: 4`） | 不自动撑高；长 JSON 给 `rows` 与 `maxlength`；错误在下方 `.field-error`；不要用 placeholder 当字段说明 |
| 数字 `el-input-number` | 宽度 100%、文本左对齐；`SchemaForm` 传 `:controls="false"` 去步进器 | 目标数量 ≥ 1；显示单位/约束在标签或 hint（如 `目标数量（个）`） |
| 标签/必填 | `.el-form-item__label` 13/500 `--ink-secondary`，下距 6px，置顶；必填前置 `*`（`--danger`） | 标签永远可见；不要仅用 placeholder 作为标签；必填星号 + 可行动校验 |
| 校验错误 | `.el-form-item__error` / `.field-error` 12px `--danger-ink`；`SchemaForm` 的 `errors[key]` 渲染 `role="alert"` 并位于控件下 | 校验在输入/失焦后动态给出；服务端错误也落在字段/弹层内；`aria-invalid`/`aria-describedby` 在登录页已示范（`LoginView.vue:154-183`），SchemaForm 的字段级 `aria-describedby` 仍可补强 |
| 禁用 | 底 `--surface-tertiary`、描边 `--line`、字 `--button-disabled-ink` | 禁用同时解释原因（hint/说明），不要只灰掉 |
| 帮助 | `.field-hint` 12px `--ink-tertiary`、上距 6px、行高 1.5 | 示例格式写具体（`例如 P1001`、`{}`）；规则只写一次 |
| 密码 | 登录页使用 `type="password"`、`autocomplete="current-password"`、可显隐（`aria-pressed` + `aria-label`）；编辑/删除/解除绑定的操作密码由弹窗内独立输入承载 | **永不预填密码**；`autocomplete` 正确；错误文案不泄露哪一半对错；不在 toast/日志/URL 中出现密码；提交中禁用输入与关闭（`entering-data.md`） |

**Do / Don’t**

- Do：所有输入有可见标签；可选时优先给选择器（`entering-data.md`）；同类筛选宽度固定（搜索 360、PID/批次 190/220、动作 238），避免每次输入抖动；表单两栏时把 JSON/文本域跨两栏。
- Do：`SchemaForm` 用 `original` 对比显示“· 已修改”（`.field-changed`，warning soft 64% + surface 底、label `--warning-ink`，颜色 + 文字双提示）；帮助文字在无错误时显示，有错误时让位给错误（`v-if errors` / `v-else-if help`）。
- Don’t：placeholder 写“请输入…”当标签；把操作密码放进 `SchemaForm` 或自动填充；把 JSON 校验失败只弹 toast；在表单内写“重置”却不清空密码（重置必须同时清密码并回到 `original`）；把 38px 输入硬压到 30 以下（触控与可读性）。

### 6.4 PageHeader（`web/components/PageHeader.vue`，`components.css:292-338`）

- **用途**：页面唯一 `h1` + 至多一行 meta + 右侧页级动作；`props: title, description?, eyebrow?, icon?`，`slot: actions`。
- **规则**：`h1` 字体 `clamp(24px,2.2vw,30px)` / 700 / 1.16 / -0.035em；eyebrow 12px 大写（可省略）；meta 13px `--ink-secondary` / 1.35，只承载一行补充定位；actions 在右、主操作最右；≤768 变纵向，≤480 下按钮可拉伸。
- **Do**：标题与导航/浏览器标题同一概念；meta 写“如何用这一页定位/做什么”；一个页面只放一个 PageHeader；无动作时省略 `actions`。
- **Don’t**：在 PageHeader 里堆“副标题 + 长描述 + 统计数字”；用 ContentCard h2 替代页面 h1；把筛选器/搜索框放进页头；在 actions 放超过 3 个同权重按钮。
  依据：`layout.md › Visual hierarchy`（按相对重要性排序）；`writing.md › Best practices`（每个屏幕的目的，重要信息在前）。

### 6.5 ContentCard（`web/components/ContentCard.vue`，`components.css:367-435`）

- **用途**：页面内的主要区块容器；`props: title?, description?, padded?`；`slots: header, actions, footer, default`。结构 `section > header(h2 + p) + .card-body + footer`。
- **规格**：`--radius-lg` 18px；1px `--line`；`--surface`；`--shadow-sm`；卡片间距 20px；head padding `18px var(--card-pad) 0`；h2 17/600；description 12px `--ink-secondary`；`padded=false` 时 body 用 `.card-body--flush`（表格/列表贴边，14px 顶）；footer 上分隔线。
- **Do**：一个卡片一个主题；标题用名词短语（`库存结构`、`生产计数`、`设备接入`）；卡片级动作放 `#actions`（如 `进入生产计数`、状态徽标）；表格/筛选工具栏放在卡片 body 顶部。
- **Don’t**：卡片套卡片；把页面主标题放进卡片；卡片标题重复页头；给每个卡片都加“查看全部”；为了填满高度放装饰图/说明段落。
  依据：`layout.md › Visual hierarchy`：“**Group related items to clearly express related information or functions.**”；`progressive disclosure`。

### 6.6 StatePanel（`web/components/StatePanel.vue`，`components.css:1204-1284`）

- **用途**：空 / 错误 / 加载 / 提示 / 警告的统一状态块。`props: type?: 'empty'|'error'|'loading'|'info'|'warning'`（默认 `empty`）、`title`、`description?`、`actionLabel?`、`secondaryActionLabel?`、`icon?`、`slot actions`；`emits: action, secondary`。
- **规格**：`min-height: 190px`、padding 36px 22px、图标块 46×46 圆角 15；标题 15/600、说明 13/1.55 最大宽 430px；上下 gap 10px；动作居中，次要在前、主按钮在后；loading 显示 spinner（`spin`）+ 3 条 `aria-hidden` 骨架条，`aria-busy="true"`；error 用 `role="alert"`，其余 `role="status"`；默认图标 `inbox / error / spinner / warning / info`；`type` 决定 `.state-panel--error|warning|loading` 图标底色。
- **规则**：`title` 说状态（`暂无分配记录` / `无法加载分配记录` / `正在加载`）；`description` 最多 1–2 句，说原因/下一步；**最多两个动作**，一个明确主操作（`重试`、`新增授权码`、`清除筛选`、`启动计数`）；空态优先给“清除筛选/新增/导入”，错误态优先“重试”；加载态只用“首次加载/整区替换”场景（表格内用 RecordTable 骨架，行内用 `同步中` 胶囊）。
- **Do**：文案具体（`暂无符合条件的分配记录` + `清除筛选`）；错误不写堆栈/HTTP 码；`description` 可以是服务端错误文案。
- **Don’t**：用 StatePanel 代替字段错误或 toast；空态只写“暂无数据”无下一步；错误态没有重试；在 loading 里同时显示主按钮造成重复操作；`title` 过长换行超过两行。
  依据：`writing.md › Best practices`（空态下一步、错误原因与恢复）；`feedback.md › Best practices`（命令不能执行时说明原因）；`loading.md › Best practices`：“**Show something as soon as possible.**”；`loading.md › Showing progress`：“**Clearly communicate that content is loading and how long it might take to complete.**”

### 6.7 RecordTable（`web/components/RecordTable.vue`，`components.css:748-1160`）

**用途**：由 `FieldDef[]` 驱动的桌面表格 / 移动卡片双形态记录列表；与 `RecordCell`、`AppPagination`、`StatePanel` 配套。

| 类别 | 接口与默认值 |
|---|---|
| Props | `columns: FieldDef[]`、`rows: Record<string, any>[]`、`loading=false`、`rowKey='id'`、`page=1`、`pageSize=20`、`showIndex=true`、`indexWidth=64`、`selectable=false`、`actionsWidth=132`、`emptyTitle='暂无数据'`、`emptyDescription=''`、`emptyActionLabel=''`、`mobileCards=true`、`initialSort?`、`hideActions=false`、**`tableLabel='数据表格'`**（23:49 新增；用于 `el-table` 的 `aria-label`） |
| Emits / Expose | `selectionChange(rows)`、`sortChange({field, order})`、`emptyAction`；`clearSelection()`、`getSelectedRows()` |
| 列 | 首列 **序号**（`showIndex`；`(page-1)*pageSize + index + 1`，`page<=1` 且 `pageSize<=0` 时按当前顺序）；可选选择列（宽 **40**；在序号之后）；配置列（`width`/`minWidth`/`align`/`sortable`）；操作列 `fixed="right"`、宽 132、右对齐（`hideActions` 或未给 actions 插槽则不渲染） |
| 桌面表格 | `.table-shell.table-scroll` 包 `el-table`；表头高 42、**12px**/600、`--surface-secondary`；行 padding 11；hover `color-mix(surface-secondary 82%)`；选中行/当前行 `--accent-soft`；排序 `sortable="custom"`，高亮箭头 `--accent`；空态用 `#empty` → StatePanel；`aria-busy`；`el-table :aria-label="tableLabel"`（`RecordTable.vue:232`） |
| 初始加载 | `loading && !rows.length` → `.record-skeleton`（1 行表头 + 6 行，`aria-hidden`；`skeleton-bar` 1.5s 扫光）；不闪空表 |
| 后台刷新 | `loading && rows.length` → 右上 `.table-refreshing` 胶囊（`role="status"`、spinner 10px、`同步中`）；旧行保留，不遮挡操作 |
| 移动卡片（**≤768px**，`useMediaQuery`，23:49 与布局断点统一） | `.mobile-select-bar`（全选本页 + 已选 N 项，若 `selectable`）；`.record-cards role=list` → `article.record-card role=listitem`：序号 chip 22×22 + 首列（`leadColumn`）+ 右侧选择框；其余可见列（`hideOnMobile` 过滤）为两列字段网格（`operationSummary`/`json` 占满行）；≤480 单列；`slot actions` 放卡片底部（受 `hideActions` 控制）；空态 StatePanel；无宽表 |
| 选择逻辑 | 桌面由 `el-table` selection + 本地 `selectedKeys` 镜像同步；移动端用 key 集合；`rows` 变化时同步过滤；**桌面/卡片切换时清空选择**；删除弹窗必须锁定打开时的 ID 快照（页面职责，`../../.agents/frontend.md`） |

**Do**：所有记录表保留序号（`showIndex` 默认开）；行操作放最右侧，危险动作用 `row-action--danger` + 确认；长 License/JSON 用对应 renderer 的省略 + `title` + 详情抽屉；`sortable` 只标在服务端能排序的字段上，由 `sortChange` 回第 1 页；加载中保留旧数据；移动端用 `hideOnMobile` 隐藏次要字段，但**首列必须能识别记录**（如 PID 或时间）。
**Don’t**：用 `v-for` 手写 `<table>` 另起一套；省略 `row-key`；在 `actions` 中放仅有图标的危险动作；在卡片里显示全部长 JSON；用 `loading` 替换整表导致每次自动刷新闪烁（有行时应只显示 `同步中` 胶囊）；把列宽写死到无法在 1024 以下滚动（表格容器 `.table-scroll` 负责横向滚动）。
**依据**：`lists-and-tables.md › Best practices`：“**Prefer displaying text in a list or table.**”“**Provide appropriate feedback when people select a list item.**”；`lists-and-tables.md › Content`：“**Keep item text succinct so row content is comfortable to read.**”“**Use descriptive column headings in a multicolumn table.**”；`lists-and-tables.md › Desktop (macOS)`：“**When it provides value, let people click a column heading to sort a table view based on that column.**” （不采用斑马纹：以 hover + 发丝线 + 选中底色替代，属设计判断；`layout.md › Visual hierarchy` 的“分组”原则更看重行 hover 与分隔的清晰度。）
**可访问性修复（23:49）**：新增 `tableLabel`（默认 `数据表格`），`el-table :aria-label="tableLabel"` 不再把 `emptyTitle` 当作表格名（原 `RecordTable.vue:230` → 现 `:232`）；`emptyTitle` 仅用于空态/提示。**残留 Low**：`web/views/*` 目前均未传 `table-label`，所以所有表格读作通用“数据表格”；建议各页传 `分配记录表`、`授权码表`、`操作记录表`、批次明细表。`title` 悬停提示对键盘/触屏不可达，详情抽屉仍是必要兜底。

**RecordCell（`web/components/RecordCell.vue`）16 个渲染器**

`text`（默认，省略 + title）、`mono`、`pid`（主行 + `pidRemark` 副行）、`status`（`assigned`→success、`available`→info、其他 neutral；带圆点 + 文字）、`license`（表内前 22 字符 + `…` + title；详情全量）、`mac`、`batch`（`.batch-tag`，可省略 + title）、`datetime`（**只经 `formatDateTime`**）、`number`、`json`（表内单行压缩 + title；详情 `<pre class="json-block">`）、`action`（`AUDIT_ACTIONS` 标签 + tone）、`operationSummary`（批次摘要：批次名 + `历史` outline + `合并 N 次` accent + 新增/跳过/失败统计 + 耗时）、`batchStatus`（completed→success、partial→warning、failed→danger）、`batchOutcome`（inserted→success、skipped→warning、error→danger）、`duration`（`<1000ms` → `N ms`，否则 `N.N s`）、`boolean`（`是`→warning、`否`→neutral；仅用于“历史迁移”等需提示的标记）。空值统一 `—` + `.cell-muted`。

### 6.8 RecordBadge 与状态色（`components.css:667-746`；`RecordCell.vue`；`shared/record-config.ts`）

- **规格**：`.badge`：pill、min-height 24、padding 2px 9px、12px/600、gap 5；`__dot` 6px 圆点；`--success / --warning / --danger / --info / --neutral / --accent / --outline` 七种修饰；`.batch-tag` 为 24px 高、圆角 7 的批次胶囊（`--surface-secondary` + `--line`）；`.el-tag` 同样映射到这些语义色。
- **语义映射**（当前 `RecordCell.vue` 与 `AUDIT_ACTIONS`）：`已分配`→success；`可分配`→info；`已完成`→success；`部分完成`→warning；`失败`→danger；`已导入`→success；`已跳过`→warning；`失败`→danger；`历史导入`→neutral/outline；`合并 N 次`→accent；审计动作按 `AUDIT_ACTIONS[].tone`（`deleted` / `*_failed` / `production_counter_cancelled`→danger；`unbound` / `exhausted` / `distribution_stopped`→warning；`assigned` / `*_succeeded` / `production_counter_started`→success；`reused` / `updated` / `imported`→info；`created`→neutral）。
- **规则**：**文字是主信息，颜色与圆点是冗余编码**；圆点 `aria-hidden`；`warning` 只给“需留意/部分成功/跳过/历史标记”，`danger` 只给真实失败/破坏性动作，`success` 不用于“可分配/尚未发生”，`accent` 只给“合并次数/当前计数中”等强调，不能把同一颜色同时用于不同含义（`color.md › Best practices`；`accessibility.md › Vision`）。`badge--outline` 用于历史/不可变标记。
- **Do**：状态徽标与列标题/说明配合（`状态` 列）；移动卡片也用 `RecordCell` 渲染同一 badge；统计数字用 `.batch-stat--success/warning/danger` + 文案（`新增/跳过/失败`）。
- **Don’t**：只给颜色不写文字；用红色表示“可分配”或普通数字；自定义一套 badge 颜色绕过 token；把 `danger` 当装饰警示；在暗色中直接把浅色 soft hex 写死。

### 6.9 RecordFilters（`web/components/RecordFilters.vue`，`components.css:525-570`）

- **用途**：配置驱动的筛选工具栏。`props: filters: FilterDef[]、model、options?、disabled、showReset=true、resetDisabled`；`emits: change(key,value)、submit、reset`；`slot actions`。
- **规格**：`.toolbar[role="search"]` flex wrap gap 10、`margin-bottom: 14px`；搜索框 `min(360px,100%)`、`flex: 1 1 240px`、max 380；选择宽 172（默认）/ 220（`--wide`）/ 238（`--action`，多选）；**宽度已修复**：`element.css:1071-1095` 用 `.record-filters .el-select.filter-select*` 守卫，覆盖 `element.css` 后加载的 `.el-select { width: 100% }`，不再被拉满；≤768 `flex: 1 1 140px`、`width:auto`。`FilterKind: search | select | multi-select`；`optionsSource: pids | batches | actions | archives` 或静态 `options`；多选 `collapse-tags`、最多 2 个 tag，`collapse-tags-tooltip`；所有控件 `aria-label`、`clearable`；搜索框前缀 `AppIcon name="search"`；Enter 提交；清空搜索立即 `change + submit`；select 变化立即 `change`；重置按钮为 text + `reset` 图标。
- **键盘**：`/` 聚焦搜索（忽略 `meta/ctrl/alt`；输入框/文本域/select/contentEditable 中不劫持；**可见的弹层/抽屉/移动导航打开时不劫持**——`RecordFilters.vue:38-56` 的 `hasVisibleOverlay()` 检查 `.app-shell.nav-open` 与可见的 `.el-overlay`/`.el-drawer`/`.app-dialog`；00:05 改进，避免把仍在 DOM 的隐藏 Element 抽屉误判为打开）；Enter 立即提交；Tab 顺序：搜索 → 各筛选 → slot 操作 → 重置。
- **页面职责**：搜索输入 **350ms 防抖**（`01` 约定），Enter/清空立即；筛选变化回第 1 页；请求序号丢弃过期响应；URL 同步（授权码 `page/pageSize/status/search/pid`）；`options` 由页面从 API 适配层加载。
- **Do**：保留当前所有筛选可见；重置回到默认（并清搜索）；移动端搜索独立一行、选择 `flex: 1 1 140px`；选项带“全部…”的空值项。
- **Don’t**：每键请求；无清除入口；把筛选状态只存在组件内存（刷新丢上下文）；把搜索词拼进 `v-html`；在筛选栏里放“提交查询”按钮（即时+防抖即可）。
  依据：`writing.md › Best practices`（placeholder 给格式提示）；`layout.md › Visual hierarchy`（相关控制分组）；`accessibility.md › Speech`（键盘可达）。

### 6.10 RecordDetail（`web/components/RecordDetail.vue`，`components.css:1594-1652`）

- **用途**：由 `detailFields: FieldDef[]` 生成详情。结构 `<dl class="record-detail">`，每个字段 `dt`（label）+ `dd`（`RecordCell context="detail"`）。
- **规格**：两列网格 gap 0 22px；每项 padding 13px 0 + `--line-subtle` 下分隔；label **12px**/600/0.03em `--ink-tertiary`（23:49 由 11.5 提升）；value 13px/1.55、`overflow-wrap: anywhere`；`json` 与 `key === 'message'` 占满整行；≤768 单列；`.json-block` max-height 380px、可滚动、12px 等宽；License 全值；`cell-message` 在详情里允许换行。
- **Do**：详情展示完整值（尤其 License、MAC、JSON、审计快照）；作为 `AppDrawer` 主体；无数据字段保留 `—`；长说明列表用 `text` 换行。
- **Don’t**：在详情里再次截断 License/JSON；把可编辑表单塞进只读详情；缺少 `dt`/`dd` 语义；详情里放 20 个字段不做分组（按 `detailFields` 顺序，宽字段自然成组）。
  依据：`lists-and-tables.md › Content`（截断内容要保留可读性）；`entering-data.md › Desktop (macOS)`（展开查看被截断内容）；`accessibility.md › Vision`（不以颜色 alone）。

### 6.11 SchemaForm（`web/components/SchemaForm.vue`，`components.css:587-605`，`pages-common.css`）

- **用途**：由 `FormFieldDef[]` 生成表单（新增/编辑/备注等）。`props: fields、model、original?、errors?、disabled?`；`emits: change(key,value)`；**不负责提交**（页面用原生/按钮触发）。
- **字段种类**：`text / textarea / json / select / number`；默认两栏（`.form-grid`），`span: 2`、`textarea`、`json` 自动跨两栏；`label-position="top"`；必填 `*`；`maxlength`；`rows`（json 默认 8、textarea 4）；`placeholder`；`help`；`disabled`；`autocomplete="off"`（非密码字段）。
- **变更标识**：`original` 存在时以严格不等比较；变化字段加 `.field-changed`：label `--warning-ink` + `::after ' · 已修改'`（**12px**）；输入底 `color-mix(warning-soft 64%, surface)`、内描边 `color-mix(warning 48%, line)`；只做视觉提示，数据仍以 `model` 为准。≤480 时“已修改”换行显示（`pages-common.css:125-130`）。
- **错误/帮助**：`errors[key]` → `.field-error[role=alert]`；否则 `help` → `.field-hint`；错误出现时帮助让位；服务端返回的字段错误优先展示。
- **对齐（2026-12-24 交付后补充）**：字段纵向结构统一 `.field-stack` 用 **flex column**（标签 → 控件 → hint/error），多列表单 `.form-grid` / `.import-fields` 必须 `align-items:start`；**禁止 `.field-stack` 用 CSS Grid 自动行**。Grid 自动行 + 父级 stretch 会把多余高度分到输入行，导致仅单侧有底部描述时左右输入框高低错位（ADB/Telnet/Import/库存弹窗均受影响）。修复经 1848×918 几何检查 13/13（top/height delta=0）、5 张截图与 `design-system.test.ts` 第 5 项锁定；详见 `04` §4.4、`../../.agents/frontend.md`。
- **Do**：编辑弹窗打开时保存 `original` 副本；`重置` 恢复 `original` 并清空密码/错误；只有“相对 original 有变化”才允许提交编辑；JSON 域用 12px 等宽、可滚动、错误提示指出 JSON 无效；提交中 `disabled`。
- **Don’t**：把密码做成 `SchemaForm` 字段并预填；把“重置”做成只清空不恢复；用 `v-model` 直接改 `original`；把校验只留到提交后。
  依据：`entering-data.md › Best practices`：“**Dynamically validate field values.**”“**Be clear about the data you need.**”；`feedback.md › Best practices`（反馈贴近问题）；`writing.md › Best practices`（字段旁提示与错误）。

### 6.12 AppDialog / ConfirmDialog / AppDrawer（`components/*.vue`，`components.css:1345-1591`）

| 组件 | 规格与支持 | 规则 |
|---|---|---|
| `AppDialog` | `modelValue, title, description?, width='560px', icon?, tone='accent'/'warning'/'danger', loading=false, closeOnClickModal=false`；`append-to-body`、`align-center`、`show-close=false` + 自绘关闭按钮（`aria-label="关闭对话框"`，34px）；头部 34px 图标块 + h2 18/600 + 12px description；body `16px 22px 8px`；footer 右对齐 gap 8；圆角 24、`--surface`、`--shadow-lg`、遮罩 `--overlay` + blur 3px | 一个弹窗一个短任务；默认点遮罩不关闭（防误触丢输入），Esc 仅在非 loading 关闭；`loading` 时关闭按钮禁用、Esc/遮罩失效、`close()` 直接 return；关闭后焦点回触发按钮（Element 提供，QA 实测）；宽 `min(560, 100vw-28)` 由 `max-width` 保护 |
| `ConfirmDialog` | 包裹 `AppDialog`；`confirmText='确认'`、`cancelText='取消'`、`tone='warning'`、`confirmDisabled=false`、`loading`、默认宽 450；`#default` 插槽放后果说明/密码输入；footer：取消（loading 时禁用） + 主/危险确认（`:loading`） | 必须覆盖 `confirmText` 为具体动词；标题写动作与对象、正文写后果与恢复；删除/取消计数/解除绑定用 `tone="danger"` 或 warning 并说明不可逆；密码确认在插槽内放 `el-input type="password"`（`autocomplete="current-password"`），回车提交、错误就近显示、未输入时 `confirmDisabled`；loading 期间禁止关闭；不要用于成功提示/普通信息 |
| `AppDrawer` | `modelValue, title, eyebrow?, description?, icon?, size='min(680px, 100vw)', loading=false, closeOnClickModal=true`；无默认 header；`drawer-head` 20 22 16 + eyebrow **12px** + h2 19 + 12px desc + 自绘关闭（`aria-label="关闭详情"`）；body 滚动、`overscroll-behavior: contain`；footer safe-area | 用于详情/批次/较大表单；默认点遮罩/Esc 可关（非 loading）；`loading` 时遮罩/Esc/按钮都应禁关；**不要嵌套弹窗**；关闭时清掉 URL 中的 `?batch=`/详情参数（页面职责）；确认类仍用 ConfirmDialog |

**焦点与模态规则（设计判断 + HIG 依据）**：弹层打开时焦点进入弹层并由 Element Plus 焦点陷阱约束；Esc 只关最上层；关闭后焦点回触发控件；`AppDialog`/`ConfirmDialog` 的 `loading` 禁止关闭已实现；**`AppDrawer.vue` 的 `close()` 已于 23:48 补 `if (props.loading) return`**，与 AppDialog 一致（`AppDrawer.vue:21-25`）。
引用：`feedback.md › Best practices`（“**Warn people when they initiate a task that can cause data loss that’s unexpected and irreversible.**”）；`buttons.md › Role`（破坏性不赋 primary）；`accessibility.md › Speech`（键盘可达）；`entering-data.md`（安全输入、不预填密码）。Apple HIG 的 `modality.md` / `alerts.md` 未在本次引用集内，具体弹窗尺寸与关闭策略属**产品取舍**，不冒充 HIG 原文。

### 6.13 ToastHost 与 useToast（`web/components/ToastHost.vue`、`web/composables/useToast.ts`，`components.css:1655-1753`）

- **用途**：操作结果的非阻塞反馈；支持 `success | error | warning | info`、可选 `actionLabel/onAction`（撤销）、手动关闭。
- **规格**：桌面右上固定 `top: 18px; right: 20px; width: min(390px, 100vw - 28px)`，≤768 改为底部三边 14px + safe-area；`--z-toast: 4000`；`--glass-bg` + blur 20px + `--shadow-md`；`--radius-md` 14；图标块 26×26；文字 13/1.5；动作按钮 `--accent-soft` 底；关闭按钮桌面 **26×26**、**≤768 提升为 36×36**（`element.css:1041-1044`），`aria-label="关闭提示"`；TransitionGroup 180ms。`prefers-reduced-transparency` 下 `.toast-item` 去模糊并改 `--surface` 实底（`element.css:1118-1125`）。
- **可访问性**：viewport `aria-live` 动态：存在 error/warning 时 `assertive`，否则 `polite`；`aria-atomic="false"`；每条 `role="alert"`（error/warning）或 `status`（success/info）；图标是装饰；错误文本可读且不依赖颜色。`useToast` 计时：默认 **3800ms**；带 action **5600ms**；error **6500ms**；`duration` 可覆盖；关闭即清除计时器；action 执行后 `finally` 关闭。**不设硬上限队列**（长时间批量操作需页面控制），无最大条数限制。
- **Do**：保存/删除/复制/导入/写入的完成或失败；PID 备注保存后提供 `撤销`（1 次撤销窗口）；文案短、带结果与关键数量；错误给恢复提示；手动关闭始终可用。
- **Don’t**：字段校验/表单错误用 toast；用 toast 承载必须阅读的长文（放 banner/弹窗）；在 toast 里回显密码或 Token；成功提示连发多条（按用户动作合并）；依赖 toast 自动消失传达必须记住的信息——`accessibility.md › Cognitive`：“**Minimize use of time-boxed interface elements.**” 故错误停留更久（6.5s）+ 可手动关闭 + 关键错误同时保留 inline/字段提示；未做“悬停暂停计时”，是后续可改进项。
- 依据：`feedback.md › Best practices`（反馈可访问、重要完成可确认、失败说明原因）；`writing.md › Best practices`（清晰、简洁）；`accessibility.md › Vision`（不只靠颜色）。

### 6.14 AppPagination（`web/components/AppPagination.vue`，`components.css:1162-1199`，`element.css:813-906`）

- **用途**：与 RecordTable 配套的分页条。`props: page, pageSize, total, pageSizes=[20,50,100], disabled=false`；`emits: update:page, update:pageSize, change({page,pageSize})`。`layout="sizes, prev, pager, next"`。
- **规格**：`.pagination-bar` flex 两端（total 在左、控件在右），`margin-top: 16px`；meta `共 N 条` 12px/`--ink-tertiary`/tabular；分页按钮桌面 31×31、圆角 8、12px/500；激活页 `--accent` 底 `--ink-on-accent` 字（深色 **4.60:1**，余量 0.10）；每页选择宽 98、高 31（**边框仍用 `--line`，1.26/1.35 → 残留**，见 §3.4）；≤768 total 独占一行，分页按钮 **38×38**（`element.css:1035-1039`），记录页/抽屉内提升为 **40×40**（`pages-records.css:949-955`）；序号由 `RecordTable` 根据 `page/pageSize` 连续计算。**00:05 补充**：`AppPagination.vue` 在挂载/更新后为 Element Plus 内部无名称的每页条数 `combobox` 补 `aria-label="每页条数"`（QA 终轮 axe 5 页 violations 0 的背景改进之一）。
- **规则**：切换每页大小自动回第 1 页；筛选/排序变化回第 1 页；总数为 0 时仍显示 `共 0 条`（避免布局跳动）；加载中可 `disabled`；页面不要把分页状态只存在本地（除明确无需 URL 的页）。触控尺寸 38–40px（<44 默认，≥28 最小；见 §8.3）。
- **Do**：用 `AppPagination` 而非手写分页；保持 `pageSizes` 与 `record-config` 的 `pageSizes` 一致（20/50/100）；空页回退由页面在删除后处理（回退到最后一个有效页）。
- **Don’t**：在卡片底部放“加载更多”与分页并存；隐藏总数；改变 pageSize 后仍停留在旧页码。

### 6.15 FileDropzone（`web/components/FileDropzone.vue`；样式归 `web/styles/pages-records.css`）

**落地状态（2026-12-23 23:59 复审快照）**：已重写为 130 行组件，完全移除 lucide；样式落在 `pages-records.css:245-365`（不再依赖遗留 `design-system.css`）。`props: accept, hint?, file?, inputTestId?`；`emits change(file | null)`。

- **结构与交互**：根 `.dropzone` 监听 dragenter/over/leave/drop（`dragDepth` 防抖动、仅 `Files` 类型、`is-dragging` 高亮）；原生 `<input type="file" class="sr-only" :accept>`；空态 `<label for>` 文案 `选择 Excel 文件` / `点击选择，或将文件拖到此处` + hint；键盘聚焦隐藏 input 后 Enter/Space 调用 `openPicker()`；选中后显示文件名（单行省略 + `title`）、大小（B/KB/MB，`fileMeta` 附 hint）、`更换` 与 `移除` 小按钮；同一文件再次选择仍触发 change（清空 input.value）。
- **可访问性**：隐藏 input 有 `aria-label`（`选择文件` / `更换已选文件`）；`.dropzone:focus-within` 提供 2px `--focus-ring` + offset 2（`pages-records.css:262-265`），解决“焦点落在 1px sr-only 元素不可见”的问题；`选择文件` 可见文字非仅图标；图标 `aria-hidden`；文件类型/大小错误由导入页在下方呈现（`import-error` / inline-banner）。
- **样式**：`.dropzone` 虚线边 `color-mix(line-strong 82%, ink-tertiary)`、`--surface-secondary` 底、`--radius-md`；hover 与 dragging 切 `--accent` 边与 `--accent-soft` 底；空态 min-height 148px；图标块 46×46；文件行 padding 16/20；全部 token，无硬编码色。**残留**：虚线边界对表面的对比约 **1.74:1（浅，次表面）/ 2.12:1（深）**，未随 `--control-border` 修复；建议接入 `--control-border` 或加深虚线（见 §3.4）。
- **Do / Don’t**：Do 在预览前显示文件大小与格式提示；Do“更换/移除”用按钮语义（非嵌套在 label 内，已实现）；Do 允许键盘与拖拽双入口（`entering-data.md › Best practices`：“**As much as possible, let people provide data by dragging and dropping it or by pasting it.**” 是“同时支持”，不是“只支持”）；Don’t 用 `display:none` 让键盘无法触发；Don’t 只靠拖拽；Don’t 在 loading/提交中允许换文件（由 ImportView 的 `previewSeq`/失效逻辑保护）。
- **QA 终轮证据**：IMP 套件覆盖拖拽/替换/三步确认/重复预览（PASS）；390×844 移动布局由 LAYOUT 套件覆盖。focus-within 视觉与虚线边界对比仍属人工复核项（未在 QA 自动断言中单列）。

### 6.16 AppLayout（`web/layouts/AppLayout.vue`，`components.css:35-286,1799-1988`）

- 已在 §5 详述；组件层面约定：`skip-link` 第一 Tab 焦点；`<aside aria-label="主导航">` + `<nav aria-label="功能导航">`；`aria-current="page"`；移动 `:inert` 与 `aria-hidden`；logo 链接 `aria-label="授权码平台首页"`；菜单按钮 `aria-label="打开导航"` + `aria-controls` + `aria-expanded`；侧栏退出按钮 `aria-label` + `title`；`<main id="main-content" tabindex="-1">`；页面切换 180ms 淡入/5px 上移，reduced-motion 下归零。品牌版本用 `__APP_VERSION__`（`vite.config.ts` 注入），只读展示。
- **移动导航焦点（23:48 修复）**：新增 `mainInert = isMobile && navOpen` 并绑定到 `.app-main-wrap` 的 `:inert` + `aria-hidden`（`AppLayout.vue:30,197`）；`onDocumentKeydown` 在 `navOpen && Tab` 时把焦点循环限制在侧栏可聚焦元素内（`:47-75`）；Esc/遮罩/导航项关闭仍回焦菜单按钮或自然移入内容。**QA 终轮已验证**：键盘打开抽屉、焦点入内、Esc 关闭回菜单、卡片按钮 Enter 开详情/Esc 关闭、焦点归还（A11Y 套件 10 项 PASS）。**残留 Low**：导航分组标题用 `<p>` 而非 `aria-labelledby` 关联，读屏可听到但分组语义弱。

---

## 7. 交互设计规范

### 7.1 列表：加载、筛选、排序、分页、选择、刷新

**状态机（所有记录页一致；实现于各视图 + `useAutoRefresh` / `RecordTable` / `StatePanel`）**

```text
进入页面 ─▶ 首次加载 skeleton（不闪空表） ─┬─▶ 有数据：表格/卡片 + 分页
                                          ├─▶ 无数据：StatePanel(empty) + 下一步
                                          └─▶ 失败：StatePanel(error) + 重试
有数据后 ─▶ 手动/自动刷新：保留旧数据 + 右上"同步中" ─┬─▶ 成功：原地更新（同批次摘要增量合并）
                                                     └─▶ 失败：保留旧数据 + inline banner + 重试
筛选/搜索/排序/分页变化 ─▶ 回第 1 页 ─▶ 发起请求（序号/节流） ─▶ 过期响应丢弃
```

| 场景 | 规则（当前实现/约定） | 依据 |
|---|---|---|
| 搜索 | 输入 **350ms 防抖**；Enter 立即；清空立即；变化回第 1 页；请求序号防竞态；空关键词不发无意义请求 | `loading.md › Best practices`（让等待可控）；`feedback.md › Best practices`（可操作反馈） |
| 筛选 | 选择变化即时生效、回第 1 页；多选动作 `collapse-tags` 最多 2 个；保留其他筛选；重置恢复默认并清搜索；URL 同步（至少授权码 `search/status/pid/page/pageSize`） | `writing.md › Best practices`（一致、可预测） |
| 排序 | 只对 `sortable` 列启用服务端排序；点击列头切换 asc/desc；重置第 1 页；默认 `assignedAt desc`（分配记录再以 `id DESC` 兜底） | `lists-and-tables.md › Desktop (macOS)`：“**When it provides value, let people click a column heading to sort a table view based on that column.**” |
| 分页 | 20/50/100；总数 + sizes + prev/pager/next；连续序号 `(page-1)*pageSize + index + 1`；换页大小回第 1 页；删除后当前页为空则回退到有效页 | `../../.agents/frontend.md`；设计判断 |
| 批量选择 | 仅 `selectable` 页出现；表头三态 + 移动“全选本页”；已选 N 项的 `selection-bar` 出现，清空后消失；批量删除/导出读取当前选择；**打开删除弹窗时快照 ID**，不随后续表格变化；成功后清空选择 | `feedback.md › Best practices`（警告与确认）；`lists-and-tables.md › Best practices`（选择反馈） |
| 自动刷新 | 分配记录 / 操作记录 **5s**；生产计数 **2s**；可在页面关闭；`document.hidden` 暂停、恢复可见立即刷新；组件卸载停止；**不重叠**（`running` 锁）；节流（`throttleMs`）；详情抽屉打开 / 表单有未保存修改 / 归档只读时暂停（`useAutoRefresh` 的 `pause` / `throttleMs`） | `loading.md › Best practices`（不打断工作）；`feedback.md`（状态贴近数据） |
| 同批次增量合并 | 操作记录刷新用 `mergeOperationRecordPage`（`web/utils/mergeRecords.ts`）：以 `createdAt` 与 `key` 组成的键合并；同 key 的批次行保留本地更丰富字段、以服务端最新计数为准；第 1 页新行入列，其他页保持服务端边界；结果 ≤ pageSize | 设计判断；`../../.agents/business-rules.md` |
| 失败恢复 | 首次失败 → StatePanel(error) + 重试；已有数据时失败 → 不清空、不跳页、inline warning banner + 重试；401 由 `auth:expired` 统一回登录并带 `redirect` | `feedback.md › Best practices`（说明原因）；`loading.md` |
| URL 状态 | 授权码页 PID、状态、搜索、页码、每页数量同步 URL；编辑/解除绑定/删除/刷新不丢筛选；归档/批次等可选参数可分享 | `../../.agents/frontend.md`；设计判断 |

**Do**：保留用户在筛选/排序/分页中的上下文；新请求发出时显示轻量 busy（`同步中`），不要清屏；表格滚动位置在刷新后尽量稳定（同页同排序）；空页给出清除筛选/新增/导入按钮。
**Don’t**：用全屏 loading 遮罩做后台刷新；在请求失败时展示空表；切换页面/弹窗后仍用旧响应覆盖；并发重复请求（快速切换筛选/刷新）；把搜索词回填到错误分支后丢失。

### 7.2 表单：校验、脏检查、重置与二次确认

| 环节 | 规范 | 代码落点 / 依据 |
|---|---|---|
| 校验时机 | 登录页：提交时必填校验，错误聚焦首个无效字段；字段修改即清对应错误（`LoginView.vue:43-57`）。编辑表单：提交/失焦校验 + 服务端业务错误；JSON 无效在字段下给出；错误就近显示并 `role="alert"` | `entering-data.md › Best practices`：“**Dynamically validate field values.**”；`writing.md` |
| 脏检查与重置 | 打开编辑弹窗时深拷贝 `original`；`SchemaForm` 比较 `model[key] !== original[key]` 并以 `· 已修改` + warning 底高亮；“重置”恢复 `original`、清空密码、清空错误、重置请求状态；无变化时提交按钮禁用 | `SchemaForm.vue:22-24`；`pages-common.css:10-26`；`../../.agents/business-rules.md` |
| 密码二次确认 | 编辑、删除、解除绑定、批量删除必须输入独立的**授权码操作密码**，由服务端强制校验；弹窗内输入框 `type="password"`、`autocomplete="current-password"`；未输入不可提交；错误来自服务端并就近展示；提交中禁止关闭 | `../../.agents/business-rules.md`；`entering-data.md › Best practices`：“**Use a secure text-entry field when appropriate.**”“**Never prepopulate a password field.**” |
| 防重提 | 提交入口 `if (loading) return`；按钮 `:loading` + `:disabled`；弹窗 `loading` 时 Esc/遮罩/关闭按钮全部失效；重复点击不产生第二个请求 | `buttons.md › Mobile`：“**Configure a button to display an activity indicator when you need to provide feedback about an action that doesn’t instantly complete.**”；`loading.md` |
| 提交成功 | 关闭弹窗（或保留结果），清空选择/回退空页（删除）；`toast.success` 写“已…”；需要时刷新列表但保留当前筛选/页 | `feedback.md › Best practices`（显著任务完成确认）；`writing.md`（动作同名） |
| 提交失败 | 弹窗保持打开、保留输入；服务端错误落字段或弹窗内 banner；toast 只作补充；401 走统一登录失效；不显示堆栈 | `feedback.md › Best practices`（命令不能执行时说明原因） |
| 取消/关闭 | 有未保存修改时：优先在点击关闭时二次确认（如“放弃未保存的修改？”）或明确规范为“关闭即放弃”；`loading` 中一律不可关闭；关闭后焦点回触发按钮 | 设计判断；`accessibility.md › Speech`（键盘可达）；Modal 细节属取舍 |
| 焦点 | 登录页自动聚焦账号；错误后聚焦首个无效字段；编辑弹窗打开后焦点进入弹窗（Element 管理）；`Enter` 在登录/搜索/密码确认中提交；`Esc` 关闭最上层 | `entering-data.md`；`accessibility.md › Speech` |
| 自动刷新与草稿 | 自动刷新不得覆盖正在编辑的行内备注、弹窗表单、已选但未提交的数据；对应页面在编辑/抽屉打开时暂停刷新 | `useAutoRefresh` 的 `pause`；`../../.agents/business-rules.md` |

**Do**：把“为什么不能提交”写在按钮附近（未选 PID、密码为空、无变更、库存不足）；输入前后都保留用户已填内容；把高风险影响写在确认弹窗正文而不是仅靠红色。
**Don’t**：静默吞掉服务端错误；在编辑中途因自动刷新重建表单；用浏览器原生 `confirm()`/`alert()`（统一用 `ConfirmDialog`/`AppDialog`）；在取消后仍保存草稿或发送请求；把密码写进 `localStorage`（ADB/Telnet 设置按旧业务规则保留，见 `../../.agents/business-rules.md`；操作密码不在此列）。

### 7.3 批量导入（三步：选择文件 → 检查预览 → 明确确认）

```text
① 选择文件（FileDropzone，.xlsx，≤50 MB）
   └─ 可填：默认 PID（文件无 pid 列时）、批次名（留空 → 当前时区 yyyyMMdd_HHmm）
② 检查预览（只读，不写库）：有效 N / 重复 M / 错误 K；重复分“现有未分配 / 现有已分配 / 文件内重复”；
   若追加到现有批次，提示 existingBatch
   └─ 任何参数/文件变化：旧预览与 runKey 失效（防“用新参数提交旧预览”）
③ 明确确认导入剩余项（即使无重复也要确认）：按钮 `导入剩余 N 条`，loading + 防重提；
   runKey 幂等重试；写入在一个事务内完成（授权码 + 批次/run/rows + 单条 imported 摘要审计）
   └─ 结果卡：新增 / 跳过 / 失败 / 耗时 / 批次；`查看批次明细` → /logs?batch=ID；`继续导入`
```

- **重复项语义**：现有未分配、现有已分配、文件内重复必须分别标注并解释是否跳过；只有“剩余有效项”被导入；全为重复/错误时禁用确认并解释原因。
- **结果与后续**：默认批次名 `yyyyMMdd_HHmm`（服务端时区）；同批次再次导入合并为同一批次摘要（`runCount` 递增、计数合并）；批次明细懒加载逐行结果；最近批次卡展示状态与统计并可进入操作记录；导入成功/失败/跳过反馈用结果卡 + toast；错误明细就地显示（行号 + 原因 + 恢复办法）。
- **依据**：`entering-data.md › Best practices`（拖拽/粘贴、清晰数据要求、动态校验）；`feedback.md › Best practices`（重大且不可逆动作的确认；显著任务完成确认）；`buttons.md › Role`（确认按钮不是危险色——导入是主操作，不该用 danger）；`loading.md`（检查/导入中给明确进度状态）。
- **Do / Don’t**：Do 允许下载模板/导出已分配；Do 在预览与提交阶段都显示当前默认 PID/批次；Don’t 上传即写库；Don’t 在无重复时跳过确认；Don’t 把逐行结果一次拉全（按需分页）；Don’t 在按钮 loading 时允许换文件导致竞态（文件/参数变更使 `runKey` 失效）。
- **实现位置**：`web/views/ImportView.vue`、`web/components/FileDropzone.vue`、`web/styles/pages-records.css`、`web/api/importApi.ts`；`ImportView` 已包含 `previewSeq`、`runKey` 轮换、`invalidatePreview` 与提交保护。

### 7.4 操作记录、导入批次聚合与归档只读

- **唯一 `imported` 行**：`imported` 行来自 `import_batches` 批次汇总（同批次一行）；普通审计来自 `audit_logs`；同批次再次导入更新计数而非追加重复行；`runCount > 1` 显示 `合并 N 次` 徽标。
- **批次明细（`web/components/BatchDetailDrawer.vue`，已落地，537 行）**：`AppDrawer` + `RecordDetail`（`batchDetailFields`）+ `RecordTable`（`batchRowColumns`、结果选项 `batchRowFilters`：全部/已导入/已跳过/失败）+ `AppPagination` + `StatePanel`；run 追溯（`runCount > 1` 或多次 run 时显示）；防抖搜索（350ms）+ 分页（20/50/100，默认 20）；**打开抽屉后才请求明细**（`rowsLoaded` 门控），不一次取全量；结果/搜索/分页变化重置到第 1 页；归档批次只读（`isArchiveBatch`）；空/错/载 + 重试；关闭时由页面清 `?batch=`。
- **归档只读**：归档范围 `optionsSource: archives`；进入归档后显示 `归档数据只读` inline banner；禁用导出/修改类操作；归档批次仍可查看明细（懒加载 `archiveRows`）；分页/筛选/排序/搜索走同一记录 API。
- **刷新**：5s 节流；同批次摘要按 `mergeOperationRecordPage` 原地更新；抽屉打开、归档只读、标签页隐藏、组件卸载时暂停；手动刷新按节流执行；恢复可见立即刷新且不重叠。
- **Do / Don’t**：Do 保持行摘要可读（批次名 + 新增/跳过/失败 + 耗时），详细行进抽屉；Do 在归档模式明示只读；Don’t 把 `imported` 当普通审计逐条展示；Don’t 在导出中重复计数（同批次只统计一次）；Don’t 用户关闭抽屉后继续用旧请求回写 UI。
  依据：`layout.md › Visual hierarchy`（progressive disclosure）；`lists-and-tables.md › Content`（行文简洁、详情承载长内容）；`loading.md`（按需加载与明确状态）。

### 7.5 撤销与回退策略

| 动作 | 可逆性 | 规范 | 实现 / 依据 |
|---|---|---|---|
| 表单编辑 | 可逆（提交前） | `重置` 恢复 `original` 并清空密码/错误；关闭未提交的表单视为放弃（或在脏时确认） | `SchemaForm.vue`、`pages-common.css`；`feedback.md › Best practices`（可撤销的常见动作不需打断） |
| 筛选/搜索 | 可逆 | 重置恢复默认；清空搜索立即刷新；保留 URL 上下文 | `RecordFilters.vue` |
| PID 备注行内编辑 | 可逆（提交后短暂窗口） | 保存成功 toast 带 `撤销`（5600ms）；再次变更导致无法撤销时给明确 toast；失焦/Esc 行为明确（Enter 保存、Esc 取消） | `PidManagementView.vue:142-225`；`useToast.ts` |
| 删除授权码 / 批量删除 | **不可逆** | 确认弹窗锁定 ID 快照；说明删除后无法恢复、已分配关系一并删除；输入操作密码；tone=danger；失败保持弹窗 | `ConfirmDialog.vue`；`../../.agents/business-rules.md`；`../../.agents/frontend.md`；`feedback.md › Best practices` |
| 解除绑定 | **不可逆（对绑定关系）** | 二次确认 + 操作密码；说明后记录变为可分配及后续影响 | `../../.agents/business-rules.md`；同上 |
| 取消生产计数 | **不可逆** | 强确认；说明将删除任务及全部进度；取消按钮明确 `确认取消`；`loading` 禁关 | `../../.agents/business-rules.md`；`feedback.md › Best practices` |
| 重启设备（ADB/Telnet） | 不可逆（连接中断） | 二次确认、说明会断开连接；不要求密码、不写审计（业务规定）；不在页面做“假撤销” | `../../.agents/business-rules.md`；`feedback.md › Best practices` |
| 导入 / 写入 | 不可逆（分配已发生） | 导入先预览后确认；写入失败不退码，必须显示结果与“保持已分配”说明；不提供撤销 | `../../.agents/business-rules.md`；`feedback.md › Best practices` |

> 规则：**可逆的用关闭/重置/撤销，不可逆的用明确的确认 + 后果说明**；不要用 toast 的“撤销”包装不可逆操作，也不要对可逆操作先弹确认。引用 `feedback.md › Best practices`：“**When it makes sense, confirm that a significant action or task has completed.**” 与 “**Warn people when they initiate a task that can cause data loss that’s unexpected and irreversible.**”

### 7.6 反馈层级与选择

| 层级 | 用途 | 形式 | 何时不用 |
|---|---|---|---|
| 字段 inline | 校验错误、输入约束 | `.field-error`（`role="alert"`）、`aria-invalid`、`aria-describedby` | 页面级网络错误 |
| 区块 inline banner | 后台刷新失败、归档只读、风险提示、登录失败 | `.inline-banner--warning/danger/info`，带图标与可选重试 | 简单的成功消息（用 toast） |
| 空/错/载状态 | 整块区域无内容 | `StatePanel` | 表格已有数据时，不替换成整块 error（保留旧数据 + banner） |
| Toast | 动作完成/失败、可撤销 | `ToastHost`，`role=status/alert`；3.8s / 5.6s / 6.5s | 字段错误、必须阅读的长说明、不可逆确认 |
| Dialog / ConfirmDialog | 不可逆、需输入密码、需要集中输入 | `AppDialog` / `ConfirmDialog` | 普通信息、成功提示、可撤销动作 |
| 按钮 loading/disabled | 提交中防重提、条件未满足 | `:loading` + `:disabled` + 说明 | 仅用自旋而无文字解释的全局覆盖 |

---

## 8. 可访问性规范

### 8.1 键盘可达与焦点

> `accessibility.md › Speech`：“**Let people use the keyboard alone to navigate and interact with your app.**”
> `accessibility.md › Cognitive`：“**Keep actions simple and intuitive.**”；`accessibility.md › Vision` 要求不依赖单一感知方式。

| 能力 | 规范 / 实现 |
|---|---|
| Skip link | 首 Tab 显示 `跳到主要内容`（`.skip-link`，`base.css:124-144`），指向 `#main-content`；`main` 有 `tabindex="-1"` 可接收焦点 |
| Tab 顺序 | 侧栏品牌 → 导航 → 侧栏底部账号/退出 → 主内容（PageHeader 动作 → 工具栏 → 表格控件 → 行操作 → 分页）；移动端顶栏菜单 → 内容；不设正 `tabindex`；弹层打开时由 Element 焦点陷阱管理 |
| 焦点可见 | `:focus-visible`：2px `--focus-ring` + offset 2px（`base.css:115-122`）；按钮额外 4px `--focus-ring-soft` 光晕（`element.css:121-125`）；输入/选择/文本域用 accent 内 1.5px + 3px 光晕；`icon-button`、`.nav-link`、`text-link`、分页继承 `:focus-visible`；浅色环对白 5.26:1、对 canvas 4.76:1；深色对 surface 7.91:1（≥3:1） |
| 焦点陷阱 | `AppDialog`/`ConfirmDialog`/`AppDrawer` 由 Element Plus 提供；打开时焦点进入、Tab 在层内循环；关闭回到触发控件（**QA 终轮已验证**：A11Y 套件键盘/陷阱/归还 PASS） |
| Esc | 移动导航（返回焦点到菜单按钮，`AppLayout.vue:47-52`）；Dialog/Drawer 关闭（`loading` 时禁用）；只关最上层 |
| Enter | 登录表单提交；搜索 Enter 立即；密码确认 Enter 提交；Element 按钮原生 Enter/Space |
| `/` | 聚焦当前页搜索框（`RecordFilters.vue:38-56`）：忽略修饰键；输入框/文本域/select/contentEditable 中不劫持；**可见的** `.el-overlay`/`.el-drawer`/`.app-dialog` 或 `.app-shell.nav-open` 打开时不劫持（00:05 起用 `hasVisibleOverlay()` 只判可见层，避免隐藏抽屉误伤快捷键） |
| 移动导航焦点 | 打开后聚焦首个导航项/关闭按钮；`Tab`/`Shift+Tab` 在侧栏可聚焦元素内循环（`AppLayout.vue:53-75`）；`.app-main-wrap` 同时 `inert` + `aria-hidden`（`mainInert`，`:30,197`）；Esc/遮罩/导航项关闭后回菜单按钮或随导航移入内容（23:48 修复；QA 终轮 A11Y 套件已验证） |
| 其他 | 原生 `<button>`/`<a>`/`<input>`/`<select>` 优先；可点击卡片使用 `<button>` 或链接（Overview 的 `.counter-mini` 用 `<button>`）；不在 `div` 上挂点击而无键盘等价 |

**焦点样式注意**：`base.css` 全局 `:focus { outline: none }`，因此任何新自定义控件必须自行提供 `:focus-visible`（或可聚焦元素的 `:focus-within` 可见样式）。`FileDropzone` 的焦点落在 `.sr-only` 的 `<input type="file">` 上，已由 `.dropzone:focus-within` 提供 2px `--focus-ring` + offset 2（`pages-records.css:262-265`）——这是“隐藏原生控件 + 容器级焦点环”的正确模式，新增自定义控件沿用。`RecordTable` 的排序图标/勾选框由 Element Plus 提供键盘行为，需以 QA 实测为准。

### 8.2 语义与 ARIA 清单

| 元素 / 区域 | 语义与属性（已实现 / 要求） | 位置 |
|---|---|---|
| 导航 | `<aside aria-label="主导航">`、`<nav aria-label="功能导航">`；当前项 `aria-current="page"`；移动菜单 `aria-controls="app-sidebar"` + `:aria-expanded`；关闭态侧栏 `:inert` + `aria-hidden="true"`、打开态主区域 `:inert` + `aria-hidden="true"`；遮罩 `aria-hidden`；Tab 焦点陷阱 | `AppLayout.vue:30,135-180,197` |
| 主内容 | `<main id="main-content" tabindex="-1">`；路由切换 `document.title = "{title} · 授权码平台"` | `AppLayout.vue:216`、`router.ts` |
| 按钮 | 所有 icon-only 按钮 `aria-label`；指针提示用 `title`；密码显隐 `aria-pressed`；复制按钮 `aria-label` 随状态更新（`已复制…`）；开关/分段用 `aria-pressed` 或按钮 + 明确文字 | `AppLayout.vue`、`OverviewView.vue`、`LoginView.vue` |
| 表单 | 每个控件有 `<label for>` 或 `aria-label`；必填 `*`；错误 `role="alert"` + `aria-invalid` + `aria-describedby`（登录页已示范）；`SchemaForm` 的 `aria-label` 在控件上；错误/帮助在控件下方 | `LoginView.vue:154-208`、`SchemaForm.vue` |
| 搜索/筛选 | `.toolbar[role="search"]`；搜索 `aria-label="搜索"`；每个 select `aria-label`；无提交按钮；分页每页条数 select 由 `AppPagination.vue` 补 `aria-label="每页条数"` | `RecordFilters.vue:98-140`、`AppPagination.vue` |
| 状态反馈 | `StatePanel`：error `role="alert"`，其它 `role="status"`，loading `aria-busy="true"`；Toast：viewport `aria-live`（有 error/warning 时 assertive，否则 polite），每条 `role=alert/status`；`table-refreshing` `role="status"`；`RecordTable` 根 `aria-busy` | `StatePanel.vue:30-35`、`ToastHost.vue:18-30`、`RecordTable.vue:161-166` |
| 图标 | 装饰图标 `aria-hidden="true"`；独立图标 `role="img"` + `aria-label`；图标按钮的标签在按钮上 | `AppIcon.vue:31-37` |
| 表格 | 原生 `el-table`（`<table>` 语义）；`aria-label` 取 **`tableLabel`**（默认 `数据表格`，23:49 修复）；排序按钮/勾选由 Element；序号为表头 `序号`；空态 `StatePanel`；移动端 `role="list"`/`listitem`；选择框有 `aria-label="选择第 N 条记录"` | `RecordTable.vue:25,42,185-278` |
| 详情 | `<dl>` + `<dt>`/`<dd>`；JSON `<pre>`；标签与值成对 | `RecordDetail.vue` |
| 图表/进度 | 库存条 `role="img"` + `aria-label="可用 N（x%），已分配 M（y%）"`；进度条 `aria-hidden` 但数字文本可见（`x / target`、百分比）；状态同时有文字徽标 | `OverviewView.vue:266-297,343-355` |

**已修复（23:48–23:49）**：`RecordTable` 的 `aria-label` 不再使用 `emptyTitle`，改为 `tableLabel`（默认 `数据表格`）；移动导航打开时主区域 `inert` + 侧栏焦点陷阱；`AppDrawer.close()` 加 loading 守卫；导航与页面标题统一（`授权码管理` / `ADB 授权写入` / `Telnet 授权写入`）。

**剩余语义缺口 / 观察（如实保留）**：

1. **各页未传具体 `tableLabel`**：`web/views/*` 未使用 `table-label`，所有表格读作通用“数据表格”。建议各页传 `分配记录表`、`授权码表`、`操作记录表`、`批次明细表`（Low）。
2. **移动端导航分组标题** `<p class="nav-section__label">` 未与导航项分组关联（可用 `<h2>` 或 `aria-labelledby` 让读屏知道“分发”组）——Low。
3. **toast 自动消失**：错误 6.5s / 操作 5.6s / 默认 3.8s；对需要更多时间的人偏紧（`accessibility.md › Cognitive`：“**Minimize use of time-boxed interface elements.**”）。缓解：可手动关闭、错误同时落 inline/字段；**仍无 hover/focus 暂停计时**（Low，见 §11）。
4. **Element Plus 内部**：`el-table` 的列排序按钮、选择框、`el-select` 下拉的 ARIA 结构由库负责，我们的 CSS 覆盖不改变语义；需以 axe + 读屏实测验收，不能仅凭代码推断。`el-alert` 关闭图标仍未桥接（当前视图已无 `el-alert` 使用）。

### 8.3 触控目标与间距

> `accessibility.md › Mobility`：“**Offer sufficiently sized controls.**” 表：iOS/iPadOS 默认 **44×44 pt**、最小 **28×28 pt**；macOS 默认 **28×28 pt**、最小 **20×20 pt**。同节：“**Consider spacing between controls as important as size.** … about 12 points of padding around elements that include a bezel.”；`buttons.md › Best practices` 同样以 **44×44 pt** 为按钮 hit region 的通用目标。

| 控件 | 桌面（px） | 移动 ≤768（px，**23:49 新增/调整**） | iOS 44 默认 / 28 最小 | 判断 |
|---|---|---|---|---|
| `.el-button` 默认 | 38 | **44**（`element.css:1017-1019`） | 44 / 28 | 移动主/表单按钮达标；桌面 38（≈28.5pt）≥macOS 默认 28 |
| `.el-button--small` | **32**（圆角 10） | **40**（`element.css:1021-1023`） | <44 默认；≥28 最小 | 次级紧凑操作，折中；记录页覆盖为 42 但被更高优先级 44 规则覆盖（普通按钮仍 44） |
| `.el-button--large` | 44 | 44 | 达标 | 登录等单任务页 |
| `.icon-button`（菜单/关闭/退出/复制/刷新） | 34×34 | **40×40**（`element.css:1025-1028`）；PID/计数页头图标按钮 44（`pages-workbench.css:1624,2120`） | <44 默认；≥28 最小 | 从 34 提升；仍低于 44 默认 |
| `.row-action` | min-height 30 | 记录页/抽屉 **40**（`pages-records.css:930-939`）；PID 卡片操作 **44**（`pages-workbench.css:1450-1456`）；**总览/计数 banner 重试、ADB/Telnet 拉取 PID 等内联 row-action 仍 30** | 30 仍 ≥28 最小；40/44 接近/达标 | 仍有少量 30px 内联动作，属残留（Low/Medium） |
| `.toast-item__close` | 26×26 | **36×36**（`element.css:1041-1044`） | ≥28；<44 默认 | 已解除“26 < 28 最小”问题；仍低于 44 |
| 分页按钮 / 每页选择 | 31 / 31 | **38×38**（`element.css:1035-1039`）；记录页/抽屉 **40×40**、每页选择 40（`pages-records.css:949-958`） | ≥28；<44 默认 | 从 31 提升；仍低于 44 |
| 输入 / 选择 | 38 | **42**（`element.css:1030-1033`） | ≥28；<44 默认 | 与 44 仅差 2px，属密度折中 |
| `.el-checkbox` 选择框 | 视觉 14×14 + label/行高 | **min-height 40** + 行 padding（`element.css:1046-1055`）；记录卡/全选栏 40 | 热区 ≥40 | 行/标签热区扩大 |
| 抽屉分段 `.segmented__item` | 30 | 38（`pages-records.css:941-943`） | ≥28；<44 | 记录页/抽屉局部调整 |
| 筛选/表单间距 | gap 8–10、字段行距 16 | 同左；筛选换行 | — | 触屏建议 ≥12（残留小项） |

**结论（修复后）**：桌面密度满足 macOS 最小/默认；移动端**主按钮与 PID 卡片操作达到 44**；`small 40`、`icon-button 40`、`inputs/selects 42`、`row-action 40`、`pagination 38–40`、`toast 关闭 36`、`checkbox 40` **均 ≥28 最小**，但多数仍低于 HIG 默认 44（`accessibility.md › Mobility`；`buttons.md › Best practices`）。**不再存在低于 28 最小值的触控控件**；残留：次级操作 36–40、少量工作台内联 `.row-action` 30、输入 42。列为 Medium 残留（非阻断），见 §11；验收时在 390×844 检查主操作、菜单、分页、toast 关闭与行内动作。

### 8.4 颜色、对比度与色盲

- 不靠颜色单独传意（`color.md › Inclusive color`：“**Avoid relying solely on color to differentiate between objects, indicate interactivity, or communicate essential information.**”；`accessibility.md › Vision` 同义）。当前：状态 badge 均有文字 + 圆点 + 形状（胶囊）；审计动作有文字；库存占比条有图例文字 + 数值 + `role="img"` 汇总；必填有 `*` + 语义；字段已修改有 `已修改` 文字；焦点环为**蓝色**、与松墨绿选中态不同（避免“选中 vs 聚焦”混淆）。
- 对比度审计见 §3.4：**23:49 修复后，默认浅/深外观的核心文字与交互态通过 AA**——深色主按钮 5.85/4.92/7.31、危险 5.47/5.12/6.36、成功实底 5.33/6.32/8.02、控件边界 3.34/3.46；原四类 Critical（深色 hover 3.66、危险 hover 4.37、success 2.36、输入边框 1.52/1.79）均已关闭。`prefers-contrast: more` 已在 23:56 拆成浅/深分支并复核通过（浅 8.43/7.18/3.13；深 8.92/5.07/5.64/3.73）。仍保留：禁用控件 3.53/3.86（WCAG 豁免）；次按钮 hover 边框 1.52/1.79、分页每页选择边框 1.26/1.35、dropzone 虚线 ≈1.74（均见 §3.4 残留项）。
- 颜色以外：错误用图标 + 文案（`AppIcon error`）；排序有箭头方向 + `aria-sort`（Element 负责）；点击态有位移；焦点有环；色盲模拟下松墨/绿/黄/红仍可由文字标签区分（QA 截图覆盖浅/深色原色；灰度/色盲模拟仍建议人工复核）。

### 8.5 减少动态

- `prefers-reduced-motion: reduce` → token 时长 0ms；`base.css` 强制 animation/transition 0.01ms、`scroll-behavior: auto`；FontAwesome 动画关闭；`page-enter` 位移 5px 归零、Toast 位移归零、侧栏 280ms 位移归零（瞬间出现）；骨架扫光停止；无自动播放/视差/循环装饰动画。
  依据：`accessibility.md › Cognitive`：“**Be cautious with fast-moving and blinking animations.** … When this setting is active, ensure your app or game responds by reducing automatic and repetitive animations…”。`prefers-reduced-transparency: reduce` 已覆盖 `.app-sidebar`、`.mobile-topbar`、`.toast-item`（去模糊 + 实底，`element.css:1132-1139`）；**残留**：`.table-refreshing` 的 blur(10px) 与 `.el-overlay` 的 blur(3px) 未纳入降透明规则（Low，见 §11）。
- 动效目的（设计判断）：hover/press 确认可点；页面切换提示上下文变化；骨架提示加载中；无“为好看”的持续动画。`loading` 的 spinner 在 reduced-motion 下静止，仍由 `aria-busy`、`正在加载` 文本与骨架形状传达。

### 8.6 暗色模式

- 策略：**只跟随系统**，无应用内主题切换（`tokens.css:191` + `main.ts:10-15` 监听 `prefers-color-scheme` 切换 `html.dark`，并引入 Element Plus dark css-vars；`color-scheme: light dark`）。符合 `color.md › Best practices` 的自定义颜色浅/深变体要求；避免闪切与用户困惑。
- 暗色不是简单反色：canvas `#101613`、surface `#18211d`、secondary `#1d2823`、tertiary `#24312b`；文字 `#edf2ef/#b7c1bc/#96a29c`；阴影加深；soft 色改为 16% 半透明。**按钮**使用独立实底：主按钮 `#286f5d`（hover `#2c7c68` / active `#225f50`，5.85/4.92/7.31）、危险 `#b2463f`（5.47/5.12/6.36）、成功 `#26775a`（5.33/6.32/8.02）；`--accent #2f816c` 保留给图形/激活分页（4.60:1）。**默认暗色核心文字、按钮与控件边界均通过 AA**（§3.4），`prefers-contrast: more` 的深色分支（23:56）亦通过；残留仅在次按钮 hover 边框、分页每页选择边框、dropzone 虚线等少量非文字边界。
- 验收：浅色/深色各截图对比（QA）；OS 切换或 DevTools `prefers-color-scheme`；另需在 DevTools 模拟 `prefers-contrast: more`（**浅色与深色都要**）与 `prefers-reduced-transparency: reduce`；检查图标、边框、focus ring、Toast、遮罩、禁用态、状态徽标、JSON 代码块对比；**不**提供 `html.dark` 手工开关入口（仅测试用 DevTools/系统设置）。

### 8.7 已知限制与人工/AX 检查清单

**已知限制（如实记录，含 23:49–23:56 修复后的残留）**

1. **`prefers-contrast: more` 已实现浅/深分支并通过（原回归已修，23:56）**：浅色 `8.43 / 7.18 / 3.13`；深色三级文字 `8.92`、控件边界 `5.07`、`--line-strong 5.64`、`--line 3.73`。备注：深色 `--line-subtle #51625a` = 2.55，仅用于装饰性行分隔（不作控件边界）；`forced-colors` / Windows 高对比模式未专门验证。**QA 终轮清单未单列 `prefers-contrast: more` / `prefers-reduced-transparency` / 200% 缩放**，建议后续在 DevTools 做 `dark + more`、降透明与 200% 缩放抽查。
2. **无 Dynamic Type / 应用内字号设置（取舍保留）**：仅浏览器缩放；px 令牌不随系统字号变化。验收 200% 缩放；见 §4.3。这是 Web 高密度后台的取舍，不宣称等价于 macOS 原生字号体系。
3. **降透明覆盖不完整（Low）**：`prefers-reduced-transparency: reduce` 已覆盖侧栏/移动顶栏/Toast（去模糊 + 实底）；`.table-refreshing` 的 blur(10px) 与 `.el-overlay` 的 blur(3px) 未纳入（`components.css:1093-1094,1351-1352`）。
4. **触屏 44 默认仍未全面达成（Medium 残留）**：主按钮/PID 卡片操作 44；small 40、icon-button 40、inputs/selects 42、row-action 40、pagination 38–40、toast 关闭 36、checkbox 40；**工作台部分内联 `.row-action`（总览/计数 banner 重试、ADB/Telnet 拉取 PID）仍 30px**。全部 ≥28 最小（原 26px toast 关闭已修）；`accessibility.md › Mobility` 的 44 默认仍属折中，见 §8.3。
5. **唯一 <12px 文本（Low）**：`--text-2xs: 11px` 仍被 `.login-brand__version`（登录品牌面板版本胶囊，`pages-workbench.css:203-212`）使用；其余文本 ≥12px。图标 10–13px（`.app-icon--xs`、caret、分页箭头、按钮小图标、消息图标）属预期。
6. **通用表格标签（Low）**：`tableLabel` 默认 `数据表格`；各页未传具体名（`web/views/*` 无 `table-label`），读屏听不到“分配记录表/授权码表”等上下文。
7. **`title` 提示**：依赖悬停；键盘/触屏不可达；截断内容必须能在详情抽屉或行内展开读到（现行组件已提供 RecordDetail；页面必须接到详情）。
8. **Element Plus 内部**：`el-button :loading` 已桥接 FA spinner（23:49）；`el-alert` 关闭图标仍未桥接（当前视图已不用 `el-alert`）；`el-table`/`el-select`/`el-dialog` 内部 DOM 与键盘/ARIA 行为仍由库决定，需 axe/读屏实测。
9. **相关非文字边界残留（Low–Medium）**：次按钮 hover/active 边框回落 `--line-strong`（1.52 / 1.79）；分页每页选择框 `--line`（1.26 / 1.35）；FileDropzone 虚线边界（≈1.74 浅 / 2.12 深）。静止输入/选择/次按钮/复选框边界已达标（3.34 / 3.46）。详见 §3.4。
10. **toast 计时不暂停（Low，保留）**：3.8s / 5.6s / 6.5s 自动消失；无 hover/focus 暂停或“固定”；错误同时落 inline/字段，可手动关闭。
11. **QA 终轮已完成（2026-12-24 00:27）**：`artifacts/e2e-report.json` **79/79 PASS、0 FAIL/SKIP、0 defects、1 非阻断 warning（A11Y-09）**；`artifacts/screenshots/` **90 张**（desktop 39 / mobile 10 / states 41）；`artifacts/a11y/*.json` 5 页 **violations 0**（critical/serious/moderate/minor 全 0；incomplete 1/2/4/3/0 为 axe 未自动判定项，非违规）。浅/深色、reduced-motion、运行时切换、弹层几何、键盘/焦点陷阱/归还全部通过；终轮 build `dist` 00:19:37/00:19:39。**未在终轮单列**：`prefers-contrast: more`、`prefers-reduced-transparency`、200% 缩放、完整读屏（VoiceOver/NVDA）与灰度/色盲模拟——这些仍属人工/后续验证。迁移、归档聚合、冻结接口见 `04`；逐项验收见 `03`。
12. **浏览器边界**：无原生菜单栏/窗口 chrome/右键菜单/触觉反馈；无 `forced-colors` / Windows 高对比模式专门验证；Web 不能完全照搬 macOS 原生应用约定（`cross-platform.md › Conventions to check`）。

**人工 / 自动化检查清单（保留作回归项；QA 终轮结果见 §11 复审记录）**

- [ ] Tab 遍历：首个焦点为 `跳到主要内容`；所有链接/按钮/输入/表头排序/分页/关闭/撤销可达；焦点顺序符合视觉顺序。
- [ ] 每个控件在浅/深色都有清晰焦点环（含输入 focus、`FileDropzone` 的 `:focus-within`、排序/勾选）。
- [ ] 仅键盘完成：登录 → 导航 → 搜索（`/`、Enter）→ 筛选 → 排序 → 翻页 → 打开详情/编辑 → 重置/保存/密码确认 → Esc 关闭并回焦。
- [ ] `Esc` 只关闭最上层（移动导航、Dialog、Drawer）；loading 时不可关闭；关闭后焦点回触发按钮。
- [ ] 移动侧栏打开时：焦点进入首个导航项、Tab 在抽屉内循环、背景 `inert` 不可误操作；关闭回菜单按钮；遮罩点击可关闭。
- [ ] 390×844 / 768 / 1024 / 1440×1000 无页面级横向溢出；卡片/表单一列；弹层不超视口；移动主操作 44、次级 ≥28、PID 卡片 44、记录页/抽屉 row-action 40；检查 30px 工作台内联 row-action 与 36px toast 关闭是否可接受。**QA 终轮**：LAYOUT 套件通过；A11Y-09 warning 记录 paginationNext 40×40、checkbox 内框 14×14（已并入 Medium 触控残留）。
- [ ] 200% 浏览器缩放：页面标题、页头动作、工具栏、表头、分页、表单标签/按钮、弹窗不重叠不裁切（或可横向滚动）。
- [ ] 对比度（默认浅/深）：正文/辅助/徽标/按钮/焦点/控件边界 + 全部 hover/active（§3.4 交互态表）；深色 4.60 的激活分页余量小。
- [ ] `prefers-contrast: more`：浅色通过（8.43 / 7.18 / 3.13）；**深色分支（23:56）通过（三级文字 8.92、边框 5.07、line-strong 5.64、line 3.73）**——**QA 终轮未单列此组合**，仍建议在 DevTools 用 `dark + more` 复核三级文字/边框与 `--line-subtle` 2.55 的装饰分隔观感。
- [ ] `prefers-reduced-transparency: reduce`：侧栏/顶栏/Toast 实底无模糊；确认 `.table-refreshing` 与遮罩是否可接受。
- [ ] 灰度/色盲模拟：状态徽标、库存图例、已修改提示、错误仍可区分（有文字/形状）。
- [ ] `prefers-reduced-motion: reduce`：无位移/扫描/旋转（spinner 静止）；加载与状态仍可读。
- [ ] 深色：无低对比/漏色（含 hover、disabled、Toast、弹窗、表格 hover/选中、JSON、代码）。
- [ ] 读屏（VoiceOver/NVDA 视环境）：登录错误、toast、`StatePanel`、`同步中`、表格 `tableLabel`、详情 `dl`、导航当前位置可读；图标不重复朗读。
- [ ] axe 扫描：**QA 终轮 5 页（login/overview/allocations/logs/import）violations 0**（critical/serious/moderate/minor 全 0；incomplete 1/2/4/3/0 为 axe 未自动判定项，见 `artifacts/a11y/`）；后续变更需复跑。人工复核颜色对比与键盘路径仍保留。

---

## 9. 图标规范

### 9.1 来源与本地子集

- **唯一图标族**：FontAwesome **Pro 7.3.1** 本地子集（`web/styles/fontawesome.css` 头部声明；商业授权，来源 `D:/HelloWorld/HTML/FontAwesome/font_awesome_7_pro`）。**23:49 起仅捆绑 Solid classic 字体与用到的 glyph**；不引 CDN。
- **字体文件**（`web/assets/fontawesome/`）：仅 `fa-solid-900.woff2`（**280,800 B**）。`@font-face` 仅一条：家族名 `"Font Awesome 7 Pro"`、`font-weight: 900`、`font-display: swap`，路径 `../assets/fontawesome/fa-solid-900.woff2`。
- **Regular 已移除**：原 `fa-regular-400.woff2`（357,596 B）已从资产与 `@font-face` 删除（省约 350 KB；`icons.ts` 100 个语义名全部 `fa-solid`，无 `.fa-regular` 使用）。`fontawesome.css` 里仍保留通用 `.fa-regular` 类名选择器（仅兼容选择器，无字体/无 glyph 使用）；**头部注释仍写 “only Solid/Regular classic faces are bundled”**，与实际不一致（Low，仅注释，需同步）。
- **禁止**：`lucide-vue-next`、`@element-plus/icons-vue`、heroicons、iconify、font-awesome-vue 等；不在 `.vue` 内写内联 `<svg>` 充当业务图标；不在 `icons.ts` 之外写 `fa-*` class。`tests/design-system.test.ts` 会检查依赖、Vue 文件、glyph 存在性与 `APP_ICONS` 完整性。**当前状态（23:55 复审快照）**：`lucide-vue-next` 已从 `package.json` 移除；`web/` 下 `.vue/.ts` 的 lucide 引用为 0；`tests/design-system.test.ts` **4/4 通过**（含图标、样式集中化、页面 API/ElMessage 隔离、`/` 守卫断言）。
  `cross-platform.md › Vocabulary` 把 “SF Symbols” 对应为 “Icon set — One consistent, weight-matched icon system”；我们用 FA Solid 900 与 600/500 的文字搭配（**设计判断**：900 实心在 10–24px 比 regular 更稳，适合高密度数据界面）。

### 9.2 语义注册表（`web/components/icons.ts:6-108`，100 个语义名 / 83 个唯一 glyph）

**规则**：页面只写语义名（`<AppIcon name="search" />`）；`AppIconName = keyof APP_ICONS` 编译期约束；`AppIcon` 对未知名称回退 `fa-circle-question`（仅运行时兜底）。所有 83 个唯一 glyph 均已在 `fontawesome.css` 中验证存在（脚本比对 `APP_ICONS` 与 CSS）。完整映射以 `icons.ts` 为准。

**全部 100 个语义名（按 `icons.ts` 顺序；前 82 个为主注册，最后 18 个为别名）**

```text
overview, counters, pids, inventory, import, adb, telnet, allocations, logs, menu,
close, logout, refresh, search, plus, minus, edit, save, check, success,
warning, info, error, spinner, trash, unbind, reset, download, upload, excel,
eye, eyeOff, play, pause, power, reboot, chevronLeft, chevronRight, chevronDown, chevronUp,
external, filter, shield, lock, key, copy, help, trend, inbox, list,
database, server, wifi, plug, clock, file, arrowRight, arrowLeft, sort, calendar,
circlePlus, ellipsis, checkDouble, bolt, arrowDown, arrowUp, arrowTurnUp, arrowsRotate, circleNotch, userShield,
folderOpen, rotateLeft, ban, link, fileCheck, fileXmark, signal, wifiSlash, hardDrive, memory,
circleArrowDown, arrowTrendDown,
send, box, fileSpreadsheet, fileImport, fileExport, rotateCcw, undo, loader,
closeCircle, checkCircle, exclamationTriangle, infoCircle, delete, settings, history, activity, searchIcon, arrowUpRight
```

**关键映射（语义名 → FA glyph）**

- **导航/外壳**：`overview` gauge-high、`counters` tally、`pids` tags、`inventory`/`box` boxes-stacked、`import`/`fileImport` file-import、`adb` microchip、`telnet` network-wired、`allocations`/`send` paper-plane、`logs` clipboard-list、`menu` bars、`close` xmark、`logout` arrow-right-from-bracket。
- **操作**：`refresh`/`reboot` rotate-right、`search` magnifying-glass、`plus`、`minus`、`edit` pen-to-square、`save` floppy-disk、`check`、`trash`/`delete` trash-can、`unbind` link-slash、`reset`/`rotateCcw`/`undo` arrow-rotate-left、`download` arrow-down-to-line、`upload` arrow-up-from-bracket、`excel`/`fileSpreadsheet` file-spreadsheet、`fileExport` file-arrow-down、`eye`、`eyeOff`、`play`、`pause`、`power` power-off、`external`/`arrowUpRight` arrow-up-right-from-square、`filter`/`settings` sliders、`copy`、`history` clock-rotate-left、`activity`/`trend` arrow-trend-up。
- **状态/反馈**：`success`/`checkCircle` circle-check、`warning`/`exclamationTriangle` triangle-exclamation、`info`/`infoCircle` circle-info、`error`/`closeCircle` circle-xmark、`spinner`/`loader` spinner、`circleNotch`、`inbox`、`signal`、`wifi`、`wifiSlash`。
- **数据/实体/辅助**：`shield` shield-halved、`userShield`、`lock`、`key`、`help` circle-question、`list` list-check、`database`、`server`、`hardDrive`、`memory`、`clock`、`calendar` calendar-days、`file` file-lines、`fileCheck` file-circle-check、`fileXmark` file-circle-xmark、`folderOpen`、`link`、`ban`、`plug`、`bolt`、`sort` arrow-down-wide-short、`ellipsis`、`checkDouble`（全量见上表）。
- **方向**：`chevronLeft/Right/Down/Up`、`arrowRight/Left/Down/Up`、`arrowTurnUp`、`arrowsRotate`、`circleArrowDown`、`arrowTrendDown`。

> 说明：`01` 已于 00:24 同步为“**100 个语义键 = 82 个主注册 + 18 个别名，83 个唯一 glyph**”，与 `icons.ts` 实测一致；以 `icons.ts` 为准。

### 9.3 Element Plus 内建图标的 FA 桥接（`web/styles/element.css`）

| 位置 | 实现 | 状态 |
|---|---|---|
| 下拉 caret | `.el-select__caret svg { display:none }` + `::before content:"\f078"`，FA 900 / 10px；`.is-reverse` 旋转 180° | 已桥接（`element.css:465-490`） |
| 下拉清除 / 输入清除 | `::before content:"\f057"`（circle-xmark），FA 900 / 12px | 已桥接（`:492-540`） |
| 密码显隐 | `::before content:"\f06e"`，激活 `\f070`（eye / eye-slash） | 已桥接（`:530-540`） |
| 分页上一页/下一页 | `.btn-prev/.btn-next .el-icon svg{display:none}` + `\f053` / `\f054` | 已桥接（`:869-884`） |
| `ElMessage` 图标/关闭 | `\f058` success、`\f071` warning、`\f057` error、`\f05a` info、`\f00d` close | 已桥接（`:980-1009`；视图不再用 ElMessage，保留兜底） |
| 弹窗/抽屉默认关闭 | `AppDialog` 传 `:show-close="false"` 自绘；`AppDrawer` 无 header 且 `.el-drawer__close-btn{display:none}` | 已替换（`components.css:1434-1436`、`element.css:927-929`） |
| `el-input-number` 步进器 | `SchemaForm` 传 `:controls="false"` | 已关闭（`SchemaForm.vue:73-80`） |
| **按钮 loading spinner** | **23:49 已桥接**：隐藏 `el-icon.is-loading` 内 EP SVG，`::before content:"\f110"`（FA spinner 900 / 12px）+ `fa-spin 1s linear infinite`（`element.css:291-304`）；reduced-motion 下由全局规则冻结 | 已桥接（原 Medium 关闭） |
| **`el-alert` 关闭图标** | `el-alert` 若 `closable` 默认显示 EP 图标；页面统一用 `.inline-banner` + `AppIcon` | **未桥接**；当前视图已无 `el-alert` 使用（Low；若未来启用需补桥接） |
| 未来新增 EP 组件 | DatePicker、Upload、Tree 等可能带 EP 图标 | 引入前必须检查并在 `element.css` 补桥接或豁免清单 |

### 9.4 尺寸、对齐与用法

| 规格 | 值 / 用法 |
|---|---|
| 预设尺寸 | `xs 10` / `sm 12` / `md 15` / `lg 19` / `xl 24` px（`components.css:15-33`）；数字尺寸用于非常规（内联 `font-size`） |
| 按钮内 | 默认 12.5px；`size="small"` 11px；与文字 gap 5–7px；`v-if="!loading"` 时文字图标与 loading 切换避免双图标 |
| 垂直对齐 | `.app-icon { line-height:1; vertical-align:-0.125em }`；表格内 `-0.08em`；侧栏图标槽 18px、导航图标 14px；品牌 mark 17px；状态/空态图标 19px；空态 `.state-panel__icon` 46×46、圆角 15 |
| 固定宽 | `fixed` → `fa-fw`（1.25em），用于列表/按钮组纵向对齐 |
| 加载 | `spin`（`fa-spin`；reduced-motion 下停转）；`spinner`/`circleNotch` 语义名；保留 `role="status"` 文案（`同步中`/`正在加载`） |
| 语义 | 纯装饰 `aria-hidden`；独立信息用 `label`（`role="img"` + `aria-label`）；icon-only 按钮的 label 必须在按钮上；图标不替代文字标签 |
| Do | 沿用同一 glyph 含义（`edit`=编辑、`trash`=删除、`unbind`=link-slash、`refresh`=rotate-right）；新增功能优先复用现有语义；操作有文字时图标仅作辅助 |
| Don’t | 同一动作在不同页用不同图标；混用 Solid/Regular/Duotone；用 24px 图标塞进 30px 行内按钮；用 emoji 或字符（`×`）代替图标；用图标单独表达“删除/解除绑定”等危险操作 |

**新增语义图标流程**：① 在 FontAwesome Pro 7 源库选定 glyph → ② `icons.ts` 增加语义名（`fa-solid fa-xxx`）→ ③ 把 glyph 加入 `fontawesome.css` 子集（如为新字体则更新 `web/assets/fontawesome/` 的 woff2）→ ④ `tests/design-system.test.ts` 校验 glyph 存在、无外库 → ⑤ 同步更新本节清单与 `01` 摘要的数量口径。不要直接引第二个图标库，也不要在页面内写 `fa-*`。

---

## 10. 响应式与国际化

### 10.1 断点与行为（`components.css:1799-1988`、`element.css:1011-1139`、`useMediaQuery`）

| 断点 | 触发 | 行为变化 | 代码位置 |
|---|---|---|---|
| ≥1181 | 宽桌面 | 全部展开；三栏表单可用（若页面用 `form-grid--three`）；内容居中最大 1460 + 两侧 padding | 基础样式 |
| ≤1180 | 中桌面 | `.form-grid--three` → 2 栏（不改变功能，只减列） | `components.css:1799-1803` |
| ≤1024 | 窄桌面/平板 | 侧栏转离屏抽屉 `min(286px, 86vw)`；主区 `margin-left: 0`；顶栏 54px sticky；关闭按钮显示；遮罩；页面顶部 padding 22px；`isMobile` JS 判定同样以 1024 为界；打开抽屉时主区 `inert` + 侧栏 Tab 陷阱（23:48） | `components.css:1805-1881`；`AppLayout.vue:15,30,47-75` |
| ≤768 | 窄屏 / 手机 | PageHeader 纵向（gap 12、margin 16）；`form-grid`/`form-grid--three` 单列；搜索占满一行；筛选 select `flex:1 1 140px`（宽度守卫 `element.css:1088-1095`）；`card-head` 换行；`record-detail` 单列；表单/抽屉/弹窗 padding 收紧；Toast 移到底部；表格 cell padding 10px、表头 **12px**；**`RecordTable` 在同一 768px 由 `el-table` 切为 `.record-cards`**（`useMediaQuery('(max-width: 768px)')`；`hideOnMobile` 字段隐藏，首列 + 序号 + 选择置顶，其余两列，≤480 一列，操作入卡片底，切换清空选择）；移动控件放大见 §8.3（`element.css:1011-1069`、`pages-records.css:923-970`） | `components.css:1883-1962`、`element.css:1011-1069`、`RecordTable.vue:55` |
| ≤480 | 小手机 | `.page-container` 左右 14px、底 40px；页头 `.page-actions > .el-button` 拉伸；`.record-card__grid` 单列；`selection-bar` 换行、按钮拉伸；字段“已修改”换行；分页 total 占满行 | `components.css:1964-1988`、`pages-common.css:125-130` |
| 页面局部断点 | 820 / 760 / 600 / 560 / 520 / 380 等 | 登录/总览/PID/计数/写入页的局部网格与字号各自使用；不影响共享组件的 1024/768/480 体系 | `pages-workbench.css`、`pages-writers.css`、`pages-records.css:911-980` |

> **断点一致性（23:49 修复）**：`RecordTable` 的卡片切换已由 760 改为 **768**，与共享 CSS 断点一致，消除了 761–768px 的“布局单列但表格仍桌面”的窗口。页面级 CSS 仍保留 820/760/600/560/520/380 等局部断点，用于页面特定网格/字号（设计判断，不改变共享控件行为）。`useMediaQuery` 监听 `change` 并卸载清理；SSR 首帧默认 false（本应用无 SSR）。

### 10.2 移动适配细则

- **导航**：≤1024 顶栏（菜单按钮移动端 40px + 30px 品牌 mark + 15px 品牌名）；抽屉宽 86vw；`aria-expanded`；打开时锁 body 滚动、聚焦首个导航项；**主区域 `inert` + 侧栏内 Tab 焦点陷阱**；Esc/遮罩/点击导航项关闭并回焦；关闭态侧栏 `inert`。已在 `AppLayout.vue` 实现（23:48 补齐焦点陷阱）。
- **表格→卡片**：移动端不出现横向宽表；识别字段（首列）必留；`hideOnMobile` 仅用于次要字段（MAC、License、批次、来源 IP 等）；长值走详情抽屉；记录页/抽屉操作 40px、PID 卡片操作 44px；工作台部分内联 `.row-action` 仍 30px（残留，§8.3）。
- **窄屏筛选**：搜索框独占一行；下拉按 `flex: 1 1 140px` 并排/换行；重置按钮随行；已选激活筛选提示（active-filter）不得被换行截断；多选折叠 2 个 tag。
- **弹层**：`AppDialog` `max-width: calc(100vw - 28px)` + `margin: 0 auto`；`el-overlay-dialog` 上下 18px（≤768 12px）；`AppDrawer` 默认 `min(680px, 100vw)`（小屏满宽）；抽屉底部 `env(safe-area-inset-bottom)`；Toast ≤768 底部三边 14px + safe-area；内容内部滚动（drawer-body / json-block / table-scroll）。
- **顶栏与滚动**：`--topbar-h` 60px 未使用，实际移动顶栏 54px；sticky 顶栏与模糊；`html/body` 禁止页面级横向溢出（`overflow-x: clip`）——**QA 终轮 LAYOUT 套件已验证 1440×1000 / 390×844 等视口无页面级横向溢出**（详见 §11 / `04`）。
- **深色与减少动态**：断点不改变；暗色仅跟随系统；reduced-motion 下移动抽屉 280ms 变瞬开；hover 样式在触屏不承担唯一信息（所有 hover 信息需通过点击/详情可达）。

### 10.3 国际化（i18n）与中文排版

- **语言范围**：当前仅简体中文（`<html lang="zh-CN">` 见 `web/index.html`）；无 i18n 框架，文案为中文常量。渲染层需为未来翻译留出结构：完整句子模板、不拼接碎片、不用图片承载文字、`title`/`aria-label` 与可见文案同源。
- **字体与排版**：中文系统栈（PingFang SC / Microsoft YaHei UI / Noto Sans SC）；正文 14px/1.55，不用首行缩进、不做两端对齐；中英文间留半角空格；全角标点；按钮/标签不加句号；`max-width: 430px` 控制说明行宽（StatePanel）；弹窗/抽屉正文避免超长行（约 600px）。
- **数字/日期/时区**：统一走 `web/utils/time.ts`：`formatDateTime`（`YYYY-MM-DD HH:mm:ss`）、`formatDate`、`formatTimeOfDay`；时区来自服务端 `/api/admin/time`（`ensureServerTimeZone`），默认服务器时区，不按浏览器本地时区；`Intl.DateTimeFormat('en-US', { hourCycle:'h23', timeZone })` 仅用于取 parts，最终格式固定 ISO 风格；日期不随语言变化。数字无千分位（编号、PID、授权码不分组）；统计指标按原值展示，百分比 `Math.round`；不把授权码/PID 本地化为数字格式。批次名 `yyyyMMdd_HHmm` 按显示时区生成，不翻译。
- **文案长度**：中文标签通常短于英文；若未来加英文，需重测按钮宽度、表头、筛选宽度（`--filter-select` 固定 172/220/238 可能不足）、PageHeader 动作换行、Toast 390px、抽屉 680px。`writing.md › Best practices`：“**Write for how people use each device.**” 也要求移动端文案更短。
- **Do / Don’t**：Do 把“已选 N 项 / 共 N 条 / 导入剩余 N 条”作为完整模板；Do 用 `<html lang="zh-CN">` 与中文 ARIA 标签；Don’t 在模板里手写英文缩写变体（`Pid`/`PId`）或中英混排按钮（`Save 保存`）；Don’t 拼接 `"导入" + "成功"`。
- **时间证据**：`web/utils/time.ts:11-66`；`web/index.html` 的 `lang` 属性；时区口径见 `../../.agents/configuration.md`。

---

## 11. 设计审查（Design review）

> 按 `apple-design SKILL.md › Review process › Step 4: Write the report` 的结构与严重度定义：**Critical** = 可访问性失败、某些设备/尺寸不可用、破坏平台约定；**High** = 真实摩擦、对比度/可读性差、像模板、缺少观点；**Medium** = 次优模式/不一致；**Low** = 润色与边角。
> **审查对象**：Lead 第一轮修复后的代码、token、组件与页面模板；**代码复审快照 2026-12-23 23:59（Asia/Shanghai）**；**QA 终轮验收 2026-12-24 00:27**（build 00:19:37/00:19:39；`artifacts/e2e-report.json`、`artifacts/screenshots/`、`artifacts/a11y/`）。本稿不编造截图结果，引用数据均来自这些报告与实际文件。

### 审查范围与状态（23:59 代码复审 + 00:27 QA 终轮）

- **已核对**：`tokens.css`（290 行 / 9,860 B）、`base.css`、`components.css`（37,575 B）、`element.css`（30,133 B）、`pages-common.css`、`pages-records.css`（19,646 B）、`pages-workbench.css`（41,360 B）、`pages-writers.css`（16,191 B）；`AppLayout` 与 16 个共享组件（含 `BatchDetailDrawer.vue`）；`shared/record-config.ts`；`useAutoRefresh`、`useToast`、`useMediaQuery`、`mergeRecords`、`time`；`icons.ts` + `fontawesome.css`（27,139 B）+ 本地 `fa-solid-900.woff2`（280,800 B；Regular 已删）。
- **页面与约束状态**：11 个视图均已迁移（`web/` 中 lucide 引用 0、`.vue` `<style>` 0、视图 `ElMessage` 0）；`01` 已于 00:24 校订并与本文对齐（56,169 B）；`03`（19,417 B）、`04`（28,862 B）于 00:28 生成/更新；`tests/design-system.test.ts` 23:54、00:01、00:28 复跑 **4/4 通过**；`pages-*.css` 均已落盘；`web/styles/design-system.css` 与根目录 `.design-system-pretty.css` 已删除。
- **第一轮修复已验证（23:48–23:58，逐项读代码 + 实算）**：① 深色按钮独立 token（primary 5.85/4.92/7.31；danger 5.47/5.12/6.36；success solid 浅 5.27/6.72/8.17、深 5.33/6.32/8.02；warning 浅 4.94+、深 6.06+）；② `--control-border`（3.34/3.46）接入 input/select/textarea/checkbox/次按钮边界，hover 4.65/5.07；③ 文本字号：10.5/11/11.5px 全部 → 12px，字面量 <12px 文本 0 处；仅 `.login-brand__version` 仍用 `--text-2xs` 11px（残留）；④ 按钮 small **32/10**、large **44/10**、loading spinner FA 桥接、移动端 44/40/40/42/38/40/36 与记录页 row-action 40；⑤ `prefers-contrast: more` 浅/深分支（23:56 补深色分支：三级文字 8.92、控件边界 5.07、line-strong 5.64、line 3.73）与 `prefers-reduced-transparency: reduce`、`AppDrawer.close()` 守卫、`RecordTable.tableLabel`、移动导航 `inert`+Tab 陷阱、导航命名统一、卡片断点 768、Regular 字体移除、筛选宽度守卫；⑥ 仍保留问题见 Improvements（3 Medium + 7 Low，无 Critical/High）。
- **QA 终轮已验证（2026-12-24 00:27；`artifacts/e2e-report.json`）**：**11 suites / 79 cases，79 PASS、0 FAIL、0 SKIP、0 defects、1 非阻断 warning（A11Y-09）**；`artifacts/screenshots/` **90 张**（desktop 39 / mobile 10 / states 41）；axe 5 页（`artifacts/a11y/{login,overview,allocations,logs,import}.json`）**violations 0**（critical/serious/moderate/minor 全 0；incomplete 1/2/4/3/0 为 axe 未自动判定项，非违规）；浅/深色、reduced-motion、运行时切换、弹层几何、键盘/焦点陷阱/归还全部通过；终轮 build `dist` **00:19:37 / 00:19:39**。真实旧库副本迁移、归档聚合、冻结接口见 `04`；逐项验收见 `03`。
- **仍未在终轮单列（不宣称已测）**：`prefers-contrast: more`、`prefers-reduced-transparency`、200% 缩放、完整读屏（VoiceOver/NVDA）与灰度/色盲模拟；这些保留为人工/后续验证项（见 §8.7）。若与本稿冲突，以代码 + QA 报告为准并更新本稿。

### Summary

**Overall rating: Good（保持；不升 Excellent）。** 原 2 项 Critical 与后续 1 项 High 均已关闭；**QA 终轮已验证 79/79 PASS、0 FAIL/SKIP、0 defects、1 非阻断 warning（A11Y-09）、90 张截图、axe 5 页 violations 0**。仍保留 **3 项 Medium / 7 项 Low**（A11Y-09 触控 warning、少量非文字边界、11px 版本胶囊、通用 `tableLabel`、toast 计时等）——按技能定义，Medium 仍存在时不建议升为 Excellent；若后续清掉 Medium 可为 Excellent。

Porcelain & Pine 是一个真实成立、与产品相符的论点：暖灰纸面、瓷白卡片、松墨色系、连续序号的发丝线账本表与石墨分组侧栏共同传达“可核对、可信任的库存台账”。它不是通用模板——没有衬线大标题 + 陶土色、没有渐变 hero、没有无意义编号；序号、`合并 N 次`、`历史`、批次统计、等宽编码与 tabular 数字都在编码真实信息。修复后，最伤可读性的暗色按钮交互态、success 实底、输入边界与高对比深色分支均已回到 AA，字号、触控目标、Drawer 守卫、表格标签、移动导航焦点、按钮尺寸/圆角、loading 图标桥接、Regular 字体与筛选宽度也完成收口；剩余风险集中在**少量非文字边界**（次按钮 hover 边框、分页每页选择、dropzone 虚线）、**次级触控目标 36–42px**（主操作 44 已达标、最小值均 ≥28；QA A11Y-09 warning：分页下一页 40×40、checkbox 内框 14×14）与**大字/200% 缩放**。页面迁移与组件约束已完成（11 视图、0 lucide、0 scoped style、4/4 测试）；QA 终轮已验证视觉/键盘/axe 并生成 `03`/`04`，但保留 3 Medium / 7 Low，故 Overall 保持 **Good**。

### Critical

**无（原 2 项已关闭）。** 按同一 WCAG 脚本与当前 token 复算：

1. **原“暗色按钮交互态对比度不足” → 已修复。** 深色主按钮 `--button-primary-bg #286f5d` / hover `#2c7c68` / active `#225f50` 对 `#f6fffb` 为 **5.85 / 4.92 / 7.31:1**（原 hover 3.66）；深色危险 `#b2463f` / `#b84a43` / `#a53c36` 为 **5.47 / 5.12 / 6.36**（原 hover 4.37）；`--success-solid` 深色 `#26775a` 为 **5.33**（原 `--success #5fb88f` 2.36），浅色 `#237a55` 5.27；`--button-warning-*` 浅 4.94/6.06/6.99、深 6.06/6.99/8.27。`--accent #2f816c` 仅保留给图形/激活分页（4.60:1，其中激活页码仍通过 AA）。证据：`tokens.css:130-154,245-270`、`element.css:127-181`；数值见 §3.4。
2. **原“输入/选择/文本域边界低于 3:1” → 已修复。** 新增 `--control-border` 浅 `#858f89`（对白 **3.34**、对 canvas **3.02**、对次表面 3.13）/ 深 `#68766f`（对 surface **3.46**、对次表面 3.20、对 canvas 3.85）；`--input-border`、`--button-secondary-border`、checkbox 边框均已接入（`tokens.css:85,137,160,208,252,276`；`element.css:641`）；hover 浅 `#6c7771` 4.65 / 深 `#84928a` 5.07。证据与残留边界见 §3.4。

> **严重度说明**：首轮复审（23:55）记录的 `prefers-contrast: more` × 深色回归，已在 23:56 由 Lead 按 `prefers-color-scheme` 拆分修复并复算通过（深色三级文字 8.92、控件边界 5.07、`--line-strong` 5.64、`--line` 3.73；`--line-subtle` 2.55 仅装饰分隔），**不再列为 High/Critical**。当前无 Critical、无 High；下表为 3 项 Medium + 7 项 Low 残留与取舍。

### Improvements

| 级别 | 问题 | 证据 / 数值 | 建议 |
|---|---|---|---|
| **Medium** | **触屏 44×44 默认仍未全面达成（显著改善后残留；含 QA A11Y-09 warning）** | 主按钮 44、PID 卡片操作 44、标签点击区 40 达标；small 40、`.icon-button` 40、输入/选择 42、记录页/抽屉 `.row-action` 40、分页 38（记录/抽屉 40）、toast 关闭 36、checkbox 行 40；**工作台内联 `.row-action`（总览/计数 banner 重试、ADB/Telnet 拉取 PID）仍 30**。**QA 终轮 A11Y-09 warning**（非阻断）：`paginationNext` **40×40**、`checkboxInner` **14×14** < 44 推荐；主操作 44 合格，全部 ≥28 最小；26px toast 关闭已修。`accessibility.md › Mobility` 默认 44 / 最小 28；`buttons.md › Best practices` 44×44 | A11Y-09 归入本项并按“已记录的非阻断 warning”保留；后续可在 `pointer: coarse`/≤768 补 30px `.row-action` 到 40–44、把分页/small/checkbox 命中区提到 44，或书面接受 40 的折中；测试 390×844 的主操作、菜单、分页、toast 与行内动作 |
| **Medium** | **相关非文字边界残留（不在本轮 control-border 覆盖范围）** | 次按钮 hover/active 边框回落 `--line-strong`：浅 **1.52:1** / 深 **1.79:1**（`element.css:82,85`；静止已 3.34/3.46）；分页每页选择框 `--line`：浅 **1.26** / 深 **1.35**（`element.css:895`）；FileDropzone 虚线边界 ≈**1.74**（浅，次表面）/ **2.12**（深，`pages-records.css:248-250`）。WCAG 1.4.11 的 3:1 边界目标 | hover/active 边框改 `--control-border` 或更深（`--input-border-hover`）；分页选择框用 `--control-border`；dropzone 虚线接入 `--control-border`。均不影响默认静止态输入/选择/复选框（已达标） |
| **Medium** | **大字 / 200% 缩放未单独实现（保留取舍；QA 终轮未单列）** | `tokens.css` 用 px 字号（正文 14 / 数据 13 / 辅助 12），无应用内字号或 Dynamic Type；仅浏览器缩放。`typography.md › Ensuring legibility`：macOS 默认 13 pt / 最小 10 pt（≈13.3px），12–13px 换算仍低于原生最小；`Supporting Dynamic Type` 的布局自适应未实现 | 明确书面取舍（已在 §4.3/§8.7 记录）；**QA 终轮未单列 200% 缩放**，后续手动用浏览器 200% 检查标题、按钮、标签、表头、分页、弹层；如未来要求更高可读性，再把表单/弹层关键文本提到 14px 并提供 `rem`/`font-size` 偏好。**不宣称满足 Dynamic Type** |
| **Low** | **唯一 <12px 文本残留** | `pages-workbench.css:203-212` 的 `.login-brand__version` 仍用 `--text-2xs`（11px）；其余文本 ≥12px；`--text-2xs` token 仍为 11px | 改为 12px，或删除 `--text-2xs` 并在规范注明“登录品牌版本胶囊为装饰性 11px 例外”；`token 卫生` 中同步 |
| **Low** | **`tableLabel` 默认过于通用** | `RecordTable` 已支持 `tableLabel`（默认 `数据表格`），但 `web/views/*` 无一传 `table-label`；读屏听不到“分配记录表/授权码表”等上下文（原 `aria-label=emptyTitle` 问题已修） | 在 4 个记录页与批次抽屉传 `:table-label="'分配记录表'"` 等；`record-config` 的 `title` 可作默认来源 |
| **Low** | **Toast 自动消失缺暂停/固定（保留）** | 3.8s / 5.6s / 6.5s，悬停/聚焦不暂停（`useToast.ts` 未改）；`accessibility.md › Cognitive` 要求谨慎使用计时元素 | hover/focus 暂停计时、`duration` 可配、错误更久；关键错误同时落 inline（已有）；错误 6.5s + 手动关闭 + 可行动提示继续保留 |
| **Low** | **降透明未覆盖全部 blur 层** | `prefers-reduced-transparency: reduce` 仅覆盖 `.app-sidebar`/`.mobile-topbar`/`.toast-item`（`element.css:1132-1139`）；`.table-refreshing` 仍 `blur(10px)`（`components.css:1093-1094`），`.el-overlay` 仍 `blur(3px)`（`components.css:1351-1352`） | 把这两个选择器加入降透明媒体查询；影响面小，属收尾 |
| **Low** | **`el-alert` 关闭图标仍未桥接** | `el-button :loading` 已于 23:49 桥接 FA spinner（`element.css:291-304`）；`el-alert` 若 `closable` 仍用 EP 图标；当前视图已无 `el-alert` 使用 | 未来若使用 `el-alert`，先在 `element.css` 桥接其关闭图标；或在图标政策中明确豁免并禁止页面使用 |
| **Low** | **Token / 注释 / 清理** | 未消费 token：`--topbar-h`（60 vs 54）、`--ease-spring`、`--text-hero`、`--control-pad-x`、`--space-7..10`、`--shadow-inset`、`--ring-card`、`--z-dialog`；`--text-2xs` 仅登录版本胶囊低效使用（单独列于上）；深色 `--danger-hover #ec8983` 已不被按钮使用；`--ink-muted` 比 `--ink-tertiary` 更浅；`fontawesome.css` 头部注释仍写 “Solid/Regular”（实际仅 Solid @font-face）；`01` 已于 00:24 校订并与本文对齐；`web/styles/design-system.css` 与根目录 `.design-system-pretty.css` 已删除 | 清理未用 token / 注释；`--ink-muted` 重命名或明确“占位/弱化”；`fontawesome.css` 头部改 “Solid only”；无需再处理 `01` 与 legacy CSS（已对齐/已删） |
| **Low** | **指标区仍略偏“仪表盘”，`title` 提示不可键盘/触屏访问（保留）** | `OverviewView.vue:250` 的 `:title="metric.hint"` 只悬停可见；5 张等权 metric 卡是常见 dashboard 构图（未改） | 把 hint 并入可见一行说明或 `aria-label`；考虑将“授权请求”降为次级或与库存结构合并，让重心回到库存与计数（设计判断，不是 HIG 要求） |

### Craft notes

- **观点**：有，而且克制。Porcelain & Pine 的材质感来自低饱和暖灰纸面 + 瓷白表面 + 松墨色系，而不是堆叠装饰；账本表是唯一“签名”，其余元素安静配合。属于“有作者痕迹的安静工具”，不是可替换的模板。
- **字体**：系统字体仍是正确选择（`typography.md › Using system fonts`）；标题 700 + 紧字距、编码 mono、指标 tabular 数字形成三种节奏。**微字号执行已在 23:49 收敛**：原 10.5–11.5px 标签全部提升至 12px，正文 14 / 数据 13 / 辅助 12 的层级更干净；唯一残留是登录品牌版本胶囊 11px。HIG 点值与 Web px 的换算差异仍是取舍（§4.3），不因此否定当前改进。
- **结构编码信息**：序号连续跨页、`合并 N 次`、`历史`、批次统计三色、状态圆点 + 文字、§4 的 `tabular-nums` 都在承载真实信息；没有装饰性编号或假图表。库存结构条 + 图例 + 数字 + `role="img"` 汇总，是数据可视化克制使用的正面例子。
- **力度花在一处**：松墨色只出现在主按钮、激活导航、当前分页、链接与少量强调；风险色只用于真实风险。深色主按钮改用 `#286f5d` 后，比 `--accent #2f816c` 略沉，反而更像“墨”；`--accent` 留给当前/图形，层级关系更清楚。登录页的钥匙/盾牌/锁/数据库轨道是唯一的“品牌表演”，`aria-hidden` 且静态，作为进入后台前的一次性情绪是恰当的；后台页面没有重复这套装饰。
- **修辞与冗余**：页面头已趋于“标题 + 一句 meta”，没有旧版长篇欢迎语；卡片说明多数一行。仍可再删的一件配饰：若 eyebrow 只是重复导航分组，直接省略；Overview 的指标 `title` 提示既不可键盘触达又可被可见文案替代，建议移除/改写（“remove one accessory”）。
- **暗色**：Midnight Pine 不是机械反色，层次（canvas→surface→secondary→tertiary）与阴影都重新调过；第一轮修复把按钮 hover/active、success 实底与控件边界纳入验证，默认暗色现在是可交付的 AA 状态。**新教训**：`prefers-contrast: more` 首版把浅色覆盖也带进深色（三级文字一度 1.96），说明媒体查询必须按 `color-scheme` 成对验证；23:56 已拆分浅/深分支并通过复算（8.92 / 5.07 / 5.64 / 3.73）。默认态通过 ≠ 组合态通过，复测清单已保留该组合。
- **工艺收尾**：按钮 small/large 尺寸、warning 硬编码、drawer close 守卫、760/768 双断点、`aria-label=emptyTitle`、loading 图标混族、Regular 字体、筛选宽度覆盖、contrast-more 深色分支都已修复，是这轮最有感的工艺提升。剩余“最后一公里”：次按钮 hover 边框回落、分页每页选择边框、dropzone 虚线、11px 版本胶囊、通用 `tableLabel`、次级触控 36–42px（含 QA A11Y-09 warning：分页下一页 40×40、checkbox 内框 14×14）。`01` 已对齐、legacy CSS 已删除。

### What works

- **单一论点 + 可追溯 token**：`tokens.css` 是唯一原始值来源；语义命名（canvas/surface/ink/line/control-border/accent/soft/ink）一致；浅/深成对；**实底按钮与图形/soft 色解耦**（`--button-primary-*`、`--success-solid*`、`--button-warning-*`、`--button-danger-*`），既守住对比度，也不牺牲强调色的克制；`element.css` 用 `--el-*` 桥接而不是另起一套；`index.css` 顺序清晰。
- **核心与交互态对比扎实（23:49 复算）**：ink on canvas/surface 14.40/15.91（浅）、16.18/14.56（深）；secondary 7.18/8.92；tertiary 5.63/6.24；badge soft 组合 6.30–8.46；浅色主按钮 8.11；**深色主按钮 5.85/4.92/7.31、危险 5.47/5.12/6.36、success 5.27–5.33、warning 4.94+**；焦点环独立蓝且 5.26–8.79。原先的 4 个 Critical 数值均已修复。
- **控件边界可辨**：`--control-border` 浅 3.34 / 深 3.46，覆盖输入、选择、文本域、次按钮、checkbox；hover 4.65 / 5.07；对 canvas/次表面 ≥3.0；静止边界不再“靠猜”。
- **字号与触控收敛**：文本 <12px 字面量 0 处（除登录版本胶囊 11px）；small **32/10**、large **44/10** 与 `--control-h-sm`/圆角 10 对齐；移动端主按钮/PID 卡片 44、small 40、icon 40、输入选择 42、分页 38–40、row-action 40、checkbox 40、toast 关闭 36；**不再有 <28 最小值的触控控件**；loading spinner 已用 FA 桥接。
- **色不单独传意**：状态 badge 文字 + 圆点；审计动作文字；库存条图例+数字+`role=img`；已修改字段 `· 已修改` + warning 底；必填 `*`；焦点蓝与松墨选中可区分。
- **焦点与键盘基础设施**：skip link、`:focus-visible` 2px + 光晕、`main tabindex=-1`、`aria-current`、**移动导航 `inert` + Tab 焦点陷阱 + 回焦**、RecordFilters `/` 快捷键 + 可见弹层守卫、Esc/Enter 约定、`aria-expanded`/`aria-controls`、分页每页条数 `aria-label`；`tests/design-system.test.ts` 有回归守卫并 4/4 通过（23:54 / 00:01 / 00:28 复跑）。
- **反馈与状态体系**：StatePanel 五态 + 角色（error alert / loading aria-busy / skeleton）、Toast live region 动态 polite/assertive + 3 档时长 + action + close、`同步中` 保留旧数据、首次失败重试、后台失败 inline banner、skeleton 不闪空表；`prefers-reduced-motion` 与 `prefers-reduced-transparency` 均有响应（后者覆盖主浮层）。
- **配置驱动的记录渲染**：`record-config.ts` 一处定义列/筛选/表单/详情/导出/批次；RecordCell 16 渲染器；RecordTable 桌面表/移动卡片双形态、连续序号、选择镜像、`clearSelection`、**`tableLabel` + 768 统一断点**；移动端操作在卡片底部而非 hover；SchemaForm 的 `original` 对比 + 已修改 + 重置；Time 只经 `formatDateTime`。
- **危险动作治理**：ConfirmDialog 默认不点遮罩关闭、loading 禁关与禁 Esc、危险/警告 tone 与图标、取消在前确认在后；编辑/删除/解除绑定独立操作密码；删除快照与密码插槽由页面接入（QA 终轮已验证）；`AppDialog` 与 **`AppDrawer` 均实现 loading 守卫**。
- **图标单一来源**：本地 FA 7 Pro **Solid-only** 子集（280,800 B；Regular 已删，省约 350 KB）；`icons.ts` 100 语义名 / 83 glyph 全部在 CSS 中存在；AppIcon 默认 `aria-hidden`、label 才 `role=img`；Element caret/clear/eye/pagination/message/**loading spinner** 已桥接；`lucide-vue-next` 已移除，`web/` 下 lucide 引用 **0**；筛选下拉宽度守卫已修（`element.css:1071-1095`）。
- **新组件品质**：`FileDropzone` 支持键盘、拖拽、更换/移除、文件大小、`aria-label` 与 `.dropzone:focus-within` 可见环；`OverviewView` 有库存结构条、计数摘要、设备端点复制与 `aria-hidden` 装饰；`LoginView` 错误就地、聚焦首个无效字段、密码显隐 `aria-pressed`、安全 redirect（`web/utils/authRedirect.ts`）。
- **QA 终轮取证（2026-12-24 00:27）**：`artifacts/e2e-report.json` **11 suites / 79 cases 全 PASS，0 FAIL/SKIP/defects，1 非阻断 warning（A11Y-09：paginationNext 40×40、checkbox 内框 14×14；主操作 44、标签点击区 40 合格）**；`artifacts/screenshots/` **90 张**（desktop 39 / mobile 10 / states 41）；axe 5 页（login/overview/allocations/logs/import）**violations 0**（critical/serious/moderate/minor 全 0；incomplete 1/2/4/3/0 为未自动判定项）；浅/深色、reduced-motion、运行时切换、弹层几何、键盘/焦点陷阱/归还全部通过；终轮 build `dist` 00:19:37 / 00:19:39；迁移/归档/冻结接口见 `04`，逐项验收见 `03`。

### Platform notes

- **macOS / Safari**：系统字体 SF Pro/SF Mono 与字距按 Apple 光学尺寸；38px 控件 ≈28.5pt，高于 macOS 默认 28pt；移动端主按钮 44；`backdrop-filter` 需 `-webkit-` 前缀（已有）。原生菜单栏/窗口控制/右键菜单不存在（浏览器）；不模拟系统 chrome。Safari 的 `:focus-visible`、`inert`、`color-mix`、`prefers-contrast`/`prefers-reduced-transparency`、`text-size-adjust` 需在目标版本验证（建议以 Chromium 为主、Safari 抽查）。
- **Windows（主要部署）**：Segoe UI Variable/Cascadia Code + Microsoft YaHei UI；中文与拉丁字体度量、字重和行高与 macOS 不同，须在 Windows Chrome/Edge 100%/125%/150% 缩放下看标题换行、表头、筛选和按钮；`backdrop-filter` 在 Chromium 正常；`prefers-contrast: more` 可映射到 Windows 高对比设置，**必须与深色一起测**（23:56 已补深色分支并通过复算：三级文字 8.92、控件边界 5.07、`--line-strong` 5.64、`--line` 3.73；`--line-subtle` 2.55 仅装饰）；`title` tooltip 外观由系统决定。IE/旧 Edge 不支持，非目标。
- **移动（iOS Safari / Android Chrome）**：≤1024 抽屉导航（焦点陷阱 + 背景 inert）、≤768 卡片、≤480 单列；无 hover，所有 `title` 信息必须有详情/可见替代；输入框需防软键盘遮挡（弹窗 `align-center` + overlay 可滚动；需实测 390×844 编辑/密码确认）；主操作 44、次级 36–40（仍低于 44 默认，见 §8.3）；`env(safe-area-inset-bottom)` 仅抽屉 footer 使用，Toast 也用 calc，需真机确认。
- **Web / 跨平台边界**：没有 Dynamic Type、VoiceOver rotor、触觉反馈；对应以浏览器缩放、ARIA、`prefers-reduced-motion`、视觉/文本反馈替代；`prefers-contrast: more` 浅/深分支与 `prefers-reduced-transparency: reduce` 已实现（降透明未覆盖 `.table-refreshing`/`.el-overlay`）；`forced-colors` 未专门验证；不宣称满足原生 macOS 字号最小值（转换见 §4.3）。
- **证据对接（QA 终轮已完成，2026-12-24 00:27）**：`artifacts/e2e-report.json` **79/79 PASS、0 FAIL/SKIP、0 defects、1 warning（A11Y-09）**；`artifacts/screenshots/` **90 张**（39/10/41）；`artifacts/a11y/` 5 页 **violations 0**（incomplete 1/2/4/3/0）。覆盖 1440×1000 与 390×844、浅/深色、reduced-motion、运行时切换、弹层几何、键盘全链路（含移动导航 Tab 循环/回焦/归还）与 axe。**未在终轮单列**：`prefers-contrast: more`（浅+深）、`prefers-reduced-transparency`、200% 缩放、真机软键盘与完整读屏（VoiceOver/NVDA）；后续变更仍需复跑相关套件并补这些人工项。**不再存在“未做截图/E2E/axe 验收”的空白**；迁移/归档/冻结接口详见 `04`，逐项确认见 `03`。

### 复审记录（含 QA 终轮验收）

| 日期 | 触发 | 结论 / 证据 | 复审人 |
|---|---|---|---|
| 2026-12-23 23:45 | 初稿（代码 + token 快照） | **Critical 2 项、High 3 项、Medium 7 项、Low 6 项**；11 视图迁移收口、`tests/design-system.test.ts` 4/4 通过；对比度/无障碍修正与截图/axe 验收待后继 | docs-design |
| 2026-12-23 23:55–23:59 | **复审：Lead 第一轮修复后**（tokens/components/element/pages/RecordTable/AppLayout/AppDrawer/字体/命名/断点等；含 23:56 的 `prefers-contrast` 浅/深拆分与 23:57–23:58 页面收尾） | **Critical 0（2 项关闭）；High 0（23:55 记录的 contrast-more × 深色已在 23:56 修复并复算通过：8.92 / 5.07 / 5.64 / 3.73）；Medium 3；Low 7**。已验证：深色按钮 5.85/4.92/7.31、危险 5.47/5.12/6.36、success 5.27–5.33、warning 4.94+；control-border 3.34/3.46；文本 <12px 字面量 0（仅登录版本胶囊 11px）；small 32/10、large 44/10；移动 44/40/…；`prefers-contrast`/`reduced-transparency`、Drawer 守卫、`tableLabel`、移动 `inert`+Tab 陷阱、命名统一、768、Regular 移除、FA loading 桥接、筛选宽度守卫；`tests/design-system.test.ts` 4/4 通过（23:54）；当时 QA 截图/axe 尚未完成 | docs-design |
| **2026-12-24 00:27** | **QA 终轮验收完成**（build 00:19:37/00:19:39；`artifacts/e2e-report.json`、`artifacts/screenshots/`、`artifacts/a11y/`；`03`、`04` 生成） | **QA 终轮：11 suites / 79 cases，79 PASS、0 FAIL/SKIP、0 defects、1 非阻断 warning（A11Y-09：paginationNext 40×40、checkboxInner 14×14；主操作 44、标签点击区 40）**；90 张截图（desktop 39 / mobile 10 / states 41）；axe 5 页 **violations 0**（critical/serious/moderate/minor 全 0；incomplete 1/2/4/3/0 未自动判定，非违规）；浅/深色、reduced-motion、运行时切换、弹层几何、键盘/陷阱/归还全通过。**Overall rating 保持 Good（Medium 3 / Low 7 保留，不升 Excellent）**；A11Y-09 归入移动触控 Medium；legacy CSS 已删、`01` 已校订对齐；高对比/降透明/200% 缩放/完整读屏仍为未单列的人工项。 | QA 执行；docs-design 复核归档 |
| **2026-12-24 00:45–00:55** | **交付后用户反馈**：部分输入框有底部描述时左右输入框不对齐（ADB/Telnet/Import/库存弹窗等） | 根因：`.field-stack` 使用 Grid 自动行 + 父级 stretch；修复：`.field-stack` 改 flex column、`.form-grid`/`.import-fields` `align-items:start`（全局样式层，无页面特例）。真实 Chrome 1848×918 **13/13** 几何断言通过（top/height delta=0，含单侧 hint 与 host error 场景），5 张截图 `artifacts/form-alignment/`；`design-system.test.ts` 5/5、`yarn test` 19/93、`yarn build`/`typecheck` 通过；`04` §4.4 / D-15。全量 E2E 79/79 对应修复前 00:19 交付构建（未重跑）；真实库自动迁移且操作员新增 2 条计数审计（旧数据保留）。**Medium/Low 项数不变；Overall 保持 Good**。附录 B 的 CSS/测试哈希对应 00:27 快照，此次补充后以最新文件为准。 | Lead |

---

## 12. 变更与扩展指南

### 12.1 新增一个页面

1. **路由**：`web/router.ts` 的 AppLayout `children` 中加懒加载路由（`() => import('./views/XxxView.vue')`）与 `meta: { title, permission }`；不要改 `/login` 公共路由与 404 兜底顺序。
2. **导航**：`web/navigation.ts` 在对应分组（`工作台`/`分发`/`记录`）加入 `{ path, label, icon, permission }`；`icon` 必须来自 `APP_ICONS`；`label` 与 `meta.title` 要么一致，要么按 §2.5 的双轨术语表固定。
3. **页面骨架**：`PageHeader`（唯一 `h1` + 至多一行 meta + 右侧动作）→ `ContentCard`（工具栏 + 内容）→ `StatePanel`（空/错/载）→ `AppPagination`；列表用 `RecordTable`；弹层用 `AppDialog`/`ConfirmDialog`/`AppDrawer`；提示用 `toast`；禁止 `ElMessage`/`ElMessageBox`/`window.confirm`。
4. **数据**：视图只调用 `web/api/*` 适配器（禁 `fetch`/`/api/` 字面量）；错误经 `errorMessage`/`errorDetails` 归一；401 交给全局 `auth:expired`；时间只经 `web/utils/time.ts`。
5. **样式**：页面样式追加到 `web/styles/pages-records.css` / `pages-workbench.css` / `pages-writers.css`（按领域），共享模式放 `pages-common.css`；组件复用 `components.css`；**不写 `<style scoped>`、不写静态内联视觉样式**；只用语义 token。
6. **交互**：列表页遵循 §7.1 状态机（skeleton / 空 / 错 / 重试 / 后台刷新保留旧数据 / 请求序号 / 筛选回第 1 页 / URL 状态）；表单遵循 §7.2（校验、脏检查、loading 防重、错误就近）；不可逆动作走 `ConfirmDialog` + 原因/恢复说明。
7. **可访问性**：PageHeader 唯一 h1；icon-only 按钮 `aria-label`（指针加 `title`）；表单 `<label>`；状态不只靠颜色；键盘走查（Tab/Esc/Enter/`/`）；浅/深色 + reduced-motion + 390px + 200% 缩放自测。
8. **验证**：`yarn typecheck`；`yarn test`（至少 `tests/design-system.test.ts` 与相关单测）；`yarn build:web`；提交 QA 做截图/E2E/axe；更新 `01` 页面清单与本文如涉及新 token/组件/规则。

### 12.2 新增字段、列、筛选、表单

**单一事实来源**：`shared/record-config.ts`。分配记录、授权码、操作记录/批次的列、筛选、表单、详情、导出、批次明细都由它定义；`GET /api/admin/record-schema` 返回同一份，导出服务和前端渲染共用。

| 改动目标 | 只改哪里 | 是否改渲染器 |
|---|---|---|
| 表格新增/重排/改标签列 | `RECORD_RESOURCES[key].columns`（`key/label/renderer/width/minWidth/align/sortable/hideOnMobile`） | 复用现有 `renderer` 则**否** |
| 新增一个按现有格式展示的字段 | 上述 `columns` + `detailFields` + `exportFields`（若需导出）；表单字段加 `formFields` | 否 |
| 用新的展示形式（如新的复合单元格） | `RECORD_RENDERERS` + `FieldDef.renderer` + `RecordCell.vue` 模板分支（+ `hideOnMobile`/宽字段规则） | **是** |
| 新增筛选项（搜索/选择/多选） | `filters`（`key/label/kind/placeholder/options` 或 `optionsSource/width`）；页面 `options` 通过 API 适配层加载 | 否（除非新 `optionsSource` 或新 kind） |
| 新增/调整表单字段 | `formFields`（`kind`, `required`, `placeholder`, `maxLength`, `rows`, `help`, `span`, `options`）；`text/textarea/json/select/number` 直接复用 `SchemaForm` | 新 `kind` 才改 `SchemaForm.vue` |
| 新增审计动作/改标签与色 | `AUDIT_ACTIONS`（`key/label/tone/filterable`） | 否（tone 用现有 5 类）；新 tone 才加 badge |
| 新增导入结果/批次状态 | `IMPORT_BATCH_STATUS_LABELS` / `IMPORT_BATCH_OUTCOME_LABELS` + `RecordCell` 的 `*Meta` 映射 | 仅新状态 |
| 新增批次摘要/明细字段 | `batchDetailFields` / `batchRowColumns` / `batchRowFilters`（`logs` 资源） | 复用 renderer 则否 |
| 新增导出列/格式 | `exportFields` + 必要时 `ExportFormat` 与 `server/services/excel-service.ts` 映射 | 新格式才改 |
| 调整页码范围/默认排序/空态文案 | `pageSizes` / `defaultSort` / `emptyText` / `searchPlaceholder` / `sequenceWidth` | 否 |

**示例：给“分配记录”加一列“备注”**（仅配置，假设复用 `text`）：

```ts
// shared/record-config.ts → allocationResource
columns: [
  // ...
  { key: 'pid', label: 'PID', renderer: 'pid', minWidth: 184, sortable: true },
  { key: 'remark', label: '备注', renderer: 'text', minWidth: 160, hideOnMobile: true },
],
detailFields: [ /* ... */ { key: 'remark', label: '备注', renderer: 'text', path: 'remark' } ],
exportFields: [ /* ... */ { key: 'remark', label: '备注', path: 'remark' } ],
```

**示例：新增渲染器**（必须同时改三处）：`RECORD_RENDERERS` 增加 `'statusPill'` → `RecordCell.vue` 增 `<template v-else-if="renderer === 'statusPill'">…` 分支（样式进 `components.css`，只用 token）→ 在 `tests/record-config.test.ts` 覆盖该 renderer 的合法值。表头/空态/移动卡片自动复用，无需改 `RecordTable.vue`。

**边界**：`record-config.ts` 不应包含 DOM、样式、API 调用或逐页业务分支；列宽/标签属展示元数据，可放配置；复杂的条件可见性、权限与动作逻辑留在视图（或后续独立配置键），不要塞进 `FieldDef` 的临时字段。

### 12.3 新增状态色 / 徽标 tone 的流程

1. 先判断是否真的需要新语义；优先复用 success / warning / danger / info / neutral / accent。**颜色不是装饰**（`color.md › Best practices`）。
2. 在 `tokens.css` 的 Light 与 Dark 区块成对新增：`--foo`（实色/边）、`--foo-soft`（浅底或深色半透明）、`--foo-ink`（软底上的文字）；如用于按钮，再加 `--button-foo-bg/hover/active/ink`。
3. 在 `components.css` 增加 `.badge--foo`（以及必要的 `state-panel`/`inline-banner` 变体）；若只是既有 6 种 tone，不要新增类。
4. 在 `RecordCell.vue` / `AUDIT_ACTIONS` 的映射里使用该 tone；徽标必须含**文字**（+ 可选圆点），不单靠颜色。
5. 按 §3.4 用 Node 实算：文字组合 ≥4.5:1（大字/粗体 ≥3:1）、非文字边界 ≥3:1、hover/active/disabled 也检查；Dark soft 需先按 `--surface` 合成。
6. 更新本文 §3 表、§3.4 对比度表、`01` 摘要（如它列了该色），并确认 `tests/design-system.test.ts` 通过。

**禁止**：在页面/组件里直接写十六进制色；只加 Light 不加 Dark；用 `color-mix` 掩盖低对比；让新色只出现在一个页面（应进 token 与规范）。

### 12.4 样式归属与禁止事项

| 文件 | 职责 | 谁可以写 |
|---|---|---|
| `web/styles/tokens.css` | 唯一原始视觉值来源（颜色/字号/间距/圆角/阴影/动效/布局/层级）；浅/深 + reduced-motion | 设计系统变更（需对比度复核） |
| `web/styles/base.css` | reset、文档排版、选区、`:focus-visible`、skip link、sr-only、滚动条、全局 reduced-motion | 设计系统变更 |
| `web/styles/fontawesome.css` + `web/assets/fontawesome/` | FA 子集与字体 | 仅新增图标时 |
| `web/styles/components.css` | 壳、PageHeader、ContentCard、按钮辅助、badge、record table/card、StatePanel、inline banner、弹窗/抽屉、Toast、RecordDetail | 共享组件变更 |
| `web/styles/element.css` | Element Plus `--el-*` 映射、按钮/输入/选择/表格/分页/弹层覆盖、FA 内部图标桥接 | 设计系统/Element 升级时 |
| `web/styles/pages-common.css` | 跨页面共享的页面级小模式（`.field-error`、`.field-changed`、`.dialog-*`、`.detail-*`、`.empty-inline`、`.not-found-card`） | 页面级公共模式 |
| `web/styles/pages-records.css` / `pages-workbench.css` / `pages-writers.css` | 各领域页面布局（导入/记录/登录/总览/PID/计数/ADB/Telnet） | 对应页面 |
| `web/components/*.vue` | 组件模板/交互；**无 `<style>`** | 共享组件 |
| `web/views/*.vue` | 页面模板/状态/交互；**无 `<style>`** | 对应页面 |
| `web/styles/design-system.css`（旧蓝灰视觉） | 已于交付前删除（`index.css` 从未引用；旧 232px 侧栏 / Inter / `#16324a` 体系不再存在） | 后续如需旧样式请查 Git 历史，不要恢复为并行视觉体系 |

**硬性禁止**（`tests/design-system.test.ts` 与 `../../.agents/frontend.md`）：

- 页面/组件内 `<style scoped>` 或 `<style>`；静态内联视觉样式（`style="color:…"` 等）；动态数据样式（如进度条宽度 `:style="{ width }"`）例外。
- 原始色值/字号/圆角/阴影写在 token 之外（除明确的现存例外：`element.css` warning 按钮、`--button-danger-ink` 等——应逐步收拢）。
- 引入 Lucide、`@element-plus/icons-vue`、heroicons、iconify 或任何第二个图标库；在 `icons.ts` 外写 `fa-*`。
- 页面直接 `fetch` / 拼 `/api/...`；页面 `ElMessage`/`ElMessageBox`；用 `window.confirm`/`alert`。
- 新页面使用原生 `<table>` 手写样式（除 Element 内部）；新列表不显示序号；用 hover 隐藏关键动作；用纯颜色传达状态。
- 修改 `--el-*` 以外的 Element 内部深层类名来“打补丁”（优先通过 `element.css` 的变量/桥接维护；确需覆盖时集中在 `element.css` 并写注释）。

### 12.5 提交前复核（设计与对比度）

1. `git diff` 审阅：是否只改必要文件；是否引入新色/新字号/新间距而未进 token；是否残留旧库/旧样式引用；是否引入新 `style`/`<style>`。
2. 对比度：对新增/改动的色彩组合用 WCAG 公式实算（下图为复核脚本核心；本次审计脚本为临时脚本，未提交仓库）：

```js
// 线性化 sRGB 后求相对亮度，对比度保留两位小数
const lin = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 };
const lum = hex => { const c = [0, 2, 4].map(i => parseInt(hex.slice(1 + i, 3 + i), 16));
  return 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]) };
const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) };
// 例：ratio('#f6fffb', '#286f5d') === 5.85；ratio('#f6fffb', '#2c7c68') === 4.92；
//     ratio('#f6fffb', '#2f816c') === 4.60（激活分页）；ratio('#858f89', '#ffffff') === 3.34（控件边界）
```

   深色半透明 soft 色先按所在 `--surface` 合成（如 `rgba(81,167,143,.16)` over `#18211d` → `#21362f`），再计算；不要把半透明 token 直接当不透明比较。**组合态**：改 `prefers-contrast` / `prefers-reduced-transparency` / 暗色时，必须按 `color-scheme` 分别模拟（如 `dark + more`）——23:49 首版只测浅色 high-contrast，导致深色被浅色值覆盖（1.96:1），23:56 才修复。
3. 视觉走查：浅/深色、1440×1000 与 390×844、reduced-motion、`prefers-contrast: more`（浅 + 深）、`prefers-reduced-transparency`、200% 缩放；重点看表头/按钮/弹窗/空态/Toast/分页/表单错误、hover/active 边框。
4. 键盘走查：见 §8.7；QA 终轮已跑 `tests/e2e` 与 axe（`artifacts/e2e-report.json`、`artifacts/a11y/`），后续变更需复跑相关套件。
5. 文档：若变更触发新 token / 新组件 / 新交互 / 新例外，更新本文件对应章节与附录 B 快照；`01` 摘要若引用相关数字，需同步校正（见 §3.4 口径提示）。

### 12.6 规范维护

- **基线**：以 `tokens.css`、`base.css`、`components.css`、`element.css`、`pages-*.css`、`components/*.vue`、`AppLayout.vue`、`record-config.ts` 的当前内容为准；与本稿不一致时先核实代码/测试，再更新本稿，不要凭旧截图改规范。
- **变更记录**：2026-12-23 初稿 → 23:55–23:59 修复复审 → **2026-12-24 00:27 QA 终轮验证并追加复审记录**（79/79、90 截图、axe 5 页 violations 0；Medium 3 / Low 7 保留，Overall 保持 Good）。后续变更仍应在 §11 复审记录追加日期/结论/证据，不要把未验证的截图结论写进正文。
- **责任**：设计系统变更（tokens/组件/桥接/图标）由设计规范负责人复核；页面只消费，不各自发明；新特例必须在本稿登记原因、位置与移除条件。

---

## 附录 A：已打开的 HIG 参考文件

> 技能目录：`C:\Users\Ricken\.dsh\skills\apple-design-skill`。以下 12 个参考文件均**实际打开阅读**后才引用；`SKILL.md` 的八项原则表亦来自已加载的技能正文。未打开的文件（如 `modality.md`、`alerts.md`、`dark-mode.md`、`motion.md`、`icons.md`、`undo-and-redo.md`）**不作为 HIG 引文**；相应规则在正文中标注「设计判断/取舍」。

| 文件（相对技能目录） | 打开的章节 | 本稿用途 |
|---|---|---|
| `references/hig/accessibility.md` | Vision、Hearing、Mobility、Speech、Cognitive | 对比度表与 4.5/3 阈值、非颜色编码、44/28 触控尺寸、键盘、减少动态、时间盒反馈 |
| `references/hig/layout.md` | Visual hierarchy、Adaptability、Size classes、Guides and safe areas、Platform considerations › Desktop | 信息顺序、分组/渐进披露、按可用宽度适配、桌面底部不放关键内容（Web 对应底栏/粘性元素设计判断） |
| `references/hig/typography.md` | Ensuring legibility、Conveying hierarchy、Using system fonts、Supporting Dynamic Type、Specifications（macOS built-in text styles、Tracking values） | 字号默认/最小、避免细字重、系统字体栈、字号层级、大字号与截断 |
| `references/hig/color.md` | Best practices、Inclusive color、System colors、Liquid Glass color（仅取克制用色原则）、Desktop › App accent colors | 语义色、一色一义、浅/深与高对比、不靠颜色、accent 克制、禁止硬编码系统色 |
| `references/hig/buttons.md` | Best practices、Style、Content、Role、Platform considerations › Mobile（loading） | 按钮层级、主/破坏性角色、loading、hit region、press state、动词标签 |
| `references/hig/lists-and-tables.md` | Best practices、Content、Platform considerations › Mobile、Desktop | 表格可扫描文本、列头、排序、截断可读性、选择反馈 |
| `references/hig/feedback.md` | Best practices | 反馈可访问、重要确认、不可逆警告、命令失败说明 |
| `references/hig/loading.md` | Best practices、Showing progress | 尽快显示内容/骨架、后台加载不阻塞、明确进度/不确定进度 |
| `references/hig/writing.md` | Getting started、Best practices | 语气、简洁、动作导向、一致命名、错误/空态/字段提示 |
| `references/hig/designing-for-macos.md` | 全文（Display/Ergonomics/Inputs/App interactions、Best practices） | 桌面信息密度、大屏、输入方式、键盘快捷键；同时记录 Web 浏览器边界 |
| `references/hig/entering-data.md` | Best practices、Platform considerations › Desktop (macOS) | 少让人输入、标签与提示、不预填密码、动态校验、拖拽/粘贴、截断字段展开 |
| `references/cross-platform.md` | Vocabulary、Conventions to check（Desktop/Mobile） | 语义色→CSS 变量、size classes→媒体查询、VoiceOver→ARIA、系统图标族；Web 与原生约定的不适用项 |
| `SKILL.md`（技能正文，非 references） | Apple's design principles、Review process（Lens 1–5 / Step 4 格式） | 八项原则映射；设计审查结构与严重度定义 |

**未覆盖 / 不冒称 HIG 的部分**：模态/弹窗关闭策略、Toast 时长与条数、断点具体像素、焦点环颜色、4px/8px 节奏、阴影/圆角值、图标为 FontAwesome 而非 SF Symbols、系统字体不打包、桌面 38px / 移动 44–40px 的密度取舍等，均为**设计判断或产品取舍**；正文已标注。`color.md` 的 Liquid Glass 仅取“颜色克制用于状态/主操作”的原则，本项目**不使用**玻璃材质或 Liquid Glass 形态（浅层 `backdrop-filter` 仅用于侧栏/顶栏/Toast/遮罩等功能浮层，属 Web 取舍；`prefers-reduced-transparency` 与 `prefers-contrast: more` 下主浮层去模糊并改实底）。

---

## 附录 B：文件地图与审查快照

**终稿快照**：**2026-12-24 00:27（Asia/Shanghai）**（初稿 23:45 → Lead 修复 23:48–23:58 → 代码复审 23:55–23:59 → QA 终轮 build 00:19:37/00:19:39、报告 00:26:57 → 00:27 归档）。QA 驱动的收尾（00:05–00:15：`RecordFilters` 可见遮罩守卫、`AppPagination` 每页条数 `aria-label`、`AppLayout` 路由/焦点加固、`LoginView` 安全 redirect、`ImportView`、fontawesome 子集）已纳入本表；`tests/design-system.test.ts` 00:28 实跑 **4/4 通过**；`03`/`04` 00:28 生成/更新。QA 终轮产物：`artifacts/e2e-report.json`（79/79 PASS、0 FAIL/SKIP、0 defects、1 非阻断 warning A11Y-09）、`artifacts/screenshots/`（90 张：desktop 39 / mobile 10 / states 41）、`artifacts/a11y/`（5 页 violations 0）。以下 SHA-256 前 10 位取自终稿快照；`web/styles/design-system.css` 与根目录 `.design-system-pretty.css` 已删除。

| 文件 | SHA-256（前 10） | 说明 |
|---|---|---|
| `web/styles/tokens.css` | BAEE42E2C2 | Tokens（9,860 B；按钮实底 token、`--control-border`、`--success-solid*` 等） |
| `web/styles/base.css` | 3E007F3882 | reset、focus、skip link、reduced-motion |
| `web/styles/components.css` | 81019DC41D | 壳与共享组件样式（37,575 B；字号 12px 化、移动行操作 40px、Toast 关闭 36px） |
| `web/styles/element.css` | 8787BC118A | Element Plus 桥接（30,133 B；按钮尺寸/loading 桥接/移动 44–40/高对比浅深分支/降透明/筛选宽度守卫） |
| `web/styles/pages-common.css` | 81E96160A7 | 公共页面模式（2,742 B） |
| `web/styles/pages-records.css` | 03B1D63AF8 | 导入/记录/批次抽屉页面样式（19,646 B；dropzone、移动 targets） |
| `web/styles/pages-workbench.css` | 6FE4E3BF78 | 登录/总览/PID/计数页面样式（41,360 B） |
| `web/styles/pages-writers.css` | F62E64BAA0 | ADB/Telnet 页面样式（16,191 B） |
| `web/components/RecordTable.vue` | FEEA26BCCB | 配置驱动表格/卡片；`tableLabel`、768 断点、选择列 40 |
| `web/components/RecordCell.vue` | 8AE252D886 | 16 渲染器 |
| `web/components/RecordFilters.vue` | 63CF4FD853 | 筛选/`/` 快捷键/可见遮罩守卫（00:05；5,165 B） |
| `web/components/FileDropzone.vue` | A55F16929A | 重写后的拖拽/键盘上传（3,855 B） |
| `web/components/BatchDetailDrawer.vue` | CD1ED816EB | 批次明细抽屉（17,604 B） |
| `web/components/AppDrawer.vue` | 07CF566494 | `close()` 加载守卫（23:48） |
| `web/components/AppPagination.vue` | 829035C66B | 每页条数 select `aria-label`（00:05；1,809 B） |
| `web/layouts/AppLayout.vue` | 3B55228A03 | AppShell/导航/抽屉焦点 + `mainInert` + Tab 陷阱 + 安全 redirect（00:06；7,189 B） |
| `web/navigation.ts` | B225A8B3EB | 导航命名统一（授权码管理 / ADB 授权写入 / Telnet 授权写入） |
| `web/components/icons.ts` | B5C0A168D5 | 100 语义名 / 83 glyph |
| `web/styles/fontawesome.css` | 77ED2FB142 | FA 7.3.1 **Solid-only** 子集（00:12；27,139 B；仅 `@font-face` 900；头部注释仍写 Solid/Regular，见 §11 Low） |
| `web/assets/fontawesome/fa-solid-900.woff2` | EAAF4A8D23 | 唯一字体资产（280,800 B；Regular 已删） |
| `web/views/ImportView.vue` | 1D3AE6B5FE | 批量导入页面（00:15；22,870 B） |
| `web/views/LoginView.vue` | 2AE406A885 | 登录页面（00:06；8,474 B；安全 redirect） |
| `package.json` | 3346B75502 | 已移除 `lucide-vue-next`（23:37 起） |
| `tests/design-system.test.ts` | 0FF234422A | 约束测试（00:05；4,748 B；00:28 实跑 4/4） |
| `01-规范与改造清单.md` | 018C3D41DE | 00:24 校订对齐（56,169 B：18 别名、≤768、`--control-border`、深色按钮 token） |
| `03-验收清单.md` | DA26BF0DC3 | 00:28 生成/更新（19,417 B） |
| `04-使用测试报告.md` | 073ED58C45 | 00:28 生成/更新（28,862 B；真实旧库迁移/归档聚合/冻结接口） |

**代码地图**

| 层 | 文件 |
|---|---|
| Tokens/基础/组件/桥接/页面样式 | `web/styles/tokens.css`、`base.css`、`components.css`、`element.css`、`pages-common.css`、`pages-records.css`、`pages-workbench.css`、`pages-writers.css`；`index.css` 为唯一入口（顺序：tokens → fontawesome → base → components → element → pages-common → pages-workbench → pages-records → pages-writers） |
| 壳与导航 | `web/layouts/AppLayout.vue`、`web/navigation.ts`、`web/router.ts`、`web/main.ts`、`web/App.vue` |
| 共享组件 | `AppIcon`、`PageHeader`、`ContentCard`、`StatePanel`、`RecordTable`、`RecordCell`、`RecordFilters`、`RecordDetail`、`SchemaForm`、`AppDialog`、`ConfirmDialog`、`AppDrawer`、`ToastHost`、`AppPagination`、`FileDropzone`、`BatchDetailDrawer` |
| 交互基础 | `web/composables/useAutoRefresh.ts`、`useToast.ts`、`useMediaQuery.ts`；`web/utils/mergeRecords.ts`、`web/utils/time.ts`；`web/api/*` 领域适配器 |
| 配置/契约 | `shared/record-config.ts`（字段/筛选/表单/详情/导出/渲染器/审计动作）；`shared/contracts.ts` |
| 图标 | `web/components/icons.ts`、`web/components/AppIcon.vue`、`web/styles/fontawesome.css`、`web/assets/fontawesome/*.woff2` |
| 约束/证据 | `tests/design-system.test.ts`、`tests/e2e/*`、`artifacts/*`；`01`–`04` |

**证据边界声明**：本稿是设计规范与代码级审查 + QA 终轮验收摘要（初稿 23:45；复审 23:55–23:59；终稿 2026-12-24 00:27）。截图/E2E/axe 取证已完成：`artifacts/e2e-report.json` **79/79 PASS、0 FAIL/SKIP、0 defects、1 非阻断 warning（A11Y-09）**；`artifacts/screenshots/` **90 张**（desktop 39 / mobile 10 / states 41）；`artifacts/a11y/` 5 页 **violations 0**（critical/serious/moderate/minor 全 0；incomplete 1/2/4/3/0 为 axe 未自动判定项，非违规）。真实旧库副本迁移、归档聚合、冻结接口见 `04`，逐项确认见 `03`；本稿不替代这些报告。**未在终轮单列**：`prefers-contrast: more`（浅/深）、`prefers-reduced-transparency`、200% 缩放、完整读屏（VoiceOver/NVDA）与灰度/色盲模拟——仍建议人工/后续复核。若交付后代码继续变更，以新代码与新报告为准并由 Lead 决定是否再次复审。
