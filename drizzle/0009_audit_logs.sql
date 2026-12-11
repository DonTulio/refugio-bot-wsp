CREATE TABLE `agent_logs` (
	`id` bigint AUTO_INCREMENT NOT NULL,
	`contact_jid` varchar(100),
	`incoming_message_id` bigint,
	`classifier` varchar(40) NOT NULL,
	`prompt_version` varchar(10) NOT NULL,
	`model` varchar(60) NOT NULL,
	`stage` varchar(40),
	`action` varchar(40),
	`outcome` enum('applied','reply','fallback','error') NOT NULL,
	`reason` varchar(120),
	`latency_ms` int,
	`created_at` timestamp(3) NOT NULL DEFAULT (now()),
	CONSTRAINT `agent_logs_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `request_events` (
	`id` bigint AUTO_INCREMENT NOT NULL,
	`request_id` varchar(36) NOT NULL,
	`request_code` varchar(12),
	`contact_jid` varchar(100) NOT NULL,
	`kind` varchar(20) NOT NULL,
	`event` varchar(60) NOT NULL,
	`from_status` varchar(40),
	`to_status` varchar(40),
	`actor` enum('client','admin','worker','system') NOT NULL,
	`admin_id` varchar(36),
	`amount` bigint,
	`detail` varchar(500),
	`created_at` timestamp(3) NOT NULL DEFAULT (now()),
	CONSTRAINT `request_events_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `audit_events` ADD `request_id` varchar(36);--> statement-breakpoint
ALTER TABLE `audit_events` ADD `detail` varchar(500);--> statement-breakpoint
CREATE INDEX `agent_logs_contact_idx` ON `agent_logs` (`contact_jid`,`created_at`);--> statement-breakpoint
CREATE INDEX `agent_logs_created_idx` ON `agent_logs` (`created_at`);--> statement-breakpoint
CREATE INDEX `agent_logs_outcome_idx` ON `agent_logs` (`outcome`,`created_at`);--> statement-breakpoint
CREATE INDEX `request_events_request_idx` ON `request_events` (`request_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `request_events_contact_idx` ON `request_events` (`contact_jid`,`created_at`);--> statement-breakpoint
CREATE INDEX `request_events_created_idx` ON `request_events` (`created_at`);--> statement-breakpoint
CREATE INDEX `audit_events_request_idx` ON `audit_events` (`request_id`);