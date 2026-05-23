package main

import (
	"context"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"

	"api-relay/internal/config"
	"api-relay/internal/db"
	"api-relay/internal/relay"
)

func main() {
	cfg, err := config.Load()
	if err != nil {
		log.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	pool, err := db.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		log.Fatal(err)
	}
	defer pool.Close()
	if err := db.Ping(ctx, pool); err != nil {
		log.Fatal(err)
	}
	if err := db.MigrateFile(ctx, pool, findSchemaPath()); err != nil {
		log.Fatal(err)
	}

	app := relay.NewApp(cfg, pool, nil)
	command := ""
	args := os.Args[1:]
	if len(args) > 0 {
		command = args[0]
		args = args[1:]
	}

	switch command {
	case "create-admin":
		if len(args) < 2 {
			usage()
			log.Fatal("缺少参数：username password")
		}
		if err := app.CreateAdmin(ctx, args[0], args[1]); err != nil {
			log.Fatal(err)
		}
		fmt.Printf("管理员已创建：%s\n", args[0])
	case "reset-admin":
		if len(args) < 3 {
			usage()
			log.Fatal("缺少参数：adminId username password")
		}
		id, err := parseID(args[0])
		if err != nil {
			log.Fatal(err)
		}
		if err := app.ResetAdmin(ctx, id, args[1], args[2]); err != nil {
			log.Fatal(err)
		}
		fmt.Printf("管理员 #%d 已更新为：%s\n", id, args[1])
	case "list-admins":
		admins, err := app.ListAdmins(ctx)
		if err != nil {
			log.Fatal(err)
		}
		for _, admin := range admins {
			fmt.Printf("#%d %s 创建时间 %s\n", admin.ID, admin.Username, admin.CreatedAt)
		}
	case "list-models":
		models, err := app.ListModels(ctx, true)
		if err != nil {
			log.Fatal(err)
		}
		for _, model := range models {
			status := "禁用"
			if model.IsActive != 0 {
				status = "启用"
			}
			fmt.Printf(
				"%s [%s] -> %s 输入命中¥%s/百万 输入未命中¥%s/百万 输出¥%s/百万 %s\n",
				model.PublicName,
				model.Provider,
				model.UpstreamName,
				formatMicroCents(model.CacheHitInputPriceMicroCentsPerMillion),
				formatMicroCents(model.InputPriceMicroCentsPerMillion),
				formatMicroCents(model.OutputPriceMicroCentsPerMillion),
				status,
			)
		}
	case "create-customer":
		if len(args) < 1 {
			usage()
			log.Fatal("缺少参数：name")
		}
		customer, err := app.CreateCustomer(ctx, args[0])
		if err != nil {
			log.Fatal(err)
		}
		fmt.Printf("客户已创建：#%d %s\n", customer.ID, customer.Name)
	case "create-key":
		if len(args) < 2 {
			usage()
			log.Fatal("缺少参数：customerId name")
		}
		customerID, err := parseID(args[0])
		if err != nil {
			log.Fatal(err)
		}
		key, err := app.CreateCustomerAPIKey(ctx, customerID, args[1], relay.CreateCustomerAPIKeyOptions{})
		if err != nil {
			log.Fatal(err)
		}
		fmt.Println("API Key 只显示这一次，请立刻保存：")
		fmt.Println(key.APIKey)
	case "recharge":
		if len(args) < 2 {
			usage()
			log.Fatal("缺少参数：customerId yuan")
		}
		customerID, err := parseID(args[0])
		if err != nil {
			log.Fatal(err)
		}
		note := "手动充值"
		if len(args) >= 3 && strings.TrimSpace(args[2]) != "" {
			note = args[2]
		}
		if err := app.AddBalance(ctx, customerID, args[1], note); err != nil {
			log.Fatal(err)
		}
		fmt.Printf("已给客户 #%d 充值 ¥%s\n", customerID, formatYuan(args[1]))
	case "list-customers":
		customers, err := app.ListCustomers(ctx)
		if err != nil {
			log.Fatal(err)
		}
		for _, customer := range customers {
			status := "禁用"
			if customer.IsActive != 0 {
				status = "启用"
			}
			fmt.Printf(
				"#%d %s 余额 ¥%s 冻结 ¥%s %s\n",
				customer.ID,
				customer.Name,
				formatCents(customer.BalanceCents),
				formatCents(customer.FrozenCents),
				status,
			)
		}
	case "list-keys":
		keys, err := app.ListAPIKeys(ctx, 0)
		if err != nil {
			log.Fatal(err)
		}
		for _, key := range keys {
			status := "禁用"
			if key.IsActive != 0 {
				status = "启用"
			}
			fmt.Printf(
				"#%d 客户#%d %s %s %s\n",
				key.ID,
				key.CustomerID,
				key.Name,
				key.KeyPreview,
				status,
			)
		}
	case "list-channels":
		channels, err := app.ListUpstreamChannels(ctx, false)
		if err != nil {
			log.Fatal(err)
		}
		for _, channel := range channels {
			status := "禁用"
			if channel.IsActive != 0 {
				status = "启用"
			}
			apiKeyPreview := channel.APIKeyPreview
			if apiKeyPreview == "" {
				apiKeyPreview = "无Key"
			}
			models := channel.Models
			if strings.TrimSpace(models) == "" {
				models = "不限"
			}
			lastTest := channel.LastTestStatus
			if strings.TrimSpace(lastTest) == "" {
				lastTest = "未测试"
			}
			fmt.Printf(
				"#%d %s %s %s %s %s 模型:%s 优先级:%d %s 测试:%s\n",
				channel.ID,
				channel.Name,
				channel.Provider,
				channel.Protocol,
				channel.BaseURL,
				apiKeyPreview,
				models,
				channel.Priority,
				status,
				lastTest,
			)
		}
	case "upsert-model":
		if len(args) < 7 {
			usage()
			log.Fatal("缺少参数：publicName upstreamName provider cacheHitInputYuanPerMillion cacheMissInputYuanPerMillion outputYuanPerMillion active")
		}
		if err := app.UpsertModel(ctx, relay.UpsertModelInput{
			PublicName:                    args[0],
			UpstreamName:                  args[1],
			Provider:                      args[2],
			CacheHitInputPriceYuan:        args[3],
			InputPriceYuan:                args[4],
			OutputPriceYuan:               args[5],
			IsActive:                      args[6] == "1",
			UpstreamCacheHitInputCostYuan: argOrDefault(args, 7, "0"),
			UpstreamInputCostYuan:         argOrDefault(args, 8, "0"),
			UpstreamOutputCostYuan:        argOrDefault(args, 9, "0"),
		}); err != nil {
			log.Fatal(err)
		}
		fmt.Println("模型配置已保存")
	case "upsert-channel":
		if len(args) < 8 {
			usage()
			log.Fatal("缺少参数：name provider protocol baseUrl apiKey models priority active")
		}
		channel, err := app.UpsertUpstreamChannel(ctx, relay.UpsertUpstreamChannelInput{
			Name:     args[0],
			Provider: args[1],
			Protocol: args[2],
			BaseURL:  args[3],
			APIKey:   args[4],
			Models:   args[5],
			Priority: parseIDLoose(args[6]),
			IsActive: args[7] == "1",
		})
		if err != nil {
			log.Fatal(err)
		}
		fmt.Printf("渠道已保存：#%d %s\n", channel.ID, channel.Name)
	case "list-logs":
		logs, err := app.ListCallLogs(ctx, 100)
		if err != nil {
			log.Fatal(err)
		}
		for _, item := range logs {
			httpStatus := "-"
			if item.HTTPStatus != nil {
				httpStatus = fmt.Sprintf("%d", *item.HTTPStatus)
			}
			totalTokens := "-"
			if item.TotalTokens != nil {
				totalTokens = fmt.Sprintf("%d", *item.TotalTokens)
			}
			cost := "-"
			if item.CostCents != nil {
				cost = "¥" + formatCents(*item.CostCents)
			}
			fmt.Printf(
				"#%d %s %s %s %s HTTP:%s Token:%s 扣费:%s\n",
				item.ID,
				item.CreatedAt,
				item.CustomerName,
				item.ModelName,
				item.Status,
				httpStatus,
				totalTokens,
				cost,
			)
		}
	default:
		hasAdmins, err := app.HasAdmins(ctx)
		if err == nil && !hasAdmins {
			fmt.Println("提示：还没有管理员，请先运行 create-admin。")
		}
		usage()
	}
}

