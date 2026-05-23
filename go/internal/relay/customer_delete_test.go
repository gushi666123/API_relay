package relay

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

type customerDeleteTestTx struct {
	queryCalls []string
	execCalls  []string
	queryFn    func(context.Context, string, ...any) (pgx.Rows, error)
	execFn     func(context.Context, string, ...any) (pgconn.CommandTag, error)
}

func (tx *customerDeleteTestTx) Begin(context.Context) (pgx.Tx, error) {
	panic("unexpected Begin call")
}

func (tx *customerDeleteTestTx) Commit(context.Context) error {
	return nil
}

func (tx *customerDeleteTestTx) Rollback(context.Context) error {
	return nil
}

func (tx *customerDeleteTestTx) CopyFrom(context.Context, pgx.Identifier, []string, pgx.CopyFromSource) (int64, error) {
	panic("unexpected CopyFrom call")
}

func (tx *customerDeleteTestTx) SendBatch(context.Context, *pgx.Batch) pgx.BatchResults {
	panic("unexpected SendBatch call")
}

func (tx *customerDeleteTestTx) LargeObjects() pgx.LargeObjects {
	panic("unexpected LargeObjects call")
}

func (tx *customerDeleteTestTx) Prepare(context.Context, string, string) (*pgconn.StatementDescription, error) {
	panic("unexpected Prepare call")
}

func (tx *customerDeleteTestTx) Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	tx.execCalls = append(tx.execCalls, sql)
	if tx.execFn != nil {
		return tx.execFn(ctx, sql, args...)
	}
	return pgconn.NewCommandTag("DELETE 1"), nil
}

func (tx *customerDeleteTestTx) Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error) {
	tx.queryCalls = append(tx.queryCalls, sql)
	if tx.queryFn != nil {
		return tx.queryFn(ctx, sql, args...)
	}
	return &stubRows{}, nil
}

func (tx *customerDeleteTestTx) QueryRow(context.Context, string, ...any) pgx.Row {
	panic("unexpected QueryRow call")
}

func (tx *customerDeleteTestTx) Conn() *pgx.Conn {
	return nil
}

type stubRows struct {
	index int
}

func (r *stubRows) Close() {}

func (r *stubRows) Err() error {
	return nil
}

func (r *stubRows) CommandTag() pgconn.CommandTag {
	return pgconn.NewCommandTag("SELECT 1")
}

func (r *stubRows) FieldDescriptions() []pgconn.FieldDescription {
	return []pgconn.FieldDescription{
		{Name: "id"},
		{Name: "name"},
		{Name: "group_id"},
		{Name: "group_name"},
		{Name: "price_multiplier_bps"},
		{Name: "login_username"},
		{Name: "login_password_hash"},
		{Name: "login_frozen"},
		{Name: "last_login_at"},
		{Name: "balance_cents"},
		{Name: "frozen_cents"},
		{Name: "is_active"},
		{Name: "created_at"},
	}
}

func (r *stubRows) Next() bool {
	if r.index > 0 {
		return false
	}
	r.index++
	return true
}

func (r *stubRows) Scan(dest ...any) error {
	values := []any{
		int64(7),
		"测试客户",
		int64(1),
		"默认分组",
		int64(10000),
		"",
		"",
		int64(0),
		"",
		int64(0),
		int64(0),
		int64(1),
		"2026-05-14T00:00:00Z",
	}
	for i := range dest {
		switch target := dest[i].(type) {
		case *int64:
			*target = values[i].(int64)
		case *string:
			*target = values[i].(string)
		default:
			panic("unexpected scan target")
		}
	}
	return nil
}

func (r *stubRows) Values() ([]any, error) {
	return nil, nil
}

func (r *stubRows) RawValues() [][]byte {
	return nil
}

func (r *stubRows) Conn() *pgx.Conn {
	return nil
}

func TestDeleteCustomerTxDeletesRelatedRecordsInOrder(t *testing.T) {
	tx := &customerDeleteTestTx{}

	if err := deleteCustomerTx(context.Background(), tx, 7); err != nil {
		t.Fatalf("deleteCustomerTx returned error: %v", err)
	}

	if len(tx.queryCalls) != 1 {
		t.Fatalf("expected 1 query call, got %d", len(tx.queryCalls))
	}
	if len(tx.execCalls) != len(customerDeleteStatements) {
		t.Fatalf("expected %d exec calls, got %d", len(customerDeleteStatements), len(tx.execCalls))
	}
	for i, stmt := range customerDeleteStatements {
		if tx.execCalls[i] != stmt {
			t.Fatalf("exec call %d mismatch:\nwant: %s\ngot:  %s", i, stmt, tx.execCalls[i])
		}
	}
}

func TestDeleteCustomerTxReturnsNotFoundWhenCustomerMissing(t *testing.T) {
	tx := &customerDeleteTestTx{
		queryFn: func(context.Context, string, ...any) (pgx.Rows, error) {
			return &emptyRows{}, nil
		},
	}

	err := deleteCustomerTx(context.Background(), tx, 7)
	if err == nil || err.Error() != "客户不存在" {
		t.Fatalf("expected customer not found error, got %v", err)
	}
	if len(tx.execCalls) != 0 {
		t.Fatalf("expected no delete statements when customer missing, got %d", len(tx.execCalls))
	}
}

type emptyRows struct{}

func (r *emptyRows) Close() {}

func (r *emptyRows) Err() error {
	return nil
}

func (r *emptyRows) CommandTag() pgconn.CommandTag {
	return pgconn.NewCommandTag("SELECT 0")
}

func (r *emptyRows) FieldDescriptions() []pgconn.FieldDescription {
	return nil
}

func (r *emptyRows) Next() bool {
	return false
}

func (r *emptyRows) Scan(...any) error {
	return nil
}

func (r *emptyRows) Values() ([]any, error) {
	return nil, nil
}

func (r *emptyRows) RawValues() [][]byte {
	return nil
}

func (r *emptyRows) Conn() *pgx.Conn {
	return nil
}
