-- Operators read the shift handover on the handheld (writing and receiving stay with the shift leader / supervisor).
INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_key`)
SELECT r.`id`, p.`key` FROM `roles` r JOIN `permissions` p ON p.`key` = 'shopfloor.handover.view'
WHERE r.`is_system` = true AND r.`code` = 'PRODUCTION_OPERATOR';
