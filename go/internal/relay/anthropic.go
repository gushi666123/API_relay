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

type AnthropicRequestBody struct {
	Model     string         `json:"model"`
	Messages  []any          `json:"messages"`
	System    any            `json:"system,omitempty"`
	MaxTokens *int64         `json:"max_tokens,omitempty"`
	Stream    bool           `json:"stream"`
	Extras    map[string]any `json:"-"`
}

type AnthropicUpstreamResult struct {
	Response    *http.Response
	ChannelID   int64
	ChannelName string
	Lease       *rdb.ConcurrencyLease
}

func MessagesHandler(w http.ResponseWriter, r *http.Request) {
	app, err := DefaultApp()
	if err != nil {
		writeAnthropicError(w, http.StatusInternalServerError, err.Error(), "api_error")
		return
	}
	token := anthropicToken(r)
	if token == "" {
		writeAnthropicError(w, http.StatusUnauthorized, "缺少 x-api-key 或 Authorization: Bearer API Key", "authentication_error")
		return
	}
	auth, err := app.AuthenticateAPIKey(r.Context(), token)
	if err != nil {
		writeAnthropicError(w, http.StatusInternalServerError, err.Error(), "api_error")
		return
	}
	if auth == nil {
		writeAnthropicError(w, http.StatusUnauthorized, "API Key 无效或已禁用", "authentication_error")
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
		writeAnthropicConcurrencyError(w, err)
		return
	}
	defer func() {
		_ = rdb.Release(context.Background(), app.Redis, requestLease)
	}()

	rateLimit, err := rdb.CheckMinuteRateLimit(r.Context(), app.Redis, auth.APIKey.ID, int(auth.APIKey.RateLimitPerMinute))
	if err != nil {
		writeAnthropicError(w, http.StatusInternalServerError, err.Error(), "api_error")
		return
	}
	if !rateLimit.Allowed {
		w.Header().Set("Retry-After", strconv.Itoa(rateLimit.RetryAfterSeconds))
		writeAnthropicError(w, http.StatusTooManyRequests, fmt.Sprintf("请求过于频繁，请 %d 秒后再试", rateLimit.RetryAfterSeconds), "rate_limit_error")
		return
	}
	if rateLimit.Remaining != nil {
		w.Header().Set("X-RateLimit-Remaining", strconv.Itoa(*rateLimit.Remaining))
	}

	rawBody, err := DecodeJSONObjectBody(w, r)
	if err != nil {
		writeAnthropicError(w, http.StatusBadRequest, "请求体必须是 JSON 对象", "invalid_request_error")
		return
	}
	body, err := parseAnthropicRequestBody(rawBody)
	if err != nil {
		writeAnthropicError(w, http.StatusBadRequest, err.Error(), "invalid_request_error")
		return
	}
	if strings.TrimSpace(body.Model) == "" {
		writeAnthropicError(w, http.StatusBadRequest, "缺少 model", "invalid_request_error")
		return
	}
	if len(body.Messages) == 0 {
		writeAnthropicError(w, http.StatusBadRequest, "缺少 messages 数组", "invalid_request_error")
		return
	}

	model, err := app.GetModelByPublicName(r.Context(), body.Model)
	if err != nil {
		writeAnthropicError(w, http.StatusInternalServerError, err.Error(), "api_error")
		return
	}
	if model == nil || model.IsActive == 0 {
		writeAnthropicError(w, http.StatusNotFound, "模型未启用："+body.Model, "not_found_error")
		return
	}

	estimatedPromptTokens := EstimateTextTokens(map[string]any{
		"system":   body.System,
		"messages": body.Messages,
	})
	estimatedCompletionTokens := int64(app.Config.DefaultMaxTokens)
	if body.MaxTokens != nil && *body.MaxTokens > 0 {
		estimatedCompletionTokens = *body.MaxTokens
	}
	if err := app.ValidateAPIKeyRequestLimits(
		r.Context(),
		auth.APIKey,
		*model,
		auth.Customer,
		estimatedPromptTokens,
		estimatedCompletionTokens,
	); err != nil {
		writeAnthropicError(w, http.StatusForbidden, err.Error(), "permission_error")
		return
	}

	if body.Stream {
		app.handleAnthropicStream(w, r, body, auth, *model, estimatedPromptTokens, estimatedCompletionTokens)
		return
	}
	app.handleAnthropicNonStream(w, r, body, auth, *model, estimatedPromptTokens, estimatedCompletionTokens)
}

