-- Pending beneficiaries can also be the subject of feedback.
DELETE FROM work_satisfaction_surveys AS s WHERE EXISTS(
 SELECT 1 FROM work_records w JOIN work_erasure e ON e.workspace_id=w.workspace_id AND e.person_id=w.pending_person_id
 WHERE w.workspace_id=s.workspace_id AND w.id=s.work_id
);

DROP TRIGGER work_satisfaction_erasure;
-- Clear comments that can identify an erased agent. Keep the rating and denominator.
CREATE TRIGGER work_satisfaction_erasure AFTER INSERT ON work_erasure BEGIN
 DELETE FROM work_satisfaction_surveys WHERE workspace_id=NEW.workspace_id AND work_id IN(
  SELECT id FROM work_records WHERE workspace_id=NEW.workspace_id
   AND NEW.person_id IN (requester_id,beneficiary_id,pending_person_id)
 );
 UPDATE work_satisfaction_surveys SET agent_id=NULL,comment=NULL WHERE workspace_id=NEW.workspace_id AND agent_id=NEW.person_id;
END;
