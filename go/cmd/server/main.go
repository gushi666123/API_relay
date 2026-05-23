package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"api-relay/internal/admin"
	clientapp "api-relay/internal/client"
	"api-relay/internal/config"
	"api-relay/internal/db"
	"api-relay/internal/rdb"
	"api-relay/internal/relay"
)

func main() {
	cfg, err := config.Load()
	if err != nil {
		log.Fatal(err)
	}
	if err := failOnRootDemoDuplicates(); err != nil {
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

	schemaPath := findSchemaPath()
	if err := db.MigrateFile(ctx, pool, schemaPath); err != nil {
		log.Fatal(err)
	}

	redisClient, err := rdb.Open(cfg.RedisURL)
	if err != nil {
		log.Fatal(err)
	}
	defer func() {
		_ = redisClient.Close()
	}()
	if err := rdb.Ping(ctx, redisClient); err != nil {
		log.Fatal(err)
	}

	appRuntime := relay.NewApp(cfg, pool, redisClient)
	relay.SetDefaultApp(appRuntime)

	publicDir := findPublicDir()
	mux := newServerMux(cfg, publicDir)

	rootHandler := withCORS(appRuntime.SessionMiddleware(mux))
	addr := ":" + strconv(cfg.Port)
	log.Printf("Go relay listening on http://localhost%s", addr)
	log.Printf("Home page: http://localhost%s/", addr)
	log.Printf("Admin UI: http://localhost%s/admin/", addr)
	log.Printf("Client UI: http://localhost%s/client/", addr)
	log.Fatal(http.ListenAndServe(addr, rootHandler))
}

func strconv(value int) string {
	return fmt.Sprintf("%d", value)
}

func redirectTo(path string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, path, http.StatusPermanentRedirect)
	})
}

func newServerMux(cfg config.Config, publicDir string) *http.ServeMux {
	mux := http.NewServeMux()
	homeDir := filepath.Join(publicDir, "Home")
	agentDir := filepath.Join(publicDir, "Web-based AI agent")
	docsDir := findDocsDir()

	mux.Handle("/", homeHandler(homeDir))
	mux.Handle("/css/", http.StripPrefix("/css/", http.FileServer(http.Dir(filepath.Join(homeDir, "css")))))
	mux.Handle("/js/", http.StripPrefix("/js/", http.FileServer(http.Dir(filepath.Join(homeDir, "js")))))
	mux.Handle("/assets/", http.StripPrefix("/assets/", http.FileServer(http.Dir(filepath.Join(homeDir, "assets")))))
	mux.Handle("/webagent", redirectTo("/webagent/"))
	mux.Handle("/webagent/", agentHandler(agentDir))
	mux.HandleFunc("/health", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]bool{"ok": true})
	})
	mux.HandleFunc("/api/docs/list", docsListHandler(docsDir))
	mux.HandleFunc("/api/docs/file", docsFileHandler(docsDir))
	mux.HandleFunc("/api/pricing/models", pricingModelsHandler)
	mux.HandleFunc("/api/status", statusHandler)
	mux.Handle("/static/", http.StripPrefix("/static/", http.FileServer(http.Dir(publicDir))))
	mux.Handle("/docs", redirectTo("/docs/"))
	mux.Handle("/docs/", moduleHandler(filepath.Join(publicDir, "docs"), "/docs/"))
	mux.Handle("/pricing", redirectTo("/pricing/"))
	mux.Handle("/pricing/", moduleHandler(filepath.Join(publicDir, "pricing"), "/pricing/"))
	mux.Handle("/status", redirectTo("/status/"))
	mux.Handle("/status/", moduleHandler(filepath.Join(publicDir, "status"), "/status/"))
	mux.Handle("/v1/models", http.HandlerFunc(relay.ListModelsHandler))
	mux.Handle("/v1/chat/completions", http.HandlerFunc(relay.ChatCompletionsHandler))
	mux.Handle("/v1/messages", http.HandlerFunc(relay.MessagesHandler))

	adminApp := admin.NewRouter(publicDir)
	adminHandler := admin.RequireAdminIP(cfg, http.StripPrefix("/admin", adminApp))
	mux.Handle("/admin", admin.RequireAdminIP(cfg, redirectTo("/admin/")))
	mux.Handle("/admin/", adminHandler)

	clientHandler := http.StripPrefix("/client", clientapp.NewRouter(publicDir))
	mux.Handle("/client", redirectTo("/client/"))
	mux.Handle("/client/", clientHandler)

	return mux
}

