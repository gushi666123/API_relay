package relay

import (
	"encoding/json"
	"fmt"
)

func optionalInt64Field(raw map[string]any, key string) (int64, bool, error) {
	value, ok := raw[key]
	if !ok || value == nil {
		return 0, false, nil
	}
	switch typed := value.(type) {
	case json.Number:
		out, err := typed.Int64()
		if err != nil {
			return 0, false, fmt.Errorf("%s 必须是整数", key)
		}
		return out, true, nil
	case float64:
		return int64(typed), true, nil
	case int64:
		return typed, true, nil
	case int:
		return int64(typed), true, nil
	default:
		return 0, false, fmt.Errorf("%s 必须是整数", key)
	}
}
