-- The previous server still selects the columns retired in 0431, including
-- channels.category_id, machines.spill_others and issues.assignee_id.
-- Keep the physical schema through this upgrade. The new code omits those
-- columns; existing defaults and nullable columns support both versions.
-- A future cleanup must first retire the last compatible rollback image.
SELECT 1;
