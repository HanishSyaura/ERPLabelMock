-- Everybody on the production floor may request a machine change (a supervisor approves it).
INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_key`)
SELECT r.`id`, p.`key` FROM `roles` r JOIN `permissions` p ON p.`key` = 'shopfloor.machine.change'
WHERE r.`is_system` = true AND r.`code` IN ('MATERIAL_CONTROLLER', 'QC_INSPECTOR', 'QC_SUPERVISOR');
