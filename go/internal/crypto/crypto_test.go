package crypto

import "encoding/base64"

import "testing"

func TestEncryptTextCompatibility(t *testing.T) {
	secret := "test-key-secret-123"
	iv, err := base64.RawURLEncoding.DecodeString("ABEiM0RVZneImaq7")
	if err != nil {
		t.Fatalf("decode iv failed: %v", err)
	}
	encrypted, err := encryptTextWithIV(secret, "hello 中文 relay", iv)
	if err != nil {
		t.Fatalf("encrypt failed: %v", err)
	}
	expected := "v1:ABEiM0RVZneImaq7:jmr-TcE3CTKS16awsIQpCQ:qVrs9sWZqSrGmLzqU9bL003Q"
	if encrypted != expected {
		t.Fatalf("unexpected encrypted value: %s", encrypted)
	}
}

func TestDecryptTextCompatibility(t *testing.T) {
	secret := "test-key-secret-123"
	encrypted := "v1:ABEiM0RVZneImaq7:jmr-TcE3CTKS16awsIQpCQ:qVrs9sWZqSrGmLzqU9bL003Q"
	plain, err := DecryptText(secret, encrypted)
	if err != nil {
		t.Fatalf("decrypt failed: %v", err)
	}
	if plain != "hello 中文 relay" {
		t.Fatalf("unexpected plaintext: %q", plain)
	}
}

func TestVerifyPasswordCompatibility(t *testing.T) {
	stored := "c2FsdC10ZXN0LXZhbHVl:Xr_ylYchCiPy2n1KccwpWNlR_D7YD1SLsnXSCrfnucVA9-GKiBcLcZf05K9w7b1GNDNyjoK0FAyfv1CtziV2cw"
	if !VerifyPassword("P@ssw0rd!", stored) {
		t.Fatal("expected password verification to succeed")
	}
	if VerifyPassword("wrong-password", stored) {
		t.Fatal("expected password verification to fail")
	}
}

func TestHashPasswordWithFixedSaltCompatibility(t *testing.T) {
	stored, err := hashPasswordWithSalt("P@ssw0rd!", "c2FsdC10ZXN0LXZhbHVl")
	if err != nil {
		t.Fatalf("hash password failed: %v", err)
	}
	expected := "c2FsdC10ZXN0LXZhbHVl:Xr_ylYchCiPy2n1KccwpWNlR_D7YD1SLsnXSCrfnucVA9-GKiBcLcZf05K9w7b1GNDNyjoK0FAyfv1CtziV2cw"
	if stored != expected {
		t.Fatalf("unexpected password hash: %s", stored)
	}
}

func TestHashAPIKeyCompatibility(t *testing.T) {
	expected := "526e209a69ad326ccb8358a4f85a05e09690fb9cae36f4a2613fc3a2078b5408"
	if got := HashAPIKey("sk-relay-example-key"); got != expected {
		t.Fatalf("unexpected hash: %s", got)
	}
}

func TestSessionSignatureCompatibility(t *testing.T) {
	secret := "session-secret-456"
	sid := "MTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0"
	expected := "n1qm5iBoXQDylrhb2JGMjhDp0DjIBijmlKDTU8SvUZk"
	if got := SignSessionID(secret, sid); got != expected {
		t.Fatalf("unexpected signature: %s", got)
	}
	if !VerifySessionSignature(secret, sid, expected) {
		t.Fatal("expected session signature verification to succeed")
	}
}

func TestDecryptTextRejectsInvalidNonceOrTagLengths(t *testing.T) {
	secret := "test-key-secret-123"
	tests := []string{
		"v1:short:jmr-TcE3CTKS16awsIQpCQ:qVrs9sWZqSrGmLzqU9bL003Q",
		"v1:ABEiM0RVZneImaq7:short:qVrs9sWZqSrGmLzqU9bL003Q",
	}

	for _, encrypted := range tests {
		if _, err := DecryptText(secret, encrypted); err == nil {
			t.Fatalf("expected invalid encrypted value %q to fail", encrypted)
		}
	}
}

func TestEncryptTextWithIVRejectsInvalidNonceLength(t *testing.T) {
	if _, err := encryptTextWithIV("test-key-secret-123", "hello", []byte("short")); err == nil {
		t.Fatal("expected invalid iv length to fail")
	}
}