func findSchemaPath() string {
	candidates := []string{"go/sql/postgres-schema.sql", "sql/postgres-schema.sql"}
	for _, candidate := range candidates {
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			return filepath.Clean(candidate)
		}
	}
	return filepath.Clean("go/sql/postgres-schema.sql")
}

func usage() {
	fmt.Print(`
用法：
  go run ./cmd/cli create-admin <username> <password>
  go run ./cmd/cli reset-admin <adminId> <username> <password>
  go run ./cmd/cli list-admins
  go run ./cmd/cli create-customer <name>
  go run ./cmd/cli create-key <customerId> <name>
  go run ./cmd/cli recharge <customerId> <yuan> [note]
  go run ./cmd/cli list-customers
  go run ./cmd/cli list-keys
  go run ./cmd/cli list-models
  go run ./cmd/cli upsert-model <publicName> <upstreamName> <provider> <cacheHitInputYuanPerMillion> <cacheMissInputYuanPerMillion> <outputYuanPerMillion> <active:1|0> [upstreamCacheHitInputCostYuanPerMillion] [upstreamCacheMissInputCostYuanPerMillion] [upstreamOutputCostYuanPerMillion]
  go run ./cmd/cli list-channels
  go run ./cmd/cli upsert-channel <name> <provider> <protocol> <baseUrl> <apiKey> <models> <priority> <active:1|0>
  go run ./cmd/cli list-logs
`)
}

func parseID(value string) (int64, error) {
	var out int64
	for _, r := range value {
		if r < '0' || r > '9' {
			return 0, fmt.Errorf("非法 ID: %s", value)
		}
		out = out*10 + int64(r-'0')
	}
	return out, nil
}

func formatMicroCents(value int64) string {
	return fmt.Sprintf("%.6f", float64(value)/1_000_000)
}

func formatCents(value int64) string {
	return fmt.Sprintf("%.2f", float64(value)/100)
}

func formatYuan(value string) string {
	if strings.TrimSpace(value) == "" {
		return "0.00"
	}
	if strings.Contains(value, ".") {
		parts := strings.SplitN(value, ".", 2)
		frac := (parts[1] + "00")[:2]
		return parts[0] + "." + frac
	}
	return value + ".00"
}

func argOrDefault(args []string, index int, fallback string) string {
	if index >= 0 && index < len(args) && strings.TrimSpace(args[index]) != "" {
		return args[index]
	}
	return fallback
}

func parseIDLoose(value string) int64 {
	id, err := parseID(value)
	if err != nil {
		log.Fatal(err)
	}
	return id
}
