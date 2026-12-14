-- Processes that need the Master Card's die: one die can't run two Job Orders at the same time.
ALTER TABLE `processes` ADD COLUMN `uses_die` BOOLEAN NOT NULL DEFAULT false;
UPDATE `processes` SET `uses_die` = true WHERE `name` LIKE 'Die%cut%';
