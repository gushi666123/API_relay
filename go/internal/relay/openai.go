package relay

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"api-relay/internal/rdb"
)

type OpenAIChatRequestBody struct {
	Model               string         `json:"model"`
	Messages            []any          `json:"messages"`
	Stream              bool           `json:"stream"`
	MaxTokens           *int64         `json:"max_tokens,omitempty"`
	MaxCompletionTokens *int64         `json:"max_completion_tokens,omitempty"`
	StreamOptions       map[string]any `json:"stream_options,omitempty"`
	Extras              map[string]any `json:"-"`
}

type OpenAIUpstreamResult struct {
	Response    *http.Response
	ChannelID   *int64
	ChannelName string
	Lease       *rdb.ConcurrencyLease
}

type usageNumbersResult struct {
	PromptTokens          int64
	PromptCacheHitTokens  int64
	PromptCacheMissTokens int64
	CompletionTokens      int64
	TotalTokens           int64
}

func ListModelsHandler(w http.ResponseWriter, r *http.Request) {
	app, err := DefaultApp()
	if err != nil {
		writeOpenAIError(w, http.StatusInternalServerError, err.Error(), "relay_error")
		return
	}
	models, err := app.ListModels(r.Context(), false)
	if err != nil {
		writeOpenAIError(w, http.StatusInternalServerError, err.Error(), "relay_error")
		return
	}
	items := make([]map[string]any, 0, len(models))
	for _, model := range models {
		items = append(items, map[string]any{
			"id":       model.PublicName,
			"object":   "model",
			"created":  parseUnix(model.CreatedAt),
			"owned_by": "api-relay",
		})
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"object": "list",
		"data":   items,
	})
}

func ChatCompletionsHandler(w http.ResponseWriter, r *http.Request) {
	app, err := DefaultApp()
	if err != nil {
		writeOpenAIError(w, http.StatusInternalServerError, err.Error(), "relay_error")
		return
	}
	token := bearerToken(r)
	if token == "" {
		writeOpenAIError(w, http.StatusUnauthorized, "缺少 Authorization: Bearer API Key", "missing_api_key")
		return
	}
	auth, err := app.AuthenticateAPIKey(r.Context(), token)
	if err != nil {
		writeOpenAIError(w, http.StatusInternalServerError, err.Error(), "relay_error")
		return
	}
	if auth == nil {
		writeOpenAIError(w, http.StatusUnauthorized, "API Key 无效或已禁用", "invalid_api_key")
		return
	}

	requestLease, err := rdb.AcquireRequestConcurrency(
		r.Context(),
		app.Redis,
		auth.APIKey.ID,
		app.Config.GlobalConcurrencyLimit,
		app.Config.KeyConcurrencyLimit,
		app.Config.ConcurrencyLeaseMs,
	)
	if err != nil {
		writeOpenAIConcurrencyError(w, err)
		return
	}
	defer func() {
		_ = rdb.Release(context.Background(), app.Redis, requestLease)
	}()

	rateLimit, err := rdb.CheckMinuteRateLimit(r.Context(), app.Redis, auth.APIKey.ID, int(auth.APIKey.RateLimitPerMinute))
	if err != nil {
		writeOpenAIError(w, http.StatusInternalServerError, err.Error(), "relay_error")
		return
	}
	if !rateLimit.Allowed {
		w.Header().Set("Retry-After", strconv.Itoa(rateLimit.RetryAfterSeconds))
		writeOpenAIError(
			w,
			http.StatusTooManyRequests,
			fmt.Sprintf("请求过于频繁，请 %d 秒后再试", rateLimit.RetryAfterSeconds),
			"rate_limit_exceeded",
		)
		return
	}
	if rateLimit.Remaining != nil {
		w.Header().Set("X-RateLimit-Remaining", strconv.Itoa(*rateLimit.Remaining))
	}

	rawBody, err := DecodeJSONObjectBody(w, r)
	if err != nil {
		writeOpenAIError(w, http.StatusBadRequest, "请求体必须是 JSON 对象", "invalid_request")
		return
	}
	body, err := parseOpenAIChatRequestBody(rawBody)
	if err != nil {
		writeOpenAIError(w, http.StatusBadRequest, err.Error(), "invalid_request")
		return
	}
	if strings.TrimSpace(body.Model) == "" {
		writeOpenAIError(w, http.StatusBadRequest, "缺少 model", "invalid_request")
		return
	}
	if len(body.Messages) == 0 {
		writeOpenAIError(w, http.StatusBadRequest, "缺少 messages 数组", "invalid_request")
		return
	}

	model, err := app.GetModelByPublicName(r.Context(), body.Model)
	if err != nil {
		writeOpenAIError(w, http.StatusInternalServerError, err.Error(), "relay_error")
		return
	}
	if model == nil || model.IsActive == 0 {
		writeOpenAIError(w, http.StatusNotFound, "模型未启用："+body.Model, "model_not_found")
		return
	}

	estimatedPromptTokens := EstimateTextTokens(body.Messages)
	estimatedCompletionTokens := estimateOpenAICompletionTokens(body, app.Config.DefaultMaxTokens)
	if err := app.ValidateAPIKeyRequestLimits(
		r.Context(),
		auth.APIKey,
		*model,
		auth.Customer,
		estimatedPromptTokens,
		estimatedCompletionTokens,
	); err != nil {
		writeOpenAIError(w, http.StatusForbidden, err.Error(), "key_limit_exceeded")
		return
	}

	if body.Stream {
		app.handleOpenAIStream(w, r, body, auth, *model, estimatedPromptTokens, estimatedCompletionTokens)
		return
	}
	app.handleOpenAINonStream(w, r, body, auth, *model, estimatedPromptTokens, estimatedCompletionTokens)
}

