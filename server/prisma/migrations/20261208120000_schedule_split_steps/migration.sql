-- A split step is planned on more than one machine: one row per machine.
CREATE UNIQUE INDEX `schedule_operations_run_id_wo_process_id_machine_id_key` ON `schedule_operations`(`run_id`, `wo_process_id`, `machine_id`);
DROP INDEX `schedule_operations_run_id_wo_process_id_key` ON `schedule_operations`;