func (a *App) handleAnthropicNonStream(
	w http.ResponseWriter,
	r *http.Request,
	body AnthropicRequestBody,
	auth *AuthContext,
	model ModelConfig,
	estimatedPromptTokens, estimatedCompletionTokens int64,
) {
	reservation, err := a.ReserveBalance(r.Context(), auth.Customer.ID, auth.APIKey.ID, model, estimatedPromptTokens, estimatedCompletionTokens)
	if err != nil {
		writeAnthropicError(w, http.StatusForbidden, err.Error(), "permission_error")
		return
	}
	callLogID, err := a.CreateCallLog(r.Context(), auth.Customer.ID, auth.APIKey.ID, model.ID, &reservation.ID, "", false, "started", nil)
	if err != nil {
		_ = a.ReleaseReservation(r.Context(), reservation.ID, "创建调用日志失败，释放预扣")
		writeAnthropicError(w, http.StatusInternalServerError, err.Error(), "api_error")
		return
	}

	result, err := a.forwardAnthropicToUpstream(r.Context(), body, model)
	if err != nil {
		_ = a.ReleaseReservation(r.Context(), reservation.ID, "Anthropic 请求异常，释放预扣")
		status := anthropicErrorHTTPStatus(err)
		_ = a.FinishCallLog(r.Context(), callLogID, FinishCallLogInput{
			Status:       "failed",
			HTTPStatus:   int64Ptr(int64(status)),
			ErrorMessage: err.Error(),
		})
		writeAnthropicError(w, status, err.Error(), anthropicErrorType(err))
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
			UpstreamChannelID:   &result.ChannelID,
			UpstreamChannelName: result.ChannelName,
			ErrorMessage:        err.Error(),
		})
		writeAnthropicError(w, http.StatusBadGateway, err.Error(), "api_error")
		return
	}

	parsed := SafeJSONParse(raw, map[string]any{})
	if result.Response.StatusCode >= 400 || isWrappedAnthropicError(parsed) {
		status := result.Response.StatusCode
		if status < 400 {
			status = http.StatusBadGateway
		}
		_ = a.ReleaseReservation(r.Context(), reservation.ID, "Anthropic 上游请求失败，释放预扣")
		_ = a.FinishCallLog(r.Context(), callLogID, FinishCallLogInput{
			Status:              "failed",
			HTTPStatus:          int64Ptr(int64(status)),
			UpstreamChannelID:   &result.ChannelID,
			UpstreamChannelName: result.ChannelName,
			ErrorMessage:        anthropicWrappedErrorMessage(parsed, trimBytesText(raw, 1000)),
		})
		writeAnthropicError(w, status, anthropicWrappedErrorMessage(parsed, trimBytesText(raw, 1000)), "api_error")
		return
	}

	usage := extractAnthropicUsage(parsed)
	promptTokens := maxInt64(1, pickUsageValue(usageField(usage, "prompt"), estimatedPromptTokens))
	completionTokens := maxInt64(0, pickUsageValue(usageField(usage, "completion"), estimatedCompletionTokens))
	totalTokens := maxInt64(promptTokens+completionTokens, pickUsageValue(usageField(usage, "total"), 0))

	actualCents, settleErr := a.SettleReservation(
		r.Context(),
		reservation.ID,
		promptTokens,
		0,
		promptTokens,
		completionTokens,
		model,
	)
	if settleErr != nil {
		_ = a.ReleaseReservation(r.Context(), reservation.ID, "Anthropic 结算失败，释放预扣")
		_ = a.FinishCallLog(r.Context(), callLogID, FinishCallLogInput{
			Status:              "failed",
			HTTPStatus:          int64Ptr(int64(http.StatusInternalServerError)),
			UpstreamChannelID:   &result.ChannelID,
			UpstreamChannelName: result.ChannelName,
			ErrorMessage:        settleErr.Error(),
		})
		writeAnthropicError(w, http.StatusInternalServerError, settleErr.Error(), "api_error")
		return
	}

	_ = a.FinishCallLog(r.Context(), callLogID, FinishCallLogInput{
		Status:                "succeeded",
		HTTPStatus:            int64Ptr(int64(result.Response.StatusCode)),
		UpstreamChannelID:     &result.ChannelID,
		UpstreamChannelName:   result.ChannelName,
		PromptTokens:          int64Ptr(promptTokens),
		PromptCacheHitTokens:  int64Ptr(0),
		PromptCacheMissTokens: int64Ptr(promptTokens),
		CompletionTokens:      int64Ptr(completionTokens),
		TotalTokens:           int64Ptr(totalTokens),
		CostCents:             int64Ptr(actualCents),
	})

	copyResponseHeaders(w.Header(), result.Response.Header)
	w.WriteHeader(result.Response.StatusCode)
	_, _ = w.Write(raw)
}