func (a *App) handleOpenAINonStream(
	w http.ResponseWriter,
	r *http.Request,
	body OpenAIChatRequestBody,
	auth *AuthContext,
	model ModelConfig,
	estimatedPromptTokens, estimatedCompletionTokens int64,
) {
	reservation, err := a.ReserveBalance(r.Context(), auth.Customer.ID, auth.APIKey.ID, model, estimatedPromptTokens, estimatedCompletionTokens)
	if err != nil {
		writeOpenAIError(w, http.StatusForbidden, err.Error(), "insufficient_balance")
		return
	}
	callLogID, err := a.CreateCallLog(r.Context(), auth.Customer.ID, auth.APIKey.ID, model.ID, &reservation.ID, "", false, "started", nil)
	if err != nil {
		_ = a.ReleaseReservation(r.Context(), reservation.ID, "创建调用日志失败，释放预扣")
		writeOpenAIError(w, http.StatusInternalServerError, err.Error(), "relay_error")
		return
	}

	result, err := a.forwardOpenAIToUpstream(r.Context(), body, model)
	if err != nil {
		_ = a.ReleaseReservation(r.Context(), reservation.ID, "请求异常，释放预扣")
		status := openAIErrorHTTPStatus(err)
		_ = a.FinishCallLog(r.Context(), callLogID, FinishCallLogInput{
			Status:       "failed",
			HTTPStatus:   int64Ptr(int64(status)),
			ErrorMessage: err.Error(),
		})
		writeOpenAIError(w, status, err.Error(), openAIErrorCode(err))
		return
	}
	if result.Lease != nil {
		defer func() {
			_ = rdb.Release(context.Background(), a.Redis, *result.Lease)
		}()
	}
	defer result.Response.Body.Close()

	raw, err := io.ReadAll(result.Response.Body)
	if err != nil {
		_ = a.ReleaseReservation(r.Context(), reservation.ID, "读取上游响应失败，释放预扣")
		_ = a.FinishCallLog(r.Context(), callLogID, FinishCallLogInput{
			Status:              "failed",
			HTTPStatus:          int64Ptr(int64(http.StatusBadGateway)),
			UpstreamChannelID:   result.ChannelID,
			UpstreamChannelName: result.ChannelName,
			ErrorMessage:        err.Error(),
		})
		writeOpenAIError(w, http.StatusBadGateway, err.Error(), "relay_error")
		return
	}

	parsed := SafeJSONParse(raw, map[string]any{})
	if result.Response.StatusCode >= 400 {
		_ = a.ReleaseReservation(r.Context(), reservation.ID, "上游请求失败，释放预扣")
		_ = a.FinishCallLog(r.Context(), callLogID, FinishCallLogInput{
			Status:              "failed",
			HTTPStatus:          int64Ptr(int64(result.Response.StatusCode)),
			UpstreamChannelID:   result.ChannelID,
			UpstreamChannelName: result.ChannelName,
			ErrorMessage:        trimBytesText(raw, 1000),
		})
		copyResponseHeaders(w.Header(), result.Response.Header)
		w.WriteHeader(result.Response.StatusCode)
		_, _ = w.Write(raw)
		return
	}

	usage := extractOpenAIUsage(parsed)
	used := usageNumbers(usage, estimatedPromptTokens, estimatedCompletionTokens)
	actualCents, settleErr := a.SettleReservation(
		r.Context(),
		reservation.ID,
		used.PromptTokens,
		used.PromptCacheHitTokens,
		used.PromptCacheMissTokens,
		used.CompletionTokens,
		model,
	)
	if settleErr != nil {
		_ = a.ReleaseReservation(r.Context(), reservation.ID, "结算失败，释放预扣")
		_ = a.FinishCallLog(r.Context(), callLogID, FinishCallLogInput{
			Status:              "failed",
			HTTPStatus:          int64Ptr(int64(http.StatusInternalServerError)),
			UpstreamChannelID:   result.ChannelID,
			UpstreamChannelName: result.ChannelName,
			ErrorMessage:        settleErr.Error(),
		})
		writeOpenAIError(w, http.StatusInternalServerError, settleErr.Error(), "relay_error")
		return
	}

	_ = a.FinishCallLog(r.Context(), callLogID, FinishCallLogInput{
		Status:                "succeeded",
		HTTPStatus:            int64Ptr(int64(result.Response.StatusCode)),
		UpstreamChannelID:     result.ChannelID,
		UpstreamChannelName:   result.ChannelName,
		PromptTokens:          int64Ptr(used.PromptTokens),
		PromptCacheHitTokens:  int64Ptr(used.PromptCacheHitTokens),
		PromptCacheMissTokens: int64Ptr(used.PromptCacheMissTokens),
		CompletionTokens:      int64Ptr(used.CompletionTokens),
		TotalTokens:           int64Ptr(used.TotalTokens),
		CostCents:             int64Ptr(actualCents),
	})

	copyResponseHeaders(w.Header(), result.Response.Header)
	w.WriteHeader(result.Response.StatusCode)
	_, _ = w.Write(raw)
}

