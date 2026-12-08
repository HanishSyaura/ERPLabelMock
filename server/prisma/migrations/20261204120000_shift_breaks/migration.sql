-- Breaks get clock times (start / end) instead of a total of minutes, so
-- working windows and OEE planned time follow the real stops. A total of
-- minutes has no position, so existing shifts start with no breaks and are
-- re-entered by the planner.
ALTER TABLE `shifts` ADD COLUMN `breaks` JSON NULL;
UPDATE `shifts` SET `breaks` = JSON_ARRAY();
ALTER TABLE `shifts` MODIFY `breaks` JSON NOT NULL;
ALTER TABLE `shifts` DROP COLUMN `break_minutes`;