func (a *App) handleAnthropicStream(
	w http.ResponseWriter,
	r *http.Request,
	body AnthropicRequestBody,
	auth *AuthContext,
	model ModelConfig,
	estimatedPromptTokens, estimatedCompletionTokens int64,
) {
	reservation, err := a.ReserveBalance(r.Context(), auth.Customer.ID, auth.APIKey.ID, model, estimatedPromptTokens, estimatedCompletionTokens)
	if err != nil {
		writeAnthropicError(w, http.StatusForbidden, err.Error(), "permission_error")
		return
	}
	callLogID, err := a.CreateCallLog(r.Context(), auth.Customer.ID, auth.APIKey.ID, model.ID, &reservation.ID, "", true, "started", nil)
	if err != nil {
		_ = a.ReleaseReservation(r.Context(), reservation.ID, "创建调用日志失败，释放预扣")
		writeAnthropicError(w, http.StatusInternalServerError, err.Error(), "api_error")
		return
	}

	result, err := a.forwardAnthropicToUpstream(r.Context(), body, model)
	if err != nil {
		_ = a.ReleaseReservation(r.Context(), reservation.ID, "Anthropic 流式请求异常，释放预扣")
		status := anthropicErrorHTTPStatus(err)
		_ = a.FinishCallLog(r.Context(), callLogID, FinishCallLogInput{
			Status:       "failed",
			HTTPStatus:   int64Ptr(int64(status)),
			ErrorMessage: err.Error(),
		})
		writeAnthropicError(w, status, err.Error(), anthropicErrorType(err))
		return
	}
	if result.Lease != nil {
		defer func() {
			_ = rdb.Release(context.Background(), a.Redis, *result.Lease)
		}()
	}
	defer result.Response.Body.Close()

	contentType := strings.ToLower(result.Response.Header.Get("Content-Type"))
	if result.Response.StatusCode >= 400 || !strings.Contains(contentType, "text/event-stream") {
		raw, _ := io.ReadAll(result.Response.Body)
		parsed := SafeJSONParse(raw, map[string]any{})
		status := result.Response.StatusCode
		if status < 400 {
			status = http.StatusBadGateway
		}
		_ = a.ReleaseReservation(r.Context(), reservation.ID, "Anthropic 上游流式请求失败，释放预扣")
		_ = a.FinishCallLog(r.Context(), callLogID, FinishCallLogInput{
			Status:              "failed",
			HTTPStatus:          int64Ptr(int64(status)),
			UpstreamChannelID:   &result.ChannelID,
			UpstreamChannelName: result.ChannelName,
			ErrorMessage:        anthropicWrappedErrorMessage(parsed, trimBytesText(raw, 1000)),
		})
		writeAnthropicError(w, status, anthropicWrappedErrorMessage(parsed, trimBytesText(raw, 1000)), "api_error")
		return
	}

	flusher, ok := w.(http.Flusher)
	if !ok {
		_ = a.ReleaseReservation(r.Context(), reservation.ID, "当前服务不支持流式输出，释放预扣")
		_ = a.FinishCallLog(r.Context(), callLogID, FinishCallLogInput{
			Status:              "failed",
			HTTPStatus:          int64Ptr(int64(http.StatusInternalServerError)),
			UpstreamChannelID:   &result.ChannelID,
			UpstreamChannelName: result.ChannelName,
			ErrorMessage:        "当前服务不支持流式输出",
		})
		writeAnthropicError(w, http.StatusInternalServerError, "当前服务不支持流式输出", "api_error")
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
				UpstreamChannelID:   &result.ChannelID,
				UpstreamChannelName: result.ChannelName,
				ErrorMessage:        "客户端断开连接",
			})
		})
	})
	defer stopWatchingDisconnect()
	var lastUsage *ChatUsage
	for {
		if err := r.Context().Err(); err != nil {
			finalizer.Run(func(finalizeCtx context.Context) {
				_ = a.ReleaseReservation(finalizeCtx, reservation.ID, "客户端断开，释放预扣")
				_ = a.FinishCallLog(finalizeCtx, callLogID, FinishCallLogInput{
					Status:              "cancelled",
					HTTPStatus:          int64Ptr(499),
					UpstreamChannelID:   &result.ChannelID,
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
							UpstreamChannelID:   &result.ChannelID,
							UpstreamChannelName: result.ChannelName,
							ErrorMessage:        "客户端断开连接",
						})
					})
					return
				}
				finalizer.Run(func(finalizeCtx context.Context) {
					_ = a.ReleaseReservation(finalizeCtx, reservation.ID, "Anthropic 流式写出失败，释放预扣")
					_ = a.FinishCallLog(finalizeCtx, callLogID, FinishCallLogInput{
						Status:              "failed",
						HTTPStatus:          int64Ptr(int64(http.StatusBadGateway)),
						UpstreamChannelID:   &result.ChannelID,
						UpstreamChannelName: result.ChannelName,
						ErrorMessage:        err.Error(),
					})
				})
				return
			}
			text := strings.TrimSpace(string(line))
			if strings.HasPrefix(text, "data:") {
				payload := strings.TrimSpace(strings.TrimPrefix(text, "data:"))
				if payload != "" && payload != "[DONE]" {
					parsed := SafeJSONParse([]byte(payload), map[string]any{})
					if usage := extractAnthropicUsage(parsed); usage != nil {
						lastUsage = usage
					}
				}
			}
		}
		if readErr != nil {
			if errors.Is(readErr, io.EOF) {
				break
			}
			status := "failed"
			httpStatus := int64Ptr(int64(http.StatusBadGateway))
			errorMessage := readErr.Error()
			note := "Anthropic 流式读取失败，释放预扣"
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
					UpstreamChannelID:   &result.ChannelID,
					UpstreamChannelName: result.ChannelName,
					ErrorMessage:        errorMessage,
				})
			})
			return
		}
	}

	promptTokens := maxInt64(1, pickUsageValue(usageField(lastUsage, "prompt"), estimatedPromptTokens))
	completionTokens := maxInt64(0, pickUsageValue(usageField(lastUsage, "completion"), estimatedCompletionTokens))
	totalTokens := maxInt64(promptTokens+completionTokens, pickUsageValue(usageField(lastUsage, "total"), 0))
	finalizeCtx, cancel := finalizeContext()
	defer cancel()
	actualCents, settleErr := a.SettleReservation(
		finalizeCtx,
		reservation.ID,
		promptTokens,
		0,
		promptTokens,
		completionTokens,
		model,
	)
	if settleErr != nil {
		_ = a.ReleaseReservation(finalizeCtx, reservation.ID, "Anthropic 流式结算失败，释放预扣")
		_ = a.FinishCallLog(finalizeCtx, callLogID, FinishCallLogInput{
			Status:              "failed",
			HTTPStatus:          int64Ptr(int64(http.StatusInternalServerError)),
			UpstreamChannelID:   &result.ChannelID,
			UpstreamChannelName: result.ChannelName,
			ErrorMessage:        settleErr.Error(),
		})
		return
	}
	_ = a.FinishCallLog(finalizeCtx, callLogID, FinishCallLogInput{
		Status:                "succeeded",
		HTTPStatus:            int64Ptr(int64(result.Response.StatusCode)),
		UpstreamChannelID:     &result.ChannelID,
		UpstreamChannelName:   result.ChannelName,
		PromptTokens:          int64Ptr(promptTokens),
		PromptCacheHitTokens:  int64Ptr(0),
		PromptCacheMissTokens: int64Ptr(promptTokens),
		CompletionTokens:      int64Ptr(completionTokens),
		TotalTokens:           int64Ptr(totalTokens),
		CostCents:             int64Ptr(actualCents),
	})
}