func (a *App) handleOpenAIStream(
	w http.ResponseWriter,
	r *http.Request,
	body OpenAIChatRequestBody,
	auth *AuthContext,
	model ModelConfig,
	estimatedPromptTokens, estimatedCompletionTokens int64,
) {
	reservation, err := a.ReserveBalance(r.Context(), auth.Customer.ID, auth.APIKey.ID, model, estimatedPromptTokens, estimatedCompletionTokens)
	if err != nil {
		writeOpenAIError(w, http.StatusForbidden, err.Error(), "insufficient_balance")
		return
	}
	callLogID, err := a.CreateCallLog(r.Context(), auth.Customer.ID, auth.APIKey.ID, model.ID, &reservation.ID, "", true, "started", nil)
	if err != nil {
		_ = a.ReleaseReservation(r.Context(), reservation.ID, "创建调用日志失败，释放预扣")
		writeOpenAIError(w, http.StatusInternalServerError, err.Error(), "relay_error")
		return
	}

	result, err := a.forwardOpenAIToUpstream(r.Context(), body, model)
	if err != nil {
		_ = a.ReleaseReservation(r.Context(), reservation.ID, "流式请求异常，释放预扣")
		status := openAIErrorHTTPStatus(err)
		_ = a.FinishCallLog(r.Context(), callLogID, FinishCallLogInput{
			Status:       "failed",
			HTTPStatus:   int64Ptr(int64(status)),
			ErrorMessage: err.Error(),
		})
		writeOpenAIError(w, status, err.Error(), openAIErrorCode(err))
		return
	}

	if result.Lease != nil {
		defer func() {
			_ = rdb.Release(context.Background(), a.Redis, *result.Lease)
		}()
	}
	defer result.Response.Body.Close()

	if result.Response.StatusCode >= 400 {
		raw, _ := io.ReadAll(result.Response.Body)
		_ = a.ReleaseReservation(r.Context(), reservation.ID, "上游流式请求失败，释放预扣")
		_ = a.FinishCallLog(r.Context(), callLogID, FinishCallLogInput{
			Status:              "failed",
			HTTPStatus:          int64Ptr(int64(result.Response.StatusCode)),
			UpstreamChannelID:   result.ChannelID,
			UpstreamChannelName: result.ChannelName,
			ErrorMessage:        trimBytesText(raw, 1000),
		})
		copyResponseHeaders(w.Header(), result.Response.Header)
		w.WriteHeader(result.Response.StatusCode)
		_, _ = w.Write(raw)
		return
	}

	flusher, ok := w.(http.Flusher)
	if !ok {
		_ = a.ReleaseReservation(r.Context(), reservation.ID, "当前服务不支持流式输出，释放预扣")
		_ = a.FinishCallLog(r.Context(), callLogID, FinishCallLogInput{
			Status:              "failed",
			HTTPStatus:          int64Ptr(int64(http.StatusInternalServerError)),
			UpstreamChannelID:   result.ChannelID,
			UpstreamChannelName: result.ChannelName,
			ErrorMessage:        "当前服务不支持流式输出",
		})
		writeOpenAIError(w, http.StatusInternalServerError, "当前服务不支持流式输出", "relay_error")
		return
	}

	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.Header().Set("Connection", "keep-alive")
	w.WriteHeader(result.Response.StatusCode)
	flusher.Flush()

	reader := bufio.NewReader(result.Response.Body)
	finalizer := &streamFinalizer{}
	stopWatchingDisconnect := watchStreamClientDisconnect(r.Context(), result.Response.Body, func() {
		finalizer.Run(func(finalizeCtx context.Context) {
			_ = a.ReleaseReservation(finalizeCtx, reservation.ID, "客户端断开，释放预扣")
			_ = a.FinishCallLog(finalizeCtx, callLogID, FinishCallLogInput{
				Status:              "cancelled",
				HTTPStatus:          int64Ptr(499),
				UpstreamChannelID:   result.ChannelID,
				UpstreamChannelName: result.ChannelName,
				ErrorMessage:        "客户端断开连接",
			})
		})
	})
	defer stopWatchingDisconnect()
	var lastUsageLine string
	for {
		if err := r.Context().Err(); err != nil {
			finalizer.Run(func(finalizeCtx context.Context) {
				_ = a.ReleaseReservation(finalizeCtx, reservation.ID, "客户端断开，释放预扣")
				_ = a.FinishCallLog(finalizeCtx, callLogID, FinishCallLogInput{
					Status:              "cancelled",
					HTTPStatus:          int64Ptr(499),
					UpstreamChannelID:   result.ChannelID,
					UpstreamChannelName: result.ChannelName,
					ErrorMessage:        "客户端断开连接",
				})
			})
			return
		}
		line, readErr := reader.ReadBytes('\n')
		if len(line) > 0 {
			if err := writeStreamChunk(r.Context(), w, flusher, line); err != nil {
				if errors.Is(err, errStreamClientDisconnected) {
					finalizer.Run(func(finalizeCtx context.Context) {
						_ = a.ReleaseReservation(finalizeCtx, reservation.ID, "客户端断开，释放预扣")
						_ = a.FinishCallLog(finalizeCtx, callLogID, FinishCallLogInput{
							Status:              "cancelled",
							HTTPStatus:          int64Ptr(499),
							UpstreamChannelID:   result.ChannelID,
							UpstreamChannelName: result.ChannelName,
							ErrorMessage:        "客户端断开连接",
						})
					})
					return
				}
				finalizer.Run(func(finalizeCtx context.Context) {
					_ = a.ReleaseReservation(finalizeCtx, reservation.ID, "流式写出失败，释放预扣")
					_ = a.FinishCallLog(finalizeCtx, callLogID, FinishCallLogInput{
						Status:              "failed",
						HTTPStatus:          int64Ptr(int64(http.StatusBadGateway)),
						UpstreamChannelID:   result.ChannelID,
						UpstreamChannelName: result.ChannelName,
						ErrorMessage:        err.Error(),
					})
				})
				return
			}
			text := strings.TrimRight(string(line), "\r\n")
			if strings.HasPrefix(text, "data:") && strings.Contains(text, `"usage"`) {
				lastUsageLine = text
			}
		}
		if readErr != nil {
			if errors.Is(readErr, io.EOF) {
				break
			}
			status := "failed"
			httpStatus := int64Ptr(int64(http.StatusBadGateway))
			errorMessage := readErr.Error()
			note := "流式读取失败，释放预扣"
			if errors.Is(readErr, context.Canceled) || r.Context().Err() != nil {
				status = "cancelled"
				httpStatus = int64Ptr(499)
				errorMessage = "客户端断开连接"
				note = "客户端断开，释放预扣"
			}
			finalizer.Run(func(finalizeCtx context.Context) {
				_ = a.ReleaseReservation(finalizeCtx, reservation.ID, note)
				_ = a.FinishCallLog(finalizeCtx, callLogID, FinishCallLogInput{
					Status:              status,
					HTTPStatus:          httpStatus,
					UpstreamChannelID:   result.ChannelID,
					UpstreamChannelName: result.ChannelName,
					ErrorMessage:        errorMessage,
				})
			})
			return
		}
	}

	usage := parseUsageFromSSELine(lastUsageLine)
	used := usageNumbers(usage, estimatedPromptTokens, estimatedCompletionTokens)
	finalizeCtx, cancel := finalizeContext()
	defer cancel()
	actualCents, settleErr := a.SettleReservation(
		finalizeCtx,
		reservation.ID,
		used.PromptTokens,
		used.PromptCacheHitTokens,
		used.PromptCacheMissTokens,
		used.CompletionTokens,
		model,
	)
	if settleErr != nil {
		_ = a.ReleaseReservation(finalizeCtx, reservation.ID, "流式结算失败，释放预扣")
		_ = a.FinishCallLog(finalizeCtx, callLogID, FinishCallLogInput{
			Status:              "failed",
			HTTPStatus:          int64Ptr(int64(http.StatusInternalServerError)),
			UpstreamChannelID:   result.ChannelID,
			UpstreamChannelName: result.ChannelName,
			ErrorMessage:        settleErr.Error(),
		})
		return
	}
	_ = a.FinishCallLog(finalizeCtx, callLogID, FinishCallLogInput{
		Status:                "succeeded",
		HTTPStatus:            int64Ptr(int64(result.Response.StatusCode)),
		UpstreamChannelID:     result.ChannelID,
		UpstreamChannelName:   result.ChannelName,
		PromptTokens:          int64Ptr(used.PromptTokens),
		PromptCacheHitTokens:  int64Ptr(used.PromptCacheHitTokens),
		PromptCacheMissTokens: int64Ptr(used.PromptCacheMissTokens),
		CompletionTokens:      int64Ptr(used.CompletionTokens),
		TotalTokens:           int64Ptr(used.TotalTokens),
		CostCents:             int64Ptr(actualCents),
	})
}