func homeHandler(homeDir string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" {
			http.NotFound(w, r)
			return
		}
		http.ServeFile(w, r, filepath.Join(homeDir, "Home.html"))
	})
}

func agentHandler(agentDir string) http.Handler {
	fileServer := http.FileServer(http.Dir(agentDir))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/webagent/":
			http.ServeFile(w, r, filepath.Join(agentDir, "index.html"))
			return
		case "/webagent/style.css":
			http.ServeFile(w, r, filepath.Join(agentDir, "style.css"))
			return
		case "/webagent/app.js":
			http.ServeFile(w, r, filepath.Join(agentDir, "app.js"))
			return
		}

		http.StripPrefix("/webagent/", fileServer).ServeHTTP(w, r)
	})
}

func moduleHandler(moduleDir, routePrefix string) http.Handler {
	fileServer := http.FileServer(http.Dir(moduleDir))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routePrefix {
			http.ServeFile(w, r, filepath.Join(moduleDir, "index.html"))
			return
		}
		http.StripPrefix(routePrefix, fileServer).ServeHTTP(w, r)
	})
}

type docsListItem struct {
	Name  string `json:"name"`
	IsDir bool   `json:"isDir"`
}

func docsListHandler(docsDir string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
			return
		}

		targetDir, err := safeDocsPath(docsDir, r.URL.Query().Get("dir"))
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}

		entries, err := os.ReadDir(targetDir)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				http.Error(w, "directory not found", http.StatusNotFound)
				return
			}
			http.Error(w, "failed to read directory", http.StatusInternalServerError)
			return
		}

		items := make([]docsListItem, 0, len(entries))
		for _, entry := range entries {
			name := entry.Name()
			if strings.HasPrefix(name, ".") {
				continue
			}
			items = append(items, docsListItem{Name: name, IsDir: entry.IsDir()})
		}
		sort.Slice(items, func(i, j int) bool {
			if items[i].IsDir != items[j].IsDir {
				return items[i].IsDir
			}
			return strings.ToLower(items[i].Name) < strings.ToLower(items[j].Name)
		})

		writeJSON(w, http.StatusOK, map[string]any{
			"dir":   slashPath(docsDir, targetDir),
			"items": items,
		})
	}
}

func docsFileHandler(docsDir string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
			return
		}

		targetFile, err := safeDocsPath(docsDir, r.URL.Query().Get("path"))
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}

		info, err := os.Stat(targetFile)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				http.Error(w, "file not found", http.StatusNotFound)
				return
			}
			http.Error(w, "failed to open file", http.StatusInternalServerError)
			return
		}
		if info.IsDir() {
			http.Error(w, "path is a directory", http.StatusBadRequest)
			return
		}

		data, err := os.ReadFile(targetFile)
		if err != nil {
			http.Error(w, "failed to read file", http.StatusInternalServerError)
			return
		}

		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		_, _ = w.Write(data)
	}
}

func statusHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
		return
	}

	app, err := relay.DefaultApp()
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	channels, err := app.ListUpstreamChannels(r.Context(), false)
	if err != nil {
		http.Error(w, "failed to load channels", http.StatusInternalServerError)
		return
	}

	models, err := app.ListModels(r.Context(), false)
	if err != nil {
		http.Error(w, "failed to load models", http.StatusInternalServerError)
		return
	}

	services, summary := buildModelStatusPayload(models, channels)
	writeJSON(w, http.StatusOK, map[string]any{
		"updatedAt": time.Now().Format(time.RFC3339),
		"summary":   summary,
		"services":  services,
	})
}

