<div align="center">
  <img src="public/sie-agent-icon-v2.png" width="120" height="120" alt="SIE Agent" />
  <h1>SIE-Agent</h1>
  <p><strong>从论文中提取信息，回到原文核对证据。</strong></p>
  <p>Scientific information extraction with traceable evidence.</p>
</div>

SIE-Agent 是本地科研文献信息提取工作台。选择文献、定义提取列，再通过用户选择的模型和文档解析服务提取、复核并导出带来源的结果。原文、任务状态、人工修订和工作区数据保存在本机。

模型输出、来源关联和图片坐标估算仍需人工核对。使用外部模型或 MinerU 云服务时，相应文献内容会发送给所选服务。

## Windows 客户端

从项目的 Release 下载 Windows x64 安装包 `SIE-Agent-Setup-<版本>-x64.exe`，按向导选择安装位置；或者下载 `SIE-Agent-Portable-<版本>-x64.zip`，解压到可写目录后运行 `SIE-Agent.exe`。便携版根目录中的 `portable.flag` 启用便携模式，程序在同级 `portable-data/` 保存配置与默认工作区。请保留此文件。两种版本均无需预装 Node.js 或 Python。

首次启动引导可帮助设置 API 和工作区。安装版默认在 `%APPDATA%\SIE-Agent` 保存全局配置和默认工作区；卸载安装包不会删除应用数据。

## API 配置

在侧栏 **API 配置** 中自行添加、测试并选择模型连接及 MinerU 连接。模型支持五种协议：OpenAI Chat Completions 兼容接口、OpenAI Responses、Anthropic Messages、Google Gemini 原生 API 和 Azure OpenAI Responses。填写服务的基础地址、模型 ID 和 API Key；Azure 还可指定部署名称和 API 版本。根据模型能力设置工具调用、图片输入等选项。PDF 解析支持 MinerU 云 API 或自建服务；TXT、MD、CSV、XLSX 和 DOCX 可使用本地适配器。

连接由用户在应用中配置，模型和 MinerU 的端点或密钥不会从环境变量回退或自动导入。测试连接可能调用服务并产生费用。切换连接影响后续任务，已排队任务保留提交时的配置。

Windows 桌面客户端使用 Electron `safeStorage`（Windows DPAPI）保护本机主密钥，并使用该密钥加密全局连接凭据。若系统加密不可用，界面会显示本地文件存储，凭据以明文保存在本地；更换 Windows 账户或系统后 DPAPI 密钥可能无法解密，需要重新填写凭据。开发者 Web 模式没有桌面系统密钥保护，凭据存放在本地配置文件中。

## 数据、工作区与备份

工作区存放数据库、原始文献、提取结果、复核记录和模板。客户端支持创建、关联、切换和重命名多个工作区，并可选择自定义目录；迁移功能会复制并校验数据库及资料后更新路径，原目录保留。移动便携目录或更换机器后，若已有工作区路径发生变化，可在客户端重新关联对应目录。

使用客户端的工作区备份功能生成一致性快照 `.sie-backup.zip`，再通过恢复功能导入。备份不包含全局 API 密钥；恢复后请单独配置服务连接。请将备份与原始数据保存在可靠位置。

## 记忆、模板与溯源

可控记忆面板允许人工查看和管理提取规则、项目技能与提示词；任务之间保持隔离，用户决定哪些内容生效。工作区模板库可以跨任务复用字段和规则，支持 JSON 导入与导出。运行记录保留当次使用的配置和规范，Excel 导出包含来源、复核和运行溯源信息，便于回到原文核对。

## 开发与测试

开发者 Web 模式需要 Node.js >= 22.19。发布检查和重新生成示例的开发脚本另需 Python >= 3.10。

```bash
git clone https://github.com/Felix5207/SIE-Agent.git
cd SIE-Agent
npm ci
npm run build
npm start
```

打开 <http://127.0.0.1:3210>；开发模式使用 `npm run dev`。Web 服务默认只监听本机，面向单用户使用，不应直接暴露到公网。可设置的开发服务器参数见 [.env.example](.env.example)，应用不会自动读取 `.env`。

```bash
npm test                    # 使用临时目录和模拟 API，无需真实密钥或 Python
npm run build
npm run check:publication   # 需要 python3
npm run desktop:dev         # Electron 开发模式
npm run desktop:pack:win    # 在 Windows 构建 x64 安装包与便携 ZIP，输出到 release/
```

公开示例由程序生成，不含真实论文、真实实验结果或预配置凭据；示例数值仅用于演示。可使用 `python3 scripts/generate-examples.py` 重新生成示例（需先安装 `requirements.txt`）。发布前运行发布检查，不要强制提交被忽略的运行数据、凭据或构建产物。

## 目录与许可

`web/` 是 React 界面，`desktop/` 是 Electron 客户端，`server/` 和 `shared/` 提供本地服务与共享逻辑，`tests/` 包含自动化测试，`examples/` 包含虚构示例，`resources/` 包含地名参考数据。项目原创代码采用 [MIT License](LICENSE)。GeoNames 数据采用 CC BY 4.0，归属与转换说明见 [resources/NOTICE.md](resources/NOTICE.md)。各依赖及服务遵循各自的许可和使用条件。本项目与 Elicit 无隶属关系，不提供其文献数据库。