func (a *App) forwardOpenAIToUpstream(ctx context.Context, body OpenAIChatRequestBody, model ModelConfig) (*OpenAIUpstreamResult, error) {
	upstreamBody := cloneOpenAIBody(body, model.UpstreamName, a.Config.DefaultMaxTokens)
	channels, err := a.ListActiveUpstreamChannelsForModel(ctx, model, "openai-compatible")
	if err != nil {
		return nil, err
	}
	var errs []string
	for _, channel := range channels {
		apiKey, err := a.GetUpstreamChannelAPIKey(channel)
		if err != nil {
			errs = append(errs, channel.Name+": "+err.Error())
			continue
		}
		if strings.TrimSpace(apiKey) == "" {
			errs = append(errs, channel.Name+": 未配置 API Key")
			continue
		}
		lease, err := rdb.AcquireUpstreamConcurrency(ctx, a.Redis, channel.ID, a.Config.UpstreamConcurrencyLimit, a.Config.ConcurrencyLeaseMs)
		if err != nil {
			if isUpstreamConcurrencyError(err) {
				return nil, err
			}
			errs = append(errs, channel.Name+": "+err.Error())
			continue
		}
		started := time.Now()
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, UpstreamAPIURL(channel.BaseURL, "/chat/completions"), bytes.NewReader(upstreamBody))
		if err != nil {
			_ = rdb.Release(context.Background(), a.Redis, lease)
			errs = append(errs, channel.Name+": "+err.Error())
			continue
		}
		req.Header.Set("Authorization", "Bearer "+apiKey)
		req.Header.Set("Content-Type", "application/json")
		fetch := FetchWithTimeout
		if body.Stream {
			fetch = FetchStreamWithResponseHeaderTimeout
		}
		resp, err := fetch(ctx, http.DefaultClient, req, a.Config.UpstreamTimeoutMs)
		latencyMs := time.Since(started).Milliseconds()
		if err != nil {
			_ = rdb.Release(context.Background(), a.Redis, lease)
			_ = a.RecordUpstreamChannelFailure(context.Background(), RecordUpstreamChannelFailureInput{
				ID:              channel.ID,
				Message:         err.Error(),
				CooldownMinutes: int64(a.Config.ChannelFailureCooldownMinutes),
				Timeout:         strings.Contains(strings.ToLower(err.Error()), "超时") || strings.Contains(strings.ToLower(err.Error()), "timeout"),
			})
			errs = append(errs, channel.Name+": "+err.Error())
			continue
		}
		if ShouldTryNextUpstreamStatus(resp.StatusCode) {
			_ = resp.Body.Close()
			_ = rdb.Release(context.Background(), a.Redis, lease)
			latencyValue := latencyMs
			_ = a.RecordUpstreamChannelFailure(context.Background(), RecordUpstreamChannelFailureInput{
				ID:              channel.ID,
				Message:         fmt.Sprintf("HTTP %d", resp.StatusCode),
				CooldownMinutes: int64(a.Config.ChannelFailureCooldownMinutes),
				LatencyMs:       &latencyValue,
			})
			errs = append(errs, channel.Name+": HTTP "+strconv.Itoa(resp.StatusCode))
			continue
		}
		latencyValue := latencyMs
		_ = a.RecordUpstreamChannelSuccess(context.Background(), channel.ID, &latencyValue)
		return &OpenAIUpstreamResult{
			Response:    resp,
			ChannelID:   &channel.ID,
			ChannelName: channel.Name,
			Lease:       &lease,
		}, nil
	}

	if len(channels) == 0 && model.Provider == "deepseek" {
		if strings.TrimSpace(a.Config.DeepseekApiKey) == "" {
			return nil, errors.New("没有可用上游渠道，且服务端未配置 DEEPSEEK_API_KEY")
		}
		req, err := http.NewRequestWithContext(
			ctx,
			http.MethodPost,
			UpstreamAPIURL(a.Config.DeepseekBaseURL, "/chat/completions"),
			bytes.NewReader(upstreamBody),
		)
		if err != nil {
			return nil, err
		}
		req.Header.Set("Authorization", "Bearer "+a.Config.DeepseekApiKey)
		req.Header.Set("Content-Type", "application/json")
		fetch := FetchWithTimeout
		if body.Stream {
			fetch = FetchStreamWithResponseHeaderTimeout
		}
		resp, err := fetch(ctx, http.DefaultClient, req, a.Config.UpstreamTimeoutMs)
		if err != nil {
			return nil, err
		}
		return &OpenAIUpstreamResult{
			Response:    resp,
			ChannelID:   nil,
			ChannelName: "DEEPSEEK_ENV",
		}, nil
	}
	if len(channels) == 0 {
		return nil, fmt.Errorf("没有可用的 %s 上游渠道，请先在后台渠道页添加并启用对应供应商渠道", model.Provider)
	}
	return nil, errors.New("所有上游渠道都不可用：" + strings.Join(errs, "；"))
}