type modelStatusAggregate struct {
	Name         string
	Status       string
	Availability float64
	Available    int
	Total        int
	Failed       int
	LastTestAt   string
}

func buildModelStatusPayload(models []relay.ModelConfig, channels []relay.UpstreamChannel) ([]map[string]any, map[string]any) {
	services := make([]map[string]any, 0, len(models))
	fullOnline := 0
	partialOnline := 0
	offline := 0
	totalAvailability := 0.0
	totalAvailable := 0
	totalChannels := 0

	sort.Slice(models, func(i, j int) bool {
		return strings.ToLower(models[i].PublicName) < strings.ToLower(models[j].PublicName)
	})

	for _, model := range models {
		item := &modelStatusAggregate{Name: model.PublicName}
		for _, channel := range channels {
			if channel.IsActive == 0 {
				continue
			}
			if !strings.EqualFold(strings.TrimSpace(channel.Provider), strings.TrimSpace(model.Provider)) {
				continue
			}
			if !channelSupportsModel(channel, model.PublicName) {
				continue
			}

			item.Total++
			totalChannels++
			if strings.EqualFold(strings.TrimSpace(channel.LastTestStatus), "succeeded") {
				item.Available++
				totalAvailable++
			} else {
				item.Failed++
			}
			if channel.LastTestAt > item.LastTestAt {
				item.LastTestAt = channel.LastTestAt
			}
		}

		item.Availability = float64(item.Available) * 100 / float64(item.Total)
		if item.Total == 0 {
			item.Availability = 0
		}
		switch {
		case item.Total > 0 && item.Available == item.Total:
			item.Status = "online"
			fullOnline++
		case item.Available > 0:
			item.Status = "degraded"
			partialOnline++
		default:
			item.Status = "offline"
			offline++
		}
		totalAvailability += item.Availability
		services = append(services, map[string]any{
			"name":       item.Name,
			"status":     item.Status,
			"uptime":     item.Availability,
			"available":  item.Available,
			"total":      item.Total,
			"failed":     item.Failed,
			"lastTestAt": item.LastTestAt,
		})
	}

	averageAvailability := 0.0
	if len(services) > 0 {
		averageAvailability = totalAvailability / float64(len(services))
	}

	return services, map[string]any{
		"availability":   averageAvailability,
		"modelCount":     len(services),
		"fullyAvailable": fullOnline,
		"partial":        partialOnline,
		"offline":        offline,
		"channelCount":   totalChannels,
		"availableCount": totalAvailable,
	}
}

func splitChannelModels(value string) []string {
	if strings.TrimSpace(value) == "" {
		return nil
	}
	seen := map[string]struct{}{}
	models := make([]string, 0)
	for _, item := range strings.Split(value, ",") {
		name := strings.TrimSpace(item)
		if name == "" {
			continue
		}
		if _, ok := seen[name]; ok {
			continue
		}
		seen[name] = struct{}{}
		models = append(models, name)
	}
	return models
}

func channelSupportsModel(channel relay.UpstreamChannel, publicName string) bool {
	models := splitChannelModels(channel.Models)
	if len(models) == 0 {
		return true
	}
	for _, item := range models {
		if strings.TrimSpace(item) == publicName {
			return true
		}
	}
	return false
}

func pricingModelsHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
		return
	}

	app, err := relay.DefaultApp()
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	models, err := app.ListModels(r.Context(), false)
	if err != nil {
		http.Error(w, "failed to load models", http.StatusInternalServerError)
		return
	}

	rows := make([]map[string]any, 0, len(models))
	for _, model := range models {
		rows = append(rows, map[string]any{
			"id":            model.ID,
			"public_name":   model.PublicName,
			"upstream_name": model.UpstreamName,
			"provider":      model.Provider,
			"cache_hit_input_price_micro_cents_per_million": model.CacheHitInputPriceMicroCentsPerMillion,
			"input_price_micro_cents_per_million":           model.InputPriceMicroCentsPerMillion,
			"output_price_micro_cents_per_million":          model.OutputPriceMicroCentsPerMillion,
			"cache_hit_input_price_yuan_per_million":        relayMicroCentsToYuan(model.CacheHitInputPriceMicroCentsPerMillion),
			"input_price_yuan_per_million":                  relayMicroCentsToYuan(model.InputPriceMicroCentsPerMillion),
			"output_price_yuan_per_million":                 relayMicroCentsToYuan(model.OutputPriceMicroCentsPerMillion),
			"is_active":                                     model.IsActive,
		})
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"models": rows,
	})
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func relayMicroCentsToYuan(microCents int64) string {
	return fmt.Sprintf("%.6f", float64(microCents)/1_000_000)
}

