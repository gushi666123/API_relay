package crypto

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"strings"

	"golang.org/x/crypto/scrypt"
)

const (
	apiKeyPrefix       = "sk-relay-"
	sessionCookieName  = "relay_admin_session"
	sessionTTLSeconds  = 60 * 60 * 12
	passwordSaltBytes  = 16
	passwordHashLength = 64
	sessionIDBytes     = 24
	gcmIVBytes         = 12
)

func HashAPIKey(apiKey string) string {
	sum := sha256.Sum256([]byte(apiKey))
	return hex.EncodeToString(sum[:])
}

func CreateAPIKey() (string, error) {
	buf := make([]byte, sessionIDBytes)
	if _, err := io.ReadFull(rand.Reader, buf); err != nil {
		return "", err
	}
	return apiKeyPrefix + base64.RawURLEncoding.EncodeToString(buf), nil
}

func EncryptText(secret, plaintext string) (string, error) {
	iv := make([]byte, gcmIVBytes)
	if _, err := io.ReadFull(rand.Reader, iv); err != nil {
		return "", err
	}
	return encryptTextWithIV(secret, plaintext, iv)
}

func DecryptText(secret, value string) (string, error) {
	parts := strings.Split(value, ":")
	if len(parts) != 4 || parts[0] != "v1" {
		return "", errors.New("invalid encrypted value format")
	}
	iv, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return "", err
	}
	tag, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return "", err
	}
	ciphertext, err := base64.RawURLEncoding.DecodeString(parts[3])
	if err != nil {
		return "", err
	}

	block, err := aes.NewCipher(deriveKey(secret))
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	if len(iv) != gcm.NonceSize() {
		return "", errors.New("invalid encrypted value iv length")
	}
	if len(tag) != gcm.Overhead() {
		return "", errors.New("invalid encrypted value tag length")
	}
	plain, err := gcm.Open(nil, iv, append(ciphertext, tag...), nil)
	if err != nil {
		return "", err
	}
	return string(plain), nil
}

func HashPassword(password string) (string, error) {
	salt := make([]byte, passwordSaltBytes)
	if _, err := io.ReadFull(rand.Reader, salt); err != nil {
		return "", err
	}
	return hashPasswordWithSalt(password, base64.RawURLEncoding.EncodeToString(salt))
}

func VerifyPassword(password, stored string) bool {
	parts := strings.Split(stored, ":")
	if len(parts) != 2 {
		return false
	}
	candidate, err := hashPasswordWithSalt(password, parts[0])
	if err != nil {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(candidate), []byte(stored)) == 1
}

func NewSessionID() (string, error) {
	buf := make([]byte, sessionIDBytes)
	if _, err := io.ReadFull(rand.Reader, buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

func SignSessionID(secret, sid string) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(sid))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func VerifySessionSignature(secret, sid, signature string) bool {
	expected := SignSessionID(secret, sid)
	return subtle.ConstantTimeCompare([]byte(expected), []byte(signature)) == 1
}

func SessionCookieName() string {
	return sessionCookieName
}

func SessionTTLSeconds() int {
	return sessionTTLSeconds
}

func encryptTextWithIV(secret, plaintext string, iv []byte) (string, error) {
	block, err := aes.NewCipher(deriveKey(secret))
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	if len(iv) != gcm.NonceSize() {
		return "", errors.New("invalid iv length")
	}
	sealed := gcm.Seal(nil, iv, []byte(plaintext), nil)
	tagSize := gcm.Overhead()
	ciphertext := sealed[:len(sealed)-tagSize]
	tag := sealed[len(sealed)-tagSize:]
	return fmt.Sprintf(
		"v1:%s:%s:%s",
		base64.RawURLEncoding.EncodeToString(iv),
		base64.RawURLEncoding.EncodeToString(tag),
		base64.RawURLEncoding.EncodeToString(ciphertext),
	), nil
}

func hashPasswordWithSalt(password, salt string) (string, error) {
	hash, err := scrypt.Key([]byte(password), []byte(salt), 16384, 8, 1, passwordHashLength)
	if err != nil {
		return "", err
	}
	return salt + ":" + base64.RawURLEncoding.EncodeToString(hash), nil
}

func deriveKey(secret string) []byte {
	sum := sha256.Sum256([]byte(secret))
	return sum[:]
}
