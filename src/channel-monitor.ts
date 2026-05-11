import {
  getUpstreamChannelApiKey,
  listUpstreamChannels,
  recordUpstreamChannelFailure,
  recordChannelMonitorRun,
  recordUpstreamChannelSuccess,
  updateUpstreamChannelTestResult,
} from "./runtime-db.js";
import { config } from "./config.js";
import type { UpstreamChannel } from "./types.js";
import { fetchWithTimeout, upstreamApiUrl, upstreamApiUrlCandidates } from "./utils.js";

export type ChannelTestResult = {
  id: number;
  name: string;
  ok: boolean;
  message: string;
};

function firstChannelModel(channel: UpstreamChannel) {
  return (channel.models || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)[0];
}

function defaultAnthropicTestModel(channel: UpstreamChannel) {
  const configured = firstChannelModel(channel);
  if (configured) return configured;
  if (channel.provider === "deepseek") return "deepseek-v4-pro";
  if (channel.provider === "minimax") return "MiniMax-M2.7";
  if (channel.provider === "glm") return "glm-5.1";
  if (channel.provider === "mimo") return "mimo-v2.5";
  return "claude-sonnet-4-20250514";
}

async function testOpenAICompatibleChannel(channel: UpstreamChannel, apiKey: string) {
  return fetchWithTimeout(
    upstreamApiUrl(channel.base_url, "/models", "openai-compatible"),
    {
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
    },
    config.channelTestTimeoutMs,
  );
}

async function testAnthropicChannel(channel: UpstreamChannel, apiKey: string) {
  let response: globalThis.Response | null = null;
  for (const url of upstreamApiUrlCandidates(channel.base_url, "/messages", "anthropic")) {
    response = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: {
          "x-api-key": apiKey,
          Authorization: `Bearer ${apiKey}`,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: defaultAnthropicTestModel(channel),
          max_tokens: 1,
          messages: [
            {
              role: "user",
              content: "ping",
            },
          ],
        }),
      },
      config.channelTestTimeoutMs,
    );
    if (response.status !== 404) return response;
  }
  return response!;
}

export async function testUpstreamChannel(channel: UpstreamChannel): Promise<ChannelTestResult> {
  const apiKey = getUpstreamChannelApiKey(channel);
  if (!apiKey) {
    await updateUpstreamChannelTestResult({
      id: channel.id,
      status: "failed",
      message: "未配置 API Key",
    });
    return { id: channel.id, name: channel.name, ok: false, message: "未配置 API Key" };
  }

  const started = Date.now();
  try {
    const response =
      channel.protocol === "anthropic"
        ? await testAnthropicChannel(channel, apiKey)
        : await testOpenAICompatibleChannel(channel, apiKey);
    const raw = await response.text();
    const elapsed = Date.now() - started;
    const message = response.ok
      ? `连接成功，HTTP ${response.status}，耗时 ${elapsed}ms${channel.protocol === "anthropic" ? `，测试模型 ${defaultAnthropicTestModel(channel)}` : ""}`
      : `连接失败，HTTP ${response.status}：${raw.slice(0, 300)}`;
    if (response.ok) {
      await recordUpstreamChannelSuccess(channel.id, elapsed);
    } else {
      await recordUpstreamChannelFailure({
        id: channel.id,
        message,
        cooldownMinutes: config.channelFailureCooldownMinutes,
        latencyMs: elapsed,
      });
    }
    await updateUpstreamChannelTestResult({
      id: channel.id,
      status: response.ok ? "succeeded" : "failed",
      message,
    });
    return { id: channel.id, name: channel.name, ok: response.ok, message };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await recordUpstreamChannelFailure({
      id: channel.id,
      message,
      cooldownMinutes: config.channelFailureCooldownMinutes,
      timeout: /超时|timeout/i.test(message),
    });
    await updateUpstreamChannelTestResult({ id: channel.id, status: "failed", message });
    return { id: channel.id, name: channel.name, ok: false, message };
  }
}

export async function testAllActiveUpstreamChannels(options: { recordMonitorRun?: boolean } = {}) {
  const channels = (await listUpstreamChannels()).filter((channel) => channel.is_active);
  const results: ChannelTestResult[] = [];
  for (const channel of channels) {
    results.push(await testUpstreamChannel(channel));
  }
  const succeeded = results.filter((item) => item.ok).length;
  const failed = results.length - succeeded;
  if (options.recordMonitorRun) {
    await recordChannelMonitorRun({ total: results.length, succeeded, failed });
  }
  return {
    ok: failed === 0,
    total: results.length,
    succeeded,
    failed,
    results,
  };
}