func parseUnix(value string) int64 {
	if value == "" {
		return 0
	}
	if parsed, err := time.Parse(time.RFC3339Nano, value); err == nil {
		return parsed.Unix()
	}
	return 0
}

func usageNumbers(usage *ChatUsage, estimatedPrompt, estimatedCompletion int64) usageNumbersResult {
	promptTokens := maxInt64(1, pickUsageValue(usageField(usage, "prompt"), estimatedPrompt))
	completionTokens := maxInt64(0, pickUsageValue(usageField(usage, "completion"), estimatedCompletion))
	rawCacheHit := usageField(usage, "cache_hit")
	rawCacheMiss := usageField(usage, "cache_miss")
	hasCacheUsage := rawCacheHit >= 0 || rawCacheMiss >= 0
	promptCacheHitTokens := int64(0)
	promptCacheMissTokens := promptTokens
	if hasCacheUsage {
		if rawCacheHit >= 0 {
			promptCacheHitTokens = rawCacheHit
		} else if rawCacheMiss >= 0 {
			promptCacheHitTokens = maxInt64(0, promptTokens-rawCacheMiss)
		}
		if rawCacheMiss >= 0 {
			promptCacheMissTokens = rawCacheMiss
		} else {
			promptCacheMissTokens = maxInt64(0, promptTokens-promptCacheHitTokens)
		}
	}
	totalTokens := maxInt64(promptTokens+completionTokens, pickUsageValue(usageField(usage, "total"), 0))
	return usageNumbersResult{
		PromptTokens:          promptTokens,
		PromptCacheHitTokens:  promptCacheHitTokens,
		PromptCacheMissTokens: promptCacheMissTokens,
		CompletionTokens:      completionTokens,
		TotalTokens:           totalTokens,
	}
}

