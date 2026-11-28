BEGIN;
-- Driver self-service schedule entry: a signed-in driver submits an
-- availability pattern (weekdays, start/end, effective dates) which stays
-- PENDING here and never affects booking/dispatch availability until an
-- admin approves it. Approval copies the pattern into employee_shifts
-- (the coverage every availability check already reads) and records the
-- created shift ids on the request.
CREATE TABLE IF NOT EXISTS driver_schedule_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
 weekdays int[] NOT NULL,
 start_time time NOT NULL,
 end_time time NOT NULL,
 effective_start_date date NOT NULL,
 effective_end_date date,
 status text NOT NULL DEFAULT 'PENDING',
 late boolean NOT NULL DEFAULT false,
 notes text,
 decision_note text,
 decided_by text,
 decided_at timestamptz,
 approved_shift_ids text[] NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT ck_driver_schedule_requests_status CHECK (status IN ('PENDING','APPROVED','DECLINED','WITHDRAWN')),
 CONSTRAINT ck_driver_schedule_requests_weekdays CHECK (array_length(weekdays,1) BETWEEN 1 AND 7),
 CONSTRAINT ck_driver_schedule_requests_times CHECK (end_time > start_time),
 CONSTRAINT ck_driver_schedule_requests_dates CHECK (effective_end_date IS NULL OR effective_end_date >= effective_start_date)
);
CREATE INDEX IF NOT EXISTS idx_driver_schedule_requests_user ON driver_schedule_requests(user_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_driver_schedule_requests_pending ON driver_schedule_requests(status, created_at) WHERE status='PENDING';
ALTER TABLE driver_schedule_requests ENABLE ROW LEVEL SECURITY;
-- Only the trusted server database connection accesses this table.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN
  REVOKE ALL ON driver_schedule_requests FROM anon;
 END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN
  REVOKE ALL ON driver_schedule_requests FROM authenticated;
 END IF;
END $$;
INSERT INTO schema_migrations(version,description) VALUES('102.001','Driver self-service schedule requests (pending availability submissions with admin approval into employee_shifts)') ON CONFLICT(version) DO NOTHING;
COMMIT;
