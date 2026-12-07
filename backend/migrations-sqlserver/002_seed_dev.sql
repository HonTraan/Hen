INSERT INTO dbo.invite_codes (code, note, expires_at)
SELECT seed.code, seed.note, DATEADD(day, 30, SYSUTCDATETIME())
FROM (VALUES
    ('HEN-MOI-0001', N'Mã mời dùng thử đợt 1 - #1'),
    ('HEN-MOI-0002', N'Mã mời dùng thử đợt 1 - #2'),
    ('HEN-MOI-0003', N'Mã mời dùng thử đợt 1 - #3'),
    ('HEN-MOI-0004', N'Mã mời dùng thử đợt 1 - #4'),
    ('HEN-MOI-0005', N'Mã mời dùng thử đợt 1 - #5')
) AS seed(code, note)
WHERE NOT EXISTS (
    SELECT 1 FROM dbo.invite_codes WITH (UPDLOCK, HOLDLOCK) WHERE code = seed.code
);
