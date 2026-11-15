CREATE TABLE `contacts` (
	`jid` varchar(100) NOT NULL,
	`name` varchar(120),
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`last_message_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `contacts_jid` PRIMARY KEY(`jid`)
);
--> statement-breakpoint
CREATE TABLE `incoming_messages` (
	`id` bigint AUTO_INCREMENT NOT NULL,
	`instance` varchar(80) NOT NULL,
	`message_id` varchar(160) NOT NULL,
	`sender_jid` varchar(100) NOT NULL,
	`text` text,
	`quoted_message_id` varchar(160),
	`media_data` longtext,
	`media_mime` varchar(100),
	`status` enum('pending','processing','done','failed') NOT NULL DEFAULT 'pending',
	`lease_until` timestamp,
	`attempts` int NOT NULL DEFAULT 0,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `incoming_messages_id` PRIMARY KEY(`id`),
	CONSTRAINT `incoming_instance_message_idx` UNIQUE(`instance`,`message_id`)
);
--> statement-breakpoint
CREATE TABLE `outgoing_messages` (
	`id` bigint AUTO_INCREMENT NOT NULL,
	`dedupe_key` varchar(160) NOT NULL,
	`request_id` varchar(36),
	`recipient_jid` varchar(100) NOT NULL,
	`body` text NOT NULL,
	`media_data` longtext,
	`media_mime` varchar(100),
	`remote_message_id` varchar(160),
	`status` enum('pending','sending','sent','failed') NOT NULL DEFAULT 'pending',
	`attempts` int NOT NULL DEFAULT 0,
	`next_attempt_at` timestamp NOT NULL DEFAULT (now()),
	`lease_until` timestamp,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`sent_at` timestamp,
	CONSTRAINT `outgoing_messages_id` PRIMARY KEY(`id`),
	CONSTRAINT `outgoing_messages_dedupe_key_unique` UNIQUE(`dedupe_key`)
);
--> statement-breakpoint
CREATE TABLE `requests` (
	`id` varchar(36) NOT NULL,
	`code` varchar(12) NOT NULL,
	`contact_jid` varchar(100) NOT NULL,
	`kind` enum('registration','recharge','withdrawal') NOT NULL,
	`status` enum('collecting','awaiting_approval','approved','rejected','simulated','needs_review') NOT NULL,
	`requested_amount` bigint,
	`approved_amount` bigint,
	`summary` text,
	`has_proof` int NOT NULL DEFAULT 0,
	`assigned_admin_id` varchar(36),
	`admin_reason` text,
	`next_reminder_at` timestamp,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `requests_id` PRIMARY KEY(`id`),
	CONSTRAINT `requests_code_unique` UNIQUE(`code`)
);
--> statement-breakpoint
ALTER TABLE `admins` ADD `whatsapp_jid` varchar(100);--> statement-breakpoint
ALTER TABLE `admins` ADD CONSTRAINT `admins_whatsapp_jid_unique` UNIQUE(`whatsapp_jid`);--> statement-breakpoint
ALTER TABLE `outgoing_messages` ADD CONSTRAINT `outgoing_messages_request_id_requests_id_fk` FOREIGN KEY (`request_id`) REFERENCES `requests`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `requests` ADD CONSTRAINT `requests_contact_jid_contacts_jid_fk` FOREIGN KEY (`contact_jid`) REFERENCES `contacts`(`jid`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `requests` ADD CONSTRAINT `requests_assigned_admin_id_admins_id_fk` FOREIGN KEY (`assigned_admin_id`) REFERENCES `admins`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `incoming_status_lease_idx` ON `incoming_messages` (`status`,`lease_until`);--> statement-breakpoint
CREATE INDEX `outgoing_status_next_idx` ON `outgoing_messages` (`status`,`next_attempt_at`);--> statement-breakpoint
CREATE INDEX `requests_contact_status_idx` ON `requests` (`contact_jid`,`status`);--> statement-breakpoint
CREATE INDEX `requests_admin_status_idx` ON `requests` (`assigned_admin_id`,`status`);--> statement-breakpoint
CREATE INDEX `requests_reminder_idx` ON `requests` (`status`,`next_reminder_at`);