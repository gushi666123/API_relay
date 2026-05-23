package db

import (
	"context"
	"errors"
	"os"

	"github.com/jackc/pgx/v5/pgxpool"
)

func Migrate(ctx context.Context, pool *pgxpool.Pool, schemaSQL string) error {
	if pool == nil {
		return errors.New("nil postgres pool")
	}
	_, err := pool.Exec(ctx, schemaSQL)
	return err
}

func ReadSchemaSQL(path string) (string, error) {
	body, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	return string(body), nil
}

func MigrateFile(ctx context.Context, pool *pgxpool.Pool, path string) error {
	schemaSQL, err := ReadSchemaSQL(path)
	if err != nil {
		return err
	}
	return Migrate(ctx, pool, schemaSQL)
}
