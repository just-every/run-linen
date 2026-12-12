-- Expose the native setup confirmation to Base's signed owner check.
-- Keep claim_id for the sign-in issuer. No owner or membership changes.
DROP VIEW oa_bootstrap;
CREATE VIEW oa_bootstrap AS
SELECT completed_by AS claim_id, singleton FROM platform_first_run WHERE singleton=1;