func extractOpenAIUsage(data map[string]any) *ChatUsage {
	raw, ok := data["usage"]
	if !ok {
		return nil
	}
	row, ok := raw.(map[string]any)
	if !ok {
		return nil
	}
	return &ChatUsage{
		PromptTokens:          numberFromAny(row["prompt_tokens"]),
		PromptCacheHitTokens:  numberFromAny(row["prompt_cache_hit_tokens"]),
		PromptCacheMissTokens: numberFromAny(row["prompt_cache_miss_tokens"]),
		CompletionTokens:      numberFromAny(row["completion_tokens"]),
		TotalTokens:           numberFromAny(row["total_tokens"]),
	}
}

func parseUsageFromSSELine(line string) *ChatUsage {
	line = strings.TrimSpace(line)
	if !strings.HasPrefix(line, "data:") {
		return nil
	}
	payload := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
	if payload == "" || payload == "[DONE]" {
		return nil
	}
	parsed := SafeJSONParse([]byte(payload), map[string]any{})
	return extractOpenAIUsage(parsed)
}

func bearerToken(r *http.Request) string {
	header := strings.TrimSpace(r.Header.Get("Authorization"))
	if !strings.HasPrefix(strings.ToLower(header), "bearer ") {
		return ""
	}
	return strings.TrimSpace(header[7:])
}

