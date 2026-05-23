package relay

import "math"

func CostMicroCents(promptTokens, completionTokens, inputPrice, outputPrice int64) int64 {
	return int64(math.Ceil(float64(promptTokens*inputPrice)/1_000_000.0)) +
		int64(math.Ceil(float64(completionTokens*outputPrice)/1_000_000.0))
}

func CostMicroCentsDetailed(
	promptCacheHitTokens,
	promptCacheMissTokens,
	completionTokens,
	cacheHitInputPrice,
	cacheMissInputPrice,
	outputPrice int64,
) int64 {
	return int64(math.Ceil(float64(promptCacheHitTokens*cacheHitInputPrice)/1_000_000.0)) +
		int64(math.Ceil(float64(promptCacheMissTokens*cacheMissInputPrice)/1_000_000.0)) +
		int64(math.Ceil(float64(completionTokens*outputPrice)/1_000_000.0))
}

func MicroCentsToBillableCents(microCents int64) int64 {
	if microCents <= 0 {
		return 0
	}
	cents := int64(math.Ceil(float64(microCents) / 10_000.0))
	if cents < 1 {
		return 1
	}
	return cents
}
