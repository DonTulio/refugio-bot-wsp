CREATE TABLE `webgun_accounts` (
	`contact_jid` varchar(100) NOT NULL,
	`webgun_user` varchar(20) NOT NULL,
	`request_id` varchar(36) NOT NULL,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `webgun_accounts_contact_jid` PRIMARY KEY(`contact_jid`),
	CONSTRAINT `webgun_accounts_webgun_user_unique` UNIQUE(`webgun_user`),
	CONSTRAINT `webgun_accounts_request_id_unique` UNIQUE(`request_id`)
);
--> statement-breakpoint
CREATE TABLE `webgun_jobs` (
	`request_id` varchar(36) NOT NULL,
	`status` enum('pending','preparing','submitting','done','needs_review') NOT NULL DEFAULT 'pending',
	`attempts` int NOT NULL DEFAULT 0,
	`next_attempt_at` timestamp NOT NULL DEFAULT (now()),
	`lease_until` timestamp,
	`error_code` varchar(80),
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `webgun_jobs_request_id` PRIMARY KEY(`request_id`)
);
--> statement-breakpoint
ALTER TABLE `requests` MODIFY COLUMN `status` enum('collecting','awaiting_approval','approved','processing','completed','rejected','simulated','needs_review') NOT NULL;--> statement-breakpoint
ALTER TABLE `outgoing_messages` ADD `encrypted_body` longtext;--> statement-breakpoint
ALTER TABLE `webgun_accounts` ADD CONSTRAINT `webgun_accounts_contact_jid_contacts_jid_fk` FOREIGN KEY (`contact_jid`) REFERENCES `contacts`(`jid`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `webgun_accounts` ADD CONSTRAINT `webgun_accounts_request_id_requests_id_fk` FOREIGN KEY (`request_id`) REFERENCES `requests`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `webgun_jobs` ADD CONSTRAINT `webgun_jobs_request_id_requests_id_fk` FOREIGN KEY (`request_id`) REFERENCES `requests`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `webgun_jobs_status_next_idx` ON `webgun_jobs` (`status`,`next_attempt_at`);