func estimateOpenAICompletionTokens(body OpenAIChatRequestBody, fallback int) int64 {
	if body.MaxTokens != nil && *body.MaxTokens > 0 {
		return *body.MaxTokens
	}
	if body.MaxCompletionTokens != nil && *body.MaxCompletionTokens > 0 {
		return *body.MaxCompletionTokens
	}
	return int64(fallback)
}

func cloneOpenAIBody(body OpenAIChatRequestBody, upstreamModel string, defaultMaxTokens int) []byte {
	payload := make(map[string]any, len(body.Extras)+6)
	for k, v := range body.Extras {
		payload[k] = v
	}
	payload["model"] = upstreamModel
	payload["messages"] = body.Messages
	payload["stream"] = body.Stream
	if body.MaxTokens != nil {
		payload["max_tokens"] = *body.MaxTokens
	} else if body.MaxCompletionTokens == nil {
		payload["max_tokens"] = int64(defaultMaxTokens)
	}
	if body.MaxCompletionTokens != nil {
		payload["max_completion_tokens"] = *body.MaxCompletionTokens
	}
	if body.Stream {
		streamOptions := map[string]any{}
		if current, ok := payload["stream_options"].(map[string]any); ok && current != nil {
			for k, v := range current {
				streamOptions[k] = v
			}
		}
		streamOptions["include_usage"] = true
		payload["stream_options"] = streamOptions
	}
	raw, _ := json.Marshal(payload)
	return raw
}