func (a *App) forwardAnthropicToUpstream(ctx context.Context, body AnthropicRequestBody, model ModelConfig) (*AnthropicUpstreamResult, error) {
	upstreamBody := cloneAnthropicBody(body, model.UpstreamName)
	channels, err := a.ListActiveUpstreamChannelsForModel(ctx, model, "anthropic")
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
		var resp *http.Response
		for _, url := range UpstreamAPIURLCandidates(channel.BaseURL, "/messages", "anthropic") {
			req, reqErr := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(upstreamBody))
			if reqErr != nil {
				resp = nil
				err = reqErr
				break
			}
			req.Header.Set("x-api-key", apiKey)
			req.Header.Set("Authorization", "Bearer "+apiKey)
			req.Header.Set("anthropic-version", "2023-06-01")
			req.Header.Set("content-type", "application/json")
			fetch := FetchWithTimeout
			if body.Stream {
				fetch = FetchStreamWithResponseHeaderTimeout
			}
			resp, err = fetch(ctx, http.DefaultClient, req, a.Config.UpstreamTimeoutMs)
			if err != nil || resp == nil || resp.StatusCode != http.StatusNotFound {
				break
			}
			_ = resp.Body.Close()
		}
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
		if resp == nil {
			_ = rdb.Release(context.Background(), a.Redis, lease)
			errs = append(errs, channel.Name+": 未生成可用请求地址")
			continue
		}
		contentType := strings.ToLower(resp.Header.Get("Content-Type"))
		if ShouldTryNextUpstreamStatus(resp.StatusCode) || (resp.StatusCode < 400 && strings.Contains(contentType, "text/html")) {
			msg := fmt.Sprintf("HTTP %d", resp.StatusCode)
			if strings.Contains(contentType, "text/html") {
				msg = "返回 HTML 页面，不是 Anthropic API 响应，请检查 Base URL"
			}
			_ = resp.Body.Close()
			_ = rdb.Release(context.Background(), a.Redis, lease)
			latencyValue := latencyMs
			_ = a.RecordUpstreamChannelFailure(context.Background(), RecordUpstreamChannelFailureInput{
				ID:              channel.ID,
				Message:         msg,
				CooldownMinutes: int64(a.Config.ChannelFailureCooldownMinutes),
				LatencyMs:       &latencyValue,
			})
			errs = append(errs, channel.Name+": "+msg)
			continue
		}
		latencyValue := latencyMs
		_ = a.RecordUpstreamChannelSuccess(context.Background(), channel.ID, &latencyValue)
		return &AnthropicUpstreamResult{
			Response:    resp,
			ChannelID:   channel.ID,
			ChannelName: channel.Name,
			Lease:       &lease,
		}, nil
	}
	if len(channels) == 0 {
		return nil, fmt.Errorf("没有可用的 %s Anthropic / Claude 上游渠道", model.Provider)
	}
	return nil, errors.New("所有 Anthropic 上游渠道都不可用：" + strings.Join(errs, "；"))
}

