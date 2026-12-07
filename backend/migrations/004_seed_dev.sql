-- ============================================================================
-- Hẹn (hen) - PostgreSQL Seed Script (Mã mời thử nghiệm)
-- File: backend/migrations/004_seed_dev.sql
-- ============================================================================

INSERT INTO invite_codes (code, note, expires_at)
VALUES
    ('HEN-MOI-0001', 'Mã mời dùng thử đợt 1 - #1', NOW() + INTERVAL '30 days'),
    ('HEN-MOI-0002', 'Mã mời dùng thử đợt 1 - #2', NOW() + INTERVAL '30 days'),
    ('HEN-MOI-0003', 'Mã mời dùng thử đợt 1 - #3', NOW() + INTERVAL '30 days'),
    ('HEN-MOI-0004', 'Mã mời dùng thử đợt 1 - #4', NOW() + INTERVAL '30 days'),
    ('HEN-MOI-0005', 'Mã mời dùng thử đợt 1 - #5', NOW() + INTERVAL '30 days')
ON CONFLICT (code) DO NOTHING;