func findDocsDir() string {
	return filepath.Clean("../Docs")
}

func safeDocsPath(docsDir, requestPath string) (string, error) {
	baseAbs, err := filepath.Abs(docsDir)
	if err != nil {
		return "", fmt.Errorf("resolve docs dir: %w", err)
	}

	cleanRequest := filepath.Clean(filepath.FromSlash(strings.TrimSpace(requestPath)))
	switch cleanRequest {
	case ".", string(filepath.Separator):
		cleanRequest = ""
	}
	if cleanRequest != "" {
		if filepath.IsAbs(cleanRequest) {
			return "", errors.New("absolute path is not allowed")
		}
		if strings.HasPrefix(cleanRequest, ".."+string(filepath.Separator)) || cleanRequest == ".." {
			return "", errors.New("path traversal is not allowed")
		}
	}

	target := baseAbs
	if cleanRequest != "" {
		target = filepath.Join(baseAbs, cleanRequest)
	}
	targetAbs, err := filepath.Abs(target)
	if err != nil {
		return "", fmt.Errorf("resolve target path: %w", err)
	}

	rel, err := filepath.Rel(baseAbs, targetAbs)
	if err != nil {
		return "", errors.New("invalid path")
	}
	if rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", errors.New("path traversal is not allowed")
	}

	return targetAbs, nil
}

func slashPath(baseDir, target string) string {
	baseAbs, err := filepath.Abs(baseDir)
	if err != nil {
		return "/"
	}
	targetAbs, err := filepath.Abs(target)
	if err != nil {
		return "/"
	}
	rel, err := filepath.Rel(baseAbs, targetAbs)
	if err != nil || rel == "." {
		return "/"
	}
	return "/" + filepath.ToSlash(rel)
}

func findPublicDir() string {
	candidates := []string{"go/public", "public"}
	for _, candidate := range candidates {
		info, err := os.Stat(candidate)
		if err == nil && info.IsDir() {
			return filepath.Clean(candidate)
		}
	}
	return filepath.Clean("go/public")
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

func failOnRootDemoDuplicates() error {
	projectRoot := findProjectRoot()
	if projectRoot == "" {
		return nil
	}

	names := []string{"CPAplus", "new-api", "sub2api"}
	duplicates := make([]string, 0, len(names))
	for _, name := range names {
		info, err := os.Stat(filepath.Join(projectRoot, name))
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return fmt.Errorf("check root demo directory %q: %w", name, err)
		}
		if info.IsDir() {
			duplicates = append(duplicates, name)
		}
	}
	if len(duplicates) == 0 {
		return nil
	}

	return fmt.Errorf(
		"detected root-level demo directories %s; keep them only under %s",
		strings.Join(duplicates, ", "),
		filepath.Join(projectRoot, "demo"),
	)
}

func findProjectRoot() string {
	dir, err := os.Getwd()
	if err != nil {
		return ""
	}
	for {
		info, statErr := os.Stat(filepath.Join(dir, ".trellis"))
		if statErr == nil && info.IsDir() {
			return dir
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return ""
		}
		dir = parent
	}
}

func withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
		} else {
			w.Header().Set("Access-Control-Allow-Origin", "*")
		}
		w.Header().Set("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
		w.Header().Set(
			"Access-Control-Allow-Headers",
			"Authorization,Content-Type,x-api-key,anthropic-version",
		)
		w.Header().Set("Access-Control-Max-Age", "86400")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}