func parseOpenAIChatRequestBody(raw map[string]any) (OpenAIChatRequestBody, error) {
	body := OpenAIChatRequestBody{
		Extras: make(map[string]any, len(raw)),
	}
	for k, v := range raw {
		body.Extras[k] = v
	}
	if model, ok := raw["model"].(string); ok {
		body.Model = model
	}
	if messages, ok := raw["messages"].([]any); ok {
		body.Messages = messages
	}
	if stream, ok := raw["stream"].(bool); ok {
		body.Stream = stream
	}
	if maxTokens, ok, err := optionalInt64Field(raw, "max_tokens"); err != nil {
		return OpenAIChatRequestBody{}, err
	} else if ok {
		body.MaxTokens = &maxTokens
	}
	if maxCompletionTokens, ok, err := optionalInt64Field(raw, "max_completion_tokens"); err != nil {
		return OpenAIChatRequestBody{}, err
	} else if ok {
		body.MaxCompletionTokens = &maxCompletionTokens
	}
	if streamOptions, ok := raw["stream_options"].(map[string]any); ok {
		body.StreamOptions = streamOptions
	}
	return body, nil
}

func copyResponseHeaders(dst, src http.Header) {
	for key, values := range src {
		if strings.EqualFold(key, "Content-Length") {
			continue
		}
		dst.Del(key)
		for _, value := range values {
			dst.Add(key, value)
		}
	}
}

func pickUsageValue(value, fallback int64) int64 {
	if value > 0 {
		return value
	}
	return fallback
}

func usageField(usage *ChatUsage, field string) int64 {
	if usage == nil {
		return -1
	}
	switch field {
	case "prompt":
		return usage.PromptTokens
	case "cache_hit":
		return usage.PromptCacheHitTokens
	case "cache_miss":
		return usage.PromptCacheMissTokens
	case "completion":
		return usage.CompletionTokens
	case "total":
		return usage.TotalTokens
	default:
		return -1
	}
}

func numberFromAny(value any) int64 {
	switch v := value.(type) {
	case float64:
		return int64(v)
	case int64:
		return v
	case int:
		return int64(v)
	case json.Number:
		out, _ := v.Int64()
		return out
	default:
		return 0
	}
}

func trimBytesText(raw []byte, limit int) string {
	text := string(raw)
	if len(text) <= limit {
		return text
	}
	return text[:limit]
}

func writeOpenAIConcurrencyError(w http.ResponseWriter, err error) {
	var limitErr *rdb.ConcurrencyLimitError
	if errors.As(err, &limitErr) {
		status := http.StatusTooManyRequests
		if limitErr.Scope == "upstream" {
			status = http.StatusServiceUnavailable
		}
		writeOpenAIError(w, status, limitErr.Error(), "concurrency_exceeded")
		return
	}
	writeOpenAIError(w, http.StatusInternalServerError, err.Error(), "relay_error")
}

func openAIErrorHTTPStatus(err error) int {
	var limitErr *rdb.ConcurrencyLimitError
	if errors.As(err, &limitErr) {
		if limitErr.Scope == "upstream" {
			return http.StatusServiceUnavailable
		}
		return http.StatusTooManyRequests
	}
	return http.StatusInternalServerError
}

func openAIErrorCode(err error) string {
	var limitErr *rdb.ConcurrencyLimitError
	if errors.As(err, &limitErr) {
		return "concurrency_exceeded"
	}
	return "relay_error"
}

func isUpstreamConcurrencyError(err error) bool {
	var limitErr *rdb.ConcurrencyLimitError
	return errors.As(err, &limitErr) && limitErr.Scope == "upstream"
}

func int64Ptr(value int64) *int64 {
	return &value
}
