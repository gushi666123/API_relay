package relay

import (
	"testing"

	appconfig "api-relay/internal/config"
	appcrypto "api-relay/internal/crypto"
)

func TestGetAdminUpstreamChannelAPIKeyStateReturnsFullKeyWhenDecryptable(t *testing.T) {
	const secret = "test-key-secret-123"
	encrypted, err := appcrypto.EncryptText(secret, "sk-live-abc")
	if err != nil {
		t.Fatalf("EncryptText error = %v", err)
	}

	app := &App{Config: appconfig.Config{KeyEncryptionSecret: secret}}
	fullKey, statusMessage := app.getAdminUpstreamChannelAPIKeyState(UpstreamChannel{
		EncryptedAPIKey: encrypted,
	})

	if fullKey != "sk-live-abc" {
		t.Fatalf("fullKey = %q, want %q", fullKey, "sk-live-abc")
	}
	if statusMessage != "" {
		t.Fatalf("statusMessage = %q, want empty", statusMessage)
	}
}

func TestGetAdminUpstreamChannelAPIKeyStateReturnsStatusWhenDecryptFails(t *testing.T) {
	encrypted, err := appcrypto.EncryptText("old-secret", "sk-live-abc")
	if err != nil {
		t.Fatalf("EncryptText error = %v", err)
	}

	app := &App{Config: appconfig.Config{KeyEncryptionSecret: "new-secret"}}
	fullKey, statusMessage := app.getAdminUpstreamChannelAPIKeyState(UpstreamChannel{
		EncryptedAPIKey: encrypted,
	})

	if fullKey != "" {
		t.Fatalf("fullKey = %q, want empty", fullKey)
	}
	if statusMessage != upstreamChannelKeyUnavailableMessage {
		t.Fatalf("statusMessage = %q, want %q", statusMessage, upstreamChannelKeyUnavailableMessage)
	}
}
