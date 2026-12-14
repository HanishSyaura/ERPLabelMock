-- When maintenance expects a broken machine back; auto schedule plans on it from then.
ALTER TABLE `machine_breakdowns` ADD COLUMN `expected_ready_at` DATETIME(3) NULL;
