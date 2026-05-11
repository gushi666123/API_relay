import {
  addBalance,
  createAdmin,
  createCustomer,
  createCustomerApiKey,
  hasAdmins,
  listAdmins,
  listApiKeys,
  listCallLogs,
  listCustomers,
  listModels,
  listUpstreamChannels,
  resetAdmin,
  upsertModel,
  upsertUpstreamChannel,
  migrateRuntime,
} from "./runtime-db.js";
import { closePostgres } from "./postgres.js";
import { centsToYuan, microCentsToYuan } from "./utils.js";

const [, , command, ...args] = process.argv;

function usage() {
  console.log(`
用法：
  npm run cli -- create-admin <username> <password>
  npm run cli -- reset-admin <adminId> <username> <password>
  npm run cli -- list-admins
  npm run cli -- create-customer <name>
  npm run cli -- create-key <customerId> <name>
  npm run cli -- recharge <customerId> <yuan> [note]
  npm run cli -- list-customers
  npm run cli -- list-keys
  npm run cli -- list-models
  npm run cli -- upsert-model <publicName> <upstreamName> <provider> <cacheHitInputYuanPerMillion> <cacheMissInputYuanPerMillion> <outputYuanPerMillion> <active:1|0> [upstreamCacheHitInputCostYuanPerMillion] [upstreamCacheMissInputCostYuanPerMillion] [upstreamOutputCostYuanPerMillion]
  npm run cli -- list-channels
  npm run cli -- upsert-channel <name> <provider> <protocol> <baseUrl> <apiKey> <models> <priority> <active:1|0>
  npm run cli -- list-logs
`);
}

function requireArg(value: string | undefined, name: string) {
  if (!value) throw new Error(`缺少参数：${name}`);
  return value;
}

try {
  await migrateRuntime();
  switch (command) {
    case "create-admin": {
      const username = requireArg(args[0], "username");
      const password = requireArg(args[1], "password");
      await createAdmin(username, password);
      console.log(`管理员已创建：${username}`);
      break;
    }

    case "reset-admin": {
      const id = Number(requireArg(args[0], "adminId"));
      const username = requireArg(args[1], "username");
      const password = requireArg(args[2], "password");
      await resetAdmin(id, username, password);
      console.log(`管理员 #${id} 已更新为：${username}`);
      break;
    }

    case "list-admins": {
      for (const admin of await listAdmins()) {
        console.log(`#${admin.id} ${admin.username} 创建时间 ${admin.created_at}`);
      }
      break;
    }

    case "create-customer": {
      const name = requireArg(args[0], "name");
      const customer = await createCustomer(name);
      console.log(`客户已创建：#${customer.id} ${customer.name}`);
      break;
    }

    case "create-key": {
      const customerId = Number(requireArg(args[0], "customerId"));
      const name = requireArg(args[1], "name");
      const result = await createCustomerApiKey(customerId, name);
      console.log("API Key 只显示这一次，请立刻保存：");
      console.log(result.apiKey);
      break;
    }

    case "recharge": {
      const customerId = Number(requireArg(args[0], "customerId"));
      const yuan = requireArg(args[1], "yuan");
      const note = args[2] || "手动充值";
      await addBalance(customerId, yuan, note);
      console.log(`已给客户 #${customerId} 充值 ¥${Number(yuan).toFixed(2)}`);
      break;
    }

    case "list-customers": {
      for (const customer of await listCustomers()) {
        console.log(
          `#${customer.id} ${customer.name} 余额 ¥${centsToYuan(customer.balance_cents)} 冻结 ¥${centsToYuan(customer.frozen_cents)} ${customer.is_active ? "启用" : "禁用"}`,
        );
      }
      break;
    }

    case "list-keys": {
      for (const key of await listApiKeys()) {
        console.log(
          `#${key.id} 客户#${key.customer_id} ${key.name} ${key.key_preview} ${key.is_active ? "启用" : "禁用"}`,
        );
      }
      break;
    }

    case "list-models": {
      for (const model of await listModels(true)) {
        console.log(
          `${model.public_name} [${model.provider}] -> ${model.upstream_name} 输入命中¥${microCentsToYuan(model.cache_hit_input_price_micro_cents_per_million)}/百万 输入未命中¥${microCentsToYuan(model.input_price_micro_cents_per_million)}/百万 输出¥${microCentsToYuan(model.output_price_micro_cents_per_million)}/百万 上游成本输入命中¥${microCentsToYuan(model.upstream_cache_hit_input_cost_micro_cents_per_million)}/百万 输入未命中¥${microCentsToYuan(model.upstream_input_cost_micro_cents_per_million)}/百万 输出¥${microCentsToYuan(model.upstream_output_cost_micro_cents_per_million)}/百万 ${model.is_active ? "启用" : "禁用"}`,
        );
      }
      break;
    }

    case "upsert-model": {
      await upsertModel({
        publicName: requireArg(args[0], "publicName"),
        upstreamName: requireArg(args[1], "upstreamName"),
        provider: args[2] || "deepseek",
        cacheHitInputPriceYuan: requireArg(args[3], "cacheHitInputYuanPerMillion"),
        inputPriceYuan: requireArg(args[4], "cacheMissInputYuanPerMillion"),
        outputPriceYuan: requireArg(args[5], "outputYuanPerMillion"),
        isActive: requireArg(args[6], "active") === "1",
        upstreamCacheHitInputCostYuan: args[7] || 0,
        upstreamInputCostYuan: args[8] || 0,
        upstreamOutputCostYuan: args[9] || 0,
      });
      console.log("模型配置已保存");
      break;
    }

    case "list-channels": {
      for (const channel of await listUpstreamChannels()) {
        console.log(
          `#${channel.id} ${channel.name} ${channel.provider} ${channel.protocol} ${channel.base_url} ${channel.api_key_preview || "无Key"} 模型:${channel.models || "不限"} 优先级:${channel.priority} ${channel.is_active ? "启用" : "禁用"} 测试:${channel.last_test_status || "未测试"}`,
        );
      }
      break;
    }

    case "upsert-channel": {
      const channel = await upsertUpstreamChannel({
        name: requireArg(args[0], "name"),
        provider: requireArg(args[1], "provider"),
        protocol: args[2] || "openai-compatible",
        baseUrl: requireArg(args[3], "baseUrl"),
        apiKey: requireArg(args[4], "apiKey"),
        models: args[5] || "",
        priority: Number(args[6] || 0),
        isActive: requireArg(args[7], "active") === "1",
      });
      console.log(`渠道已保存：#${channel.id} ${channel.name}`);
      break;
    }

    case "list-logs": {
      for (const log of await listCallLogs(100)) {
        console.log(
          `#${log.id} ${log.created_at} ${log.customer_name} ${log.model_name} ${log.status} HTTP:${log.http_status ?? "-"} Token:${log.total_tokens ?? "-"} 扣费:${log.cost_cents == null ? "-" : "¥" + centsToYuan(Number(log.cost_cents))}`,
        );
      }
      break;
    }

    default: {
      if (!(await hasAdmins())) {
        console.log("提示：还没有管理员，请先运行 create-admin。");
      }
      usage();
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await closePostgres();
}
