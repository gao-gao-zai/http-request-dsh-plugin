# HTTP Request DSH Plugin

原生 DeepSeek Harness（DSH）插件，提供 `http_request` 工具、凭据白名单 Settings，以及对应的使用技能。

本插件是纯 DSH Plugin，不使用 MCP，不启动 MCP Server，也不通过 MCP stdio 通信。

## 功能

- 直接使用 `undici` 发起 HTTP(S) 请求
- 支持 `GET`、`POST`、`PUT`、`PATCH`、`DELETE`、`HEAD`、`OPTIONS`
- 支持请求 headers、query、JSON 或文本 body
- 支持直连、系统代理和手动 HTTP(S) 代理
- 支持超时、响应截断、响应头展示和完整响应保存
- 支持 Windows Credential Manager 凭据引用
- 支持 DSH Settings 配置 Credential Manager 白名单
- 注册 `http-request-tool` skill，自动介绍工具和白名单配置方式
- 所有工具结果均返回纯文本 JSON 字符串

## 工具参数

工具名：`http_request`

```json
{
  "method": "GET",
  "url": "https://api.example.com/status",
  "headers": {},
  "query": {},
  "body": null,
  "proxy": "none",
  "timeoutMs": 30000,
  "showHeaders": false,
  "maxChars": 2048,
  "outputFile": ""
}
```

此外支持：

- `headersFromCredential`
- `queryFromCredential`
- `bodyFromCredential`
- `maxResponseBytes`（兼容字段）

工具的 canonical output 类型固定为 `string`，并由 Native render 输出一个 `text` block。成功、HTTP 非 2xx、超时和异常都会返回合法 JSON 文本。

## Credential Manager 白名单

默认允许的 target 前缀：

```text
newapi/
openclaw/
upstreamops/
```

在 DSH Web GUI 中打开：

```text
Settings > Plugins > http-request-mcp
```

修改 `credentialPrefixes` 字符串数组即可。设置使用 `applies: live`，修改后实时生效，并由 DSH Settings Provider 持久化到 Profile 配置文件。

也支持环境变量：

```powershell
$env:HTTP_REQUEST_MCP_CREDENTIAL_PREFIXES = "newapi/,openclaw/,upstreamops/"
```

优先级为：DSH Settings > 环境变量 > 内置默认值。

只有 target 以允许的前缀开头时，插件才会访问 Windows Credential Manager。未通过白名单的请求会返回 JSON 错误，不会读取或发送秘密。

## 安装到 DSH Profile

在 Profile 的 `package.json` 中添加本地或 npm 依赖，并把包名加入 `dsh.profile.bundles`：

```json
{
  "dependencies": {
    "http-request-dsh-plugin": "link:E:/DeepSeekHarness/HTTPTOOL"
  },
  "dsh": {
    "profile": {
      "bundles": [
        "http-request-dsh-plugin"
      ]
    }
  }
}
```

然后执行：

```powershell
pnpm install
```

重启 DSH 后，bundle patch 会自动挂载插件。

## 开发检查

```powershell
pnpm install
pnpm run check
```

## License

MIT，详见 [LICENSE](./LICENSE)。
