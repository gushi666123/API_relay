package relay

import (
	"encoding/json"
	"testing"
)

func TestCloneOpenAIBodyPreservesExtrasAndDefaultMaxTokens(t *testing.T) {
	body, err := parseOpenAIChatRequestBody(map[string]any{
		"model":       "public-model",
		"messages":    []any{map[string]any{"role": "user", "content": "ping"}},
		"stream":      true,
		"temperature": json.Number("0.7"),
		"tools":       []any{map[string]any{"type": "function"}},
	})
	if err != nil {
		t.Fatalf("parseOpenAIChatRequestBody error = %v", err)
	}

	raw := cloneOpenAIBody(body, "upstream-model", 2048)
	var payload map[string]any
	if err := json.Unmarshal(raw, &payload); err != nil {
		t.Fatalf("json.Unmarshal error = %v", err)
	}

	if payload["model"] != "upstream-model" {
		t.Fatalf("model = %v, want upstream-model", payload["model"])
	}
	if payload["temperature"] != float64(0.7) {
		t.Fatalf("temperature = %v, want 0.7", payload["temperature"])
	}
	if payload["max_tokens"] != float64(2048) {
		t.Fatalf("max_tokens = %v, want 2048", payload["max_tokens"])
	}
	streamOptions, ok := payload["stream_options"].(map[string]any)
	if !ok {
		t.Fatalf("stream_options missing or invalid: %#v", payload["stream_options"])
	}
	if streamOptions["include_usage"] != true {
		t.Fatalf("include_usage = %#v, want true", streamOptions["include_usage"])
	}
}

func TestCloneAnthropicBodyPreservesExtras(t *testing.T) {
	body, err := parseAnthropicRequestBody(map[string]any{
		"model":      "claude-public",
		"messages":   []any{map[string]any{"role": "user", "content": "hello"}},
		"stream":     true,
		"metadata":   map[string]any{"trace": "abc"},
		"top_k":      json.Number("3"),
		"max_tokens": json.Number("256"),
	})
	if err != nil {
		t.Fatalf("parseAnthropicRequestBody error = %v", err)
	}

	raw := cloneAnthropicBody(body, "claude-upstream")
	var payload map[string]any
	if err := json.Unmarshal(raw, &payload); err != nil {
		t.Fatalf("json.Unmarshal error = %v", err)
	}

	if payload["model"] != "claude-upstream" {
		t.Fatalf("model = %v, want claude-upstream", payload["model"])
	}
	if payload["top_k"] != float64(3) {
		t.Fatalf("top_k = %v, want 3", payload["top_k"])
	}
	metadata, ok := payload["metadata"].(map[string]any)
	if !ok || metadata["trace"] != "abc" {
		t.Fatalf("metadata = %#v, want trace=abc", payload["metadata"])
	}
	if payload["max_tokens"] != float64(256) {
		t.Fatalf("max_tokens = %v, want 256", payload["max_tokens"])
	}
}