func anthropicToken(r *http.Request) string {
	if value := strings.TrimSpace(r.Header.Get("x-api-key")); value != "" {
		return value
	}
	return bearerToken(r)
}

func cloneAnthropicBody(body AnthropicRequestBody, upstreamModel string) []byte {
	payload := make(map[string]any, len(body.Extras)+5)
	for k, v := range body.Extras {
		payload[k] = v
	}
	payload["model"] = upstreamModel
	payload["messages"] = body.Messages
	payload["stream"] = body.Stream
	if body.System != nil {
		payload["system"] = body.System
	}
	if body.MaxTokens != nil {
		payload["max_tokens"] = *body.MaxTokens
	}
	raw, _ := json.Marshal(payload)
	return raw
}

func parseAnthropicRequestBody(raw map[string]any) (AnthropicRequestBody, error) {
	body := AnthropicRequestBody{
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
	body.System = raw["system"]
	if stream, ok := raw["stream"].(bool); ok {
		body.Stream = stream
	}
	if maxTokens, ok, err := optionalInt64Field(raw, "max_tokens"); err != nil {
		return AnthropicRequestBody{}, err
	} else if ok {
		body.MaxTokens = &maxTokens
	}
	return body, nil
}

func extractAnthropicUsage(data map[string]any) *ChatUsage {
	raw, ok := data["usage"]
	if !ok {
		return nil
	}
	row, ok := raw.(map[string]any)
	if !ok {
		return nil
	}
	inputTokens := numberFromAny(row["input_tokens"])
	outputTokens := numberFromAny(row["output_tokens"])
	return &ChatUsage{
		PromptTokens:     inputTokens,
		CompletionTokens: outputTokens,
		TotalTokens:      inputTokens + outputTokens,
	}
}

func isWrappedAnthropicError(data map[string]any) bool {
	if kind, ok := data["type"].(string); ok && kind == "error" {
		return true
	}
	if success, ok := data["success"].(bool); ok && !success {
		return true
	}
	if data["code"] != nil && data["msg"] != nil {
		return true
	}
	if _, ok := data["error"].(map[string]any); ok {
		return true
	}
	return false
}

func anthropicWrappedErrorMessage(data map[string]any, fallback string) string {
	if msg, ok := data["msg"].(string); ok && strings.TrimSpace(msg) != "" {
		return msg
	}
	if errValue, ok := data["error"].(map[string]any); ok {
		if msg, ok := errValue["message"].(string); ok && strings.TrimSpace(msg) != "" {
			return msg
		}
	}
	if msg, ok := data["message"].(string); ok && strings.TrimSpace(msg) != "" {
		return msg
	}
	return fallback
}

func writeAnthropicConcurrencyError(w http.ResponseWriter, err error) {
	var limitErr *rdb.ConcurrencyLimitError
	if errors.As(err, &limitErr) {
		status := http.StatusTooManyRequests
		if limitErr.Scope == "upstream" {
			status = http.StatusServiceUnavailable
		}
		writeAnthropicError(w, status, limitErr.Error(), "rate_limit_error")
		return
	}
	writeAnthropicError(w, http.StatusInternalServerError, err.Error(), "api_error")
}

func anthropicErrorHTTPStatus(err error) int {
	var limitErr *rdb.ConcurrencyLimitError
	if errors.As(err, &limitErr) {
		if limitErr.Scope == "upstream" {
			return http.StatusServiceUnavailable
		}
		return http.StatusTooManyRequests
	}
	return http.StatusInternalServerError
}

func anthropicErrorType(err error) string {
	var limitErr *rdb.ConcurrencyLimitError
	if errors.As(err, &limitErr) {
		return "rate_limit_error"
	}
	return "api_error"
}
