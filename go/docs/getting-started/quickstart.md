# 快速开始

## 1. 获取控制台账号

使用管理员分配的客户账号登录控制台。

## 2. 创建令牌

进入控制台后，在“令牌”页面创建新的 API Key。

## 3. 获取接入地址

- OpenAI 兼容 Base URL：`http://localhost:3000/v1`
- 文档站：`http://localhost:3000/docs/`
- 状态页：`http://localhost:3000/status/`

## 4. 发起第一条请求

```bash
curl http://localhost:3000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_KEY" \
  -d '{
    "model": "your-model",
    "messages": [{"role": "user", "content": "你好"}]
  }'
```
